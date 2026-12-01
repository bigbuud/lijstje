'use strict';
// Lijstje — wenslijstjes voor huisgenoten. Geen externe dependencies (Node 22+, node:sqlite).
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN_NAME = (process.env.ADMIN_NAME || 'Admin').trim() || 'Admin';
const BASE_URL = (process.env.BASE_URL || '').replace(/\/+$/, '');
const PUBLIC_DIR = path.join(__dirname, 'public');
const COOKIE = 'lijstje';

// ---------- Grappige persoonlijke links ----------
// Link = twee bijvoeglijke naamwoorden + dier + werkwoord + ding + getal, bv.
//   /u/sluwe-dansende-pinguin-bakt-pannenkoeken-4821
// Alles wordt willekeurig gekozen met crypto.randomInt (geen zelfbedachte zinnen: die zijn te raden).
// Elke lijst telt precies 64 woorden: 6 bits per woord. Samen met het getal is dat ±43 bits;
// de rem op foute pogingen (zie login) maakt raden in de praktijk onmogelijk.
const WORDS = {
  adj: ['stoute', 'sluwe', 'dolle', 'gekke', 'slimme', 'zwevende', 'dansende', 'paarse', 'roze', 'gele', 'groene', 'blauwe',
    'rode', 'oranje', 'gestreepte', 'gevlekte', 'harige', 'kale', 'dikke', 'dunne', 'kleine', 'grote', 'snelle', 'trage',
    'luie', 'vrolijke', 'boze', 'blije', 'slaperige', 'hongerige', 'dorstige', 'bange', 'dappere', 'trotse', 'mopperige',
    'grappige', 'rare', 'vliegende', 'rennende', 'zingende', 'lachende', 'springende', 'snurkende', 'zwemmende',
    'fluisterende', 'glimmende', 'magische', 'geheime', 'stiekeme', 'verdwaalde', 'vergeetachtige', 'ijskoude',
    'gloeiende', 'flauwe', 'bijdehante', 'eigenwijze', 'koppige', 'vriendelijke', 'sportieve', 'muzikale', 'kriebelige',
    'sprankelende', 'bonte', 'gezellige'],
  animal: ['pinguin', 'eend', 'kat', 'koe', 'giraf', 'olifant', 'kikker', 'schildpad', 'haan', 'kip', 'geit', 'ezel', 'hond',
    'muis', 'rat', 'mol', 'egel', 'vos', 'wolf', 'beer', 'panda', 'koala', 'kangoeroe', 'zebra', 'leeuw', 'tijger', 'aap',
    'gorilla', 'papegaai', 'uil', 'valk', 'mus', 'meeuw', 'pelikaan', 'flamingo', 'zwaan', 'gans', 'kalkoen', 'struisvogel',
    'slak', 'kever', 'mier', 'bij', 'wesp', 'vlieg', 'mug', 'spin', 'krab', 'kreeft', 'inktvis', 'octopus', 'walvis',
    'dolfijn', 'zeehond', 'walrus', 'haai', 'kameel', 'lama', 'hamster', 'cavia', 'fret', 'kameleon', 'slang', 'pad'],
  verb: ['eet', 'bakt', 'bouwt', 'verzamelt', 'wast', 'poetst', 'verkoopt', 'zoekt', 'vindt', 'verstopt', 'schildert',
    'tekent', 'koopt', 'bestelt', 'deelt', 'repareert', 'sorteert', 'telt', 'tilt', 'draagt', 'gooit', 'vangt', 'rolt',
    'stapelt', 'schudt', 'kookt', 'snijdt', 'schilt', 'plukt', 'plant', 'zaait', 'oogst', 'pakt', 'wikkelt', 'verpakt',
    'strijkt', 'vouwt', 'knipt', 'plakt', 'kleurt', 'bewaakt', 'bewondert', 'aait', 'knuffelt', 'verwarmt', 'frituurt',
    'brouwt', 'roert', 'proeft', 'serveert', 'stuurt', 'wiegt', 'meet', 'jaagt op', 'ruilt', 'versiert', 'poseert met',
    'danst met', 'zingt voor', 'zwaait naar', 'fluistert tegen', 'wacht op', 'droomt van', 'lacht om'],
  thing: ['pannenkoeken', 'wafels', 'frieten', 'pizzas', 'spaghetti', 'kaas', 'chocola', 'appeltaarten', 'worstenbroodjes',
    'croissants', 'pindakaas', 'ijsjes', 'snoepjes', 'sokken', 'laarzen', 'hoeden', 'pyjamas', 'regenjassen', 'fietsen',
    'ballonnen', 'pannen', 'kussens', 'bouwblokken', 'knikkers', 'puzzels', 'boeken', 'kaarsjes', 'cadeautjes', 'strikken',
    'linten', 'kerstballen', 'sneeuwballen', 'paaseieren', 'pompoenen', 'tulpen', 'taartjes', 'koekjes', 'bonbons',
    'marshmallows', 'spruitjes', 'worteltjes', 'bananen', 'citroenen', 'meloenen', 'aardbeien', 'frambozen', 'kersen',
    'druiven', 'tomaten', 'aardappelen', 'uien', 'komkommers', 'stropdassen', 'zonnebrillen', 'pantoffels', 'knuffels',
    'trompetten', 'tamboerijnen', 'bellen', 'wekkers', 'klokken', 'lampen', 'emmers', 'bezems'],
};
const NUMBER_RANGE = [1000, 10000]; // vier cijfers

function phraseBits() {
  const a = WORDS.adj.length;
  return Math.log2(a * (a - 1) * WORDS.animal.length * WORDS.verb.length * WORDS.thing.length * (NUMBER_RANGE[1] - NUMBER_RANGE[0]));
}

if (process.argv.includes('--phrase-info')) {
  const sizes = Object.entries(WORDS).map(([k, v]) => `${k}=${v.length}`).join(' ');
  const dupes = Object.entries(WORDS).filter(([, v]) => new Set(v).size !== v.length).map(([k]) => k);
  console.log(`${sizes} bits=${phraseBits().toFixed(1)} dubbel=${dupes.join(',') || 'geen'}`);
  process.exit(0);
}

const pick = (list) => list[crypto.randomInt(list.length)];
function newPhrase() {
  const a1 = pick(WORDS.adj);
  let a2;
  do { a2 = pick(WORDS.adj); } while (a2 === a1);
  const words = [a1, a2, pick(WORDS.animal), pick(WORDS.verb), pick(WORDS.thing), crypto.randomInt(NUMBER_RANGE[0], NUMBER_RANGE[1])];
  return words.join('-').replace(/ /g, '-');
}

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'lijstje.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
  );
  CREATE TABLE IF NOT EXISTS group_members (
    group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    price TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_items_user ON items(user_id);
`);
// Migratie: thumbnails bij links (oudere databases hebben deze kolommen nog niet)
{
  const cols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (!cols.includes('image')) db.exec("ALTER TABLE items ADD COLUMN image TEXT NOT NULL DEFAULT ''");
  if (!cols.includes('thumb_tried')) db.exec('ALTER TABLE items ADD COLUMN thumb_tried INTEGER NOT NULL DEFAULT 0');
  // Meerdere links per item: `url` blijft de eerste link (en bron van de thumbnail), `links` bevat de extra links als JSON-lijst
  if (!cols.includes('links')) db.exec("ALTER TABLE items ADD COLUMN links TEXT NOT NULL DEFAULT '[]'");
}
const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
fs.mkdirSync(THUMB_DIR, { recursive: true });

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const newToken = () => crypto.randomBytes(18).toString('base64url');
// Gewone gebruikers krijgen een grappige zin-link; beheerders houden een lange willekeurige link (meer rechten = sterker).
function newLoginToken(isAdmin) {
  if (isAdmin) return newToken();
  for (let i = 0; i < 20; i++) {
    const t = newPhrase();
    if (!db.prepare('SELECT 1 FROM users WHERE token = ?').get(t)) return t;
  }
  return newToken();
}
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const linkPath = (token) => `/u/${token}`;
const fullLink = (token) => `${BASE_URL || `http://<nas-ip>:${PORT}`}${linkPath(token)}`;

// ---------- Eerste start: admin aanmaken ----------
function firstAdmin() {
  return db.prepare('SELECT id, name, token FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1').get();
}
function bootstrapAdmin() {
  const created = db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
  if (created) db.prepare('INSERT INTO users (name, token, is_admin) VALUES (?, ?, 1)').run(ADMIN_NAME, newToken());
  // Bij elke start: link van de beheerder tonen in de log en in admin-link.txt
  const admin = firstAdmin();
  if (!admin) return;
  const line = fullLink(admin.token);
  try { fs.writeFileSync(path.join(DATA_DIR, 'admin-link.txt'), line + '\n', { mode: 0o600 }); } catch {}
  console.log(`\n[lijstje] ${created ? 'Admin aangemaakt' : 'Beheerder'}: ${admin.name}\n[lijstje] Persoonlijke link: ${line}\n`);
}
bootstrapAdmin();

if (process.argv.includes('--admin-link')) {
  const a = firstAdmin();
  console.log(a ? fullLink(a.token) : 'Geen admin gevonden');
  process.exit(0);
}

// ---------- Helpers ----------
function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && body !== null && !Buffer.isBuffer(body);
  const payload = isObj ? JSON.stringify(body) : body;
  res.writeHead(status, {
    'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(payload);
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function getUser(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token || token.length > 100) return null;
  return db.prepare('SELECT id, name, is_admin FROM users WHERE token = ?').get(token) || null;
}

function isSecure(req) {
  return req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted;
}

function readJson(req, limit = 100 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Te groot')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'Ongeldige JSON')); }
    });
    req.on('error', reject);
  });
}

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

function canView(viewer, targetId) {
  if (viewer.id === targetId || viewer.is_admin) return true;
  return !!db.prepare(`
    SELECT 1 FROM group_members a JOIN group_members b ON a.group_id = b.group_id
    WHERE a.user_id = ? AND b.user_id = ? LIMIT 1`).get(viewer.id, targetId);
}

// ---------- Thumbnails bij links ----------
// De server haalt de afbeelding (og:image) van de pagina op en bewaart die lokaal in DATA_DIR/thumbs,
// want de CSP staat geen externe afbeeldingen toe. Alleen publieke adressen op poort 80/443 (SSRF-bescherming).
const THUMB_NAME = /^[a-f0-9]{24}\.(?:jpg|png|webp|gif)$/;
const THUMB_MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19));
  }
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  if (v.startsWith('::ffff:')) { const rest = v.slice(7); return net.isIPv4(rest) ? isPrivateIp(rest) : true; }
  return /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
}

// DNS-lookup die privé-adressen weigert (ook bij redirects en DNS-rebinding)
function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return cb(err);
    const list = Array.isArray(address) ? address.map((a) => a.address) : [address];
    if (list.some(isPrivateIp)) return cb(new Error('Privé-adres geweigerd'));
    cb(null, address, family);
  });
}

// Sommige winkels weigeren onbekende programma's (403). Dan proberen we de volgende identiteit,
// zoals de preview-crawlers van sociale media die winkels doorgaans wél toelaten.
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'Twitterbot/1.0',
];
const RETRY_STATUS = [401, 403, 406, 429, 503];
// Terugval voor sites die servers blokkeren: een preview-dienst met een echte browser (standaard aan,
// zet LINK_PREVIEW_FALLBACK=off om dit uit te schakelen; dan gaan er geen links naar een externe dienst).
const isOff = (v) => String(v || '').trim().toLowerCase() === 'off';
const PREVIEW_FALLBACK = !(isOff(process.env.LINK_PREVIEW_FALLBACK) || isOff(process.env.THUMB_FALLBACK));
const PREVIEW_API = process.env.LINK_PREVIEW_API || process.env.THUMB_API_URL || 'https://api.microlink.io/';

// Haalt een URL op met limieten: deadline, maximaal aantal bytes, max. 4 redirects.
function fetchLimited(startUrl, { maxBytes, deadline, accept, truncate = false, userAgent = USER_AGENTS[0], referer }) {
  return new Promise((resolve, reject) => {
    let current, hops = 0, settled = false;
    const timer = setTimeout(() => fail(new Error('timeout')), Math.max(1, deadline - Date.now()));
    function fail(e) { if (settled) return; settled = true; clearTimeout(timer); current?.destroy(); reject(e); }
    function ok(v) { if (settled) return; settled = true; clearTimeout(timer); resolve(v); }
    function go(urlStr) {
      let u;
      try { u = new URL(urlStr); } catch { return fail(new Error('ongeldige url')); }
      const host = u.hostname.replace(/^\[|\]$/g, '');
      if (!/^https?:$/.test(u.protocol) || (u.port && u.port !== '80' && u.port !== '443')) return fail(new Error('url niet toegestaan'));
      if (net.isIP(host) && isPrivateIp(host)) return fail(new Error('privé-adres'));
      const lib = u.protocol === 'https:' ? https : http;
      current = lib.request(u, {
        method: 'GET', lookup: safeLookup,
        headers: {
          'User-Agent': userAgent,
          ...(referer ? { Referer: referer } : {}),
          'Accept': 'text/html,application/xhtml+xml,image/jpeg,image/png,image/webp,image/gif;q=0.9,*/*;q=0.5',
          'Accept-Language': 'nl,en;q=0.8',
          'Accept-Encoding': 'identity',
        },
      }, (res) => {
        const status = res.statusCode;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (++hops > 4) return fail(new Error('te veel redirects'));
          try { return go(new URL(res.headers.location, u).href); } catch { return fail(new Error('ongeldige redirect')); }
        }
        if (status !== 200) { res.resume(); return fail(Object.assign(new Error(`status ${status}`), { status })); }
        const type = (res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (accept && !accept(type)) { res.resume(); return fail(new Error('type niet toegestaan')); }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            if (!truncate) return fail(new Error('te groot'));
            chunks.push(c.subarray(0, c.length - (size - maxBytes)));
            ok({ url: u.href, type, body: Buffer.concat(chunks), truncated: true });
            return res.destroy();
          }
          chunks.push(c);
        });
        res.on('end', () => ok({ url: u.href, type, body: Buffer.concat(chunks), truncated: false }));
        res.on('error', fail);
      });
      current.on('error', fail);
      current.end();
    }
    go(startUrl);
  });
}

const decodeEntities = (v) => v.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function absUrl(v, base) {
  try {
    const u = new URL(v, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch { return ''; }
}

// JSON-LD (schema.org): veel winkels zetten hun productfoto hier, ook zonder og:image
function ldImages(html, base) {
  const product = [], other = [];
  const visit = (node, depth = 0) => {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, depth + 1));
    if (typeof node !== 'object') return;
    const isProduct = [].concat(node['@type'] || []).includes('Product');
    for (const i of [].concat(node.image ?? [])) {
      const v = typeof i === 'string' ? i : i && (i.url || i.contentUrl);
      const a = typeof v === 'string' ? absUrl(v, base) : '';
      if (a) (isProduct ? product : other).push(a);
    }
    for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) visit(node[k], depth + 1);
  };
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) { try { visit(JSON.parse(m[1].trim())); } catch {} }
  return [...product, ...other];
}

// Alle afbeeldingen die de pagina zelf aanwijst, op volgorde van betrouwbaarheid
function imageCandidates(html, base) {
  const out = [];
  const add = (v) => { const a = v ? absUrl(v, base) : ''; if (a && !out.includes(a)) out.push(a); };
  const attr = (tag, name) => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
    return m ? decodeEntities((m[1] ?? m[2]).trim()) : '';
  };
  const wanted = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'];
  const found = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const k = (attr(tag, 'property') || attr(tag, 'name')).toLowerCase();
    if (wanted.includes(k) && !found[k]) found[k] = attr(tag, 'content');
  }
  for (const k of wanted) add(found[k]);
  ldImages(html, base).forEach(add);
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) if (/image_src/i.test(attr(tag, 'rel'))) add(attr(tag, 'href'));
  for (const tag of html.match(/<(?:meta|img)\b[^>]*>/gi) || []) {
    if (attr(tag, 'itemprop').toLowerCase() === 'image') add(attr(tag, 'content') || attr(tag, 'src'));
  }
  return out.slice(0, 4);
}

function sniffImage(b) {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b.toString('latin1', 0, 3) === 'GIF') return 'gif';
  return null;
}

// Vraagt een preview-dienst (met echte browser) om de afbeelding van een pagina. Geeft de afbeeldings-URL of ''.
async function previewServiceImage(pageUrl, deadline) {
  const res = await fetchLimited(`${PREVIEW_API}?url=${encodeURIComponent(pageUrl)}`, {
    maxBytes: 200 * 1024, deadline, accept: (t) => t.includes('json'),
  });
  const json = JSON.parse(res.body.toString('utf8'));
  const src = json?.status === 'success' ? json.data?.image?.url : '';
  return typeof src === 'string' ? src : '';
}

// Geeft de bestandsnaam van de opgeslagen thumbnail, of '' als er geen is gevonden.
async function fetchThumbnail(pageUrl) {
  let ua = USER_AGENTS[0];
  const why = [];
  // Elke stap krijgt een eigen tijdsbudget: een trage of blokkerende site mag de terugval niet uithongeren
  const grab = async (list, referer, ms = 6000) => {
    const deadline = Date.now() + ms;
    let last = new Error('geen afbeelding');
    for (const src of list) {
      try {
        const r = await fetchLimited(src, { maxBytes: 3 * 1024 * 1024, deadline, userAgent: ua, referer, accept: (t) => t.startsWith('image/') });
        if (sniffImage(r.body) && r.body.length >= 1500) return r;
        last = new Error('afbeelding te klein of onbekend formaat');
      } catch (e) { last = e; }
    }
    throw last;
  };

  // 1. De pagina zelf ophalen (bij een 403 met andere identiteiten)
  let page = null, pageError = null;
  for (const candidate of USER_AGENTS) {
    try {
      page = await fetchLimited(pageUrl, {
        maxBytes: 600 * 1024, truncate: true, deadline: Date.now() + 5000, userAgent: candidate,
        accept: (t) => t.startsWith('text/html') || t === 'application/xhtml+xml' || t.startsWith('image/'),
      });
      ua = candidate;
      pageError = null;
      break;
    } catch (e) {
      pageError = e;
      if (!RETRY_STATUS.includes(e.status)) break;
    }
  }
  if (pageError) {
    why.push(`pagina: ${pageError.message}`);
    // Interne of ongeldige adressen sturen we nooit door naar een externe dienst
    if (/priv|toegestaan|ongeldige/i.test(pageError.message) || pageError.code === 'ENOTFOUND') {
      console.log(`[lijstje] geen thumbnail voor ${pageUrl} - ${why.join('; ')}`);
      return '';
    }
  } else {
    try {
      let img;
      if (page.type.startsWith('image/')) img = page.truncated ? await grab([page.url], page.url) : page;
      else {
        const candidates = imageCandidates(page.body.toString('utf8'), page.url);
        if (!candidates.length) throw new Error('geen afbeelding in de pagina (bot-bescherming of JavaScript-pagina)');
        img = await grab(candidates, page.url);
      }
      const name = saveThumb(img.body);
      if (name) { console.log(`[lijstje] thumbnail ok (direct): ${pageUrl}`); return name; }
      why.push('afbeelding: onbekend formaat');
    } catch (e) { why.push(`afbeelding: ${e.message}`); }
  }

  // 2. Terugval: preview-dienst met een echte browser
  if (PREVIEW_FALLBACK) {
    try {
      const src = await previewServiceImage(pageUrl, Date.now() + 15000);
      if (!src) why.push('preview-dienst: geen afbeelding gevonden');
      else {
        const name = saveThumb((await grab([src], pageUrl, 8000)).body);
        if (name) { console.log(`[lijstje] thumbnail ok (preview-dienst): ${pageUrl}`); return name; }
      }
    } catch (e) { why.push(`preview-dienst: ${e.message}`); }
  }
  console.log(`[lijstje] geen thumbnail voor ${pageUrl} - ${why.join('; ')}`);
  return '';
}

// Haalt de thumbnail op de achtergrond op, zodat opslaan niet blijft hangen.
function fetchThumbInBackground(id, url) {
  fetchThumbnail(url).then((image) => {
    const r = db.prepare("UPDATE items SET image = ?, thumb_tried = 1 WHERE id = ? AND url = ? AND image = ''").run(image, id, url);
    if (!r.changes) removeThumb(image);
  }).catch((e) => console.error(e));
}

// Slaat afbeeldingsdata op in DATA_DIR/thumbs en geeft de bestandsnaam terug.
function saveThumb(buf) {
  const ext = sniffImage(buf);
  if (!ext) return '';
  const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(THUMB_DIR, name), buf);
  return name;
}

// Zelf gekozen afbeelding (data-URL uit de browser, daar al verkleind). null = niets meegestuurd.
function parseUpload(v) {
  if (typeof v !== 'string' || !v) return null;
  const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  const buf = m && Buffer.from(m[1], 'base64');
  if (!buf || buf.length > 500 * 1024 || !sniffImage(buf)) throw new HttpError(400, 'Ongeldige afbeelding');
  return buf;
}

function removeThumb(name) {
  if (name && THUMB_NAME.test(name)) fs.unlink(path.join(THUMB_DIR, name), () => {});
}

// Eenmalig: bestaande items met een link die nog nooit een thumbnail-poging kregen
async function backfillThumbs() {
  const rows = db.prepare("SELECT id, url FROM items WHERE url != '' AND thumb_tried = 0").all();
  for (const r of rows) {
    const image = await fetchThumbnail(r.url);
    const res = db.prepare('UPDATE items SET image = ?, thumb_tried = 1 WHERE id = ? AND url = ?').run(image, r.id, r.url);
    if (!res.changes) removeThumb(image);
  }
}

const MAX_LINKS = 10;

function cleanUrl(v) {
  let url = str(v, 500);
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw 0;
    return u.href;
  } catch { throw new HttpError(400, 'Ongeldige link'); }
}

function cleanItem(b) {
  const title = str(b.title, 200);
  if (!title) throw new HttpError(400, 'Titel is verplicht');
  // `urls` (lijst) heeft voorrang; `url` (één link) blijft werken voor oudere clients
  const urls = [];
  for (const v of Array.isArray(b.urls) ? b.urls : [b.url]) {
    const u = cleanUrl(v);
    if (u && !urls.includes(u)) urls.push(u);
  }
  if (urls.length > MAX_LINKS) throw new HttpError(400, `Maximaal ${MAX_LINKS} links per idee`);
  return { title, url: urls[0] || '', links: JSON.stringify(urls.slice(1)), note: str(b.note, 1000), price: str(b.price, 40) };
}

function cleanName(v) {
  const name = str(v, 60);
  if (!name) throw new HttpError(400, 'Naam is verplicht');
  return name;
}

function allUrls(r) {
  let extra = [];
  try { const v = JSON.parse(r.links || '[]'); if (Array.isArray(v)) extra = v.filter((x) => typeof x === 'string'); } catch {}
  return [r.url, ...extra].filter(Boolean);
}

const mapItem = (r) => ({
  id: r.id, title: r.title, url: r.url, urls: allUrls(r), note: r.note, price: r.price, created_at: r.created_at,
  image: r.image ? `/thumbs/${r.image}` : '',
  // true zolang de server nog bezig is met het ophalen van de thumbnail
  pending: !!r.url && !r.image && r.thumb_tried === 0,
});

// ---------- API ----------
async function api(req, res, p) {
  if (p === '/api/health') return send(res, 200, { ok: true });

  const user = getUser(req);
  if (!user) throw new HttpError(401, 'Niet ingelogd');

  const method = req.method;
  if (method !== 'GET' && req.headers['x-lijstje'] !== '1') throw new HttpError(403, 'Verboden');

  let m;

  if (method === 'GET' && p === '/api/me') {
    const groups = db.prepare(`SELECT g.name FROM groups g JOIN group_members gm ON gm.group_id = g.id
      WHERE gm.user_id = ? ORDER BY g.name COLLATE NOCASE`).all(user.id).map((r) => r.name);
    return send(res, 200, { id: user.id, name: user.name, is_admin: !!user.is_admin, groups });
  }

  if (method === 'POST' && p === '/api/logout') {
    return send(res, 200, { ok: true }, { 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax` });
  }

  if (method === 'GET' && p === '/api/people') {
    const rows = user.is_admin
      ? db.prepare(`SELECT u.id, u.name, g.name AS gname,
            (SELECT COUNT(*) FROM items i WHERE i.user_id = u.id) AS n
          FROM users u LEFT JOIN group_members gm ON gm.user_id = u.id LEFT JOIN groups g ON g.id = gm.group_id
          WHERE u.id != ? ORDER BY u.name COLLATE NOCASE, g.name COLLATE NOCASE`).all(user.id)
      : db.prepare(`SELECT u.id, u.name, g.name AS gname,
            (SELECT COUNT(*) FROM items i WHERE i.user_id = u.id) AS n
          FROM users u
          JOIN group_members gm ON gm.user_id = u.id
          JOIN group_members me ON me.group_id = gm.group_id AND me.user_id = ?
          JOIN groups g ON g.id = gm.group_id
          WHERE u.id != ? ORDER BY u.name COLLATE NOCASE, g.name COLLATE NOCASE`).all(user.id, user.id);
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.id)) map.set(r.id, { id: r.id, name: r.name, item_count: r.n, groups: [] });
      if (r.gname) map.get(r.id).groups.push(r.gname);
    }
    return send(res, 200, [...map.values()]);
  }

  if (method === 'GET' && (m = p.match(/^\/api\/lists\/(\d+)$/))) {
    const id = Number(m[1]);
    const owner = db.prepare('SELECT id, name FROM users WHERE id = ?').get(id);
    if (!owner || !canView(user, id)) throw new HttpError(404, 'Niet gevonden');
    const items = db.prepare('SELECT * FROM items WHERE user_id = ? ORDER BY id DESC').all(id).map(mapItem);
    return send(res, 200, { user: { id: owner.id, name: owner.name }, own: id === user.id, items });
  }

  if (method === 'POST' && p === '/api/items') {
    const b = await readJson(req, 700 * 1024);
    const it = cleanItem(b);
    const upload = parseUpload(b.image_data);
    const image = upload ? saveThumb(upload) : '';
    const fetchLater = !upload && !!it.url;
    const r = db.prepare('INSERT INTO items (user_id, title, url, links, note, price, image, thumb_tried) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(user.id, it.title, it.url, it.links, it.note, it.price, image, fetchLater ? 0 : 1);
    const id = Number(r.lastInsertRowid);
    if (fetchLater) fetchThumbInBackground(id, it.url);
    return send(res, 201, mapItem(db.prepare('SELECT * FROM items WHERE id = ?').get(id)));
  }

  if ((m = p.match(/^\/api\/items\/(\d+)$/))) {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM items WHERE id = ? AND user_id = ?').get(id, user.id);
    if (!row) throw new HttpError(404, 'Niet gevonden');
    if (method === 'PUT') {
      const b = await readJson(req, 700 * 1024);
      const it = cleanItem(b);
      const upload = parseUpload(b.image_data);
      let image = row.image;
      let fetchLater = false;
      if (upload) {
        removeThumb(row.image);
        image = saveThumb(upload);
      } else if (b.remove_image === true) {
        removeThumb(row.image);
        image = '';
      } else if (it.url !== row.url || (it.url && !row.image)) {
        removeThumb(row.image);
        image = '';
        fetchLater = !!it.url;
      }
      db.prepare('UPDATE items SET title = ?, url = ?, links = ?, note = ?, price = ?, image = ?, thumb_tried = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(it.title, it.url, it.links, it.note, it.price, image, fetchLater ? 0 : 1, id);
      if (fetchLater) fetchThumbInBackground(id, it.url);
      return send(res, 200, mapItem(db.prepare('SELECT * FROM items WHERE id = ?').get(id)));
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM items WHERE id = ?').run(id);
      removeThumb(row.image);
      return send(res, 200, { ok: true });
    }
  }

  // ----- Admin -----
  if (p.startsWith('/api/admin/')) {
    if (!user.is_admin) throw new HttpError(403, 'Alleen voor de beheerder');

    if (method === 'GET' && p === '/api/admin/users') {
      const users = db.prepare('SELECT id, name, token, is_admin FROM users ORDER BY name COLLATE NOCASE').all();
      return send(res, 200, users.map((u) => ({ id: u.id, name: u.name, is_admin: !!u.is_admin, path: linkPath(u.token) })));
    }

    if (method === 'POST' && p === '/api/admin/users') {
      const name = cleanName((await readJson(req)).name);
      const r = db.prepare('INSERT INTO users (name, token) VALUES (?, ?)').run(name, newLoginToken(false));
      const u = db.prepare('SELECT id, name, token, is_admin FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
      return send(res, 201, { id: u.id, name: u.name, is_admin: !!u.is_admin, path: linkPath(u.token) });
    }

    if ((m = p.match(/^\/api\/admin\/users\/(\d+)$/))) {
      const id = Number(m[1]);
      const u = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
      if (!u) throw new HttpError(404, 'Niet gevonden');
      if (method === 'PUT') {
        db.prepare('UPDATE users SET name = ? WHERE id = ?').run(cleanName((await readJson(req)).name), id);
        return send(res, 200, { ok: true });
      }
      if (method === 'DELETE') {
        if (id === user.id) throw new HttpError(400, 'Je kan jezelf niet verwijderen');
        const imgs = db.prepare("SELECT image FROM items WHERE user_id = ? AND image != ''").all(id);
        db.prepare('DELETE FROM users WHERE id = ?').run(id);
        for (const x of imgs) removeThumb(x.image);
        return send(res, 200, { ok: true });
      }
    }

    if (method === 'POST' && (m = p.match(/^\/api\/admin\/users\/(\d+)\/token$/))) {
      const id = Number(m[1]);
      const target = db.prepare('SELECT is_admin FROM users WHERE id = ?').get(id);
      if (!target) throw new HttpError(404, 'Niet gevonden');
      const token = newLoginToken(!!target.is_admin);
      db.prepare('UPDATE users SET token = ? WHERE id = ?').run(token, id);
      return send(res, 200, { path: linkPath(token) });
    }

    if (method === 'GET' && p === '/api/admin/groups') {
      const groups = db.prepare('SELECT id, name FROM groups ORDER BY name COLLATE NOCASE').all();
      const members = db.prepare('SELECT group_id, user_id FROM group_members').all();
      return send(res, 200, groups.map((g) => ({
        id: g.id, name: g.name,
        members: members.filter((x) => x.group_id === g.id).map((x) => x.user_id),
      })));
    }

    if (method === 'POST' && p === '/api/admin/groups') {
      const name = cleanName((await readJson(req)).name);
      try {
        const r = db.prepare('INSERT INTO groups (name) VALUES (?)').run(name);
        return send(res, 201, { id: Number(r.lastInsertRowid), name, members: [] });
      } catch { throw new HttpError(400, 'Die groep bestaat al'); }
    }

    if ((m = p.match(/^\/api\/admin\/groups\/(\d+)$/))) {
      const id = Number(m[1]);
      if (!db.prepare('SELECT id FROM groups WHERE id = ?').get(id)) throw new HttpError(404, 'Niet gevonden');
      if (method === 'PUT') {
        const b = await readJson(req);
        tx(() => {
          if (b.name !== undefined) {
            try { db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(cleanName(b.name), id); }
            catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Die groep bestaat al'); }
          }
          if (Array.isArray(b.members)) {
            db.prepare('DELETE FROM group_members WHERE group_id = ?').run(id);
            const ins = db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id) SELECT ?, id FROM users WHERE id = ?');
            for (const uid of b.members) if (Number.isInteger(uid)) ins.run(id, uid);
          }
        });
        return send(res, 200, { ok: true });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM groups WHERE id = ?').run(id);
        return send(res, 200, { ok: true });
      }
    }
  }

  throw new HttpError(404, 'Niet gevonden');
}

// ---------- Login via persoonlijke link ----------
// Rem op raden: te veel foute links in korte tijd (door iedereen samen) blokkeert het inloggen via een link
// tijdelijk, ook voor goede links. Wie al ingelogd is (cookie) merkt hier niets van.
const FAIL_WINDOW_MS = Number(process.env.LOGIN_FAIL_WINDOW_MS) || 10 * 60 * 1000;
const FAIL_MAX = Number(process.env.LOGIN_FAIL_MAX) || 20;
const failedLogins = [];
function loginBlocked() {
  const now = Date.now();
  while (failedLogins.length && now - failedLogins[0] > FAIL_WINDOW_MS) failedLogins.shift();
  return failedLogins.length >= FAIL_MAX;
}

function login(req, res, token) {
  if (loginBlocked()) {
    console.warn(`[lijstje] te veel foute links (${failedLogins.length} in ${Math.round(FAIL_WINDOW_MS / 60000)} min): inloggen via link tijdelijk geblokkeerd`);
    return send(res, 429, 'Te veel pogingen. Probeer het over enkele minuten opnieuw.', { 'Retry-After': String(Math.ceil(FAIL_WINDOW_MS / 1000)) });
  }
  const find = (t) => db.prepare('SELECT id FROM users WHERE token = ?').get(t);
  let u = find(token);
  // Zinnen zijn kleine letters: een telefoon die een hoofdletter vooraan zet, is geen probleem
  if (!u && token !== token.toLowerCase() && find(token.toLowerCase())) { token = token.toLowerCase(); u = find(token); }
  if (!u) {
    failedLogins.push(Date.now());
    return send(res, 404, 'Deze link is niet (meer) geldig. Vraag een nieuwe link aan de beheerder.');
  }
  const cookie = `${COOKIE}=${token}; Path=/; Max-Age=${60 * 60 * 24 * 365 * 5}; HttpOnly; SameSite=Lax${isSecure(req) ? '; Secure' : ''}`;
  res.writeHead(302, { Location: '/', 'Set-Cookie': cookie, 'Cache-Control': 'no-store' });
  res.end();
}

// ---------- Statische bestanden ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
};

function serveStatic(req, res, p) {
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, 'Niet gevonden');
  let stat;
  try { stat = fs.statSync(file); } catch { return send(res, 404, 'Niet gevonden'); }
  if (!stat.isFile()) return send(res, 404, 'Niet gevonden');
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function serveThumb(req, res, name) {
  if (!getUser(req)) return send(res, 401, { error: 'Niet ingelogd' });
  let data;
  try { data = fs.readFileSync(path.join(THUMB_DIR, name)); } catch { return send(res, 404, 'Niet gevonden'); }
  res.writeHead(200, {
    'Content-Type': THUMB_MIME[path.extname(name).slice(1)],
    'Content-Length': data.length,
    'Cache-Control': 'private, max-age=604800, immutable',
  });
  res.end(data);
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const p = new URL(req.url, 'http://localhost').pathname;
    let m;
    if (req.method === 'GET' && (m = p.match(/^\/u\/([A-Za-z0-9_-]{10,100})$/))) return login(req, res, m[1]);
    if (req.method === 'GET' && (m = p.match(/^\/thumbs\/([a-f0-9]{24}\.(?:jpg|png|webp|gif))$/))) return serveThumb(req, res, m[1]);
    if (p.startsWith('/api/')) return await api(req, res, p);
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
    throw new HttpError(405, 'Niet toegestaan');
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Serverfout' });
  }
});

server.listen(PORT, () => console.log(`[lijstje] luistert op poort ${PORT}`));
backfillThumbs().catch((e) => console.error(e));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
