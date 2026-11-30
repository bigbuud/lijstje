# Lijstje

Een simpele app om wenslijstjes en kado-ideetjes te delen met huisgenoten, familie en collega's.

- Iedereen heeft een eigen lijstje en kan dat zelf aanpassen.
- Je ziet de lijstjes van anderen, maar je kan ze niet wijzigen.
- Inloggen gaat met een **persoonlijke link** (geen wachtwoord).
- De beheerder voegt gebruikers toe en maakt groepen (familie, gezin, collega's, …).
- Mensen zien elkaars lijstje als ze samen in minstens één groep zitten. De beheerder ziet iedereen.
- Plak je een link bij een idee, dan haalt de server de afbeelding van die pagina op en toont die als kleine thumbnail (lukt niet bij elke webshop; sommige sites blokkeren dit).
- Geen limiet op het aantal gebruikers. Installeerbaar als app op je telefoon (PWA).

Techniek: Node.js 22 zonder externe dependencies, SQLite (`node:sqlite`), één container.

## Installeren op de Synology

1. Zet deze map in een GitHub-repo (`bigbuud/lijstje`). De GitHub Action bouwt bij elke push naar `main`
   het image `ghcr.io/bigbuud/lijstje:latest` (amd64 + arm64).
   Controleer na de eerste build dat het package op `ghcr.io` zichtbaar is voor je NAS (public, of log in met een token).
2. Maak op de NAS de map `/volume1/docker/lijstje/data` aan.
3. Maak een stack (Dockhand/Portainer) met `docker-compose.yml`. Pas indien nodig poort (`8090`),
   `user` (PUID:PGID) en `ADMIN_NAME` aan.
4. Start de stack en bekijk de logs: bij de eerste start staat daar de **persoonlijke link van de beheerder**.
   Die staat ook in `/volume1/docker/lijstje/data/admin-link.txt`.
   Ben je de link kwijt, dan geeft dit hem opnieuw:

   ```
   docker exec lijstje node server.js --admin-link
   ```

   Staat `BASE_URL` niet ingesteld, vervang dan `<nas-ip>:3000` door het adres waarop je de app echt opent.

Lokaal bouwen zonder GitHub Actions kan ook: zet `build: .` in plaats van `image:` in de compose-file.

## Gebruik

1. Open je beheerderslink → je bent ingelogd (de browser onthoudt dit 5 jaar).
2. **Beheer → Gebruikers**: voeg iemand toe, kopieer de persoonlijke link en stuur die door.
3. **Beheer → Groepen**: maak een groep en vink de leden aan.
4. Iedereen opent z'n eigen link, vult **Mijn lijstje** in en bekijkt de lijstjes van anderen onder **Anderen**.
5. Link kwijt of in verkeerde handen? **Beheer → gebruiker → Nieuwe link**; de oude link werkt dan niet meer.

## Veiligheid

- Een persoonlijke link is het enige wat nodig is om in te loggen: behandel hem als een wachtwoord.
- Zet de app bij voorkeur achter HTTPS (Tailscale Serve of Nginx Proxy Manager). Over gewone http binnen het thuisnetwerk werkt alles,
  maar het "kopieer"-knopje valt dan terug op selecteren en kopiëren.
- Links worden in de database leesbaar bewaard, zodat de beheerder ze opnieuw kan tonen.

## Thumbnails bij links

Bij een link haalt de server automatisch een afbeelding op en bewaart die in `data/thumbs`. Dat gaat in twee stappen:

1. **Direct:** de pagina wordt zelf opgehaald (als Chrome, en bij een weigering als de preview-crawler van Facebook/Twitter).
   De afbeelding komt uit `og:image`, `twitter:image`, de JSON-LD-productgegevens of `itemprop="image"`.
2. **Terugval:** lukt dat niet (bot-bescherming, pagina's die met JavaScript worden opgebouwd), dan vraagt de server
   [Microlink](https://microlink.io) om de pagina met een echte browser te openen en de afbeelding terug te geven.
   De gratis versie heeft een dagelijkse limiet; dat volstaat, want de terugval wordt alleen gebruikt als stap 1 mislukt.

Wil je niet dat links naar een externe dienst gaan, zet dan `THUMB_FALLBACK=off`. Interne adressen worden nooit opgehaald of doorgestuurd.
In de logs staat per link of het gelukt is: `docker logs lijstje | grep thumbnail`.

## Back-up

Alles zit in `/volume1/docker/lijstje/data` (`lijstje.db`, plus `-wal`/`-shm` bestanden). Stop de container en kopieer de map,
of neem hem op in je Hyper Backup-taak.

## Lokaal draaien

```
node server.js            # poort 3000, data in ./data
ADMIN_NAME=Roel PORT=8090 DATA_DIR=/tmp/lijstje node server.js
```
