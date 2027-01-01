import { MIN_TEAMS, MAX_TEAMS, MIN_SHEETS, MAX_SHEETS, sheetHistory, checkMatch, winner, standings, roundDone, drawRound, shuffle, createTournament, parseTournament, mergeTournament } from './schenkel.js';

const DRAFT = 'schenkel.draft', PENDING = 'schenkel.pending.';
const app = document.querySelector('#app');
const $ = (s, root = app) => root.querySelector(s);
const $$ = (s, root = app) => [...root.querySelectorAll(s)];
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const options = (from, to, sel) => Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) => `<option ${n === sel ? 'selected' : ''}>${n}</option>`).join('');

const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let admin = false, t = null, view = 0;
// Sync state of the open tournament: base is what the server had when we last heard from it.
let id = null, version = 0, base = null, dirty = false, saving = false, saveTimer, shape = '';
let draft = { name: '', count: 8, planned: 4, ends: 8, sheets: 4, bye: { points: 2, ends: 0, stones: 0 }, names: Array(MAX_TEAMS).fill('') };

/* ---------- server and sync ---------- */
function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function store(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode: the server still has it */ } }

async function api(method, path, body) {
  const r = await fetch(`/api${path}`, { method, cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = r.status === 204 ? null : await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(data?.error ?? 'Något gick fel.'), { status: r.status, data });
  return data;
}
const problem = (e) => toast(e.status ? e.message : 'Ingen kontakt med servern. Försök igen.');

const STATUS = { saved: 'Sparat', saving: 'Sparar…', offline: 'Inte sparat än. Försöker igen…', login: 'Inte sparat. Logga in igen.' };
let status = 'saved';
function setStatus(v) { status = v; const el = $('#status'); if (el) { el.textContent = STATUS[v]; el.classList.toggle('bad', v === 'offline' || v === 'login'); } }

/** Keep a local copy until the server has confirmed, so a dropped connection or closed tab loses nothing. */
function save(delay = 400) {
  dirty = true; store(PENDING + id, { base, data: t }); setStatus(status === 'offline' ? 'offline' : 'saving');
  clearTimeout(saveTimer); saveTimer = setTimeout(flush, delay);
}
async function flush() {
  if (saving || !dirty || !id) return;
  saving = true; dirty = false;
  const forId = id, sent = clone(t);
  let retry = 0;
  try {
    const r = await api('PUT', `/tournaments/${forId}`, { version, data: sent });
    if (id === forId) { version = r.version; base = sent; }
    if (same(load(PENDING + forId)?.data, sent)) localStorage.removeItem(PENDING + forId); // newer edits stay
    if (id === forId && !dirty) setStatus('saved');
  } catch (e) {
    if (id === forId) {
      dirty = true;
      if (e.status === 409) receive(e.data);
      else if (e.status === 401) { dirty = false; admin = false; setStatus('login'); askLogin(); }
      else if (e.status === 404) { dirty = false; toast('Turneringen har tagits bort.'); }
      else if (e.status === 400) { dirty = false; localStorage.removeItem(PENDING + forId); toast('Ändringen gick inte att spara. Ladda om sidan.'); }
      else { setStatus('offline'); retry = 4000; }
    }
  } finally {
    saving = false;
    if (dirty) { clearTimeout(saveTimer); saveTimer = setTimeout(flush, retry || 50); }
  }
}

/** Take in a newer server version, keeping changes made here that are not saved yet. */
function receive({ version: v, data }) {
  const mine = t, atEnd = view === t.rounds.length - 1;
  t = dirty ? mergeTournament(base, mine, data) : clone(data);
  version = v; base = data;
  dirty = !same(t, base);
  if (dirty) store(PENDING + id, { base, data: t }); else { localStorage.removeItem(PENDING + id); setStatus('saved'); }
  if (mine.rounds.length !== t.rounds.length) toast('Omgångarna ändrades på en annan enhet.');
  if (atEnd || view >= t.rounds.length) view = t.rounds.length - 1;
  if (shapeOf(t) !== shape) return render();
  for (const card of $$('[data-match]')) {
    const m = t.rounds[view][+card.dataset.match];
    for (const el of $$('[data-f]', card)) { const val = String(m[el.dataset.f] ?? ''); if (el.value !== val) el.value = val; }
    $('[data-x]', card).value = m.x ?? '';
  }
  refresh();
}
const shapeOf = (x) => JSON.stringify([view, x.name, x.planned, x.teams.map((y) => y.name), x.rounds.map((r) => r.map((m) => [m.a, m.b]))]);

async function poll() {
  if (!id || !t || dirty || saving || document.hidden) return;
  const forId = id, forVersion = version;
  try {
    const r = await api('GET', `/tournaments/${forId}?v=${forVersion}`);
    if (r && id === forId && version === forVersion && !saving) receive(r);
  } catch (e) { if (e.status === 404 && id === forId) { toast('Turneringen har tagits bort.'); go('/'); } }
}
setInterval(poll, 5000);

let toastTimer;
function toast(msg) {
  const el = document.querySelector('#toast');
  el.textContent = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.textContent = ''; }, 5000);
}
function ask(msg, ok) {
  const d = document.querySelector('#ask');
  $('p', d).textContent = msg; $('.primary', d).textContent = ok; d.returnValue = 'no'; d.showModal();
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'yes'), { once: true }));
}

function askLogin() {
  const d = document.querySelector('#login'), input = $('input', d);
  input.value = ''; $('.err', d).textContent = ''; if (!d.open) d.showModal(); input.focus();
}
document.querySelector('#login form').onsubmit = async (e) => {
  e.preventDefault();
  const d = document.querySelector('#login');
  try { await api('POST', '/login', { password: $('input', d).value }); } catch (err) { $('.err', d).textContent = err.status ? err.message : 'Ingen kontakt med servern.'; return; }
  admin = true; d.close();
  // Changes typed before the session ended are still here: save them instead of reloading.
  if (id && status === 'login') { render(); save(0); } else route();
};
document.querySelector('#login [data-cancel]').onclick = () => document.querySelector('#login').close();

const house = '<span class="house" aria-hidden="true"><span class="stone"></span></span>';

/* ---------- list ---------- */
const day = (v) => new Date(v).toLocaleDateString('sv-SE', { day: 'numeric', month: 'long', year: 'numeric' });

async function renderHome() {
  let list = null;
  try { list = await api('GET', '/tournaments'); } catch (e) { problem(e); }
  if (location.pathname !== '/') return;
  const row = (x) => `<a class="lane item" href="/t/${x.id}" data-link><span class="end a ${x.finished ? 'won' : ''}">${house}<span class="name">${esc(x.name)}</span></span>
    <span class="meta"><span>${x.finished ? `<strong>${esc(x.leader)}</strong> vann` : `Omgång ${x.round} av ${x.planned}${x.leader ? `, <strong>${esc(x.leader)}</strong> leder` : ''}`}</span><span class="soft">${day(x.createdAt)}, ${x.teams} lag</span></span></a>`;
  app.innerHTML = `<div class="hall setup"><section class="board title"><h1>Stenkoll</h1>
      ${admin ? '<button class="primary light" id="new">Ny turnering</button>' : ''}
      <div class="links">${admin ? '<button id="logout">Logga ut</button>' : '<button id="signin">Logga in som arrangör</button>'}</div></section>
    <section class="ice"><div class="top"><h2>Turneringar</h2></div>
      ${list?.length ? `<div class="lanes">${list.map(row).join('')}</div>` : `<p>${list ? `Inga turneringar än.${admin ? ' Tryck på Ny turnering för att skapa den första.' : ''}` : 'Listan gick inte att hämta. Ladda om sidan.'}</p>`}</section></div>`;
  if (admin) {
    $('#new').onclick = () => go('/ny');
    $('#logout').onclick = async () => { try { await api('POST', '/logout', {}); admin = false; renderHome(); } catch (e) { problem(e); } };
  } else $('#signin').onclick = askLogin;
}

/* ---------- sheets ---------- */
const sign = (sheet) => (sheet ? `<span class="sign"><span>Bana</span> <b>${sheet}</b></span>` : '');
/** Lanes in playing order, under a heading per slot when the hall cannot hold the whole round at once. */
function bySlot(items) {
  const many = items.some((x) => x.slot > 1);
  return [...items].sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99) || (a.sheet ?? 0) - (b.sheet ?? 0))
    .map((x, i, all) => (many && x.slot && x.slot !== all[i - 1]?.slot ? `<h3 class="slot">Pass ${x.slot}</h3>` : '') + x.html).join('');
}

/* ---------- setup ---------- */
function renderSetup() {
  const d = draft, odd = d.count % 2 === 1;
  const slot = (i) => `<div class="end ${i % 2 ? 'b' : 'a'}">${house}<input class="name" data-team="${i}" maxlength="40" value="${esc(d.names[i])}" placeholder="Lag ${i + 1}" aria-label="Lag ${i + 1}"></div>`;
  const matches = Array.from({ length: Math.ceil(d.count / 2) }, (_, i) => {
    const bye = odd && i === (d.count - 1) / 2;
    if (bye) return { html: `<div class="lane enter bye">${slot(i * 2)}<p>Frilott, vilar i omgång 1</p></div>` };
    const sheet = (i % d.sheets) + 1;
    return { sheet, slot: Math.floor(i / d.sheets) + 1, html: `<div class="lane enter">${sign(sheet)}${slot(i * 2)}<span class="vs">möter</span>${slot(i * 2 + 1)}</div>` };
  });
  const games = Math.floor(d.count / 2), slots = Math.ceil(games / d.sheets);
  app.innerHTML = `<div class="hall setup">
    <section class="board title"><a class="back" href="/" data-link>Alla turneringar</a><h1>Ny turnering</h1><p>Mata in lagen så som de möts i första omgången. Därefter lottas varje ny omgång efter ställningen i tabellen.</p>
      <div class="settings">
      <label class="wide"><span>Turneringens namn</span><input id="name" maxlength="80" value="${esc(d.name)}" placeholder="Curlingturnering"></label>
      <label class="half"><span>Antal lag</span><select id="count">${options(MIN_TEAMS, MAX_TEAMS, d.count)}</select></label>
      <label class="half"><span>Omgångar</span><select id="planned">${options(2, d.count - 1, d.planned)}</select></label>
      <label class="half"><span>Endar per match</span><select id="ends">${options(2, 10, d.ends)}</select></label>
      <label class="half"><span>Banor i hallen</span><select id="sheets">${options(MIN_SHEETS, MAX_SHEETS, d.sheets)}</select></label>
      ${slots > 1 ? `<p>${games} matcher på ${d.sheets} banor spelas i ${slots} pass per omgång.</p>` : ''}
      ${odd ? `<p>Med udda antal lag vilar ett lag varje omgång. Så räknas en frilott:</p>
        <label><span>Poäng</span><select data-bye="points">${options(0, 2, d.bye.points)}</select></label>
        <label><span>Endar</span><select data-bye="ends">${options(0, 10, d.bye.ends)}</select></label>
        <label><span>Stenar</span><select data-bye="stones">${options(0, 20, d.bye.stones)}</select></label>` : ''}</div></section>
    <section class="ice"><div class="top"><h2>Omgång 1</h2><button id="shuffle">Slumpa matcherna</button></div>
      <div class="lanes numbered">${bySlot(matches)}</div>
      <div class="next"><button class="primary" id="start">Starta turneringen</button><p class="err" id="err" role="alert"></p></div>
      ${rules()}</section></div>`;

  const keep = () => store(DRAFT, d);
  $('#name').oninput = (e) => { d.name = e.target.value; keep(); };
  $('#count').onchange = (e) => { d.count = +e.target.value; d.planned = Math.min(d.planned, d.count - 1); keep(); renderSetup(); $('#count').focus(); };
  $('#planned').onchange = (e) => { d.planned = +e.target.value; keep(); };
  $('#ends').onchange = (e) => { d.ends = +e.target.value; keep(); };
  $('#sheets').onchange = (e) => { d.sheets = +e.target.value; keep(); renderSetup(); $('#sheets').focus(); };
  $$('[data-bye]').forEach((el) => { el.onchange = () => { d.bye[el.dataset.bye] = +el.value; keep(); }; });
  const inputs = $$('[data-team]');
  inputs.forEach((el, i) => {
    el.oninput = () => { d.names[i] = el.value; el.removeAttribute('aria-invalid'); keep(); };
    el.onkeydown = (e) => { if (e.key === 'Enter') (inputs[i + 1] ?? $('#start')).focus(), e.preventDefault(); };
  });
  $('#shuffle').onclick = () => { d.names.splice(0, d.count, ...shuffle(d.names.slice(0, d.count))); keep(); renderSetup(); $('#shuffle').focus(); };
  $('#start').onclick = async () => {
    const names = d.names.slice(0, d.count).map((n) => n.trim());
    const low = names.map((n) => n.toLocaleLowerCase('sv'));
    const bad = names.map((n, i) => !n || low.indexOf(low[i]) !== i);
    inputs.forEach((el, i) => (bad[i] ? el.setAttribute('aria-invalid', 'true') : el.removeAttribute('aria-invalid')));
    if (bad.includes(true)) {
      $('#err').textContent = names.includes('') ? 'Fyll i namn på alla lag.' : 'Två lag har samma namn. Ge dem olika namn.';
      inputs[bad.indexOf(true)].focus(); return;
    }
    $('#start').disabled = true;
    if (!(await create(createTournament({ ...d, name: d.name.trim() || 'Curlingturnering', names, bye: { ...d.bye } })))) { const b = $('#start'); if (b) b.disabled = false; return; }
    Object.assign(draft, { name: '', names: Array(MAX_TEAMS).fill('') }); localStorage.removeItem(DRAFT);
  };
}

async function create(data) {
  try { const r = await api('POST', '/tournaments', { data }); go(`/t/${r.id}`); return true; } catch (e) { if (e.status === 401) { admin = false; askLogin(); } else problem(e); return false; }
}

function sheetTable() {
  const cols = Array.from({ length: t.sheets }, (_, i) => i + 1), past = sheetHistory(t);
  return `<details id="sheetuse"><summary>Banfördelning</summary><div><p>Så många gånger har varje lag spelat på varje bana, lottade omgångar inräknade.</p><div class="scroll"><table class="use">
    <thead><tr><th>Lag</th>${cols.map((c) => `<th>Bana ${c}</th>`).join('')}</tr></thead>
    <tbody>${t.teams.map((x, i) => `<tr><td>${esc(x.name)}</td>${cols.map((c) => `<td>${past[i].sheet[c] ?? '–'}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div></details>`;
}

const rules = () => `<details id="rules"><summary>Så räknas och lottas det</summary><ul>
  <li>Vinst ger 2 poäng, oavgjort 1 och förlust 0.</li>
  <li>Tabellen avgörs av poäng, sedan vunna endar och sedan antal stenar. Är allt lika avgör en lott som dras när turneringen startar.</li>
  <li>Nästa omgång möts ettan och tvåan, trean och fyran och så vidare. Har två lag redan mötts byts motståndare uppifrån och ned i tabellen.</li>
  <li>Returmöten lottas bara om det inte går att undvika.</li>
  <li>Banorna fördelas så att lagen byter bana så ofta det går. Räcker banorna inte till alla matcher spelas omgången i flera pass, och tidiga och sena pass fördelas också.</li>
  <li>En extra end avgör vem som vinner, men dess end och stenar räknas inte i tabellen.</li>
  <li>Vid udda antal lag vilar det lägst placerade laget som vilat minst antal gånger.</li></ul></details>`;

/* ---------- tournament ---------- */
const teamName = (id) => esc(t.teams[id].name);

function matchCard(m, i) {
  if (m.b === null) return `<div class="lane bye"><div class="end a">${house}<span class="name">${teamName(m.a)}</span></div><p>Frilott, ${t.bye.points} poäng</p></div>`;
  const end = (s) => `<div class="end ${s}" data-side="${s}">${house}<span class="name">${teamName(m[s])}</span></div>`;
  const plate = (k, s) => `<input class="plate ${k === 's' ? 'big' : ''}" data-f="${k}${s}" inputmode="numeric" maxlength="2" autocomplete="off" value="${m[k + s] ?? ''}" aria-label="${k === 'e' ? 'Endar' : 'Stenar'} ${teamName(m[s])}" ${admin ? '' : 'disabled'}>`;
  return `<div class="lane" data-match="${i}" role="group" aria-label="${m.sheet ? `Bana ${m.sheet}` : `Match ${i + 1}`}">${sign(m.sheet)}${end('a')}<div class="score">${plate('e', 'a')}${plate('s', 'a')}${plate('s', 'b')}${plate('e', 'b')}</div>${end('b')}
    <label class="extra" hidden><span>Lika antal stenar</span><select data-x ${admin ? '' : 'disabled'}>
      <option value="">Oavgjort</option><option value="a" ${m.x === 'a' ? 'selected' : ''}>${teamName(m.a)} vann extra end</option><option value="b" ${m.x === 'b' ? 'selected' : ''}>${teamName(m.b)} vann extra end</option></select></label>
    <p class="err" role="alert"></p></div>`;
}

function render() {
  view = Math.min(view, t.rounds.length - 1);
  const open = $$('details[open]').map((d) => d.id);
  document.title = `${t.name} – Stenkoll`;
  app.innerHTML = `
    <div class="hall"><header class="board title"><a class="back" href="/" data-link>Alla turneringar</a><h1>${esc(t.name)}</h1><p>${t.teams.length} lag, ${t.planned} omgångar, ${t.ends} endar per match${t.sheets ? `, ${t.sheets} banor` : ''}</p>${admin ? '<p id="status" role="status"></p>' : '<p>Sidan uppdateras automatiskt.</p>'}
      <div class="links"><button id="share">Kopiera länk</button><button id="print">Skriv ut</button><button id="totable" class="narrow">Till tabellen</button></div></header>
    <section class="ice"><div class="top"><h2>Omgång ${view + 1}</h2><div class="rounds" role="group" aria-label="Välj omgång">${Array.from({ length: t.planned }, (_, i) => (i < t.rounds.length
      ? `<button data-round="${i}" aria-pressed="${i === view}" aria-label="Omgång ${i + 1}">${i + 1}</button>` : `<span title="Inte lottad än">${i + 1}</span>`)).join('')}</div></div>
      <div class="lanes ${t.sheets ? 'numbered' : ''}"><div class="caps" aria-hidden="true"><div class="score"><span>Endar</span><span>Stenar</span><span>Stenar</span><span>Endar</span></div></div>${bySlot(t.rounds[view].map((m, i) => ({ sheet: m.sheet, slot: m.slot, html: matchCard(m, i) })))}</div>
      <div class="next" id="next"></div>
      ${admin ? `<details id="rename"><summary>Ändra namn</summary><div><label class="tname"><span>Turnering</span><input id="tname" maxlength="80" value="${esc(t.name)}"></label>
        <div class="names">${t.teams.map((x, i) => `<input data-rename="${i}" maxlength="40" value="${esc(x.name)}" aria-label="Namn på lag ${i + 1}">`).join('')}</div></div></details>
      <details id="manage"><summary>Ta bort turneringen</summary><div class="links"><button id="remove">Ta bort turneringen</button></div></details>` : ''}
      ${t.sheets ? sheetTable() : ''}${rules()}</section>
    <section class="board results" id="table" aria-label="Tabell"></section></div>`;

  $$('[data-round]').forEach((b) => { b.onclick = () => { view = +b.dataset.round; render(); $(`[data-round="${view}"]`).focus(); }; });
  $$('[data-match]').forEach((card) => {
    const m = t.rounds[view][+card.dataset.match];
    $$('[data-f]', card).forEach((el) => {
      el.onfocus = () => el.select();
      el.onkeydown = (e) => { if (e.key === 'Enter') { const all = $$('[data-f]'); (all[all.indexOf(el) + 1] ?? $('#draw') ?? el).focus(); } };
      el.oninput = () => { el.value = el.value.replace(/\D/g, ''); m[el.dataset.f] = el.value === '' ? null : +el.value; if (m.sa !== m.sb) { m.x = null; $('[data-x]', card).value = ''; } save(); refresh(); };
    });
    $('[data-x]', card).onchange = (e) => { m.x = e.target.value || null; save(); refresh(); };
  });
  $$('[data-rename]').forEach((el) => {
    el.onchange = () => {
      const n = el.value.trim(), i = +el.dataset.rename;
      if (!n || t.teams.some((x, j) => j !== i && x.name.toLocaleLowerCase('sv') === n.toLocaleLowerCase('sv'))) { el.value = t.teams[i].name; return toast('Namnet är tomt eller används redan.'); }
      t.teams[i].name = n; save(); render(); toast('Namnet är ändrat.');
    };
  });
  $('#totable').onclick = () => $('#table').scrollIntoView();
  $('#print').onclick = () => print();
  $('#share').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); toast('Länken är kopierad. Den som öppnar den kan följa turneringen live.'); } catch { toast('Webbläsaren tillät inte kopiering. Kopiera adressen högst upp i stället.'); }
  };
  if (admin) {
    $('#tname').onchange = (e) => { const n = e.target.value.trim(); if (!n) { e.target.value = t.name; return; } t.name = n; save(); render(); toast('Namnet är ändrat.'); };
    $('#remove').onclick = async () => {
      if (!(await ask(`Vill du ta bort ${t.name}? Den försvinner för alla.`, 'Ta bort'))) return;
      try { await api('DELETE', `/tournaments/${id}`); localStorage.removeItem(PENDING + id); dirty = false; go('/'); } catch (e) { if (e.status === 401) askLogin(); else problem(e); }
    };
  }
  for (const key of open) { const el = key && document.getElementById(key); if (el) el.open = true; }
  shape = shapeOf(t); setStatus(status);
  refresh();
}

/** Updates everything that depends on results, without touching the inputs being typed in. */
function refresh() {
  for (const card of $$('[data-match]')) {
    const m = t.rounds[view][+card.dataset.match], c = checkMatch(m, t.ends), done = c.status === 'done';
    card.classList.toggle('done', done);
    $('.err', card).textContent = c.msg ?? '';
    $('.extra', card).hidden = !(done && m.sa === m.sb);
    for (const s of ['a', 'b']) $(`[data-side=${s}]`, card).classList.toggle('won', done && winner(m) === s);
    for (const s of ['a', 'b']) $(`[data-side=${s}]`, card).classList.toggle('lost', done && winner(m) === (s === 'a' ? 'b' : 'a'));
  }
  const rows = standings(t), n = t.rounds.length, last = roundDone(t, t.rounds[n - 1]), over = last && n >= t.planned;
  const left = (r) => r.filter((m) => !['done', 'bye'].includes(checkMatch(m, t.ends).status)).length;
  const lots = rows.some((r) => r.byLot && r.played + r.byes);
  $('#table').innerHTML = `<table><thead><tr><th><span title="Placering">#</span></th><th>${over && t.rounds.every((r) => roundDone(t, r)) ? 'Slutställning' : 'Lag'}</th>${[['V', 'Vinster'], ['O', 'Oavgjorda'], ['F', 'Förluster']].map(([a, b]) => `<th class="minor"><abbr title="${b}">${a}</abbr></th>`).join('')}<th>Poäng</th><th>Endar</th><th>Stenar</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${r.rank}</td><td>${esc(r.name)}${r.byLot && r.played + r.byes ? ' <span class="lot">(lott)</span>' : ''}</td><td class="minor">${r.w}</td><td class="minor">${r.d}</td><td class="minor">${r.l}</td><td class="pts">${r.points}</td><td>${r.ends}</td><td>${r.stones}</td></tr>`).join('')}</tbody></table>
    ${lots ? '<p class="note">(lott) betyder att lagen är helt lika och att placeringen avgjorts med lott.</p>' : ''}`;

  const box = $('#next');
  if (!admin) { box.innerHTML = over && t.rounds.every((r) => roundDone(t, r)) ? `<strong>${esc(rows[0].name)} vinner turneringen</strong>` : ''; return; }
  if (view < n - 1) { box.innerHTML = '<p>Rättar du ett resultat här ändras tabellen, men omgångar som redan är lottade ligger kvar.</p>'; return; }
  const open = t.rounds.reduce((a, r) => a + left(r), 0), more = n < t.teams.length - 1;
  box.innerHTML = `${over && !open ? `<strong>${esc(rows[0].name)} vinner turneringen</strong>` : ''}
    ${more ? `<button id="draw" class="${over ? '' : 'primary'}" ${open ? 'disabled' : ''}>${over ? 'Lägg till en omgång' : `Lotta omgång ${n + 1}`}</button>` : ''}
    ${open ? `<p>${open === 1 ? '1 match saknar' : `${open} matcher saknar`} ett giltigt resultat.</p>` : ''}
    ${n > 1 ? `<button id="undo">Ångra lottningen av omgång ${n}</button>` : ''}`;
  if (more) $('#draw').onclick = () => { t.rounds.push(drawRound(t)); t.planned = Math.max(t.planned, t.rounds.length); view = t.rounds.length - 1; save(); render(); scrollTo(0, 0); };
  if (n > 1) $('#undo').onclick = async () => {
    const used = t.rounds[n - 1].some((m) => !['empty', 'bye'].includes(checkMatch(m, t.ends).status));
    if (used && !(await ask(`Resultaten i omgång ${n} tas bort. Vill du ångra lottningen?`, 'Ångra lottningen'))) return;
    t.rounds.pop(); view = t.rounds.length - 1; save(); render();
  };
}

/* ---------- routing ---------- */
function go(path) { if (path !== location.pathname) history.pushState(null, '', path); route(); scrollTo(0, 0); }

async function route() {
  if (dirty) flush();
  const path = location.pathname, next = /^\/t\/([0-9a-f]{10})$/.exec(path)?.[1] ?? null;
  clearTimeout(saveTimer);
  id = next; t = null; base = null; dirty = false; status = 'saved'; document.title = 'Stenkoll – curlingturneringar';
  if (path === '/ny') { if (admin) return renderSetup(); history.replaceState(null, '', '/'); await renderHome(); return askLogin(); }
  if (!next) return renderHome();
  let r;
  try { r = await api('GET', `/tournaments/${next}`); } catch (e) {
    if (id !== next) return;
    app.innerHTML = `<section class="ice"><h2>${e.status === 404 ? 'Turneringen finns inte' : 'Ingen kontakt med servern'}</h2><p class="links">${e.status === 404 ? '' : '<button id="again">Försök igen</button>'}<a class="back dark" href="/" data-link>Alla turneringar</a></p></section>`;
    if ($('#again')) $('#again').onclick = route;
    return;
  }
  if (id !== next) return;
  t = r.data; base = clone(r.data); version = r.version;
  const left = admin ? load(PENDING + next) : null;
  if (left) {
    try { t = mergeTournament(parseTournament(left.base), parseTournament(left.data), r.data); } catch { /* unusable copy */ }
    localStorage.removeItem(PENDING + next);
  }
  view = t.rounds.length - 1; render();
  if (!same(t, base)) { save(0); toast('Ändringar som inte hann sparas förra gången har lagts till.'); }
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
  e.preventDefault(); go(a.getAttribute('href'));
});
addEventListener('popstate', route);
addEventListener('online', flush);
document.addEventListener('visibilitychange', () => (document.hidden ? flush() : poll()));

const d = load(DRAFT);
if (d && Array.isArray(d.names) && d.names.length === MAX_TEAMS && d.names.every((n) => typeof n === 'string') && d.bye && d.count >= MIN_TEAMS && d.count <= MAX_TEAMS) draft = { ...draft, ...d };
try { admin = (await api('GET', '/me')).admin; } catch { /* shown by route */ }
route();
