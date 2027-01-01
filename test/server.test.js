import test from 'node:test';
import assert from 'node:assert/strict';
import { createTournament } from '../public/schenkel.js';
import { createApp } from '../server.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
test('server', { skip: !databaseUrl && 'set TEST_DATABASE_URL to an empty test database' }, async (ctx) => {
  const app = createApp({ databaseUrl, password: 'hemligt ord' });
  await app.migrate(); await app.migrate();
  await new Promise((r) => app.server.listen(0, r));
  const root = `http://127.0.0.1:${app.server.address().port}`;
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(root + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), cookie, ...headers }, body: body && JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, headers: r.headers, body: text && r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  const data = createTournament({ name: 'Cup', names: [...'ABCDEFGHI'], planned: 4, ends: 8, bye: { points: 2, ends: 0, stones: 0 } });
  let id;
  ctx.after(() => app.close());

  await ctx.test('writes need a login', async () => {
    assert.equal((await call('POST', '/api/tournaments', { data })).status, 401);
    assert.equal((await call('POST', '/api/login', { password: 'fel' })).status, 401);
    cookie = `session=${Date.now() + 1e9}.forged`;
    assert.equal((await call('GET', '/api/me')).body.admin, false);
    assert.equal((await call('POST', '/api/tournaments', { data })).status, 401);
    const ok = await call('POST', '/api/login', { password: ' hemligt ord ' });
    assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; .*Secure/);
    cookie = ok.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('GET', '/api/me')).body.admin, true);
  });
  await ctx.test('create, read, update, conflict', async () => {
    const made = await call('POST', '/api/tournaments', { data });
    assert.equal(made.status, 201); id = made.body.id;
    assert.deepEqual((await call('GET', `/api/tournaments/${id}`, null, { cookie: '' })).body, { data, version: 1 });
    assert.equal((await call('GET', `/api/tournaments/${id}?v=1`)).status, 204);
    const next = { ...data, name: 'Cup 2' };
    assert.equal((await call('PUT', `/api/tournaments/${id}`, { version: 1, data: next })).body.version, 2);
    const clash = await call('PUT', `/api/tournaments/${id}`, { version: 1, data });
    assert.equal(clash.status, 409); assert.equal(clash.body.data.name, 'Cup 2');
    const row = (await call('GET', '/api/tournaments')).body.find((r) => r.id === id);
    assert.deepEqual([row.name, row.teams, row.round, row.finished, row.leader], ['Cup 2', 9, 1, false, null]);
  });
  await ctx.test('bad input is refused', async () => {
    assert.equal((await call('POST', '/api/tournaments', { data: { v: 1 } })).status, 400);
    assert.equal((await call('POST', '/api/tournaments', { data }, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await call('POST', '/api/tournaments', { data, pad: 'x'.repeat(70000) })).status, 413);
    assert.equal((await call('GET', '/../server.js')).status, 404);
    assert.equal((await call('GET', '/server.js')).status, 404);
    assert.equal((await call('GET', `/t/${id}`)).status, 200);
  });
  await ctx.test('delete hides the tournament but keeps the row', async () => {
    assert.equal((await call('DELETE', `/api/tournaments/${id}`)).status, 204);
    assert.equal((await call('GET', `/api/tournaments/${id}`)).status, 404);
    const { rows } = await app.pool.query('SELECT deleted_at FROM tournaments WHERE id = $1', [id]);
    assert.ok(rows[0].deleted_at);
  });
  await ctx.test('password guessing is limited', async () => {
    for (let i = 0; i < 10; i++) await call('POST', '/api/login', { password: 'x' });
    assert.equal((await call('POST', '/api/login', { password: 'hemligt ord' })).status, 429);
  });
});
