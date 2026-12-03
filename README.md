# ps5voorraad

Controleert doorlopend (met 3 parallelle workers duurt een ronde ±30 seconden) of een PS5-console op PlayStation Direct (nl-be) weer **beschikbaar voor aankoop** is
en stuurt dan een push-melding naar je Android-gsm via [ntfy](https://ntfy.sh).

## Hoe het werkt
1. Haalt de productlijst op uit <https://www.playstation.com/nl-be/consoles/ps5/shop-all/> (eerste 20 van 28 producten).
2. Opent per product de productpagina en leest `activeCtaId` uit de server-side data.
   `UNAVAILABLE:…` = "Niet beschikbaar voor aankoop". Alles anders = beschikbaar -> push.
   (Het schema.org-veld `availability` op die pagina staat altijd op `InStock` en wordt dus bewust niet gebruikt.)
3. Pusht alleen bij een **overgang** naar beschikbaar, dus geen spam. Bij start krijg je één bevestiging.
4. Krijgt de monitor 6 controles na elkaar niets bruikbaars terug (site aangepast / geblokkeerd), dan krijg je een waarschuwing.

## Push instellen (Android)
1. Installeer de **ntfy**-app (Play Store of F-Droid).
2. Kies een lang, willekeurig topic, bv. `ps5-` + 20 random tekens. Wie het topic kent kan meelezen, behandel het als een wachtwoord.
3. Abonneer in de app op dat topic. Zet voor het topic de prioriteit "Max/Urgent" op *Niet storen negeren* als je 's nachts ook gewekt wilt worden.
4. Test: `NTFY_TOPIC=<jouw-topic> node src/index.js --test`

## Jenkins
1. Credential aanmaken: type **Secret text**, id `ntfy-topic`, waarde = je topic. (`git` credential bestaat al.)
2. Pipeline-job op deze repo, `Jenkinsfile` in de root. De pipeline doet: checkout -> `docker compose build` -> `docker compose up -d` -> logs tonen.
3. De Jenkins-agent heeft Docker + Docker Compose v2 nodig.

## Configuratie (omgevingsvariabelen, zie docker-compose.yml)
| Variabele | Standaard | Uitleg |
|---|---|---|
| `NTFY_TOPIC` | – | **Verplicht** voor push |
| `NTFY_SERVER` | `https://ntfy.sh` | Eigen ntfy-server mogelijk |
| `NTFY_TOKEN` | – | Bearer token bij beveiligde server |
| `CHECK_INTERVAL_SECONDS` | `0` | Pauze tussen rondes. `0` = doorlopend (nieuwe ronde meteen na de vorige, min. 10 s; na een mislukte ronde 60 s). Zet bv. `300` voor om de 5 min |
| `CONCURRENCY` | `3` | Aantal productpagina's tegelijk (max. 10). Meer = sneller, maar grotere kans dat PlayStation je tijdelijk afremt (HTTP 503) |
| `REQUEST_DELAY_MS` | `1500` | Pauze per worker tussen twee requests |
| `WATCH_INCLUDE` / `WATCH_EXCLUDE` | – | Regex op productnaam, bv. `WATCH_EXCLUDE=refurbished` of `WATCH_INCLUDE=Pro` |
| `EXTRA_PRODUCT_IDS` | – | Komma-gescheiden product-id's (zie hieronder) |

### De 8 producten achter "Meer weergeven"
De lijstpagina bevat enkel de eerste 20 van 28 producten, de rest laadt de site via een interne API die ik bewust niet gebruik.
Wil je een product uit die 8 volgen: neem het id uit de link `…/api/pdp-redirect/?locale=nl-be&id=<ID>` van het kaartje en zet het in `EXTRA_PRODUCT_IDS`.

## Lokaal draaien
```
node src/index.js --once   # één controle, toont status, stuurt niets
node src/index.js --test   # testpush
npm test                   # parser-tests
docker compose up -d --build
```
