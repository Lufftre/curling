// Schenkel system: pure tournament logic, no DOM.
export const MIN_TEAMS = 8;
export const MAX_TEAMS = 16;
export const MIN_SHEETS = 2;
export const MAX_SHEETS = 8;

const isCount = (v) => Number.isInteger(v) && v >= 0;

/** Validate one match. status: bye | empty | partial | error | done */
export function checkMatch(m, maxEnds) {
  if (m.b === null) return { status: 'bye' };
  const v = [m.sa, m.sb, m.ea, m.eb];
  if (v.every((x) => x === null)) return { status: 'empty' };
  if (v.some((x) => x !== null && !isCount(x))) return { status: 'error', msg: 'Ange hela tal, 0 eller högre.' };
  if (v.some((x) => x === null)) return { status: 'partial' };
  if (m.ea + m.eb > maxEnds) return { status: 'error', msg: `Lagen kan vinna högst ${maxEnds} endar tillsammans.` };
  for (const [s, e] of [[m.sa, m.ea], [m.sb, m.eb]]) {
    if (s < e) return { status: 'error', msg: 'En vunnen end ger minst 1 sten, så stenarna kan inte vara färre än endarna.' };
    if (s > e * 8) return { status: 'error', msg: 'En end ger högst 8 stenar. Kontrollera endar och stenar.' };
  }
  return { status: 'done' };
}

/** 'a' | 'b' | 'draw' for a finished match. m.x = winner of an extra end. */
export function winner(m) {
  if (m.sa !== m.sb) return m.sa > m.sb ? 'a' : 'b';
  return m.x ?? 'draw';
}

/** Ranking: points, ends won, stones won, then the lot drawn at the start. */
export function standings(t) {
  const rows = t.teams.map((team, id) => ({
    id, name: team.name, lot: team.lot, played: 0, w: 0, d: 0, l: 0, byes: 0, points: 0, ends: 0, stones: 0,
  }));
  for (const round of t.rounds) for (const m of round) {
    const { status } = checkMatch(m, t.ends);
    if (status === 'bye') {
      if (!roundDone(t, round)) continue; // a bye counts once the round is played
      const r = rows[m.a];
      r.byes++; r.points += t.bye.points; r.ends += t.bye.ends; r.stones += t.bye.stones;
    } else if (status === 'done') {
      const a = rows[m.a], b = rows[m.b], res = winner(m);
      a.played++; b.played++;
      a.ends += m.ea; b.ends += m.eb; a.stones += m.sa; b.stones += m.sb;
      if (res === 'draw') { a.d++; b.d++; a.points++; b.points++; }
      else { const [w, l] = res === 'a' ? [a, b] : [b, a]; w.w++; w.points += 2; l.l++; }
    }
  }
  rows.sort((p, q) => q.points - p.points || q.ends - p.ends || q.stones - p.stones || p.lot - q.lot);
  rows.forEach((r, i) => {
    const same = (o) => o && o.points === r.points && o.ends === r.ends && o.stones === r.stones;
    r.rank = i + 1;
    r.byLot = Boolean(same(rows[i - 1]) || same(rows[i + 1]));
  });
  return rows;
}

const key = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

/**
 * Pair a ranked list (even length): 1-2, 3-4 and so on. Teams that have met are
 * swapped from the top down, looking ahead so the rest of the field still works.
 * Rematches only happen when unavoidable, and then as few as possible.
 */
function pairRanked(ids, met) {
  const n = ids.length, full = (1 << n) - 1, memo = new Map([[full, 0]]);
  const cost = (i, j) => met.get(key(ids[i], ids[j])) ?? 0;
  const firstFree = (mask) => { let i = 0; while (mask & (1 << i)) i++; return i; };
  const best = (mask) => {
    if (memo.has(mask)) return memo.get(mask);
    const i = firstFree(mask);
    let min = Infinity;
    for (let j = i + 1; j < n && min > 0; j++) {
      if (!(mask & (1 << j))) min = Math.min(min, cost(i, j) + best(mask | (1 << i) | (1 << j)));
    }
    memo.set(mask, min);
    return min;
  };
  const pairs = [];
  for (let mask = 0; mask !== full;) {
    const i = firstFree(mask);
    for (let j = i + 1; j < n; j++) {
      const next = mask | (1 << i) | (1 << j);
      if (!(mask & (1 << j)) && cost(i, j) + best(next) === best(mask)) {
        pairs.push([ids[i], ids[j]]); mask = next; break;
      }
    }
  }
  return { pairs, rematches: best(0) };
}

export const newMatch = (a, b) => ({ a, b, sa: null, sb: null, ea: null, eb: null, x: null, sheet: null, slot: null });

/** How many times each team has played on each sheet and in each slot (a slot is a group of matches played at the same time). */
export function sheetHistory(t) {
  const rows = t.teams.map(() => ({ sheet: {}, slot: {} }));
  for (const m of t.rounds.flat()) {
    if (m.b === null || !m.sheet) continue;
    for (const id of [m.a, m.b]) for (const k of ['sheet', 'slot']) rows[id][k][m[k]] = (rows[id][k][m[k]] ?? 0) + 1;
  }
  return rows;
}

/**
 * Give every match a sheet, and a slot when there are more matches than sheets.
 * Picks the assignment where teams return to the same sheet as seldom as
 * possible, and then the one that spreads early and late slots most evenly.
 */
export function assignSheets(t, matches) {
  if (!t.sheets) return matches;
  const games = matches.filter((m) => m.b !== null), full = (1 << games.length) - 1;
  const slots = Math.ceil(games.length / t.sheets), places = slots * t.sheets, past = sheetHistory(t), memo = new Map();
  const cost = (m, sheet, slot) => [m.a, m.b].reduce((sum, id) => sum + 1000 * (past[id].sheet[sheet] ?? 0) + (past[id].slot[slot] ?? 0), 0);
  const best = (place, used) => {
    if (used === full) return { cost: 0 };
    if (place === places) return { cost: Infinity };
    const k = place * 256 + used;
    if (memo.has(k)) return memo.get(k);
    const sheet = (place % t.sheets) + 1, slot = Math.floor(place / t.sheets) + 1;
    let res = { cost: Infinity };
    games.forEach((m, i) => {
      if (used & (1 << i)) return;
      const c = cost(m, sheet, slot) + best(place + 1, used | (1 << i)).cost;
      if (c < res.cost) res = { cost: c, game: i };
    });
    // Only the last slot may leave sheets empty.
    if (slot === slots) { const c = best(place + 1, used).cost; if (c < res.cost) res = { cost: c }; }
    memo.set(k, res);
    return res;
  };
  for (let place = 0, used = 0; used !== full; place++) {
    const { game } = best(place, used);
    if (game === undefined) continue;
    Object.assign(games[game], { sheet: (place % t.sheets) + 1, slot: Math.floor(place / t.sheets) + 1 });
    used |= 1 << game;
  }
  return matches;
}

export const roundDone = (t, r) => r.every((m) => ['done', 'bye'].includes(checkMatch(m, t.ends).status));

/** Draw the next round from the current standings. */
export function drawRound(t) {
  const rows = standings(t), ids = rows.map((r) => r.id), met = new Map();
  for (const m of t.rounds.flat()) if (m.b !== null) met.set(key(m.a, m.b), (met.get(key(m.a, m.b)) ?? 0) + 1);
  if (ids.length % 2 === 0) return assignSheets(t, pairRanked(ids, met).pairs.map(([a, b]) => newMatch(a, b)));

  // Odd field: the lowest ranked team with the fewest byes sits out.
  const fewest = Math.min(...rows.map((r) => r.byes));
  let pick = null;
  for (const r of rows.filter((r) => r.byes === fewest).reverse()) {
    const res = pairRanked(ids.filter((id) => id !== r.id), met);
    if (!pick || res.rematches < pick.rematches) pick = { ...res, id: r.id };
    if (!pick.rematches) break;
  }
  return assignSheets(t, [...pick.pairs.map(([a, b]) => newMatch(a, b)), newMatch(pick.id, null)]);
}

export function shuffle(list, rnd = Math.random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** names are in match order: 0-1, 2-3 ... An odd last team gets the bye. */
export function createTournament({ name, names, planned, ends, bye, sheets = null }, rnd = Math.random) {
  const lots = shuffle(names.map((_, i) => i + 1), rnd);
  const first = [];
  for (let i = 0; i < names.length; i += 2) first.push(newMatch(i, i + 1 < names.length ? i + 1 : null));
  const t = { v: 1, name, planned, ends, sheets, bye, teams: names.map((n, i) => ({ name: n, lot: lots[i] })), rounds: [] };
  t.rounds.push(assignSheets(t, first));
  return t;
}

/** Returns a clean copy of untrusted data (request, storage) or throws. */
export function parseTournament(d) {
  const need = (ok) => { if (!ok) throw new Error('Ogiltig turneringsdata'); };
  const int = (v, lo, hi) => { need(Number.isInteger(v) && v >= lo && v <= hi); return v; };
  const text = (v) => { need(typeof v === 'string' && v.length <= 80); return v; };
  need(d && d.v === 1 && Array.isArray(d.teams) && Array.isArray(d.rounds) && d.bye);
  const n = int(d.teams.length, MIN_TEAMS, MAX_TEAMS);
  const teams = d.teams.map((t) => ({ name: text(t?.name), lot: int(t.lot, 1, n) }));
  need(new Set(teams.map((t) => t.lot)).size === n);
  int(d.rounds.length, 1, n - 1);
  // Tournaments made before sheets existed have none.
  const sheets = d.sheets == null ? null : int(d.sheets, MIN_SHEETS, MAX_SHEETS);
  const place = (v, hi) => (v == null || !sheets ? null : int(v, 1, hi));
  const rounds = d.rounds.map((r) => {
    need(Array.isArray(r) && r.length === Math.ceil(n / 2));
    const seen = new Set();
    const use = (id) => { int(id, 0, n - 1); need(!seen.has(id)); seen.add(id); return id; };
    const num = (v) => (v === null ? null : int(v, 0, 999));
    return r.map((m) => {
      need(m && (m.b !== null || n % 2 === 1) && [null, 'a', 'b'].includes(m.x));
      return { a: use(m.a), b: m.b === null ? null : use(m.b), sa: num(m.sa), sb: num(m.sb), ea: num(m.ea), eb: num(m.eb), x: m.x, sheet: place(m.sheet, sheets), slot: place(m.slot, MAX_TEAMS / 2) };
    });
  });
  return {
    v: 1, name: text(d.name), planned: int(d.planned, rounds.length, n - 1), ends: int(d.ends, 1, 12), sheets,
    bye: { points: int(d.bye.points, 0, 2), ends: int(d.bye.ends, 0, 12), stones: int(d.bye.stones, 0, 99) }, teams, rounds,
  };
}

const FIELDS = ['sa', 'sb', 'ea', 'eb', 'x'];
const samePairs = (p, q) => p.length === q.length && p.every((m, i) => m.a === q[i].a && m.b === q[i].b);
const clone = (v) => JSON.parse(JSON.stringify(v));

/**
 * Three-way merge, for when two people edit the same tournament. Single results
 * and names combine. A draw or undo made here only survives if the other side
 * left the rounds alone and the draw was based on the same results.
 */
export function mergeTournament(base, mine, theirs) {
  const out = clone(theirs);
  if (mine.name !== base.name) out.name = mine.name;
  out.teams.forEach((team, i) => { if (mine.teams[i].name !== base.teams[i].name) team.name = mine.teams[i].name; });
  const common = Math.min(base.rounds.length, mine.rounds.length, theirs.rounds.length);
  for (let r = 0; r < common; r++) {
    if (!samePairs(base.rounds[r], mine.rounds[r]) || !samePairs(base.rounds[r], theirs.rounds[r])) break;
    out.rounds[r].forEach((m, i) => { for (const f of FIELDS) if (mine.rounds[r][i][f] !== base.rounds[r][i][f]) m[f] = mine.rounds[r][i][f]; });
  }
  const intact = (t) => t.rounds.length === base.rounds.length && t.rounds.every((r, i) => samePairs(r, base.rounds[i]));
  if (intact(theirs) && !intact(mine)) {
    const k = Math.min(out.rounds.length, mine.rounds.length);
    const sameResults = JSON.stringify(out.rounds.slice(0, k)) === JSON.stringify(mine.rounds.slice(0, k));
    const untouched = JSON.stringify(theirs.rounds.slice(k)) === JSON.stringify(base.rounds.slice(k));
    if (sameResults && untouched) { out.rounds = clone(mine.rounds); out.planned = mine.planned; }
  }
  return out;
}
