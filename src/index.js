'use strict';
/**
 * PS5 voorraadmonitor (PlayStation Direct, nl-be)
 *
 * 1. Haalt de productlijst op uit de publieke shop-all pagina.
 * 2. Opent per product de productpagina en leest `activeCtaId` uit de server-side
 *    gerenderde data. "UNAVAILABLE:..." = niet beschikbaar voor aankoop.
 *    (Het schema.org-veld "availability" op die pagina staat altijd op InStock en is dus onbruikbaar.)
 * 3. Stuurt een push via ntfy (https://ntfy.sh) zodra een product beschikbaar wordt.
 *
 * Gebruik:  node src/index.js            -> blijft draaien
 *           node src/index.js --once     -> één controle, toont resultaat, stuurt niets
 *           node src/index.js --test     -> stuurt een testnotificatie
 */

const fs = require('fs');
const path = require('path');

// ---------- configuratie ----------
const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== '' ? Number(v) : d);
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

const cfg = {
  shopUrl: process.env.SHOP_URL || 'https://www.playstation.com/nl-be/consoles/ps5/shop-all/',
  locale: process.env.LOCALE || 'nl-be',
  // Pauze (sec) tussen twee rondes. 0 = doorlopend: een nieuwe ronde start meteen na de vorige.
  intervalSec: Math.max(0, num(process.env.CHECK_INTERVAL_SECONDS, 0)),
  minGapSec: 10, // nooit sneller dan dit tussen rondes (voorkomt een snelle lus bij fouten)
  errorBackoffSec: 60, // wachttijd na een mislukte ronde
  concurrency: Math.min(10, Math.max(1, num(process.env.CONCURRENCY, 3))), // parallelle workers
  requestDelayMs: Math.max(500, num(process.env.REQUEST_DELAY_MS, 1500)),
  ntfyServer: (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, ''),
  ntfyTopic: (process.env.NTFY_TOPIC || '').trim(),
  ntfyToken: process.env.NTFY_TOKEN || '',
  include: process.env.WATCH_INCLUDE ? new RegExp(process.env.WATCH_INCLUDE, 'i') : null,
  exclude: process.env.WATCH_EXCLUDE ? new RegExp(process.env.WATCH_EXCLUDE, 'i') : null,
  extraIds: list(process.env.EXTRA_PRODUCT_IDS),
  failAlertAfter: num(process.env.FAIL_ALERT_AFTER, 6),
  stateFile: process.env.STATE_FILE || '/data/state.json',
  heartbeatFile: process.env.HEARTBEAT_FILE || '/data/heartbeat',
};

const UA =
  process.env.USER_AGENT ||
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- HTTP ----------
async function get(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'nl-BE,nl;q=0.9,en;q=0.5',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} voor ${url}`);
  return { html: await res.text(), url: res.url };
}

// De pagina's bevatten JSON binnen een JS-string, dus quotes zijn geëscaped (\").
const unescapeJson = (s) => s.replace(/\\"/g, '"');

const cleanName = (s) =>
  s
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\+t/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// ---------- parsers (los exporteerbaar voor tests) ----------
function parseListing(html) {
  const text = unescapeJson(html);
  const start = text.indexOf('"products":[{"__typename":"Product"');
  if (start < 0) throw new Error('Productlijst niet gevonden in shop-pagina (paginastructuur gewijzigd?)');
  const seg = text.slice(start, start + 600000);
  const re = /"__typename":"Product","id":"([^"]+)","name":"([^"]*)"/g;
  const out = new Map();
  let m;
  while ((m = re.exec(seg))) {
    const price = /"basePrice":"([^"]+)"/.exec(seg.slice(m.index, m.index + 800));
    if (!out.has(m[1])) out.set(m[1], { id: m[1], name: cleanName(m[2]), price: price ? cleanName(price[1]) : '' });
  }
  if (out.size === 0) throw new Error('Geen producten herkend in shop-pagina');
  return [...out.values()];
}

function parseProductPage(html, id) {
  const text = unescapeJson(html);
  // De sleutel komt meermaals voor (niet elk record bevat activeCtaId): lees ze allemaal.
  const key = `"Product:${id}":{`;
  const ctas = [];
  for (let at = text.indexOf(key); at >= 0; at = text.indexOf(key, at + key.length)) {
    const m = /"activeCtaId":"([^"]*)"/.exec(text.slice(at, at + 4000));
    if (m && m[1]) ctas.push(m[1]);
  }
  if (ctas.length) {
    // Eén afwijkende (niet-UNAVAILABLE) waarde is genoeg om te waarschuwen.
    const open = ctas.find((c) => !/^UNAVAILABLE/i.test(c));
    return open ? { status: 'available', cta: open } : { status: 'unavailable', cta: ctas[0] };
  }
  // Fallback: de zichtbare tekst in de CTA-knop
  if (/mfeCtaMain#offer0#finalPrice"[^>]*>\s*Niet beschikbaar voor aankoop/i.test(text)) {
    return { status: 'unavailable', cta: 'text:not-available' };
  }
  return { status: 'unknown', cta: null };
}

// ---------- ntfy ----------
async function push({ title, message, priority = 3, tags = [], click }) {
  if (!cfg.ntfyTopic) {
    log('[push overgeslagen: NTFY_TOPIC niet ingesteld]', title, '-', message);
    return false;
  }
  const body = { topic: cfg.ntfyTopic, title, message, priority, tags };
  if (click) {
    body.click = click;
    body.actions = [{ action: 'view', label: 'Open winkel', url: click, clear: true }];
  }
  const headers = { 'Content-Type': 'application/json' };
  if (cfg.ntfyToken) headers.Authorization = `Bearer ${cfg.ntfyToken}`;
  const res = await fetch(cfg.ntfyServer, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`ntfy gaf HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  log(`Push verstuurd naar ${cfg.ntfyServer} (HTTP ${res.status}, topic van ${cfg.ntfyTopic.length} tekens): ${title}`);
  return true;
}

const safePush = async (n) => {
  try {
    return await push(n);
  } catch (e) {
    log('Push mislukt:', e.message);
    return false;
  }
};

// ---------- state ----------
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(cfg.stateFile, 'utf8'));
  } catch {
    return { products: {}, failStreak: 0, failAlerted: false };
  }
}
function saveState(s) {
  try {
    fs.mkdirSync(path.dirname(cfg.stateFile), { recursive: true });
    fs.writeFileSync(cfg.stateFile, JSON.stringify(s, null, 2));
  } catch (e) {
    log('State opslaan mislukt:', e.message);
  }
}
function heartbeat() {
  try {
    fs.mkdirSync(path.dirname(cfg.heartbeatFile), { recursive: true });
    fs.writeFileSync(cfg.heartbeatFile, new Date().toISOString());
  } catch {
    /* niet kritiek */
  }
}

// ---------- controle ----------
const pdpUrl = (id) => `https://www.playstation.com/api/pdp-redirect/?locale=${encodeURIComponent(cfg.locale)}&id=${encodeURIComponent(id)}`;

async function discoverProducts(state) {
  let products;
  try {
    const { html } = await get(cfg.shopUrl);
    products = parseListing(html);
  } catch (e) {
    log('Productlijst ophalen mislukt:', e.message);
    // val terug op eerder bekende producten
    products = Object.entries(state.products).map(([id, p]) => ({ id, name: p.name, price: p.price || '' }));
    if (products.length === 0 && cfg.extraIds.length === 0) throw e;
  }
  if (cfg.include) products = products.filter((p) => cfg.include.test(p.name));
  if (cfg.exclude) products = products.filter((p) => !cfg.exclude.test(p.name));
  for (const id of cfg.extraIds) if (!products.some((p) => p.id === id)) products.push({ id, name: id, price: '' });
  return products;
}

async function checkAll(state, { notify }) {
  const products = await discoverProducts(state);
  const results = [];
  let ok = 0;
  let known = 0;

  const queue = [...products];
  const checkOne = async (p) => {
    let r;
    try {
      const { html, url } = await get(state.products[p.id]?.url || pdpUrl(p.id));
      r = { ...parseProductPage(html, p.id), url };
      ok++;
      if (r.status !== 'unknown') known++;
    } catch (e) {
      log(`  ! ${p.name}: ${e.message}`);
      await sleep(cfg.requestDelayMs);
      return;
    }

    const prev = state.products[p.id]?.status;
    state.products[p.id] = {
      name: p.name,
      price: p.price,
      url: r.url,
      status: r.status === 'unknown' ? prev || 'unknown' : r.status,
      cta: r.cta,
      checkedAt: new Date().toISOString(),
    };
    results.push({ ...p, ...r, prev });
    log(`  ${r.status === 'available' ? '✔' : r.status === 'unknown' ? '?' : '✘'} ${p.name} ${p.price} -> ${r.status}${r.cta ? ` (${r.cta.split(':').slice(0, 2).join(':')})` : ''}`);

    if (notify && r.status === 'available' && prev !== 'available') {
      await safePush({
        title: 'PS5 beschikbaar!',
        message: `${p.name}${p.price ? ` – ${p.price}` : ''}\nNu bestellen voor het weer weg is.`,
        priority: 5,
        tags: ['video_game', 'rotating_light'],
        click: r.url,
      });
    }
    heartbeat();
    await sleep(cfg.requestDelayMs); // pauze per worker
  };

  // Werk de lijst af met N workers tegelijk (JS is single-threaded, dus de state is veilig)
  const worker = async () => {
    for (let p; (p = queue.shift()); ) await checkOne(p);
  };
  await Promise.all(Array.from({ length: Math.min(cfg.concurrency, queue.length) }, worker));

  // Gezondheidscontrole: niets bruikbaars gelezen = waarschijnlijk geblokkeerd of pagina gewijzigd
  const healthy = products.length > 0 && known > 0;
  if (notify) {
    if (healthy) {
      if (state.failAlerted) {
        await safePush({ title: 'PS5-monitor werkt weer', message: 'De controles verlopen weer normaal.', priority: 3, tags: ['white_check_mark'] });
      }
      state.failStreak = 0;
      state.failAlerted = false;
    } else {
      state.failStreak = (state.failStreak || 0) + 1;
      if (state.failStreak >= cfg.failAlertAfter && !state.failAlerted) {
        state.failAlerted = true;
        await safePush({
          title: 'PS5-monitor heeft een probleem',
          message: `${state.failStreak} controles na elkaar zonder bruikbaar resultaat. Mogelijk is de site aangepast of word ik geblokkeerd. Bekijk de logs van container ps5voorraad.`,
          priority: 4,
          tags: ['warning'],
        });
      }
    }
  }
  return { results, ok, known, total: products.length };
}

// ---------- main ----------
async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--test')) {
    const sent = await push({ title: 'PS5-monitor test', message: 'Push-notificaties werken.', priority: 4, tags: ['white_check_mark'], click: cfg.shopUrl });
    log(sent ? 'Testnotificatie verstuurd.' : 'Niet verstuurd (NTFY_TOPIC ontbreekt).');
    return;
  }

  if (args.includes('--once')) {
    const state = { products: {}, failStreak: 0 };
    const r = await checkAll(state, { notify: false });
    const avail = r.results.filter((x) => x.status === 'available').length;
    log(`Klaar: ${r.total} producten, ${avail} beschikbaar, ${r.total - r.known} onbekend.`);
    return;
  }

  log(`Start. ${cfg.intervalSec === 0 ? 'Doorlopend controleren' : `Pauze ${cfg.intervalSec}s tussen rondes`}, ntfy: ${cfg.ntfyTopic ? `${cfg.ntfyServer}/<topic>` : 'NIET INGESTELD'}`);
  if (!cfg.ntfyTopic) log('WAARSCHUWING: NTFY_TOPIC is leeg; er worden geen pushberichten gestuurd.');

  const state = loadState();
  let first = true;
  let stopping = false;
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stopping = true; log(`${sig} ontvangen, stoppen.`); saveState(state); process.exit(0); });

  while (!stopping) {
    log('Controle gestart');
    let roundOk = false;
    try {
      const r = await checkAll(state, { notify: true });
      roundOk = r.known > 0;
      if (first) {
        const avail = r.results.filter((x) => x.status === 'available').length;
        await safePush({
          title: 'PS5-monitor gestart',
          message: `${r.total} producten in de gaten, ${avail} nu beschikbaar. ${cfg.intervalSec === 0 ? 'Ik controleer doorlopend.' : `Controle om de ${Math.round(cfg.intervalSec / 60)} min.`}`,
          priority: 4,
          tags: ['eyes'],
        });
        first = false;
      }
    } catch (e) {
      log('Controle mislukt:', e.message);
      state.failStreak = (state.failStreak || 0) + 1;
      if (state.failStreak >= cfg.failAlertAfter && !state.failAlerted) {
        state.failAlerted = true;
        await safePush({ title: 'PS5-monitor heeft een probleem', message: e.message, priority: 4, tags: ['warning'] });
      }
    }
    saveState(state);
    heartbeat();
    const jitter = 1 + (Math.random() - 0.5) * 0.2; // ±10%
    let pauseSec = Math.max(cfg.minGapSec, cfg.intervalSec * jitter);
    if (!roundOk) pauseSec = Math.max(pauseSec, cfg.errorBackoffSec);
    await sleep(pauseSec * 1000);
  }
}

module.exports = { parseListing, parseProductPage };

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
