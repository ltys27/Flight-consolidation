/* CUP Debrief PWA — vanilla JS, localStorage, no build step.
   Two flows: Prepare (before a flight, card deck) and Debrief (after, wizard).
   Data: { version, settings:{graduateAfter}, items:{id:{...}}, sectors:[{...}] }
   Recall rule: an item graduates after N consecutive HITs and comes back on a MISS. */
'use strict';

const KEY = 'cup-debrief-v1';
const APP_VERSION = '27';
const BASE = 'SIN';
const TYPES = { A: 'habit', B: 'trigger', C: 'knowledge', D: 'briefing' };
const PHASES = ['general', 'preflight', 'prelims', 'cockpit-prep', 'box-setup', 'briefing', 'cc-briefing', 'fuel',
  'pushback', 'start', 'taxi-out', 'taxi', 'takeoff', 'climb', 'cruise', 'descent', 'approach', 'landing',
  'vacate', 'taxi-in', 'parking'];
const AIRPORTS = { SIN: 'WSSS', DPS: 'WADD', CJB: 'VOCB', PEN: 'WMKP', HAK: 'ZJHK', SRG: 'WARS', HKT: 'VTSP', TRZ: 'VOTR' };
const CITY = { DPS: 'Denpasar', CJB: 'Coimbatore', PEN: 'Penang', HAK: 'Haikou', SRG: 'Semarang', HKT: 'Phuket', TRZ: 'Tiruchirappalli' };
const PHASE_LABEL = { preflight: 'Preflight', prelims: 'Prelims', 'cc-briefing': 'CC briefing', 'cockpit-prep': 'Cockpit prep', 'box-setup': 'Box setup', fuel: 'Fuel decision', briefing: 'Takeoff briefing', pushback: 'Pushback onwards', start: 'Start', 'taxi-out': 'Taxi out', taxi: 'Taxi', takeoff: 'Takeoff', climb: 'Climb', cruise: 'Cruise', descent: 'Descent', approach: 'Approach', landing: 'Landing', vacate: 'Vacation', 'taxi-in': 'Taxi in', parking: 'Parking', general: 'General' };
const PHASE_ORDER = ['preflight', 'prelims', 'cc-briefing', 'cockpit-prep', 'box-setup', 'fuel', 'briefing', 'pushback', 'start', 'taxi-out', 'taxi', 'takeoff', 'climb', 'cruise', 'descent', 'approach', 'landing', 'vacate', 'taxi-in', 'parking', 'general'];
// headings shown on the debrief form (the ones in the sector notes); other phases appear when they hold items
const NOTE_PHASES = ['preflight', 'prelims', 'cc-briefing', 'cockpit-prep', 'box-setup', 'briefing', 'pushback', 'takeoff', 'climb', 'cruise', 'descent', 'landing', 'vacate', 'parking', 'general'];
function groupByPhase(list) {
  const g = new Map(); for (const ph of PHASE_ORDER) g.set(ph, []);
  for (const x of list) (g.get(PHASES.includes(x.item.phase) ? x.item.phase : 'general') || g.get('general')).push(x);
  return [...g].filter(([, v]) => v.length);
}
const CATS = { missed: 'Things I missed', technique: 'Technique improvement', knowledge: 'New knowledge', station: 'Station specific', instructor: 'Instructor wants' };
const catOf = l => l.cat || (l.dest ? 'station' : l.type === 'C' ? 'technique' : 'missed');
const CONDITIONS = ['tailwind', 'crosswind', 'wet', 'mel', 'load sheet', 'tobt', 'seto', 'notoc', 'cb', 'icing', 'night', 'slot'];

// ============================================================ store
let loadError = '';
let S = load();
function blank() { return { version: 1, settings: { graduateAfter: 2 }, items: {}, sectors: [] }; }
function load() {
  const raw = localStorage.getItem(KEY);
  try { if (raw) return normalize(JSON.parse(raw)); } catch (e) { console.error('load failed', e); try { localStorage.setItem(KEY + '-broken-' + Date.now(), raw); } catch {} loadError = e.message; }
  return blank();
}
function normalize(d) {
  d = Object.assign(blank(), d || {});
  d.settings = Object.assign({ graduateAfter: 2 }, d.settings || {});
  d.items = d.items || {};
  d.sectors = (d.sectors || []).map(s => Object.assign({ recall: {}, logs: [], conditions: [], emphasis: '', next: '' }, s));
  for (const s of d.sectors) if (s.emphasis && s.emphasis.trim()) {
    for (const line of s.emphasis.split('\n').map(x => x.trim()).filter(Boolean)) s.logs.push({ id: uid(), itemId: null, cat: 'instructor', type: 'C', phase: 'general', text: line, good: false, dest: false });
    s.emphasis = '';
  }
  d.sectors.sort(bySeq);
  for (const i of Object.values(d.items)) { // older versions stored a sector number
    for (const [old, nw] of [['manualRetiredAt', 'manualRetiredSeq'], ['manualActiveAt', 'manualActiveSeq']]) {
      if (typeof i[old] === 'number') { const s = d.sectors.find(x => x.number === i[old] - 1); i[nw] = (s ? seq(s) : '') + '~'; delete i[old]; }
    }
  }
  return d;
}
function seq(s) { return `${s.date || ''}|${String(s.number || 0).padStart(4, '0')}`; }
function bySeq(a, b) { return seq(a) < seq(b) ? -1 : seq(a) > seq(b) ? 1 : 0; }
/** Sequence key of the flight an item was created on ('' = before everything). */
function createdSeq(item) { const s = item.createdSectorId ? S.sectors.find(x => x.id === item.createdSectorId) : S.sectors.find(x => x.number === item.createdSector); return s ? seq(s) : ''; }
const clean = (k, v) => k.startsWith('_') ? undefined : v;
const serial = d => JSON.stringify(d, clean);
let hashes = {};
const hashOf = o => JSON.stringify(o, (k, v) => k === 'updatedAt' || k.startsWith('_') ? undefined : v);
/** Remember current content so the next save() only stamps what actually changed. */
function primeHashes() { hashes = {}; for (const s of S.sectors) hashes['s:' + s.id] = hashOf(s); for (const i of Object.values(S.items)) hashes['i:' + i.id] = hashOf(i); hashes.settings = hashOf(S.settings); }
function stamp() {
  const now = Date.now(), seen = new Set(); S.deleted = S.deleted || {};
  for (const s of S.sectors) { const k = 's:' + s.id, h = hashOf(s); seen.add(k); if (hashes[k] !== h) { s.updatedAt = now; hashes[k] = h; } }
  for (const i of Object.values(S.items)) { const k = 'i:' + i.id, h = hashOf(i); seen.add(k); if (hashes[k] !== h) { i.updatedAt = now; hashes[k] = h; } }
  for (const k of Object.keys(hashes)) if (k !== 'settings' && !seen.has(k)) { S.deleted[k] = now; delete hashes[k]; }
  if (hashes.settings !== hashOf(S.settings)) { S.settingsAt = now; hashes.settings = hashOf(S.settings); }
}
primeHashes();
function save() { stamp(); try { localStorage.setItem(KEY, serial(S)); } catch (e) { toast('Could not save: ' + e.message); } scheduleSync(); }
function uid() { return Math.random().toString(36).slice(2, 10); }
const slugify = t => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').split('-').slice(0, 5).join('-') || 'item';

// ============================================================ derived
function eventFor(item, sec) {
  let ev = null;
  for (const l of sec.logs) if (l.itemId === item.id) ev = l.good ? (ev || 'HIT') : 'MISS';
  if (ev === 'MISS') return ev;
  const r = sec.recall[item.id];
  if (r === 'MISS') return 'MISS';
  if (r === 'HIT' || ev === 'HIT') return 'HIT';
  return null;
}
const debriefed = sec => Object.keys(sec.recall).length > 0 || sec.logs.length > 0 || !!sec.done;
function history(item, sectors = S.sectors) {
  const n = S.settings.graduateAfter;
  const out = { events: [], misses: 0, streak: 0, status: 'active', lastMiss: null };
  let retired = false, mr = item.manualRetiredSeq || null, ma = item.manualActiveSeq || null;
  const applyMarkers = upTo => { // markers sit between flights; apply those that fall before `upTo`
    if (mr && (upTo === null || mr < upTo)) { retired = true; mr = null; }
    if (ma && (upTo === null || ma < upTo)) { retired = false; out.streak = 0; ma = null; }
  };
  for (const sec of sectors) {
    if (seq(sec) < createdSeq(item) || !debriefed(sec)) continue;
    applyMarkers(seq(sec));
    const ev = eventFor(item, sec);
    out.events.push({ sector: sec, ev });
    if (ev === 'MISS') { out.misses++; out.streak = 0; out.lastMiss = sec.number; retired = false; }
    else if (ev === 'HIT') { out.streak++; if (!retired && out.streak >= n) retired = true; }
    else if (!retired) out.streak = 0;
  }
  applyMarkers(null);
  out.status = retired ? 'retired' : 'active';
  return out;
}
const markSeq = () => (S.sectors.filter(debriefed).map(seq).sort().at(-1) || '') + '~';
const withHistory = (sectors = S.sectors) => Object.values(S.items).filter(i => i.recall !== false).map(i => ({ item: i, h: history(i, sectors) }));
const rank = (a, b) => b.h.misses - a.h.misses || (b.h.lastMiss || 0) - (a.h.lastMiss || 0) || a.item.title.localeCompare(b.item.title);
const activeItems = (sectors = S.sectors) => withHistory(sectors).filter(x => x.h.status === 'active').sort(rank);
/** Recall list as it stood before this sector (so the current sector's scores don't reorder it). */
function listFor(sec) {
  const before = S.sectors.filter(s => seq(s) < seq(sec));
  const list = activeItems(before).filter(x => createdSeq(x.item) < seq(sec));
  for (const id of Object.keys(sec.recall)) if (!list.some(x => x.item.id === id) && S.items[id]) list.push({ item: S.items[id], h: history(S.items[id], before) });
  return list;
}
function sectorMisses(sec) {
  const ids = new Set(); for (const l of sec.logs) if (l.itemId && !l.good) ids.add(l.itemId);
  for (const [id, r] of Object.entries(sec.recall)) if (r === 'MISS') ids.add(id);
  return ids.size;
}
function sectorScored(sec) { const v = Object.values(sec.recall); return { hits: v.filter(x => x === 'HIT').length, scored: v.length }; }
const dest = sec => sec.route.split('-').pop();
/** B items (if-thens) relevant to a sector: all triggers, matched ones first. */
function ifThens(sec) {
  const keys = new Set([...sec.conditions.map(c => c.toLowerCase()), dest(sec).toLowerCase(), (AIRPORTS[dest(sec)] || '').toLowerCase(), (CITY[dest(sec)] || '').toLowerCase()]);
  const all = Object.values(S.items).filter(i => i.type === 'B');
  const score = i => [...keys].filter(k => k && (i.title.toLowerCase().includes(k) || (i.cue || '').toLowerCase().includes(k))).length;
  return all.map(i => ({ i, s: score(i) })).sort((a, b) => b.s - a.s).map(x => x.i);
}
function destFacts(sec) {
  const d = dest(sec);
  return S.sectors.filter(s => s.id !== sec.id && dest(s) === d).flatMap(s => s.logs.filter(l => l.dest).map(l => ({ text: l.text, sector: s.number })));
}
function splitWhen(text) {
  const m = text.match(/^(?:when|if)?\s*(.+?)\s*(?:->|→|=>|\bthen\b)\s*(.+)$/i);
  return m ? [m[1], m[2]] : [text, ''];
}

// ============================================================ ui helpers
const view = document.getElementById('view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const h = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? vals[i] : ''), '');
const fmtDate = d => { const x = new Date(d + 'T00:00'); return isNaN(x) ? d : x.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }); };
let undoFn = null;
function toast(msg, undo) {
  const t = document.getElementById('toast'); undoFn = undo || null;
  t.innerHTML = esc(msg) + (undo ? ' <button id="undo">Undo</button>' : ''); t.hidden = false;
  if (undo) t.querySelector('#undo').onclick = () => { undoFn(); undoFn = null; t.hidden = true; rerender(); };
  clearTimeout(t._t); t._t = setTimeout(() => { t.hidden = true; }, undo ? 4000 : 1600);
}
function strip(hist, n = 5) {
  return '<span class="strip">' + hist.events.slice(-n).map(e => `<span class="cell ${e.ev === 'MISS' ? 'X' : e.ev === 'HIT' ? 'H' : ''}">${e.ev === 'MISS' ? '✕' : e.ev === 'HIT' ? '✓' : '·'}</span>`).join('') + '</span>';
}
function meta(x) {
  return `<div class="meta"><span class="badge ${x.item.type}">${x.item.type}</span><span>${esc(x.item.phase)}</span><span class="miss-n">${x.h.misses}✕</span>${x.h.streak ? `<span class="streak">${x.h.streak} in a row</span>` : ''}${strip(x.h)}</div>`;
}
/** Swipe-left-to-reveal-action on a list row. action(): returns undo fn or nothing. */
function swipeRow(li, label, action, cls = 'del') {
  const inner = li.firstElementChild; let x0 = null, dx = 0, drag = false;
  const act = document.createElement('div'); act.className = 'swipe-act ' + cls; act.textContent = label; li.appendChild(act);
  li.classList.add('swipe');
  for (const a of [inner, ...inner.querySelectorAll('a')]) if (a.tagName === 'A') { a.draggable = false; a.addEventListener('dragstart', e => e.preventDefault()); }
  const reset = () => { inner.style.transition = 'transform .18s'; inner.style.transform = ''; act.classList.remove('arm'); };
  li.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' && e.button !== 0) return; x0 = e.clientX; dx = 0; drag = false; inner.style.transition = 'none'; });
  li.addEventListener('pointermove', e => {
    if (x0 === null) return; dx = e.clientX - x0;
    if (!drag && Math.abs(dx) > 8) { drag = true; li.setPointerCapture(e.pointerId); }
    if (drag) { inner.style.transform = `translateX(${Math.min(0, dx)}px)`; act.classList.toggle('arm', dx < -90); }
  });
  const end = () => { if (x0 === null) return; const fire = dx < -90; x0 = null; if (fire) { inner.style.transform = 'translateX(-110%)'; setTimeout(() => action(), 120); } else reset(); };
  li.addEventListener('pointerup', end); li.addEventListener('pointercancel', end);
  li.addEventListener('click', e => { if (drag) { e.preventDefault(); e.stopPropagation(); } }, true);
  act.onclick = () => action();
}
/** Swipe left to reveal a strip of actions; tap one to act, tap elsewhere to close. */
let openSwipe = null;
function swipeActions(li, actions) {
  const inner = li.firstElementChild; let x0 = null, y0 = null, dx = 0, drag = false, open = false, horiz = null;
  const strip = document.createElement('div'); strip.className = 'swipe-acts';
  strip.innerHTML = actions.map((a, i) => `<button type="button" class="${a.cls || ''}" data-i="${i}">${a.label}</button>`).join('');
  li.appendChild(strip); li.classList.add('swipe');
  const W = strip.children.length * 72;
  for (const a of [inner, ...inner.querySelectorAll('a')]) if (a.tagName === 'A') { a.draggable = false; a.addEventListener('dragstart', e => e.preventDefault()); }
  const snap = o => { open = o; inner.style.transition = 'transform .18s'; inner.style.transform = o ? `translateX(-${W}px)` : ''; if (o) { if (openSwipe && openSwipe !== close) openSwipe(); openSwipe = close; } else if (openSwipe === close) openSwipe = null; };
  const close = () => snap(false);
  li.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' && e.button !== 0) return; x0 = e.clientX; y0 = e.clientY; dx = 0; drag = false; horiz = null; inner.style.transition = 'none'; });
  li.addEventListener('pointermove', e => {
    if (x0 === null) return; dx = e.clientX - x0; const dy = e.clientY - y0;
    if (horiz === null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) horiz = Math.abs(dx) > Math.abs(dy);
    if (!horiz) return;
    if (!drag) { drag = true; li.setPointerCapture(e.pointerId); }
    const base = open ? -W : 0; inner.style.transform = `translateX(${Math.max(-W - 20, Math.min(0, base + dx))}px)`;
  });
  const end = () => { if (x0 === null) return; const base = open ? -W : 0; x0 = null; if (drag) snap(base + dx < -W / 2); };
  li.addEventListener('pointerup', end); li.addEventListener('pointercancel', end);
  inner.addEventListener('click', e => { if (drag || open) { e.preventDefault(); e.stopPropagation(); if (open) close(); } }, true);
  strip.querySelectorAll('button').forEach(b => b.onclick = e => { e.stopPropagation(); close(); actions[+b.dataset.i].fn(); });
}
document.addEventListener('pointerdown', e => { if (openSwipe && !e.target.closest('li.swipe')) openSwipe(); });
/** Replace a line with an in-place editor. */
function editLine(li, log, sec, after) {
  const inner = li.firstElementChild; const cats = Object.keys(CATS);
  inner.innerHTML = `<form class="editline stack"><textarea rows="2">${esc(log.text)}</textarea>
    <div class="row"><select name="cat">${cats.map(c => `<option value="${c}" ${catOf(log) === c ? 'selected' : ''}>${CATS[c]}</option>`).join('')}</select>${catOf(log) === 'missed' ? `<select name="phase">${PHASE_ORDER.map(ph => `<option value="${ph}" ${ph === log.phase ? 'selected' : ''}>${PHASE_LABEL[ph]}</option>`).join('')}</select>` : ''}</div>
    <div class="row"><button type="button" class="btn small" data-x="cancel">Cancel</button><button type="submit" class="btn small primary grow">Save</button></div></form>`;
  const f = inner.querySelector('form'); f.querySelector('textarea').focus();
  f.querySelector('[data-x=cancel]').onclick = () => after();
  f.onsubmit = e => {
    e.preventDefault(); const text = f.querySelector('textarea').value.trim(); if (!text) return;
    const cat = f.cat.value, was = catOf(log);
    log.text = text; if (f.phase) log.phase = f.phase.value;
    if (cat !== was) {
      if (was === 'missed' && log.itemId) { // leaving the recall list: unlink (item stays unless it has no other lines)
        const id = log.itemId; log.itemId = null; delete sec.recall[id];
        if (!S.sectors.some(s => s.logs.some(o => o !== log && o.itemId === id))) delete S.items[id];
      }
      log.cat = cat; log.dest = cat === 'station'; log.type = cat === 'missed' ? 'A' : 'C';
      if (cat === 'missed') { let iid = slugify(text); while (S.items[iid]) iid = slugify(text) + '-' + uid().slice(0, 3); S.items[iid] = { id: iid, title: text, type: 'A', phase: log.phase || 'general', cue: '', recall: true, createdSector: sec.number, createdSectorId: sec.id }; log.itemId = iid; }
    } else if (log.itemId && S.items[log.itemId] && S.items[log.itemId].title !== text && (S.items[log.itemId].createdSectorId === sec.id || S.items[log.itemId].createdSector === sec.number)) S.items[log.itemId].title = text;
    save(); after(); toast('Saved');
  };
}
function deleteLine(sec, log, after) {
  const i = sec.logs.indexOf(log); sec.logs.splice(i, 1); let removed = null;
  if (log.itemId && S.items[log.itemId] && (S.items[log.itemId].createdSectorId === sec.id || S.items[log.itemId].createdSector === sec.number) && !S.sectors.some(s => s.logs.some(o => o.itemId === log.itemId))) { removed = S.items[log.itemId]; delete S.items[log.itemId]; }
  save(); after(); toast('Deleted', () => { sec.logs.splice(i, 0, log); if (removed) S.items[removed.id] = removed; save(); });
}

/** Swipeable card: right = yes, left = no. */
function swipeCard(card, onRight, onLeft) {
  let x0 = null, dx = 0, drag = false;
  card.addEventListener('pointerdown', e => { x0 = e.clientX; dx = 0; drag = false; card.style.transition = 'none'; });
  card.addEventListener('pointermove', e => {
    if (x0 === null) return; dx = e.clientX - x0;
    if (!drag && Math.abs(dx) > 6) { drag = true; card.setPointerCapture(e.pointerId); }
    if (drag) { card.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`; card.classList.toggle('to-hit', dx > 60); card.classList.toggle('to-miss', dx < -60); }
  });
  const end = () => {
    if (x0 === null) return; x0 = null;
    if (dx > 100) { card.style.transition = 'transform .2s'; card.style.transform = 'translateX(120%) rotate(12deg)'; setTimeout(onRight, 160); }
    else if (dx < -100) { card.style.transition = 'transform .2s'; card.style.transform = 'translateX(-120%) rotate(-12deg)'; setTimeout(onLeft, 160); }
    else { card.style.transition = 'transform .2s'; card.style.transform = ''; card.classList.remove('to-hit', 'to-miss'); }
  };
  card.addEventListener('pointerup', end); card.addEventListener('pointercancel', end);
}

// ============================================================ read aloud (on-device speech, works offline)
const speech = { lines: [], idx: 0, state: 'idle', bar: null };
const VOICE_KEY = 'cup-debrief-voice'; // per device: the phone and the iPad can have different voices installed
function voiceFor() {
  const vs = speechSynthesis.getVoices(); if (!vs.length) return null;
  const want = localStorage.getItem(VOICE_KEY);
  if (want) { const v = vs.find(v => v.voiceURI === want || v.name + '|' + v.lang === want); if (v) return v; }
  for (const lang of ['en-SG', 'en_SG', 'en-GB', 'en-AU', 'en-IN', 'en-US']) { const v = vs.find(v => v.lang.replace('_', '-') === lang.replace('_', '-')); if (v) return v; }
  return vs.find(v => v.lang.startsWith('en')) || vs[0];
}
function voiceOptions() {
  const vs = speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().startsWith('en')).sort((a, b) => (a.lang + a.name).localeCompare(b.lang + b.name));
  const cur = voiceFor();
  const region = l => ({ SG: 'Singapore', GB: 'UK', AU: 'Australia', IN: 'India', US: 'US', IE: 'Ireland', ZA: 'South Africa', NZ: 'New Zealand' })[l.replace('_', '-').split('-')[1]] || l;
  return vs.map(v => `<option value="${esc(v.voiceURI)}" ${cur && v.voiceURI === cur.voiceURI ? 'selected' : ''}>${esc(v.name)} — English (${region(v.lang)})</option>`).join('');
}
function speakLine() {
  if (speech.state !== 'playing') return;
  if (speech.idx >= speech.lines.length) { stopSpeech(); return; }
  const line = speech.lines[speech.idx];
  document.querySelectorAll('.speaking').forEach(e => e.classList.remove('speaking'));
  if (line.el) { line.el.classList.add('speaking'); line.el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  const u = new SpeechSynthesisUtterance(line.text);
  u.rate = +(S.settings.rate || 1); const v = voiceFor(); if (v) u.voice = v; u.lang = v ? v.lang : 'en-GB';
  u.onend = () => { if (speech.state === 'playing') { speech.idx++; speakLine(); } };
  u.onerror = e => { if (e.error !== 'interrupted' && e.error !== 'canceled') { toast('Speech failed: ' + e.error); stopSpeech(); } };
  speechSynthesis.speak(u);
  updateBar();
}
function startSpeech(lines) {
  if (!('speechSynthesis' in window)) { toast('No speech on this device'); return; }
  speechSynthesis.cancel(); speech.lines = lines; speech.idx = 0; speech.state = 'playing'; speakLine();
}
function pauseSpeech() { if (speech.state === 'playing') { speech.state = 'paused'; speechSynthesis.cancel(); updateBar(); } }
function resumeSpeech() { if (speech.state === 'paused') { speech.state = 'playing'; speakLine(); } }
function skipSpeech(n) { if (speech.state === 'idle') return; speechSynthesis.cancel(); speech.idx = Math.max(0, speech.idx + n); if (speech.state === 'playing') speakLine(); else updateBar(); }
function stopSpeech() { speech.state = 'idle'; speech.idx = 0; if ('speechSynthesis' in window) speechSynthesis.cancel(); document.querySelectorAll('.speaking').forEach(e => e.classList.remove('speaking')); updateBar(); }
function updateBar() {
  const b = document.getElementById('readbar'); if (!b) return;
  const n = speech.lines.length, i = Math.min(speech.idx + 1, n);
  b.querySelector('.rb-state').textContent = speech.state === 'idle' ? '' : `${i} / ${n}`;
  b.querySelector('#rb-play').textContent = speech.state === 'playing' ? '⏸' : '▶';
  b.classList.toggle('on', speech.state !== 'idle');
}
/** Headings and lines on the page, in order, for reading aloud. */
function collectLines(root) {
  const out = [];
  root.querySelectorAll('h2, .t').forEach(el => {
    if (el.closest('#readbar')) return;
    const text = el.textContent.replace(/\s+/g, ' ').trim(); if (!text) return;
    out.push({ text: el.tagName === 'H2' ? text.replace(/·/g, ',') + '.' : text, el });
  });
  return out;
}
/** Render the read-aloud bar; collect() returns [{text, el}] from the current page. */
function readBar(collect) {
  const rate = S.settings.rate || 1;
  const html = `<div class="readbar" id="readbar"><button class="btn small" id="rb-play" title="read aloud">▶</button><button class="btn small" id="rb-back" title="previous">⏮</button><button class="btn small" id="rb-next" title="next">⏭</button><button class="btn small" id="rb-stop" title="stop">⏹</button><span class="rb-state muted"></span><select id="rb-rate" title="speed">${[0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2].map(r => `<option value="${r}" ${r == rate ? 'selected' : ''}>${r}×</option>`).join('')}</select></div>`;
  setTimeout(() => {
    const b = document.getElementById('readbar'); if (!b) return;
    b.querySelector('#rb-play').onclick = () => { if (speech.state === 'playing') pauseSpeech(); else if (speech.state === 'paused') resumeSpeech(); else startSpeech(collect()); };
    b.querySelector('#rb-back').onclick = () => skipSpeech(-1); b.querySelector('#rb-next').onclick = () => skipSpeech(1); b.querySelector('#rb-stop').onclick = stopSpeech;
    b.querySelector('#rb-rate').onchange = e => { S.settings.rate = +e.target.value; save(); if (speech.state === 'playing') { speechSynthesis.cancel(); speakLine(); } };
    updateBar();
  }, 0);
  return html;
}
window.addEventListener('hashchange', () => stopSpeech());

// ============================================================ router
window.addEventListener('hashchange', render);
// tap a clamped title to show the whole thing (titles inside links open their page instead)
document.addEventListener('click', e => { const el = e.target.closest('.t'); if (el && !el.closest('a, button, form')) el.classList.toggle('open'); });
/** Re-render the current view without losing the scroll position. */
function rerender() { const y = window.scrollY; render(); window.scrollTo(0, y); }
window.addEventListener('load', () => { render(); initPWA(); if (loadError) alert('Your saved data could not be read (' + loadError + '). A copy was kept in this browser. Export it from the gear screen and send it to me before logging anything.'); });
const scrollMemo = {}; let curHash = location.hash, itemFrom = '#/items';
function render() {
  if (curHash !== location.hash) { scrollMemo[curHash] = window.scrollY; if (/^#\/(items|library)/.test(curHash) && /^#\/item\//.test(location.hash)) itemFrom = curHash; curHash = location.hash; }
  const [path, a1, a2] = location.hash.replace(/^#\/?/, '').split('/');
  const tab = { '': 'home', home: 'home', plan: 'home', prepare: 'home', debrief: 'home', sector: 'home', items: 'items', item: 'items', library: 'library', trends: 'trends', settings: 'settings' }[path] || 'home';
  document.querySelectorAll('.tabs a').forEach(a => a.classList.toggle('active', a.dataset.tab === tab));
  const routes = { '': vHome, home: vHome, plan: vPlan, prepare: vPrepare, debrief: vDebrief, sector: vSector, items: vItems, item: vItem, library: vLibrary, trends: vTrends, settings: vSettings };
  (routes[path] || vHome)(a1, a2);
  // lists remember where you were; everything else opens at the top
  window.scrollTo(0, /^#\/(items|library)/.test(location.hash) ? (scrollMemo[location.hash] || 0) : 0);
}

// ============================================================ home
function vHome() {
  const last = S.sectors.at(-1);
  const next = last && !debriefed(last) ? last : null;
  const past = S.sectors.filter(s => s !== next).reverse();
  const focus = activeItems().slice(0, 3);
  view.innerHTML = h`
    ${next ? `<section class="hero">
      <div class="muted">Next flight</div>
      <h1 class="m0">${next.number}. ${esc(next.route)}</h1>
      <div class="muted">${fmtDate(next.date)} · ${esc(next.instructor || 'no instructor')}${next.conditions.length ? ' · ' + esc(next.conditions.join(', ')) : ''}</div>
      <div class="actions"><a class="btn primary big" href="#/prepare/${next.id}">☰ Review</a><a class="btn big" href="#/debrief/${next.id}">✓ Debrief</a></div>
      <a class="muted" href="#/plan/${next.id}">Edit flight</a>
    </section>` : `<section class="hero">
      <div class="muted">${last ? `Last flight S${last.number} ${esc(last.route)} debriefed` : 'No flights yet'}</div>
      <h1 class="m0">Plan the next flight</h1>
      <div class="actions"><a class="btn primary big" href="#/plan">+ New flight</a></div>
    </section>`}
    <section class="card">
      <div class="row between"><h2 class="m0">Focus 3</h2><a href="#/items" class="muted">${activeItems().length} on recall ›</a></div>
      <ol class="focus">${focus.map(x => `<li><a href="#/item/${x.item.id}"><div class="t">${esc(x.item.title)}</div>${x.item.cue ? `<div class="cue">when ${esc(x.item.cue)}</div>` : ''}${meta(x)}</a></li>`).join('') || '<li class="empty">Nothing on the list yet.</li>'}</ol>
    </section>
    ${past.length ? '<h2>History <span class="muted">swipe left to delete</span></h2>' : ''}
    <ul class="list card sectors" id="hist">${past.map(s => { const sc = sectorScored(s); return `<li data-id="${s.id}"><a href="#/sector/${s.id}"><div class="row between"><b>${s.number}. ${esc(s.route)}</b><span class="muted">${fmtDate(s.date)}</span></div><div class="meta"><span>${esc(s.instructor || '—')}</span><span class="miss-n">${sectorMisses(s)}✕</span>${sc.scored ? `<span class="hit-n">${sc.hits}/${sc.scored} hit</span>` : ''}${!debriefed(s) ? '<span class="todo">not debriefed</span>' : ''}</div></a></li>`; }).join('')}</ul>`;
  view.querySelectorAll('#hist li').forEach(li => swipeRow(li, 'Delete', () => deleteSector(li.dataset.id)));
}
function deleteSector(id) {
  const i = S.sectors.findIndex(s => s.id === id); if (i < 0) return;
  const [sec] = S.sectors.splice(i, 1); save(); rerender();
  toast(`Deleted S${sec.number} ${sec.route}`, () => { S.sectors.splice(i, 0, sec); S.sectors.sort(bySeq); save(); });
}

// ============================================================ plan (new / edit flight)
function vPlan(editId) {
  const sec = editId ? S.sectors.find(s => s.id === editId) : null;
  if (editId && !sec) { location.hash = '#/'; return; }
  const last = S.sectors.at(-1);
  const dests = [...new Set([...Object.keys(AIRPORTS).filter(a => a !== BASE), ...S.sectors.map(dest)])].filter(Boolean).sort();
  const instructors = [...new Set(S.sectors.map(s => s.instructor).filter(Boolean))].sort();
  const curDest = sec ? dest(sec) : '', curInst = sec ? sec.instructor : (last?.instructor || '');
  const opt = (list, cur, other, label) => list.map(v => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label ? label(v) : v)}</option>`).join('') + `<option value="__other">${other}</option>`;
  view.innerHTML = h`
    <a href="#/" class="back">‹ Home</a>
    <h1>${sec ? 'Edit flight' : 'New flight'}</h1>
    <form id="f" class="card stack">
      <label class="f">Destination <span class="muted">from ${BASE}</span><select name="dest">${sec ? '' : '<option value="" selected disabled>Choose…</option>'}${opt(dests, curDest, '+ other airport…', v => `${v} · ${CITY[v] || AIRPORTS[v] || ''}`)}</select><input name="destOther" placeholder="IATA code, e.g. KUL" maxlength="4" style="text-transform:uppercase;display:none"></label>
      <div class="row"><label class="f grow">Date<input name="date" type="date" value="${sec ? esc(sec.date) : new Date().toISOString().slice(0, 10)}" required></label>
      <label class="f" style="width:96px">Sector<input name="number" type="number" value="${sec ? sec.number : Math.max(0, ...S.sectors.map(s => s.number)) + 1}" required></label></div>
      <label class="f">Instructor<select name="inst">${opt(instructors, curInst, '+ new instructor…')}</select><input name="instOther" placeholder="Name" style="display:none"></label>
      <label class="f">Conditions <span class="muted">picks the if-thens to rehearse</span><div class="chips" id="conds">${CONDITIONS.map(c => `<button type="button" class="chip ${sec?.conditions.includes(c) ? 'on' : ''}" data-c="${c}">${c}</button>`).join('')}</div></label>
      <button class="btn primary big block" type="submit">${sec ? 'Save' : 'Save flight'}</button>
    </form>`;
  const f = document.getElementById('f'); const conds = new Set(sec?.conditions || []);
  f.querySelectorAll('#conds .chip').forEach(b => b.onclick = () => { b.classList.toggle('on'); conds.has(b.dataset.c) ? conds.delete(b.dataset.c) : conds.add(b.dataset.c); });
  const wire = (sel, inp) => { const on = () => { inp.style.display = sel.value === '__other' ? '' : 'none'; if (sel.value === '__other') inp.focus(); }; sel.onchange = on; on(); };
  wire(f.dest, f.destOther); wire(f.inst, f.instOther);
  if (!instructors.length) { f.inst.value = '__other'; f.instOther.style.display = ''; }
  f.onsubmit = e => {
    e.preventDefault();
    const d = (f.dest.value === '__other' ? f.destOther.value : f.dest.value).toUpperCase().trim();
    if (!/^[A-Z]{3,4}$/.test(d)) { toast('Pick a destination'); return; }
    const instructor = (f.inst.value === '__other' ? f.instOther.value : f.inst.value || '').trim();
    const data = { number: +f.number.value, route: `${BASE}-${d}`, date: f.date.value, instructor, conditions: [...conds] };
    if (sec) { Object.assign(sec, data); } else S.sectors.push(Object.assign({ id: 's' + uid(), recall: {}, logs: [], emphasis: '', next: '', createdAt: Date.now() }, data));
    S.sectors.sort(bySeq); save(); location.hash = '#/';
  };
}

// ============================================================ review (before the flight)
function vPrepare(id) {
  const sec = S.sectors.find(s => s.id === id); if (!sec) { location.hash = '#/'; return; }
  const list = listFor(sec); const focus = new Set(list.slice(0, 3).map(x => x.item.id));
  const showGrad = !!S._showGrad;
  const grads = showGrad ? withHistory(S.sectors.filter(s => seq(s) < seq(sec))).filter(x => x.h.status === 'retired' && createdSeq(x.item) < seq(sec)).sort(rank) : [];
  const station = libraryEntries('station', dest(sec));
  const wants = sec.instructor ? libraryEntries('instructor').filter(e => e.sector.instructor === sec.instructor) : [];
  view.innerHTML = h`
    <a href="#/" class="back">‹ Home</a>
    <h1 class="m0">Review · S${sec.number} ${esc(dest(sec))}</h1>
    <p class="muted">What you have been missing, in flight order${sec.conditions.length ? `. Conditions: <b>${esc(sec.conditions.join(', '))}</b>` : ''}.</p>
    ${readBar(() => collectLines(view))}
    ${groupByPhase(list).map(([ph, xs]) => `<h2>${PHASE_LABEL[ph]}</h2><ul class="list card rv">${xs.map(x => `<li><div class="t">${esc(x.item.cue ? `when ${x.item.cue}` : x.item.title)}</div>${x.item.cue ? `<div class="muted">${esc(x.item.title)}</div>` : ''}<div class="meta">${focus.has(x.item.id) ? '<span class="badge focus">Focus</span>' : ''}<span class="miss-n">${x.h.misses}✕</span>${x.h.streak ? `<span class="streak">${x.h.streak} clean</span>` : ''}${strip(x.h)}</div></li>`).join('')}</ul>`).join('') || '<p class="empty">Nothing on the list.</p>'}
    <label class="check"><input type="checkbox" id="showgrad" ${showGrad ? 'checked' : ''}> Also show graduated items</label>
    ${showGrad ? (grads.length ? groupByPhase(grads).map(([ph, xs]) => `<h2>${PHASE_LABEL[ph]} <span class="muted">graduated</span></h2><ul class="list card rv">${xs.map(x => `<li><div class="t is-note">${esc(x.item.title)}</div><div class="meta"><span class="badge retired">off the list</span><span class="miss-n">${x.h.misses}✕</span>${strip(x.h)}</div></li>`).join('')}</ul>`).join('') : '<p class="muted">Nothing graduated yet.</p>') : ''}
    <h2>${esc(dest(sec))} · ${esc(CITY[dest(sec)] || AIRPORTS[dest(sec)] || 'station notes')}</h2>
    ${station.length ? `<ul class="list card">${station.map(e => `<li><div class="t is-note">${esc(e.text)}</div><div class="meta"><span>S${e.sector.number}</span><span>${fmtDate(e.sector.date)}</span></div></li>`).join('')}</ul>` : `<p class="muted">Nothing noted about ${esc(dest(sec))} yet. Lines you add under Station specific will show here next time.</p>`}
    ${sec.instructor ? `<h2>${esc(sec.instructor)} wants</h2>${wants.length ? `<ul class="list card">${wants.map(e => `<li><div class="t is-note">${esc(e.text)}</div><div class="meta"><span>S${e.sector.number} · ${esc(dest(e.sector))}</span><span>${fmtDate(e.sector.date)}</span></div></li>`).join('')}</ul>` : `<p class="muted">Nothing noted for ${esc(sec.instructor)} yet. Lines you add under Instructor wants will show here next time you fly with them.</p>`}` : ''}
    <div class="actions"><a class="btn primary big grow" href="#/">Done</a></div>`;
  document.getElementById('showgrad').onchange = e => { S._showGrad = e.target.checked; rerender(); };
}
/** All logged lines of one category across sectors, newest first; station filtered by airport. */
function libraryEntries(cat, station) {
  const out = [];
  for (const sec of [...S.sectors].reverse()) for (const l of sec.logs) {
    if (catOf(l) !== cat) continue; if (station && dest(sec) !== station) continue;
    out.push({ text: l.text, sector: sec, log: l });
  }
  return out;
}

// ============================================================ library (extract by category)
function vLibrary(cat = 'missed', station) {
  const q = (S._q || '').toLowerCase();
  const inst = S._inst || '';
  const stations = [...new Set(S.sectors.map(dest))].sort();
  const instructors = [...new Set(S.sectors.map(s => s.instructor).filter(Boolean))].sort();
  const secs = S.sectors.filter(s => !inst || s.instructor === inst);
  let rows;
  const status = S._status || 'active'; let count = 0;
  if (cat === 'missed') {
    // misses on flights with this instructor (or all), with counts for that subset
    const all = withHistory().filter(x => status === 'all' || x.h.status === (status === 'active' ? 'active' : 'retired')).map(x => {
      const ev = x.h.events.filter(e => secs.includes(e.sector));
      return { ...x, n: ev.filter(e => e.ev === 'MISS').length, last: ev.filter(e => e.ev === 'MISS').at(-1)?.sector };
    }).filter(x => x.n > 0 && (!q || x.item.title.toLowerCase().includes(q))).sort((a, b) => b.n - a.n || a.item.title.localeCompare(b.item.title));
    const sortBy = S._sort || 'phase';
    const row = x => `<li data-item="${x.item.id}"><a href="#/item/${x.item.id}"><div class="t">${esc(x.item.title)}</div><div class="meta">${sortBy === 'misses' ? `<span>${esc(PHASE_LABEL[x.item.phase] || x.item.phase)}</span>` : ''}<span class="miss-n">${x.n}✕${inst ? ' with ' + esc(inst) : ''}</span>${inst && x.h.misses !== x.n ? `<span>${x.h.misses}✕ overall</span>` : ''}${x.h.status === 'retired' ? '<span class="badge retired">off the list</span>' : ''}${strip(x.h)}</div></a></li>`;
    count = all.length;
    rows = sortBy === 'phase'
      ? groupByPhase(all).map(([ph, xs]) => `<li class="grp"><h2>${PHASE_LABEL[ph]}</h2></li>${xs.map(row).join('')}`)
      : all.map(row);
  } else {
    rows = libraryEntries(cat, cat === 'station' ? station : null).filter(e => secs.includes(e.sector)).filter(e => !q || e.text.toLowerCase().includes(q)).map(e => `<li data-log="${e.log.id}" data-sec="${e.sector.id}"><div><div class="t is-note">${esc(e.text)}</div><div class="meta"><span>S${e.sector.number} · ${esc(dest(e.sector))}</span><span>${esc(e.sector.instructor || '')}</span><span>${fmtDate(e.sector.date)}</span></div></div></li>`);
  }
  const nSec = secs.length;
  view.innerHTML = h`
    <h1>Library</h1>
    <div class="chips">${Object.keys(CATS).map(c => `<a class="chip ${c === cat ? 'on' : ''}" href="#/library/${c}">${CATS[c]}</a>`).join('')}</div>
    ${cat === 'station' ? `<div class="chips mt">${stations.map(s => `<a class="chip ${s === station ? 'on' : ''}" href="#/library/station/${s}">${s}</a>`).join('')}</div>` : ''}
    ${cat === 'missed' ? `<div class="chips mt">${[['active', 'On the list'], ['retired', 'Graduated'], ['all', 'All']].map(([k, l]) => `<button class="chip ${status === k ? 'on' : ''}" data-status="${k}">${l}</button>`).join('')}<span class="sep"></span>${[['phase', 'By phase'], ['misses', 'By misses']].map(([k, l]) => `<button class="chip ${(S._sort || 'phase') === k ? 'on' : ''}" data-sort="${k}">${l}</button>`).join('')}</div>` : ''}
    ${instructors.length ? `<div class="chips mt"><button class="chip ${!inst ? 'on' : ''}" data-inst="">All instructors</button>${instructors.map(i => `<button class="chip ${i === inst ? 'on' : ''}" data-inst="${esc(i)}">${esc(i)}</button>`).join('')}</div>` : ''}
    <input id="q" class="mt" placeholder="Search…" value="${esc(S._q || '')}">
    ${readBar(() => collectLines(view))}
    <p class="muted">${(() => { const n = cat === 'missed' ? count : rows.length; return n + (n === 1 ? ' entry' : ' entries'); })()}${inst ? ` · ${nSec} flight${nSec === 1 ? '' : 's'} with ${esc(inst)}` : ''}${cat === 'missed' ? ' · tap one for its history' : ''}</p>
    <ul class="list card">${rows.join('') || '<li class="empty">Nothing here.</li>'}</ul>`;
  const redraw = () => { const y = window.scrollY; vLibrary(cat, station); window.scrollTo(0, y); };
  view.querySelectorAll('li[data-log]').forEach(li => {
    const sec = S.sectors.find(s => s.id === li.dataset.sec), log = sec?.logs.find(l => l.id === li.dataset.log); if (!log) return;
    swipeActions(li, [
      { label: 'Edit', cls: 'edit', fn: () => editLine(li, log, sec, redraw) },
      { label: 'Delete', cls: 'del', fn: () => deleteLine(sec, log, redraw) },
    ]);
  });
  view.querySelectorAll('li[data-item]').forEach(li => {
    const it = S.items[li.dataset.item]; if (!it) return; const st = history(it).status;
    swipeActions(li, [
      { label: 'Edit', cls: 'edit', fn: () => { location.hash = '#/item/' + it.id; } },
      { label: st === 'active' ? 'Graduate' : 'Pull back', cls: 'ok', fn: () => { if (st === 'active') { it.manualRetiredSeq = markSeq(); delete it.manualActiveSeq; } else { it.manualActiveSeq = markSeq(); delete it.manualRetiredSeq; } save(); redraw(); toast(st === 'active' ? 'Graduated' : 'Back on the list', () => { if (st === 'active') delete it.manualRetiredSeq; else delete it.manualActiveSeq; save(); }); } },
      { label: 'Delete', cls: 'del', fn: () => { if (!confirm('Delete this item and unlink its lines?')) return; for (const s of S.sectors) { delete s.recall[it.id]; s.logs.forEach(l => { if (l.itemId === it.id) l.itemId = null; }); } delete S.items[it.id]; save(); redraw(); } },
    ]);
  });
  view.querySelectorAll('[data-inst]').forEach(b => b.onclick = () => { S._inst = b.dataset.inst; vLibrary(cat, station); });
  view.querySelectorAll('[data-status]').forEach(b => b.onclick = () => { S._status = b.dataset.status; vLibrary(cat, station); });
  view.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => { S._sort = b.dataset.sort; vLibrary(cat, station); });
  document.getElementById('q').oninput = e => { S._q = e.target.value; vLibrary(cat, station); const i = document.getElementById('q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); };
}

// ============================================================ debrief (after the flight)
function vDebrief(id, stepStr) {
  const sec = S.sectors.find(s => s.id === id); if (!sec) { location.hash = '#/'; return; }
  const list = listFor(sec); const focus = new Set(list.slice(0, 3).map(x => x.item.id));
  const step = Math.min(2, Math.max(0, +stepStr || 0));
  const names = ['Check the list', 'Log', 'Done'];
  const head = () => h`<div class="row between"><a href="#/" class="back">‹ Home</a><span class="muted">${sec.number}. ${esc(sec.route)}</span></div>
    <div class="steps">${names.map((n, i) => `<span class="${i === step ? 'on' : i < step ? 'done' : ''}">${i + 1}<em>${n}</em></span>`).join('')}</div>`;
  const setScore = (iid, r) => { if (r) sec.recall[iid] = r; else delete sec.recall[iid]; if (r === 'MISS' && S.items[iid]?.manualRetiredSeq) delete S.items[iid].manualRetiredSeq; save(); };

  // ---- step 0: every item on the list gets an explicit answer ----
  if (step === 0) {
    const answered = list.filter(x => sec.recall[x.item.id]).length;
    const before = S.sectors.filter(s => seq(s) < seq(sec));
    const grads = withHistory(before).filter(x => x.h.status === 'retired' && createdSeq(x.item) < seq(sec) && !sec.recall[x.item.id]).sort(rank);
    const row = x => { const r = sec.recall[x.item.id] || ''; return `<li class="chk ${r}"><div class="t">${esc(x.item.title)}</div><div class="meta">${focus.has(x.item.id) ? '<span class="badge focus">Focus</span>' : ''}<span class="miss-n">${x.h.misses}✕</span>${x.h.streak ? `<span class="streak">${x.h.streak} clean</span>` : ''}${strip(x.h)}</div><div class="seg2" data-id="${x.item.id}"><button class="${r === 'MISS' ? 'on miss' : ''}" data-r="MISS">✕ Missed again</button><button class="${r === 'HIT' ? 'on hit' : ''}" data-r="HIT">✓ Didn't miss</button></div></li>`; };
    view.innerHTML = head() + h`
      <h1 class="m0">Did you miss these again?</h1>
      <p class="muted"><span id="cnt">${answered}</span> of ${list.length} answered. Tap again to clear. Unanswered stays blank and does not count either way.</p>
      ${groupByPhase(list).map(([ph, xs]) => `<h2>${PHASE_LABEL[ph]}</h2><ul class="list card">${xs.map(row).join('')}</ul>`).join('') || '<p class="empty">Nothing on the list before this flight.</p>'}
      ${list.length ? `<button class="btn block" id="restok">Mark all unanswered as "didn't miss"</button>` : ''}
      ${grads.length ? `<details class="onlist mt" ${sec._openGrad ? 'open' : ''}><summary>Graduated (${grads.length}) — missed one of these again?</summary>
        ${groupByPhase(grads).map(([ph, xs]) => `<div class="ph">${PHASE_LABEL[ph]}</div><ul class="list card">${xs.map(x => `<li class="chk"><div class="t is-note">${esc(x.item.title)}</div><div class="meta"><span class="badge retired">off the list</span><span class="miss-n">${x.h.misses}✕</span>${strip(x.h)}</div><div class="seg2 one" data-id="${x.item.id}"><button data-r="MISS">✕ Missed again — put it back</button></div></li>`).join('')}</ul>`).join('')}</details>` : ''}
      <div class="actions"><button class="btn primary big grow" id="next">Next: log the flight ›</button></div>`;
    const gd = view.querySelector('details.onlist'); if (gd) gd.ontoggle = e => { sec._openGrad = e.target.open; };
    view.querySelectorAll('.seg2.one button').forEach(b => b.onclick = () => { setScore(b.parentElement.dataset.id, 'MISS'); const y = window.scrollY; vDebrief(id, '0'); window.scrollTo(0, y); toast('Back on the list'); });
    view.querySelectorAll('.seg2:not(.one) button').forEach(b => b.onclick = () => {
      const iid = b.parentElement.dataset.id, r = b.dataset.r, cur = sec.recall[iid];
      setScore(iid, cur === r ? '' : r);
      const li = b.closest('li'); li.className = 'chk ' + (sec.recall[iid] || '');
      li.querySelectorAll('.seg2 button').forEach(x => x.className = x === b && cur !== r ? 'on ' + (r === 'MISS' ? 'miss' : 'hit') : '');
      document.getElementById('cnt').textContent = list.filter(x => sec.recall[x.item.id]).length;
    });
    const ro = document.getElementById('restok'); if (ro) ro.onclick = () => { for (const x of list) if (!sec.recall[x.item.id]) sec.recall[x.item.id] = 'HIT'; save(); vDebrief(id, '0'); };
    document.getElementById('next').onclick = () => { sec.done = true; save(); location.hash = `#/debrief/${sec.id}/1`; };
    return;
  }

  // ---- step 1: log new entries under the four headings ----
  if (step === 1) {
    const inList = new Set(list.map(x => x.item.id));
    const newLogs = sec.logs.filter(l => !(l.itemId && inList.has(l.itemId)));
    const line = l => `<li class="newlog" data-log="${l.id}"><div class="row between"><div class="grow"><div class="t ${catOf(l) === 'missed' ? '' : 'is-note'}">${esc(l.text)}</div><div class="meta">${catOf(l) === 'missed' && l.phase && l.phase !== 'general' ? `<span>${esc(PHASE_LABEL[l.phase] || l.phase)}</span>` : ''}${l.itemId && S.items[l.itemId] && !(S.items[l.itemId].createdSectorId === sec.id || (!S.items[l.itemId].createdSectorId && S.items[l.itemId].createdSector === sec.number)) ? `<span>↩ repeat of ${esc(S.items[l.itemId].title)}</span>` : ''}</div></div>${catOf(l) === 'missed' ? '<span class="tick miss">✕</span>' : ''}</div></li>`;
    const input = cat => `<li class="addline"><form data-cat="${cat}"><input placeholder="${cat === 'missed' ? 'Something new you missed…' : cat === 'technique' ? 'Technique to improve…' : cat === 'knowledge' ? 'Something new you learned…' : cat === 'instructor' ? `What ${esc(sec.instructor || 'the instructor')} wants…` : `Something specific to ${esc(dest(sec))}…`}" autocomplete="off" enterkeyhint="done">${cat === 'missed' ? `<select name="phase" title="phase">${PHASE_ORDER.map(p => `<option value="${p}" ${p === (sec._ph || 'general') ? 'selected' : ''}>${p === 'general' ? 'phase…' : PHASE_LABEL[p]}</option>`).join('')}</select>` : ''}<button type="submit" class="addbtn" aria-label="add">Add</button></form><div class="sug"></div></li>`;
    const byCat = cat => newLogs.filter(l => catOf(l) === cat);
    view.innerHTML = head() + h`
      <h1 class="m0">${sec.number}. ${esc(sec.route)} <span class="muted">${fmtDate(sec.date)}</span></h1>
      <div class="muted">Instructor: ${esc(sec.instructor || '—')}${sec.conditions.length ? ' · ' + esc(sec.conditions.join(', ')) : ''}</div>
      <h2>${CATS.missed} <span class="muted">new ones; repeats were ticked in step 1</span></h2>
      <ul class="list card db">${byCat('missed').map(line).join('')}${input('missed')}</ul>
      <h2>${CATS.technique}</h2><ul class="list card db">${byCat('technique').map(line).join('')}${input('technique')}</ul>
      <h2>${CATS.knowledge}</h2><ul class="list card db">${byCat('knowledge').map(line).join('')}${input('knowledge')}</ul>
      <h2>${CATS.station} · ${esc(dest(sec))}</h2><ul class="list card db">${byCat('station').map(line).join('')}${input('station')}</ul>
      <h2>${CATS.instructor}${sec.instructor ? ' · ' + esc(sec.instructor) : ''}</h2><ul class="list card db">${byCat('instructor').map(line).join('')}${input('instructor')}</ul>
      <div class="actions"><a class="btn big" href="#/debrief/${sec.id}/0">‹ Back</a><button class="btn primary big grow" id="finish">Finish ›</button></div>`;
    const redraw = () => { const y = window.scrollY; vDebrief(id, '1'); window.scrollTo(0, y); };
    view.querySelectorAll('li.newlog').forEach(li => { const log = sec.logs.find(l => l.id === li.dataset.log); if (!log) return;
      swipeActions(li, [{ label: 'Edit', cls: 'edit', fn: () => editLine(li, log, sec, redraw) }, { label: 'Delete', cls: 'del', fn: () => deleteLine(sec, log, redraw) }]); });
    view.querySelectorAll('li.addline form').forEach(f => {
      const inp = f.querySelector('input'), sug = f.parentElement.querySelector('.sug'), cat = f.dataset.cat; let linked = null;
      if (f.phase) f.phase.onchange = () => { sec._ph = f.phase.value; };
      inp.oninput = () => {
        linked = null; const q = inp.value.trim().toLowerCase(); if (q.length < 3 || cat !== 'missed') { sug.innerHTML = ''; return; }
        const words = q.split(/\s+/).filter(w => w.length > 2); if (!words.length) { sug.innerHTML = ''; return; }
        const tokens = i => new Set(i.title.toLowerCase().split(/[^a-z0-9]+/));
        const hits = Object.values(S.items).map(i => { const tk = tokens(i); return { i, n: words.filter(w => tk.has(w)).length }; }).filter(x => x.n > 0 && x.n >= Math.ceil(words.length / 2)).sort((a, b) => b.n - a.n).slice(0, 2);
        sug.innerHTML = hits.length ? `<div class="suggest">${hits.map(x => `<button type="button" data-id="${x.i.id}">↩ ${inList.has(x.i.id) ? 'Already on the list' : 'Graduated earlier'}: <b>${esc(x.i.title)}</b> — ${inList.has(x.i.id) ? 'mark it missed' : 'put it back as missed'}</button>`).join('')}</div>` : '';
        sug.querySelectorAll('button').forEach(b => b.onclick = () => { linked = b.dataset.id; sug.innerHTML = `<div class="linked">↩ Counts as <b>${esc(S.items[linked].title)}</b><button type="button" class="x">×</button></div>`; sug.querySelector('.x').onclick = () => { linked = null; sug.innerHTML = ''; }; });
      };
      f.onsubmit = e => {
        e.preventDefault(); const text = inp.value.trim(); if (!text) return;
        const ph = f.phase ? f.phase.value : 'general';
        if (linked) { setScore(linked, 'MISS'); inp.value = ''; sug.innerHTML = ''; linked = null; toast('Marked as missed again'); return; }
        const log = { id: uid(), itemId: null, cat, type: cat === 'missed' ? 'A' : 'C', phase: ph, text, good: false, dest: cat === 'station' };
        if (cat === 'missed') { let iid = slugify(text); while (S.items[iid]) iid = slugify(text) + '-' + uid().slice(0, 3); S.items[iid] = { id: iid, title: text, type: 'A', phase: ph, cue: '', recall: true, createdSector: sec.number, createdSectorId: sec.id }; log.itemId = iid; }
        sec.logs.push(log); save(); redraw();
        const again = view.querySelector(`li.addline form[data-cat="${cat}"] input`); if (again) again.focus();
      };
    });
    document.getElementById('finish').onclick = () => { sec.done = true; delete sec._ph; save(); location.hash = `#/debrief/${sec.id}/2`; };
    return;
  }

  // ---- step 2: done ----
  const m = sectorMisses(sec); const sc = sectorScored(sec);
  const grads = withHistory().filter(x => x.h.status === 'retired' && x.h.events.at(-1)?.sector.id === sec.id && x.h.events.at(-1)?.ev === 'HIT');
  const newCount = sec.logs.filter(l => l.itemId && (S.items[l.itemId]?.createdSectorId === sec.id || (!S.items[l.itemId]?.createdSectorId && S.items[l.itemId]?.createdSector === sec.number))).length;
  view.innerHTML = head() + h`
    <h1>${sec.number}. ${esc(sec.route)} debriefed</h1>
    <div class="kpis"><div class="kpi"><b>${m}</b><span>missed</span></div><div class="kpi"><b>${sc.hits}</b><span>didn't miss</span></div><div class="kpi"><b>${newCount}</b><span>new on list</span></div><div class="kpi"><b>${grads.length}</b><span>off the list</span></div></div>
    ${grads.length ? `<div class="card"><b>Off the list:</b> ${grads.map(x => esc(x.item.title)).join(' · ')}</div>` : ''}
    <div class="actions"><a class="btn big" href="#/debrief/${sec.id}/0">‹ Edit</a><a class="btn big" href="#/sector/${sec.id}">Export</a><a class="btn primary big grow" href="#/">Home</a></div>`;
}

// ============================================================ sector detail (read-only summary + export)
function vSector(id) {
  const sec = S.sectors.find(s => s.id === id); if (!sec) { location.hash = '#/'; return; }
  const md = toMarkdown(sec); const list = listFor(sec);
  const inList = new Set(list.map(x => x.item.id));
  const repeats = list.filter(x => sec.recall[x.item.id] === 'MISS' || sec.logs.some(l => l.itemId === x.item.id && !l.good));
  const newLogs = sec.logs.filter(l => !(l.itemId && inList.has(l.itemId)));
  const sections = Object.keys(CATS).map(cat => {
    const ls = newLogs.filter(l => catOf(l) === cat).map(l => `<li class="ln ${cat === 'missed' ? 'miss' : 'note'}">${cat === 'missed' ? '✕ ' : ''}${esc(l.text)}${cat === 'missed' && l.phase !== 'general' ? ` <span class="muted">${esc(PHASE_LABEL[l.phase] || l.phase)}</span>` : ''}</li>`);
    if (cat === 'missed') ls.unshift(...repeats.map(x => `<li class="ln miss">✕ ${esc(x.item.title)} <span class="muted">again · ${x.h.misses + 1}✕</span></li>`));
    return ls.length ? `<h2>${CATS[cat]}${cat === 'station' ? ' · ' + esc(dest(sec)) : cat === 'instructor' && sec.instructor ? ' · ' + esc(sec.instructor) : ''}</h2><ul class="lines">${ls.join('')}</ul>` : '';
  }).join('');
  const tags = ['CUP', 'Phase2A', sec.instructor ? sec.instructor.split(' ')[0] : null, dest(sec)].filter(Boolean);
  view.innerHTML = h`
    <a href="#/" class="back">‹ Home</a>
    <div class="row between"><h1 class="m0">${sec.number}. ${esc(sec.route)} <span class="muted">${esc(sec.date)}</span></h1><a class="btn small" href="#/plan/${sec.id}">Edit</a></div>
    <div class="note-head">Instructor: ${esc(sec.instructor || '—')}<br>Tags: ${tags.map(x => '#' + esc(x)).join(' ')}${sec.conditions.length ? `<br>Conditions: ${esc(sec.conditions.join(', '))}` : ''}</div>
    <div class="actions"><a class="btn big grow" href="#/prepare/${sec.id}">☰ Review</a><a class="btn primary big grow" href="#/debrief/${sec.id}/0">${debriefed(sec) ? '✎ Edit debrief' : '✓ Debrief'}</a></div>
    ${debriefed(sec) ? `<div class="meta mt"><span class="miss-n">${sectorMisses(sec)}✕ missed</span><span class="hit-n">${sectorScored(sec).hits} done clean</span></div>` : '<p class="muted mt">Not debriefed yet.</p>'}
    <div class="note">${sections || (debriefed(sec) ? '<p class="muted">Clean sector, nothing logged.</p>' : '')}
</div>
    <h2>Markdown <span class="muted">for cup-debrief/sectors/</span></h2>
    <div class="actions"><button class="btn grow" id="copy">Copy</button><button class="btn grow" id="share">Share</button><button class="btn grow" id="dl">Download</button></div>
    <pre class="md">${esc(md)}</pre>`;
  document.getElementById('copy').onclick = () => navigator.clipboard.writeText(md).then(() => toast('Copied'), () => toast('Copy failed'));
  document.getElementById('share').onclick = () => navigator.share ? navigator.share({ title: fileName(sec), text: md }).catch(() => {}) : toast('Share not available here');
  document.getElementById('dl').onclick = () => download(fileName(sec), md, 'text/markdown');
}
const fileName = sec => `${String(sec.number).padStart(2, '0')}-${sec.route}-${sec.date}.md`;
function toMarkdown(sec) {
  const focus = listFor(sec).slice(0, 3).map(x => x.item.id); while (focus.length < 3) focus.push('');
  const L = ['---', `sector: ${sec.number}`, `route: ${sec.route}`, `date: ${sec.date}`, `instructor: ${sec.instructor}`, ...(sec.safety ? [`safety: ${sec.safety}`] : []),
    `tags: [CUP, Phase2A${sec.instructor ? ', ' + sec.instructor.split(' ')[0] : ''}, ${dest(sec)}]`, `conditions: [${sec.conditions.join(', ')}]`, 'focus3:'];
  for (const id of focus) L.push(`  - item: ${id}`, `    result: ${sec.recall[id] || ''}`);
  const hits = Object.entries(sec.recall).filter(([k, v]) => v === 'HIT').map(([k]) => k), misses = Object.entries(sec.recall).filter(([k, v]) => v === 'MISS').map(([k]) => k);
  L.push(`hits: [${hits.join(', ')}]`, `misses: [${misses.join(', ')}]`, '---');
  const line = l => `- ${l.type === 'D' ? '[D] ' : l.type === 'B' ? '[B] ' : l.good ? `[${l.type}+] ` : ''}${catOf(l) === 'missed' && l.phase && l.phase !== 'general' ? l.phase + ': ' : ''}${l.text}`;
  const by = cat => sec.logs.filter(l => catOf(l) === cat);
  const extraMiss = Object.entries(sec.recall).filter(([k, v]) => v === 'MISS' && !sec.logs.some(l => l.itemId === k)).map(([k]) => { const it = S.items[k]; return `- ${it && it.phase !== 'general' ? it.phase + ': ' : ''}${it?.title || k}`; });
  L.push('## Things I missed', ...by('missed').map(line), ...extraMiss, '', '## Technique improvement', ...by('technique').map(line), '', '## New knowledge', ...by('knowledge').map(line), '',
    '## Station specific', ...by('station').map(l => `- ${l.text}`), '', '## Instructor emphasis',
    ...by('instructor').map(l => `- ${l.text}`), '', '## Next', `focus3-carry: ${sec.next || ''}`, '');
  return L.join('\n');
}
function download(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }

// ============================================================ items
function vItems(filter = 'active') {
  const all = withHistory(); const list = filter === 'retired' ? all.filter(x => x.h.status === 'retired').sort(rank) : activeItems();
  const nAct = all.filter(x => x.h.status === 'active').length;
  view.innerHTML = h`
    <h1>Recall list</h1>
    <div class="subtabs"><button class="${filter === 'active' ? 'on' : ''}" data-f="active">On the list (${nAct})</button><button class="${filter === 'retired' ? 'on' : ''}" data-f="retired">Graduated (${all.length - nAct})</button></div>
    <p class="hint">${filter === 'active' ? `${S.settings.graduateAfter} hits in a row graduates an item; a miss brings it back. Swipe left to graduate by hand.` : 'Swipe left to pull an item back onto the list.'}</p>
    <div id="il">${groupByPhase(list).map(([ph, xs]) => `<h2>${PHASE_LABEL[ph]}</h2><ul class="list card">${xs.map(x => `<li data-id="${x.item.id}" class="${filter === 'active' && list.indexOf(x) < 3 ? 'is-focus' : ''}"><a href="#/item/${x.item.id}"><div class="t">${esc(x.item.title)}</div>${x.item.cue ? `<div class="cue">when ${esc(x.item.cue)}</div>` : ''}<div class="meta">${filter === 'active' && list.indexOf(x) < 3 ? '<span class="badge focus">Focus</span>' : ''}<span class="miss-n">${x.h.misses}✕</span>${x.h.streak ? `<span class="streak">${x.h.streak} clean</span>` : ''}${strip(x.h)}</div></a></li>`).join('')}</ul>`).join('') || '<p class="empty">Empty.</p>'}</div>`;
  view.querySelectorAll('.subtabs button').forEach(b => b.onclick = () => location.hash = `#/items/${b.dataset.f}`);
  view.querySelectorAll('#il li[data-id]').forEach(li => swipeRow(li, filter === 'active' ? 'Graduate' : 'Pull back', () => {
    const it = S.items[li.dataset.id];
    if (filter === 'active') { it.manualRetiredSeq = markSeq(); delete it.manualActiveSeq; } else { it.manualActiveSeq = markSeq(); delete it.manualRetiredSeq; }
    save(); rerender(); toast(filter === 'active' ? 'Graduated' : 'Back on the list', () => { if (filter === 'active') delete it.manualRetiredSeq; else delete it.manualActiveSeq; save(); });
  }, filter === 'active' ? 'ok' : 'warn'));
}
function vItem(id) {
  const it = S.items[id]; if (!it) { location.hash = '#/items'; return; }
  const hh = history(it);
  view.innerHTML = h`
    <a href="#/items" class="back">‹ Recall list</a>
    <h1>${esc(it.title)}</h1>
    <div class="meta"><span class="badge ${it.type}">${it.type} ${TYPES[it.type]}</span><span class="badge ${hh.status === 'retired' ? 'retired' : 'focus'}">${hh.status === 'retired' ? 'graduated' : 'on the list'}</span><span class="miss-n">${hh.misses}✕</span>${hh.streak ? `<span class="streak">${hh.streak} in a row</span>` : ''}${strip(hh, 8)}</div>
    <form class="card stack mt" id="ef">
      <label class="f">Title<input name="title" value="${esc(it.title)}"></label>
      <label class="f">Cue — when <i>cue</i> → <i>action</i><input name="cue" value="${esc(it.cue || '')}" placeholder="hand on the EXT LT panel → white lights first"></label>
      <div class="row"><label class="f grow">Type<select name="type">${Object.keys(TYPES).map(t => `<option ${t === it.type ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label class="f grow">Phase<select name="phase">${PHASES.map(p => `<option ${p === it.phase ? 'selected' : ''}>${p}</option>`).join('')}</select></label></div>
      <div class="row"><button class="btn primary grow" type="submit">Save</button><button class="btn" type="button" id="tog">${hh.status === 'active' ? 'Graduate' : 'Pull back'}</button><button class="btn danger" type="button" id="del">Delete</button></div>
    </form>
    <div class="card"><div class="muted" style="margin-bottom:8px">Not a miss? Move it off the recall list into the Library as a note:</div>
      <div class="chips"><button class="chip" data-mv="technique">→ Technique improvement</button><button class="chip" data-mv="knowledge">→ New knowledge</button><button class="chip" data-mv="station">→ Station specific</button></div></div>
    <h2>History</h2>
    <ul class="list card">${hh.events.slice().reverse().map(e => `<li class="row between"><span>S${e.sector.number} · ${esc(dest(e.sector))} <span class="muted">${fmtDate(e.sector.date)}</span></span><span class="cell ${e.ev === 'MISS' ? 'X' : e.ev === 'HIT' ? 'H' : ''} wide">${e.ev || 'n/a'}</span></li>`).join('') || '<li class="empty">No debriefed sectors since this item was created.</li>'}</ul>`;
  const f = document.getElementById('ef');
  f.onsubmit = e => { e.preventDefault(); if (f.title.value.trim() !== it.title) it.titleEdited = true; it.title = f.title.value.trim() || it.title; it.cue = f.cue.value.trim(); it.type = f.type.value; it.phase = f.phase.value; save(); toast('Saved'); };
  document.getElementById('tog').onclick = () => { if (hh.status === 'active') { it.manualRetiredSeq = markSeq(); delete it.manualActiveSeq; } else { it.manualActiveSeq = markSeq(); delete it.manualRetiredSeq; } save(); rerender(); };
  view.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => moveItem(it, b.dataset.mv));
  document.getElementById('del').onclick = () => { if (!confirm('Delete this item and unlink its logs?')) return; for (const s of S.sectors) { delete s.recall[id]; s.logs.forEach(l => { if (l.itemId === id) l.itemId = null; }); } delete S.items[id]; save(); location.hash = itemFrom; };
}

/** Turn a recall item into a library note of the given category, keeping the sectors it was logged in. */
function moveItem(it, cat) {
  let moved = 0;
  for (const s of S.sectors) {
    delete s.recall[it.id];
    for (const l of s.logs) if (l.itemId === it.id) { l.itemId = null; l.cat = cat; l.type = 'C'; l.dest = cat === 'station'; moved++; }
  }
  if (!moved) { // item with no log line (e.g. only ever scored): give it one in the sector it was created
    const s = S.sectors.find(x => x.number === it.createdSector) || S.sectors.at(-1);
    if (s) s.logs.push({ id: uid(), itemId: null, cat, type: 'C', phase: it.phase, text: it.title, good: false, dest: cat === 'station' });
  }
  delete S.items[it.id]; save();
  toast(`Moved to ${CATS[cat]}`); location.hash = itemFrom;
}

// ============================================================ trends
function vTrends() {
  const secs = S.sectors.filter(debriefed); const all = withHistory();
  if (!secs.length) { view.innerHTML = '<h1>Trends</h1><p class="empty">Debrief a flight first.</p>'; return; }
  const misses = secs.map(sectorMisses);
  const rate = secs.map(s => { const sc = sectorScored(s); return sc.scored ? sc.hits / sc.scored : null; });
  const top = all.slice().sort(rank).filter(x => x.h.misses > 0).slice(0, 15);
  const byPhase = {}; for (const x of all) byPhase[x.item.phase] = (byPhase[x.item.phase] || 0) + x.h.misses;
  const phases = Object.entries(byPhase).sort((a, b) => b[1] - a[1]).slice(0, 8); const pmax = phases[0]?.[1] || 1;
  const im = {}; for (const s of secs) { const k = s.instructor || '—'; im[k] = im[k] || { n: 0, m: 0 }; im[k].n++; im[k].m += sectorMisses(s); }
  const byInst = Object.entries(im).map(([k, v]) => [k, { n: v.n, avg: v.m / v.n }]).sort((a, b) => b[1].avg - a[1].avg); const imax = byInst[0]?.[1].avg || 1;
  view.innerHTML = h`
    <h1>Trends</h1>
    <div class="kpis"><div class="kpi"><b>${secs.length}</b><span>sectors</span></div><div class="kpi"><b>${all.filter(x => x.h.status === 'active').length}</b><span>on recall</span></div><div class="kpi"><b>${all.length - all.filter(x => x.h.status === 'active').length}</b><span>graduated</span></div><div class="kpi"><b>${all.filter(x => x.h.misses >= 2).length}</b><span>repeat misses</span></div></div>
    <h2>Misses per sector</h2><div class="card">${barChart(secs.map(s => 'S' + s.number), misses, v => v)}</div>
    <h2>Recall hit rate</h2><div class="card">${rate.some(r => r !== null) ? barChart(secs.map(s => 'S' + s.number), rate.map(r => r === null ? 0 : Math.round(r * 100)), v => v + '%', 100) : '<p class="empty">Score a recall list to see this.</p>'}</div>
    <h2>Repeat offenders</h2><div class="card heat"><table><tr><th></th>${secs.map(s => `<th class="s">${s.number}</th>`).join('')}</tr>${top.map(x => `<tr><th><a href="#/item/${x.item.id}">${esc(x.item.title)}</a></th>${secs.map(s => { const e = seq(s) < createdSeq(x.item) ? null : eventFor(x.item, s); return `<td class="${e === 'MISS' ? 'X' : e === 'HIT' ? 'H' : ''}">${e === 'MISS' ? '✕' : e === 'HIT' ? '✓' : ''}</td>`; }).join('')}</tr>`).join('')}</table><p class="muted">✕ miss · ✓ hit · blank = not logged</p></div>
    ${byInst.length > 1 ? `<h2>Misses per flight, by instructor</h2><div class="card">${byInst.map(([i, v]) => `<div class="hbar"><span>${esc(i)}</span><div class="track"><div class="fill" style="width:${v.avg / imax * 100}%"></div></div><b>${v.avg.toFixed(1)} <span class="muted">/ ${v.n}</span></b></div>`).join('')}<p class="muted">average misses per flight · number of flights</p></div>` : ''}
    <h2>Misses by phase</h2><div class="card">${phases.map(([p, n]) => `<div class="hbar"><span>${esc(p)}</span><div class="track"><div class="fill" style="width:${n / pmax * 100}%"></div></div><b>${n}</b></div>`).join('')}</div>`;
}
function barChart(labels, values, fmt, maxOverride) {
  const W = 600, H = 180, padL = 40, padB = 24, padT = 14, n = values.length, max = maxOverride || Math.max(1, ...values);
  const step = (W - padL - 10) / n, bw = Math.min(40, step - 6), y = v => padT + (H - padT - padB) * (1 - v / max);
  const grid = [0, .5, 1].map(f => `<line class="grid" x1="${padL}" x2="${W}" y1="${y(max * f)}" y2="${y(max * f)}"/><text x="${padL - 6}" y="${y(max * f) + 4}" text-anchor="end">${fmt(Math.round(max * f))}</text>`).join('');
  const bars = values.map((v, i) => { const x = padL + i * step + (step - bw) / 2, top = y(v); return `<g><title>${labels[i]}: ${fmt(v)}</title><rect class="bar" x="${x}" y="${top}" width="${bw}" height="${Math.max(0, y(0) - top)}" rx="4"/><text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${labels[i]}</text>${v ? `<text class="lbl" x="${x + bw / 2}" y="${top - 4}" text-anchor="middle">${fmt(v)}</text>` : ''}</g>`; }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${grid}${bars}</svg>`;
}

// ============================================================ settings / data
function vSettings() {
  const cfg = syncCfg();
  view.innerHTML = h`
    <h1>Data</h1>
    <div class="card stack">
      <label class="f">Consecutive hits to graduate an item<input id="grad" type="number" min="1" max="10" value="${S.settings.graduateAfter}"></label>
      <button class="btn block" id="svs">Save</button>
    </div>
    <h2>Sync between devices</h2>
    <div class="card stack">
      <p class="muted">Saves your data as a file in a <b>private</b> GitHub repo and keeps every device in step. Needs a fine-grained personal access token with <i>Contents: read and write</i> on that one repo. The token is stored only on this device.</p>
      <label class="f">Private repo <span class="muted">owner/name</span><input id="sy-repo" placeholder="ltys27/flight-data" value="${esc(cfg.repo || '')}" autocapitalize="off" autocorrect="off"></label>
      <div class="row"><label class="f grow">Branch<input id="sy-branch" value="${esc(cfg.branch || 'main')}" autocapitalize="off"></label><label class="f grow">File<input id="sy-path" value="${esc(cfg.path || 'data.json')}" autocapitalize="off"></label></div>
      <label class="f">Token<input id="sy-token" type="password" placeholder="github_pat_…" value="${esc(cfg.token || '')}" autocapitalize="off" autocorrect="off"></label>
      <div class="row"><button class="btn primary grow" id="sy-save">Save</button><button class="btn grow" id="sy-now" ${cfg.token ? '' : 'disabled'}>Sync now</button>${cfg.token ? '<button class="btn danger" id="sy-off">Turn off</button>' : ''}</div>
      <div class="muted" id="sy-status">${syncStatusText()}</div>
    </div>
    <h2>Backup</h2>
    <div class="card stack">
      <button class="btn block" id="exp">Export everything (JSON)</button>
      <label class="btn block" for="imp">Import JSON (replaces current data)</label><input id="imp" type="file" accept="application/json" hidden>
      <button class="btn block" id="expmd">Export all sectors as markdown</button>
    </div>
    <h2>Seed</h2>
    <div class="card stack">
      <p class="muted">Sectors 1–5 from the repo. Replaces current data.</p>
      <button class="btn block" id="seed">Load seed data</button>
      <button class="btn block danger" id="reset">Erase everything</button>
    </div>
    <h2>Read aloud</h2>
    <div class="card stack">
      <label class="f">Voice <span class="muted">on this device</span><select id="voice">${('speechSynthesis' in window && voiceOptions()) || '<option value="">(no voices found yet — open this screen again)</option>'}</select></label>
      <div class="row"><button class="btn grow" id="voice-test">▶ Preview</button></div>
      <p class="muted">For a Singapore voice: iOS Settings → Accessibility → Spoken Content → Voices → English → English (Singapore), download one, then pick it here.</p>
    </div>
    <h2>App</h2>
    <div class="card stack">
      <div class="row between"><span>Version <b>${APP_VERSION}</b></span><button class="btn small" id="upd">Check for updates</button></div>
      <div class="muted" id="upd-status"></div>
    </div>
    <p class="muted">Everything lives in this browser. Export a backup before clearing site data or switching phones.</p>`;
  const vsel = document.getElementById('voice');
  vsel.onchange = () => { if (vsel.value) localStorage.setItem(VOICE_KEY, vsel.value); };
  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => { if (location.hash.startsWith('#/settings') && document.getElementById('voice')) document.getElementById('voice').innerHTML = voiceOptions(); };
  document.getElementById('voice-test').onclick = () => { stopSpeech(); const u = new SpeechSynthesisUtterance('Cockpit prep. White lights first, then strobe to auto. SD page back to default.'); const v = voiceFor(); if (v) { u.voice = v; u.lang = v.lang; } u.rate = +(S.settings.rate || 1); speechSynthesis.speak(u); };
  document.getElementById('upd').onclick = async () => {
    const st = document.getElementById('upd-status'); st.textContent = 'Checking…';
    try { const reg = await navigator.serviceWorker?.getRegistration(); if (!reg) { st.textContent = 'Not installed as an app; just reload.'; return; }
      await reg.update(); await new Promise(r => setTimeout(r, 1500));
      if (reg.waiting) { reg.waiting.postMessage('skip'); st.textContent = 'Updating…'; }
      else if (reg.installing) st.textContent = 'Downloading the new version, it will reload by itself…';
      else st.textContent = 'You have the latest version.';
    } catch (e) { st.textContent = 'Could not check: ' + e.message; }
  };
  document.getElementById('sy-save').onclick = () => {
    const c = { repo: document.getElementById('sy-repo').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, ''), branch: document.getElementById('sy-branch').value.trim() || 'main', path: document.getElementById('sy-path').value.trim() || 'data.json', token: document.getElementById('sy-token').value.trim() };
    if (!/^[^/\s]+\/[^/\s]+$/.test(c.repo)) { toast('Repo must be owner/name'); return; }
    if (!c.token) { toast('Paste the token'); return; }
    saveSyncCfg(c); toast('Saved. Syncing…'); syncNow().then(() => vSettings());
  };
  document.getElementById('sy-now').onclick = () => syncNow(true).then(() => vSettings());
  const off = document.getElementById('sy-off'); if (off) off.onclick = () => { if (confirm('Turn off sync and forget the token on this device? Your data stays here and in the repo.')) { localStorage.removeItem(SYNC_KEY); vSettings(); } };
  document.getElementById('svs').onclick = () => { S.settings.graduateAfter = Math.max(1, +document.getElementById('grad').value || 2); save(); toast('Saved'); };
  document.getElementById('exp').onclick = () => download(`cup-debrief-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(S, null, 1), 'application/json');
  document.getElementById('imp').onchange = e => { const f = e.target.files[0]; if (!f) return; f.text().then(t => { S = normalize(JSON.parse(t)); hashes = {}; save(); toast('Imported'); location.hash = '#/'; }).catch(err => toast('Import failed: ' + err.message)); };
  document.getElementById('expmd').onclick = () => download('sectors.md', S.sectors.map(s => `<!-- ${fileName(s)} -->\n` + toMarkdown(s)).join('\n\n'), 'text/markdown');
  document.getElementById('seed').onclick = () => { if (S.sectors.length && !confirm('Replace current data with the seed?')) return; fetch('seed.json').then(r => r.json()).then(d => { S = normalize(d); primeHashes(); save(); toast('Seed loaded'); location.hash = '#/'; }).catch(() => toast('Could not load seed.json')); };
  document.getElementById('reset').onclick = () => { if (confirm('Erase all sectors and items?')) { S = blank(); save(); location.hash = '#/'; } };
}

// ============================================================ sync (GitHub contents API, private repo)
const SYNC_KEY = 'cup-debrief-sync';
function syncCfg() { try { return JSON.parse(localStorage.getItem(SYNC_KEY) || '{}'); } catch { return {}; } }
function saveSyncCfg(c) { localStorage.setItem(SYNC_KEY, JSON.stringify(c)); }
let syncTimer = null, syncing = false, syncAgain = false, syncState = { status: 'idle', at: 0, error: '' };
function scheduleSync() { if (!syncCfg().token) return; syncState.dirty = true; setDot(); clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), 3000); }
function syncStatusText() {
  const cfg = syncCfg(); if (!cfg.token) return 'Not set up.';
  if (syncState.status === 'error') return 'Sync failed: ' + syncState.error;
  if (syncState.status === 'syncing') return 'Syncing…';
  if (!navigator.onLine) return 'Offline. Will sync when back online.';
  return (syncState.dirty ? 'Changes waiting to sync. ' : '') + (cfg.lastSync ? 'Last synced ' + new Date(cfg.lastSync).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '.' : 'Never synced.');
}
function setDot() {
  const dot = document.getElementById('online-dot'); if (!dot) return;
  dot.className = 'dot ' + (!navigator.onLine ? 'off' : syncState.status === 'error' ? 'err' : syncState.status === 'syncing' || syncState.dirty ? 'pending' : '');
  dot.title = syncStatusText();
}
const b64enc = s => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const b64dec = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0)));
function ghUrl(cfg) { return `https://api.github.com/repos/${cfg.repo}/contents/${cfg.path || 'data.json'}`; }
function ghHeaders(cfg) { return { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }; }
/** Union by id; newer updatedAt wins; tombstones drop things deleted after their last edit. */
function mergeData(a, b) {
  const del = {}; for (const src of [a.deleted || {}, b.deleted || {}]) for (const [k, v] of Object.entries(src)) del[k] = Math.max(del[k] || 0, v);
  const pick = (x, y) => (x.updatedAt || 0) >= (y.updatedAt || 0) ? x : y;
  const secs = new Map(); for (const s of [...(b.sectors || []), ...(a.sectors || [])]) secs.set(s.id, secs.has(s.id) ? pick(s, secs.get(s.id)) : s);
  const items = {}; for (const i of [...Object.values(b.items || {}), ...Object.values(a.items || {})]) items[i.id] = items[i.id] ? pick(i, items[i.id]) : i;
  const out = { version: 1, settings: (a.settingsAt || 0) >= (b.settingsAt || 0) ? a.settings : b.settings, settingsAt: Math.max(a.settingsAt || 0, b.settingsAt || 0),
    items: {}, sectors: [], deleted: del, seedVersion: a.seedVersion || b.seedVersion };
  for (const [id, s] of secs) if (!(del['s:' + id] > (s.updatedAt || 0))) out.sectors.push(s);
  for (const [id, i] of Object.entries(items)) if (!(del['i:' + id] > (i.updatedAt || 0))) out.items[id] = i;
  return out;
}
async function syncNow(manual = false) {
  const cfg = syncCfg(); if (!cfg.token || !cfg.repo) return;
  if (!navigator.onLine) { if (manual) toast('Offline'); return; }
  if (syncing) { syncAgain = true; return; }
  syncing = true; syncState.status = 'syncing'; setDot();
  try {
    const r = await fetch(ghUrl(cfg) + '?ref=' + encodeURIComponent(cfg.branch || 'main'), { headers: ghHeaders(cfg), cache: 'no-store' });
    let remote = null, sha = null;
    if (r.status === 200) { const j = await r.json(); sha = j.sha; remote = normalize(JSON.parse(b64dec(j.content))); }
    else if (r.status !== 404) throw new Error(r.status === 401 ? 'token rejected' : r.status === 403 ? 'no access to that repo' : 'GitHub ' + r.status);
    const before = serial(S);
    if (remote) { S = normalize(mergeData(S, remote)); primeHashes(); localStorage.setItem(KEY, serial(S)); }
    const mine = serial(S);
    if (!remote || serial(remote) !== mine) {
      const put = await fetch(ghUrl(cfg), { method: 'PUT', headers: { ...ghHeaders(cfg), 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: `cup-debrief sync ${new Date().toISOString()}`, content: b64enc(mine), branch: cfg.branch || 'main', ...(sha ? { sha } : {}) }) });
      if (put.status === 409 || put.status === 422) { syncAgain = true; } else if (!put.ok) throw new Error('push failed (' + put.status + ')');
    }
    cfg.lastSync = Date.now(); saveSyncCfg(cfg);
    syncState = { status: 'ok', at: cfg.lastSync, error: '', dirty: false };
    if (mine !== before) { rerender(); if (manual) toast('Synced, updated from the other device'); } else if (manual) toast('Synced');
  } catch (e) {
    syncState = { ...syncState, status: 'error', error: e.message || String(e), dirty: true }; if (manual) toast('Sync failed: ' + syncState.error);
  } finally {
    syncing = false; setDot();
    if (syncAgain) { syncAgain = false; setTimeout(() => syncNow(), 1500); }
  }
}

// ============================================================ pwa
function initPWA() {
  const dot = document.getElementById('online-dot');
  setDot(); addEventListener('online', () => { setDot(); syncNow(); }); addEventListener('offline', setDot);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').then(reg => reg.update()).catch(e => console.warn('sw', e));
    // a new version took over: reload once so this open already runs it
    let reloading = false; navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloading || !navigator.serviceWorker.controller) return; reloading = true; location.reload(); });
  }
  const first = !S.sectors.length && !localStorage.getItem(KEY);
  fetch('seed.json').then(r => r.ok ? r.json() : null).then(d => {
    if (!d) return;
    if (first) { S = normalize(d); for (const s of S.sectors) s.updatedAt = 1; for (const i of Object.values(S.items)) i.updatedAt = 1; primeHashes(); localStorage.setItem(KEY, serial(S)); render(); toast('Loaded seed sectors 1–5'); syncNow(); return; }
    if (!loadError && d.seedVersion && S.seedVersion !== d.seedVersion) {
      let n = 0; for (const it of Object.values(d.items || {})) { const mine = S.items[it.id]; if (mine && mine.title !== it.title && !mine.titleEdited) { mine.title = it.title; n++; } }
      S.seedVersion = d.seedVersion; save(); if (n) { render(); }
    }
    syncNow();
  }).catch(() => syncNow());
}
