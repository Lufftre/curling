import test from 'node:test';
import assert from 'node:assert/strict';
import { createTournament, drawRound, mergeTournament, parseTournament } from '../public/schenkel.js';

const c = (v) => JSON.parse(JSON.stringify(v));
const make = () => createTournament({ name: 'T', names: [...'ABCDEFGH'], planned: 4, ends: 8, bye: { points: 2, ends: 0, stones: 0 } });
const res = (m, sa, sb) => Object.assign(m, { sa, sb, ea: 4, eb: 3 });
const full = () => { const t = make(); t.rounds[0].forEach((m, i) => res(m, 5 + i, 4)); return t; };

test('results entered in different matches combine', () => {
  const base = make(), mine = c(base), theirs = c(base);
  res(mine.rounds[0][0], 7, 4); res(theirs.rounds[0][1], 6, 3); theirs.teams[2].name = 'Ny';
  const m = mergeTournament(base, mine, theirs);
  assert.equal(m.rounds[0][0].sa, 7); assert.equal(m.rounds[0][1].sa, 6); assert.equal(m.teams[2].name, 'Ny');
});
test('my draw survives an unrelated rename', () => {
  const base = full(), mine = c(base), theirs = c(base);
  mine.rounds.push(drawRound(mine)); theirs.name = 'X';
  const m = mergeTournament(base, mine, theirs);
  assert.equal(m.rounds.length, 2); assert.equal(m.name, 'X'); parseTournament(m);
});
test('my draw is dropped if a result changed meanwhile', () => {
  const base = full(), mine = c(base), theirs = c(base);
  mine.rounds.push(drawRound(mine)); theirs.rounds[0][0].sa = 9;
  assert.deepEqual(mergeTournament(base, mine, theirs), theirs);
});
test('their draw wins if both drew', () => {
  const base = full(), mine = c(base), theirs = c(base);
  mine.rounds.push(drawRound(mine)); theirs.rounds.push(drawRound(theirs)); res(theirs.rounds[1][0], 8, 3);
  assert.deepEqual(mergeTournament(base, mine, theirs), theirs);
});
test('my undo is dropped if results were entered in that round', () => {
  const base = full(); base.rounds.push(drawRound(base));
  const mine = c(base), theirs = c(base);
  mine.rounds.pop();
  assert.equal(mergeTournament(base, mine, c(base)).rounds.length, 1);
  res(theirs.rounds[1][0], 8, 3);
  assert.equal(mergeTournament(base, mine, theirs).rounds.length, 2);
});
