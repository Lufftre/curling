import http from 'node:http';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import pg from 'pg';
import { checkMatch, parseTournament, roundDone, standings } from './public/schenkel.js';

const SESSION_DAYS = 90;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
};

const SCHEMA = `CREATE TABLE IF NOT EXISTS tournaments (
  id text PRIMARY KEY,
  data jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
)`;

class HttpError extends Error { constructor(status, body = {}) { super(String(status)); this.status = status; this.body = body; } }

export function summary(row) {
  const t = row.data, n = t.rounds.length;
  const finished = n >= t.planned && t.rounds.every((r) => roundDone(t, r));
  const started = t.rounds.flat().some((m) => checkMatch(m, t.ends).status === 'done');
  return { id: row.id, name: t.name, teams: t.teams.length, round: n, planned: t.planned, finished, leader: started ? standings(t)[0].name : null, createdAt: row.created_at };
}

export function createApp({ databaseUrl, password, secureCookie = true }) {
  if (!databaseUrl || !password) throw new Error('DATABASE_URL and ADMIN_PASSWORD are required');
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 5000 });
  pool.on('error', (e) => console.error('database:', e.message));

  const dir = join(import.meta.dirname, 'public');
  const files = new Map(readdirSync(dir).filter((f) => TYPES[extname(f)]).map((f) => {
    const body = readFileSync(join(dir, f));
    return [`/${f}`, { body, type: TYPES[extname(f)], etag: `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"` }];
  }));

  /* Sessions are signed with a key derived from the password, so changing it logs everyone out. */
  const sessionKey = createHmac('sha256', password).update('schenkel-session').digest();
  const sign = (v) => createHmac('sha256', sessionKey).update(v).digest('base64url');
  const same = (a, b) => { const h = (v) => createHash('sha256').update(v).digest(); return timingSafeEqual(h(a), h(b)); };
  const cookie = (value, maxAge) => `session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secureCookie ? '; Secure' : ''}`;
  const isAdmin = (req) => {
    const [, exp, sig] = /(?:^|;\s*)session=(\d+)\.([\w-]+)/.exec(req.headers.cookie ?? '') ?? [];
    return Boolean(exp) && Number(exp) > Date.now() && same(sig, sign(exp));
  };

  const failures = new Map();
  const clientIp = (req) => (req.headers['x-forwarded-for'] ?? '').split(',').pop().trim() || req.socket.remoteAddress;
  function login(req, body) {
    const ip = clientIp(req), now = Date.now();
    for (const [k, v] of failures) if (v.until < now) failures.delete(k);
    const f = failures.get(ip);
    if (f?.count >= 10) throw new HttpError(429, { error: 'För många försök. Vänta en kvart.' });
    if (typeof body.password !== 'string' || !same(body.password.trim(), password)) {
      failures.set(ip, { count: (f?.count ?? 0) + 1, until: now + 15 * 60_000 });
      throw new HttpError(401, { error: 'Fel lösenord.' });
    }
    failures.delete(ip);
    const exp = String(now + SESSION_DAYS * 86_400_000);
    return cookie(`${exp}.${sign(exp)}`, SESSION_DAYS * 86_400);
  }

  async function readJson(req) {
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415);
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > 64 * 1024) throw new HttpError(413); chunks.push(c); }
    try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (v && typeof v === 'object') return v; } catch { /* below */ }
    throw new HttpError(400, { error: 'Ogiltig JSON' });
  }
  const tournament = (v) => { try { return parseTournament(v); } catch (e) { throw new HttpError(400, { error: e.message }); } };
  const one = async (id) => (await pool.query('SELECT data, version FROM tournaments WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];

  async function api(req, url) {
    const { method } = req, path = url.pathname;
    if (path === '/api/me' && method === 'GET') return { body: { admin: isAdmin(req) } };
    if (path === '/api/login' && method === 'POST') return { body: { admin: true }, cookie: login(req, await readJson(req)) };
    if (path === '/api/logout' && method === 'POST') return { body: { admin: false }, cookie: cookie('', 0) };

    const id = /^\/api\/tournaments\/([0-9a-f]{10})$/.exec(path)?.[1];
    if (path !== '/api/tournaments' && !id) throw new HttpError(404);
    if (method !== 'GET' && !isAdmin(req)) throw new HttpError(401, { error: 'Logga in för att ändra.' });

    if (!id && method === 'GET') {
      const { rows } = await pool.query('SELECT id, data, created_at FROM tournaments WHERE deleted_at IS NULL ORDER BY created_at DESC LIMIT 500');
      return { body: rows.map(summary) };
    }
    if (!id && method === 'POST') {
      const data = tournament((await readJson(req)).data), newId = randomBytes(5).toString('hex');
      await pool.query('INSERT INTO tournaments (id, data) VALUES ($1, $2)', [newId, data]);
      return { status: 201, body: { id: newId, version: 1 } };
    }
    if (id && method === 'GET') {
      const row = await one(id);
      if (!row) throw new HttpError(404);
      return String(row.version) === url.searchParams.get('v') ? { status: 204 } : { body: row };
    }
    if (id && method === 'PUT') {
      const { version, data } = await readJson(req);
      if (!Number.isInteger(version)) throw new HttpError(400);
      const { rows } = await pool.query(`UPDATE tournaments SET data = $3, version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 AND deleted_at IS NULL RETURNING version`, [id, version, tournament(data)]);
      if (rows[0]) return { body: rows[0] };
      const row = await one(id);
      throw row ? new HttpError(409, row) : new HttpError(404);
    }
    if (id && method === 'DELETE') {
      // Soft delete, so a mistake can still be undone in the database.
      const { rowCount } = await pool.query('UPDATE tournaments SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL', [id]);
      if (!rowCount) throw new HttpError(404);
      return { status: 204 };
    }
    throw new HttpError(405);
  }

  function sendFile(req, res, name) {
    const f = files.get(name);
    const headers = { ...SECURITY, 'Content-Type': f.type, ETag: f.etag, 'Cache-Control': 'no-cache' };
    if (req.headers['if-none-match'] === f.etag) return res.writeHead(304, headers).end();
    res.writeHead(200, { ...headers, 'Content-Length': f.body.length }).end(req.method === 'HEAD' ? undefined : f.body);
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, body, extra = {}) => {
      res.writeHead(status, { ...SECURITY, 'Cache-Control': 'no-store', ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }), ...extra });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/healthz') { await pool.query('SELECT 1'); return send(200, { ok: true }); }
      if (url.pathname.startsWith('/api/')) {
        const r = await api(req, url);
        return send(r.status ?? 200, r.body, r.cookie ? { 'Set-Cookie': r.cookie } : {});
      }
      if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405);
      if (files.has(url.pathname)) return sendFile(req, res, url.pathname);
      if (['/', '/ny'].includes(url.pathname) || /^\/t\/[0-9a-f]{10}$/.test(url.pathname)) return sendFile(req, res, '/index.html');
      throw new HttpError(404, { error: 'Sidan finns inte.' });
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (!(e instanceof HttpError)) console.error(req.method, req.url, e.message);
      send(e.status ?? 500, e.body ?? { error: 'Något gick fel.' });
    }
  });

  return { server, pool, migrate: () => pool.query(SCHEMA), close: async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); await pool.end(); } };
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const app = createApp({ databaseUrl: process.env.DATABASE_URL, password: process.env.ADMIN_PASSWORD, secureCookie: process.env.INSECURE_COOKIE !== '1' });
  const port = Number(process.env.PORT) || 8080;
  app.server.listen(port, () => console.log(`listening on ${port}`));
  // The database may start later than the app.
  for (;;) {
    try { await app.migrate(); console.log('database ready'); break; } catch (e) { console.error('waiting for database:', e.message); await new Promise((r) => setTimeout(r, 3000)); }
  }
  process.on('SIGTERM', () => app.close().then(() => process.exit(0)));
}
