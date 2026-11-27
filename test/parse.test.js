'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseListing, parseProductPage } = require('../src/index.js');

// Mini-versies van de echte (JS-string-geëscapete) pagina-data
const q = (s) => s.replace(/"/g, '\\"');

test('parseListing leest id, naam en prijs', () => {
  const html = q('"products":[{"__typename":"Product","id":"PSD001-A","name":"PlayStation 5 Pro Console\t","price":{"basePrice":"€899,99"}},{"__typename":"Product","id":"PSD001-B","name":"PS5 Slim","price":{"basePrice":"€549,99"}}]');
  const r = parseListing(html);
  assert.deepStrictEqual(r.map((p) => p.id), ['PSD001-A', 'PSD001-B']);
  assert.strictEqual(r[0].name, 'PlayStation 5 Pro Console');
  assert.strictEqual(r[0].price, '€899,99');
});

test('parseListing gooit bij onbekende structuur', () => {
  assert.throws(() => parseListing('<html></html>'));
});

test('UNAVAILABLE cta = unavailable', () => {
  const html = q('"Product:PSD001-A":{"id":"PSD001-A","__typename":"Product","activeCtaId":"UNAVAILABLE:OPEN_ERROR_DIALOG:PSD001-A-SKU"}');
  assert.strictEqual(parseProductPage(html, 'PSD001-A').status, 'unavailable');
});

test('andere cta = available', () => {
  const html = q('"Product:PSD001-A":{"id":"PSD001-A","__typename":"Product","activeCtaId":"ADD_TO_CART:PSD001-A-SKU"}');
  assert.strictEqual(parseProductPage(html, 'PSD001-A').status, 'available');
});

test('fallback op CTA-tekst', () => {
  const html = '<span data-qa="mfeCtaMain#offer0#finalPrice" class="x">Niet beschikbaar voor aankoop</span>';
  assert.strictEqual(parseProductPage(html, 'PSD001-A').status, 'unavailable');
});

test('niets herkend = unknown', () => {
  assert.strictEqual(parseProductPage('<html></html>', 'PSD001-A').status, 'unknown');
});

test('eerste record zonder cta, tweede met cta', () => {
  const html = q('"Product:PSD001-A":{"id":"PSD001-A","__typename":"Product","name":"x"} ... "Product:PSD001-A":{"id":"PSD001-A","__typename":"Product","activeCtaId":"ADD_TO_CART:SKU"}');
  const r = parseProductPage(html, 'PSD001-A');
  assert.strictEqual(r.status, 'available');
  assert.strictEqual(r.cta, 'ADD_TO_CART:SKU');
});
