import test from 'node:test';
import assert from 'node:assert/strict';
import { createTournament, drawRound, parseTournament, sheetHistory } from '../public/schenkel.js';

const rng = (s) => () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
const make = (n, sheets, rnd = rng(1)) => createTournament({ name: 'T', names: Array.from({ length: n }, (_, i) => `L${i}`), planned: 4, ends: 8, sheets, bye: { points: 2, ends: 0, stones: 0 } }, rnd);
const play = (t, rnd) => t.rounds.at(-1).forEach((m) => { if (m.b !== null) { const a = Math.floor(rnd() * 7); Object.assign(m, { ea: a, sa: a * 2, eb: 7 - a, sb: 7 - a }); } });

test('round 1 fills the sheets in match order', () => {
  assert.deepEqual(make(12, 4).rounds[0].map((m) => [m.slot, m.sheet]), [[1, 1], [1, 2], [1, 3], [1, 4], [2, 1], [2, 2]]);
});

test('older tournaments without sheets still load and draw', () => {
  const t = JSON.parse(JSON.stringify(make(9, null)));
  delete t.sheets; for (const m of t.rounds[0]) { delete m.sheet; delete m.slot; }
  const p = parseTournament(t); play(p, rng(2));
  assert.equal(p.sheets, null); assert.ok(drawRound(p).every((m) => m.sheet === null));
});

test('bad sheets are refused', () => {
  const t = make(8, 4); t.rounds[0][0].sheet = 5;
  assert.throws(() => parseTournament(t)); assert.throws(() => parseTournament({ ...make(8, 4), sheets: 9 }));
});

test('every size and hall: valid places, and sheets are spread evenly', () => {
  const worst = {};
  for (let n = 8; n <= 16; n++) for (let sheets = 2; sheets <= 8; sheets++) {
    let repeats = 0, max = 0;
    for (let s = 1; s <= 25; s++) {
      const rnd = rng(s * 31 + n * 7 + sheets), t = make(n, sheets, rnd), games = Math.floor(n / 2);
      for (let r = 1; r <= 4; r++) {
        if (r > 1) t.rounds.push(drawRound(t));
        const placed = t.rounds.at(-1).filter((m) => m.b !== null);
        assert.equal(new Set(placed.map((m) => `${m.slot}/${m.sheet}`)).size, games);
        const slots = Math.ceil(games / sheets);
        for (let k = 1; k < slots; k++) assert.equal(placed.filter((m) => m.slot === k).length, sheets);
        assert.ok(placed.every((m) => m.sheet >= 1 && m.sheet <= sheets && m.slot >= 1 && m.slot <= slots));
        play(t, rnd);
      }
      assert.deepEqual(parseTournament(JSON.parse(JSON.stringify(t))), t);
      for (const h of sheetHistory(t)) for (const c of Object.values(h.sheet)) { max = Math.max(max, c); repeats += Math.max(0, c - Math.ceil(4 / sheets)); }
    }
    worst[`${n}/${sheets}`] = [max, +(repeats / 25).toFixed(2)];
    assert.ok(max <= (sheets === 2 ? 4 : 3), `${n} teams, ${sheets} sheets: ${max}`);
  }
  if (process.env.SHOW) console.log(JSON.stringify(worst));
});
