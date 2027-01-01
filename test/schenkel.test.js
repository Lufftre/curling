import test from 'node:test';
import assert from 'node:assert/strict';
import { createTournament, drawRound, standings, checkMatch, winner, roundDone, parseTournament, newMatch } from '../public/schenkel.js';

function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
const make = (n, rnd = rng(1), bye = { points: 2, ends: 0, stones: 0 }) =>
  createTournament({ name: 'T', names: Array.from({ length: n }, (_, i) => `L${i}`), planned: 4, ends: 8, bye }, rnd);
const set = (m, sa, sb, ea, eb, x = null) => Object.assign(m, { sa, sb, ea, eb, x });
function play(t, rnd) {
  for (const m of t.rounds.at(-1)) {
    if (m.b === null) continue;
    const ea = Math.floor(rnd() * 9), eb = Math.floor(rnd() * (9 - ea));
    set(m, ea + Math.floor(rnd() * 3) * (ea > 0), eb + Math.floor(rnd() * 3) * (eb > 0), ea, eb);
  }
  assert.ok(roundDone(t, t.rounds.at(-1)));
}
const pair = (m) => [m.a, m.b].sort((a, b) => a - b).join('-');

test('ranks on points, ends, stones, then lot', () => {
  const t = make(8);
  set(t.rounds[0][0], 5, 3, 3, 3); set(t.rounds[0][1], 4, 2, 4, 2);
  set(t.rounds[0][2], 9, 1, 3, 1); set(t.rounds[0][3], 4, 4, 4, 4);
  assert.deepEqual(standings(t).slice(0, 3).map((r) => r.id), [2, 4, 0]);
  const drawn = standings(t).filter((r) => r.d);
  assert.deepEqual(drawn.map((r) => r.points), [1, 1]);
  assert.ok(drawn.every((r) => r.byLot) && drawn[0].lot < drawn[1].lot);
});

test('extra end decides the winner without adding ends or stones', () => {
  const t = make(8), m = set(t.rounds[0][0], 4, 4, 3, 4, 'b');
  assert.equal(winner(m), 'b');
  const b = standings(t).find((r) => r.id === 1);
  assert.deepEqual([b.points, b.ends, b.stones], [2, 4, 4]);
});

test('round 2 is 1-2, 3-4 and so on when nobody has met', () => {
  const t = make(8);
  t.rounds[0].forEach((m, i) => set(m, 8 - i, 0, 4, 0));
  const order = standings(t).map((r) => r.id);
  assert.deepEqual(drawRound(t).map((m) => [m.a, m.b]), [[order[0], order[1]], [order[2], order[3]], [order[4], order[5]], [order[6], order[7]]]);
});

test('teams that have met are swapped from the top down', () => {
  const t = make(8);
  // All draws: 0 and 1 rank first and second, and have already met.
  t.rounds[0].forEach((m, i) => set(m, 8 - i, 8 - i, 4, 4));
  const pairs = drawRound(t).map((m) => [m.a, m.b]);
  const o = standings(t).map((r) => r.id);
  assert.deepEqual(pairs, [[o[0], o[2]], [o[1], o[3]], [o[4], o[6]], [o[5], o[7]]]);
});

test('match validation', () => {
  const c = (...a) => checkMatch(set(newMatch(0, 1), ...a), 8).status;
  assert.equal(c(null, null, null, null), 'empty');
  assert.equal(c(5, null, null, null), 'partial');
  assert.equal(c(5, 3, 5, 4), 'error');
  assert.equal(c(3, 0, 4, 0), 'error');
  assert.equal(c(1, 2, 0, 1), 'error');
  assert.equal(c(9, 0, 1, 0), 'error');
  assert.equal(c(0, 0, 0, 0), 'done');
});

for (let n = 8; n <= 16; n++) {
  test(`${n} teams: 200 random tournaments`, () => {
    for (let s = 1; s <= 200; s++) {
      const rnd = rng(s * 97 + n), t = make(n, rnd), met = new Set();
      for (let r = 1; r <= 4; r++) {
        if (r > 1) t.rounds.push(drawRound(t));
        const ids = t.rounds.at(-1).flatMap((m) => (m.b === null ? [m.a] : [m.a, m.b]));
        assert.equal(new Set(ids).size, n);
        for (const m of t.rounds.at(-1)) if (m.b !== null) { assert.ok(!met.has(pair(m)), `rematch in round ${r}`); met.add(pair(m)); }
        play(t, rnd);
      }
      const rows = standings(t);
      assert.ok(Math.max(...rows.map((r) => r.byes)) <= 1);
      assert.equal(rows.reduce((a, r) => a + r.points, 0), 4 * 2 * Math.ceil(n / 2));
      assert.deepEqual(parseTournament(JSON.parse(JSON.stringify(t))), t);
    }
  });
}

test('a full-length 8 team event always completes, even if rematches are unavoidable', () => {
  for (let s = 1; s <= 100; s++) {
    const rnd = rng(s), t = make(8, rnd);
    for (let r = 1; r <= 7; r++) { if (r > 1) t.rounds.push(drawRound(t)); play(t, rnd); }
    assert.equal(t.rounds.length, 7);
  }
});

test('rejects broken data', () => {
  const bad = (f) => { const t = make(8); f(t); assert.throws(() => parseTournament(t)); };
  bad((t) => { t.rounds[0][0].b = 0; });
  bad((t) => { t.teams.pop(); });
  bad((t) => { t.rounds[0][0].sa = '<b>'; });
  bad((t) => { t.teams[0].name = {}; });
  assert.throws(() => parseTournament(null));
});

test('a bye counts only when the round is finished', () => {
  const t = make(9), pts = () => standings(t).find((r) => r.id === 8).points;
  assert.equal(pts(), 0);
  play(t, rng(3));
  assert.equal(pts(), 2);
});
