'use strict';
// Lijstje — wenslijstjes voor huisgenoten. Geen externe dependencies (Node 22+, node:sqlite).
const http = require('node:http');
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

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const newToken = () => crypto.randomBytes(18).toString('base64url');
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const linkPath = (token) => `/u/${token}`;
const fullLink = (token) => `${BASE_URL || `http://<nas-ip>:${PORT}`}${linkPath(token)}`;

// ---------- Eerste start: admin aanmaken ----------
function firstAdmin() {
  return db.prepare('SELECT id, name, token FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1').get();
}
function bootstrapAdmin() {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return;
  const token = newToken();
  db.prepare('INSERT INTO users (name, token, is_admin) VALUES (?, ?, 1)').run(ADMIN_NAME, token);
  const line = fullLink(token);
  try { fs.writeFileSync(path.join(DATA_DIR, 'admin-link.txt'), line + '\n', { mode: 0o600 }); } catch {}
  console.log(`\n[lijstje] Admin aangemaakt: ${ADMIN_NAME}\n[lijstje] Persoonlijke link: ${line}\n`);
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

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 100 * 1024) { reject(new HttpError(413, 'Te groot')); req.destroy(); return; }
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

function cleanItem(b) {
  const title = str(b.title, 200);
  if (!title) throw new HttpError(400, 'Titel is verplicht');
  let url = str(b.url, 500);
  if (url) {
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    try {
      const u = new URL(url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw 0;
      url = u.href;
    } catch { throw new HttpError(400, 'Ongeldige link'); }
  }
  return { title, url, note: str(b.note, 1000), price: str(b.price, 40) };
}

function cleanName(v) {
  const name = str(v, 60);
  if (!name) throw new HttpError(400, 'Naam is verplicht');
  return name;
}

const mapItem = (r) => ({ id: r.id, title: r.title, url: r.url, note: r.note, price: r.price, created_at: r.created_at });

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
    const it = cleanItem(await readJson(req));
    const r = db.prepare('INSERT INTO items (user_id, title, url, note, price) VALUES (?, ?, ?, ?, ?)')
      .run(user.id, it.title, it.url, it.note, it.price);
    return send(res, 201, mapItem(db.prepare('SELECT * FROM items WHERE id = ?').get(Number(r.lastInsertRowid))));
  }

  if ((m = p.match(/^\/api\/items\/(\d+)$/))) {
    const id = Number(m[1]);
    const row = db.prepare('SELECT * FROM items WHERE id = ? AND user_id = ?').get(id, user.id);
    if (!row) throw new HttpError(404, 'Niet gevonden');
    if (method === 'PUT') {
      const it = cleanItem(await readJson(req));
      db.prepare('UPDATE items SET title = ?, url = ?, note = ?, price = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(it.title, it.url, it.note, it.price, id);
      return send(res, 200, mapItem(db.prepare('SELECT * FROM items WHERE id = ?').get(id)));
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM items WHERE id = ?').run(id);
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
      const r = db.prepare('INSERT INTO users (name, token) VALUES (?, ?)').run(name, newToken());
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
        db.prepare('DELETE FROM users WHERE id = ?').run(id);
        return send(res, 200, { ok: true });
      }
    }

    if (method === 'POST' && (m = p.match(/^\/api\/admin\/users\/(\d+)\/token$/))) {
      const id = Number(m[1]);
      const token = newToken();
      const r = db.prepare('UPDATE users SET token = ? WHERE id = ?').run(token, id);
      if (!r.changes) throw new HttpError(404, 'Niet gevonden');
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
function login(req, res, token) {
  const u = db.prepare('SELECT id FROM users WHERE token = ?').get(token);
  if (!u) return send(res, 404, 'Deze link is niet (meer) geldig. Vraag een nieuwe link aan de beheerder.');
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
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
