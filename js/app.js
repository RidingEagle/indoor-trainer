// Screens, sound, storage and export.
(() => {
'use strict';
const C = Core, VERSION = '1.3';
const $ = s => document.querySelector(s), app = $('#app'), nav = $('#nav'), dialog = $('#dialog');
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const n0 = v => v == null ? '--' : Math.round(v);

// ---------- storage ----------
const get = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
const settings = { ftp: null, beep: true, free: 120, kg: null, ...get('settings', {}) };
const save = () => Ble.simulated || put('settings', settings); // the demo leaves real settings alone
let mine = get('workouts', []);
const db = new Promise((ok, no) => { const r = indexedDB.open('indoor-trainer', 1); r.onupgradeneeded = () => { r.result.createObjectStore('rides', { keyPath: 'id' }); r.result.createObjectStore('live'); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
db.catch(() => {});
const tx = async (store, mode, fn) => { const t = (await db).transaction(store, mode), q = fn(t.objectStore(store)); return new Promise((ok, no) => { t.oncomplete = () => ok(q && q.result); t.onerror = t.onabort = () => no(t.error); }); };
const rides = { all: () => tx('rides', 'readonly', s => s.getAll()), get: id => tx('rides', 'readonly', s => s.get(id)), put: r => tx('rides', 'readwrite', s => s.put(r)), del: id => tx('rides', 'readwrite', s => s.delete(id)) };
const live = { get: () => tx('live', 'readonly', s => s.get('ride')), put: r => tx('live', 'readwrite', s => s.put(r, 'ride')), clear: () => tx('live', 'readwrite', s => s.delete('ride')) };

// ---------- sound and screen ----------
let audio = null, lock = null;
function initSound() { try { try { navigator.audioSession.type = 'playback'; } catch (e) {} audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (e) {} }
function beep(freq, len) {
  if (!settings.beep || !audio) return;
  try { if (audio.state !== 'running') audio.resume(); const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime; o.frequency.value = freq; g.gain.setValueAtTime(.4, t); g.gain.exponentialRampToValueAtTime(.001, t + len); o.connect(g).connect(audio.destination); o.start(t); o.stop(t + len); } catch (e) {}
}
let lockTry = 0, lockNote = '';
async function keepAwake(force) {
  if (!ride || !navigator.wakeLock || document.visibilityState !== 'visible' || (lock && lock.released === false) || (!force && Date.now() - lockTry < 10000)) return;
  lockTry = Date.now();
  try { lock = await navigator.wakeLock.request('screen'); if (!ride) { lock.release(); lock = null; } } catch (e) { if (lockNote !== e.message) Ble.note('screen lock: ' + (lockNote = e.message)); }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(true); else if (ride) saveLive(); });

// ---------- shared pieces ----------
function ask(html, buttons) {
  return new Promise(done => {
    dialog.innerHTML = `<div role="dialog" aria-modal="true">${html}${buttons.map(([k, l, cls]) => `<button class="wide ${cls || ''}" data-k="${k}">${l}</button>`).join('')}</div>`; dialog.hidden = false; dialog.querySelector('button').focus();
    dialog.onclick = e => { const b = e.target.closest('button'); if (!b) return; const v = dialog.querySelector('input') ? dialog.querySelector('input').value : null; dialog.hidden = true; done(v != null && b.dataset.k === 'ok' ? v : b.dataset.k); };
  });
}
function graph(items, h = 40) {
  const s = C.flatten(items).filter(x => x.dur), total = s.reduce((a, x) => a + x.dur, 0) || 1, pct = x => C.stepPct(x, settings.ftp), end = (x, v) => x.u === '%' ? v : settings.ftp ? v / settings.ftp * 100 : v / 4;
  const y = v => (h - Math.max(4, Math.min(150, v) / 130 * h)).toFixed(1); let x = 0;
  return `<svg viewBox="0 0 1000 ${h}" height="${h}" preserveAspectRatio="none" aria-hidden="true">${s.map(q => { const a = x, b = x += q.dur / total * 1000, g = Math.min(2, (b - a) / 5); return `<path fill="${C.zone(pct(q)).color}" d="M${a.toFixed(1)} ${h}V${y(end(q, q.v))}L${(b - g).toFixed(1)} ${y(end(q, q.to || q.v))}V${h}z"/>`; }).join('')}</svg>`;
}
const watts = s => { const w = v => Math.round(C.toWatts(v, s.u, settings.ftp)); return s.u === '%' && !settings.ftp ? `${s.v}${s.to ? '–' + s.to : ''}%` : `${w(s.v)}${s.to ? '–' + w(s.to) : ''} W`; };
const needsFtp = w => C.flatten(w.items).some(s => s.u === '%') && !settings.ftp;
const mins = w => Math.round(C.duration(w.items) / 60);
const date = t => new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + new Date(t).toTimeString().slice(0, 5);
const stateText = { off: 'Connect', busy: 'Connecting…', on: 'Connected', lost: 'Reconnecting…' };
const devices = () => `<div class="devices">${[['trainer', 'Trainer'], ['cadence', 'Cadence'], ['heart', 'Heart rate']].map(([k, l]) => { const s = Ble.state(k); return `<button data-a="device" data-v="${k}"><b>${l}</b><span class="${s === 'on' ? 'ok' : s === 'lost' ? 'bad' : 'dim'}">${stateText[s]}</span></button>`; }).join('')}</div>`;

let screen = 'workouts', arg = null, filter = 'All', ride = null, draft = null, timer = null, shown = null;
const tabs = [['workouts', 'Workouts'], ['history', 'History'], ['settings', 'Settings']];
async function show(name, a = null) {
  screen = name; arg = a; app.className = name === 'ride' ? 'riding' : ''; nav.hidden = name === 'ride'; nav.style.display = nav.hidden ? 'none' : '';
  nav.innerHTML = tabs.map(([k, l]) => `<button data-a="tab" data-v="${k}" class="${k === name ? 'on' : ''}">${l}</button>`).join('');
  const html = await views[name](a); if (screen !== name || arg !== a) return; app.innerHTML = html; window.scrollTo(0, 0); if (name === 'ride') paint(true);
}

// ---------- views ----------
const views = {
  workouts() {
    const cats = ['All', ...(mine.length ? ['My workouts'] : []), ...new Set(C.LIBRARY.map(w => w.cat))]; if (!cats.includes(filter)) filter = 'All';
    const list = [...mine.map(w => ({ ...w, cat: 'My workouts' })), ...C.LIBRARY].filter(w => filter === 'All' || w.cat === filter); let last = '';
    return `<h1>Indoor Trainer</h1>${devices()}
      ${Ble.simulated ? '<p class="bad">Demo with simulated devices. Rides are not saved.</p>' : ''}
      ${settings.ftp ? '' : '<div class="card"><b>Set your FTP first</b><p class="dim">Most workouts are based on it. Do the ramp test, or enter a value you already know.</p><div class="row"><button class="main" data-a="open" data-v="ramp">Ramp test</button><button data-a="ftp">Enter FTP</button></div></div>'}
      <div class="row" style="margin-bottom:14px"><button data-a="open" data-v="free">Free ride</button>${settings.ftp ? '<button data-a="open" data-v="ramp">Ramp test</button>' : ''}<button data-a="new">New workout</button></div>
      <div class="chips">${cats.map(c => `<button data-a="filter" data-v="${c}" class="${c === filter ? 'on' : ''}">${c}</button>`).join('')}</div>
      ${list.map(w => { const head = w.cat !== last ? `<h2>${last = w.cat}</h2>` : ''; return `${head}<button class="item" data-a="open" data-v="${esc(w.id)}"><span class="between"><b>${esc(w.name)}</b><span class="num">${mins(w)} min</span></span>${w.info ? `<span class="dim">${esc(w.info)}</span>` : ''}${graph(w.items, 34)}</button>`; }).join('')}`;
  },
  workout(id) {
    const w = find(id), back = '<button data-a="tab" data-v="workouts">Back</button>', start = `<button class="main wide" data-a="start" data-v="${esc(id)}" ${needsFtp(w) ? 'disabled' : ''}>Start</button>`;
    if (id === 'free') return `${back}<h2>Free ride</h2>${devices()}<div class="card"><p>Hold one watt goal for as long as you like. Change it in steps of 5 W while riding.</p><label>Watt goal <input id="free" type="number" inputmode="numeric" min="50" max="600" value="${settings.free}" style="width:110px"> W</label></div>${start}`;
    if (id === 'ramp') return `${back}<h2>Ramp test</h2>${devices()}<div class="card"><p>After a 5-minute warm-up, the target starts at 100 W and rises by 20 W every minute. Keep going until you can't hold it, then stop pedalling.</p><p>Your FTP is estimated as 75% of your best minute, and you decide whether to save it.</p><p class="dim">This is a maximal effort. Skip it if you are ill or have been told to avoid hard exercise, and stop if you feel unwell.</p></div>${start}`;
    return `${back}<h2>${esc(w.name)} · ${mins(w)} min</h2>${devices()}<div class="card">${graph(w.items, 90)}<ul class="steps">${w.items.map(i => i.rep ? `<li><i style="background:${C.zone(C.stepPct(i.steps[0], settings.ftp)).color}"></i><b>${i.rep} ×</b><span>${i.steps.map(s => `${C.fmt(s.dur)} at ${watts(s)}`).join('<br>')}</span></li>` : `<li><i style="background:${C.zone(C.stepPct(i, settings.ftp)).color}"></i><span>${esc(i.n || C.zone(C.stepPct(i, settings.ftp)).name)}</span><span>${C.fmt(i.dur)} at ${watts(i)}</span></li>`).join('')}</ul></div>
      ${needsFtp(w) ? '<p class="bad">Set your FTP before starting this workout.</p>' : ''}${start}<div class="row" style="margin-top:10px"><button data-a="${w.builtin ? 'copy' : 'edit'}" data-v="${esc(id)}">${w.builtin ? 'Copy and change' : 'Edit'}</button>${w.builtin ? '' : `<button class="danger" data-a="delw" data-v="${esc(id)}">Delete</button>`}</div>`;
  },
  edit() {
    const step = (s, p) => `<div class="edit"><div class="row"><label>Minutes<input type="number" inputmode="numeric" min="0" data-p="${p}" data-f="min" value="${Math.floor(s.dur / 60)}"></label><label>Seconds<input type="number" inputmode="numeric" min="0" max="59" data-p="${p}" data-f="sec" value="${s.dur % 60}"></label><label>Target<input type="number" inputmode="numeric" data-p="${p}" data-f="v" value="${s.v}"></label><label>Unit<select data-p="${p}" data-f="u"><option value="%" ${s.u === '%' ? 'selected' : ''}>%</option><option ${s.u === 'W' ? 'selected' : ''}>W</option></select></label></div>
      ${s.to != null ? `<label>Target at the end<input type="number" inputmode="numeric" data-p="${p}" data-f="to" value="${s.to}"></label>` : ''}<div class="tools"><button data-a="up" data-v="${p}" aria-label="Move up">Up</button><button data-a="grad" data-v="${p}">${s.to != null ? 'Constant' : 'Gradual'}</button><button data-a="dup" data-v="${p}">Copy</button><button class="danger" data-a="rm" data-v="${p}">Delete</button></div></div>`;
    return `<div class="between"><button data-a="cancel">Cancel</button><button class="main" data-a="savew">Save</button></div><h2>${draft.isNew ? 'New workout' : 'Edit workout'}</h2><input id="wname" aria-label="Workout name" maxlength="60" style="width:100%;margin-bottom:10px" value="${esc(draft.name)}">
      <div id="preview" class="card">${preview()}</div>${draft.items.map((i, n) => i.rep ? `<div class="edit"><label>Repeat (times)<input type="number" inputmode="numeric" min="1" max="50" data-p="${n}" data-f="rep" value="${i.rep}"></label><div style="height:8px"></div>${i.steps.map((s, m) => step(s, n + '.' + m)).join('')}<div class="tools"><button data-a="addin" data-v="${n}">Add step</button><button data-a="up" data-v="${n}">Up</button><button class="danger" data-a="rm" data-v="${n}">Delete all</button></div></div>` : step(i, n)).join('')}
      <div class="row"><button data-a="addstep">Add step</button><button data-a="addrep">Add repeat</button></div>`;
  },
  ride: () => `<div class="between top"><span>Total <b class="num" id="r-total"></b></span><span id="r-leftbox">Left <b class="num" id="r-left"></b></span></div>
    <div class="int" id="r-int"><div id="r-name"></div><div class="clock num" id="r-clock"></div><div class="dim num" id="r-done"></div><div class="msg" id="r-msg" hidden></div></div>
    <div class="pow"><div><b class="num" id="r-p"></b> W</div><div class="t">Target <b class="num" id="r-t"></b> W <span class="dim" id="r-ease"></span></div></div>
    <div class="two"><div class="live"><b class="num" id="r-c"></b> rpm</div><div class="live"><b class="num" id="r-h"></b> bpm</div>
      <div class="avg"><span>Avg W<b class="num" id="r-ap"></b></span><span>Interval<b class="num" id="r-ip"></b></span></div><div class="avg"><span>Avg bpm<b class="num" id="r-ah"></b></span><span>Interval<b class="num" id="r-ih"></b></span></div></div>
    <div class="move num dim"><span><b id="r-v"></b> km/h</span><span>Avg <b id="r-av"></b> km/h</span><span><b id="r-d"></b> km</span></div>
    ${ride.workout.kind === 'free' ? '' : `<div class="graph">${graph(ride.workout.items, 34)}<div class="marker" id="r-mark"></div></div>`}<div class="up" id="r-up"></div><div class="row bar" id="r-bar"></div>`,
  async history() {
    let all; try { all = (await rides.all()).sort((a, b) => b.start - a.start); } catch (e) { return `<h1>History</h1><p class="bad">Rides could not be read: ${esc(e && e.message)}</p>`; }
    return `<h1>History</h1>${all.length ? all.map(r => `<button class="item" data-a="ridelog" data-v="${esc(r.id)}"><span class="between"><b>${esc(r.name)}</b><span class="num">${C.fmt(r.sec)}</span></span><span class="dim">${date(r.start)}<br>${n0(r.avgP)} W · ${n0(r.avgH)} bpm${r.exported ? ' · exported' : ''}</span></button>`).join('') : '<p class="dim">Your finished rides will appear here.</p>'}`;
  },
  async log(id) {
    const r = typeof id === 'string' ? await rides.get(id) : id; shown = r; if (!r) return '<p>Ride not found.</p>';
    if (!r.kg) r.kg = settings.kg || 75; const m = C.motion(r.p, r.ts, r.kg), km = m.dist[m.dist.length - 1] / 1000;
    const est = r.kind === 'ramp' && r.newFtp, demo = Ble.simulated;
    return `<button data-a="tab" data-v="history">Back</button><h2>${esc(r.name)}</h2><p class="dim">${date(r.start)}</p>${est ? `<div class="card"><b>Estimated FTP: ${r.newFtp} W</b><p class="dim">${settings.ftp ? `Currently saved: ${settings.ftp} W` : 'No FTP saved yet'}</p>${settings.ftp === r.newFtp ? '<p class="ok">Saved as your FTP</p>' : `<button class="main" data-a="useftp" data-v="${r.newFtp}">Save as my FTP</button>`}</div>` : ''}
      <div class="stats">${[['Riding time', C.fmt(r.sec)], ['Average power', n0(r.avgP) + ' W'], ['Average heart rate', n0(r.avgH) + ' bpm'], ['Highest heart rate', n0(r.maxH) + ' bpm'], ['Average cadence', n0(r.avgC) + ' rpm'], ['Calories (estimate)', n0(r.kcal) + ' kcal'], ['Distance (estimate)', km.toFixed(2) + ' km'], ['Average speed (estimate)', (km / r.sec * 3600).toFixed(1) + ' km/h']].map(([l, v]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join('')}</div>
      ${demo ? '<p class="bad" style="margin-top:12px">Demo ride: not saved.</p>' : '<button class="main wide" data-a="fit">Export ride (FIT file)</button><p class="dim" style="margin-top:8px">Choose Save to Files, or open it in your Apple Health import app.</p>'}
      <h2>Intervals</h2><ul class="steps">${r.laps.map(l => `<li><span>${esc(l.name)}<br><span class="dim">${C.fmt(l.to - l.from)}, target ${l.target} W</span></span><span class="num">${n0(C.mean(r.p, l.from, l.to))} W<br><span class="dim">${n0(C.mean(r.h, l.from, l.to))} bpm</span></span></li>`).join('')}</ul>${demo ? '' : `<button class="danger wide" data-a="delride" data-v="${esc(r.id)}">Delete ride</button>`}`;
  },
  settings: () => `<h1>Settings</h1><div class="card between"><span>FTP<br><b>${settings.ftp ? settings.ftp + ' W' : 'Not set'}</b></span><button data-a="ftp">Change</button></div>
    <div class="card"><div class="between"><span>Body weight<br><b>${settings.kg ? settings.kg + ' kg' : 'Not set (75 kg used)'}</b></span><button data-a="kg">Change</button></div><p class="dim" style="margin:10px 0 0">Used to estimate speed and distance from your watts, as if on a flat road without wind.</p></div>
    <div class="card between"><span>Interval beeps<br><b>${settings.beep ? 'On' : 'Off'}</b></span><button data-a="beep">${settings.beep ? 'Turn off' : 'Turn on'}</button></div>
    <div class="card"><b>Backup</b><p class="dim">One file with your settings, workouts and all rides. Save it to TrueNAS through the Files app.</p><button data-a="backup" class="main wide">Back up everything</button><label><input id="restore" type="file" accept=".json,application/json" hidden><button data-a="restore" class="wide">Restore a backup</button></label></div>
    <div class="card"><b>Help</b><p class="dim">If a connection fails, copy the diagnostics and send them to Claude.</p><button data-a="diag" class="wide">Copy diagnostics</button>${Ble.simulated ? '<button data-a="reload" class="wide">Leave demo</button>' : '<button data-a="demo" class="wide">Try with simulated devices</button>'}</div><p class="dim">Version ${VERSION}</p>`,
};
const find = id => id === 'free' ? C.freeRide(settings.free) : id === 'ramp' ? C.RAMP : mine.find(w => w.id === id) || C.LIBRARY.find(w => w.id === id);

// ---------- riding ----------
function begin(workout, saved) {
  initSound(); ride = new C.Ride(workout, settings.ftp, Date.now(), saved); if (!saved) ride.kg = settings.kg || 75; ride.range = Ble.range; ride.avg = []; ride.savedAt = 0;
  show('ride'); keepAwake(true); clearInterval(timer); timer = setInterval(loop, 250); loop();
}
function loop() {
  if (!ride) return; const now = Date.now(), s = Ble.read(); ride.range = Ble.range;
  if (s.power == null) ride.avg = []; else ride.avg.push([now, s.power]); while (ride.avg.length && now - ride.avg[0][0] > 3000) ride.avg.shift();
  for (const e of ride.tick(now, s)) {
    if (e === 'pause' || e === 'resume') Ble.note(`ride: ${e === 'pause' ? 'paused (' + ride.reason + ')' : 'running'} at ${C.fmt(ride.elapsedMs / 1000)}`);
    if (e === 'beep') beep(880, .15); if (e === 'step') { beep(1320, .5); const el = $('#r-int'); if (el) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); } }
    if (e === 'pause') { beep(440, .3); saveLive(); } if (e === 'done') { beep(1320, .9); return end(); }
  }
  Ble.target(ride.command()); keepAwake(); if (now - ride.savedAt > 5000) saveLive(); if (screen === 'ride') paint(false, s);
}
function saveLive() { if (!ride || Ble.simulated || !ride.p.length || ride.state === 'done') return; ride.savedAt = Date.now(); live.put(ride.snapshot()).catch(e => Ble.note('autosave: ' + (e && e.message))); }
async function end() {
  const r = ride; clearInterval(timer); r.finish(); ride = null; Ble.stop(); if (lock) { try { lock.release(); } catch (e) {} lock = null; }
  if (r.p.length < 10) { if (!Ble.simulated) live.clear().catch(() => {}); return show('workouts'); }
  const rec = C.summary(r); if (r.workout.kind === 'ramp') rec.newFtp = r.rampFtp();
  if (!Ble.simulated) try { await rides.put(rec); await live.clear(); } catch (e) { await ask(`<h2>The ride could not be stored</h2><p>Export it now so you don't lose it.</p>`, [['ok', 'OK', 'main']]); }
  show('log', rec);
}
const REASON = { start: ['Start pedalling', 'The clock starts when you do'], resume: ['Start pedalling', 'To continue the workout'], pedals: ['Paused', 'Pedal to continue'], trainer: ['Trainer connection lost', 'Pedal to wake it up. Not back after 30 seconds? Tap here.'], gap: ['Paused', 'The app was in the background. Pedal to continue'], manual: ['Paused', ''] };
function paint(full, s = Ble.read()) {
  const r = ride; if (!r || !$('#r-total')) return; const cur = r.current, set = (id, v) => { const e = $('#r-' + id); if (e && e.textContent !== String(v)) e.textContent = v; };
  const n = r.p.length, key = [r.state, r.step, r.intensity, r.workout.kind === 'free' && cur.v].join();
  set('total', C.fmt(Math.floor(r.elapsedMs / 1000))); set('left', r.totalLeft == null ? '--' : C.fmt(Math.ceil(r.totalLeft)));
  set('clock', r.stepLeft == null ? C.fmt(Math.floor(r.stepMs / 1000)) : C.fmt(Math.ceil(r.stepLeft - .001))); set('done', cur.dur ? `${C.fmt(Math.floor(r.stepMs / 1000))} of ${C.fmt(cur.dur)} done` : 'Riding time');
  set('p', n0(r.avg.length ? r.avg.reduce((a, x) => a + x[1], 0) / r.avg.length : null)); set('t', r.target()); set('c', n0(s.cadence)); set('h', n0(s.hr));
  set('v', (r.state === 'running' ? r.speed * 3.6 : 0).toFixed(1)); set('av', (n ? r.dist / n * 3.6 : 0).toFixed(1)); set('d', (r.dist / 1000).toFixed(2));
  set('ap', n0(C.mean(r.p))); set('ip', n0(C.mean(r.p, r.lapFrom))); set('ah', n0(C.mean(r.h))); set('ih', n0(C.mean(r.h, r.lapFrom)));
  set('ease', Ble.refused ? '· not accepted by trainer' : r.relief ? '· eased, spin up' : r.ease && r.state === 'running' ? '· easing in' : '');
  if ($('#r-mark')) { const total = C.duration(r.workout.items), done = r.steps.slice(0, r.step).reduce((a, x) => a + x.dur, 0) + r.stepMs / 1000; $('#r-mark').style.left = Math.min(100, done / total * 100) + '%'; }
  const msg = $('#r-msg'), why = r.state === 'running' ? null : !s.trainer && r.reason !== 'manual' ? (Ble.state('trainer') === 'off' ? ['Trainer not connected', 'Tap here to connect it'] : REASON.trainer) : REASON[r.reason];
  const html = why ? `${why[0]}<span>${why[1]}</span>` : ''; if (msg.dataset.h !== html) { msg.dataset.h = html; msg.innerHTML = html; msg.hidden = !why; }
  if (!full && r.painted === key) return; r.painted = key;
  const pctNow = r.target() / (r.ftp || 200) * 100; app.style.setProperty('--z', C.zone(pctNow).color);
  set('name', r.workout.kind === 'free' ? 'Free ride' : `Interval ${r.step + 1}${r.workout.kind ? '' : ' of ' + r.steps.length} · ${cur.n || C.zone(C.stepPct(cur, r.ftp)).name}`);
  const up = (l, x) => x ? `<div><span class="dim">${l}</span><span class="num">${C.fmt(x.dur)} at ${r.target(x)}${x.to ? '–' + r.target({ ...x, v: x.to, to: 0 }) : ''} W</span></div>` : '';
  $('#r-up').innerHTML = r.workout.kind === 'free' ? '' : up('Next', r.steps[r.step + 1]) + up('Then', r.steps[r.step + 2]) || '<div><span class="dim">Last interval</span></div>';
  const paused = r.state === 'paused' || (r.state === 'waiting' && n), adj = r.workout.kind === 'ramp' ? '' : `<button data-a="less" aria-label="Easier">−</button><span class="pct num">${r.workout.kind ? cur.v + ' W' : r.intensity + '%'}</span><button data-a="more" aria-label="Harder">+</button>`;
  $('#r-bar').innerHTML = adj + (paused ? `${r.state === 'paused' ? '<button class="main" data-a="resume">Resume</button>' : ''}<button data-a="finish">Finish</button>` : r.state === 'waiting' ? '<button data-a="finish">Cancel</button>' : `<button data-a="pause">Pause</button>${r.workout.kind ? '' : '<button data-a="skip">Skip</button>'}`);
}

// ---------- editor ----------
const preview = () => `<div class="between"><b class="num">${C.fmt(C.duration(draft.items))}</b><span class="dim">${settings.ftp ? 'FTP ' + settings.ftp + ' W' : 'FTP not set'}</span></div>${graph(draft.items, 60)}`;
const at = p => { const [a, b] = String(p).split('.').map(Number); return b == null || isNaN(b) ? { list: draft.items, i: a } : { list: draft.items[a].steps, i: b }; };
const blank = (v = 60, dur = 300) => ({ dur, v, u: '%' });
function edit(w, isNew) { draft = { id: w && !isNew ? w.id : 'w' + Date.now(), name: w ? w.name + (isNew ? ' (copy)' : '') : 'My workout', items: w ? JSON.parse(JSON.stringify(w.items)) : [{ ...blank(50, 600), to: 75 }, { rep: 4, steps: [blank(90, 300), blank(55, 180)] }, blank(50, 300)], isNew }; show('edit'); }
function check() {
  for (const i of draft.items) if (i.rep != null && !(i.rep >= 1 && i.rep <= 50)) return 'Repeats must be between 1 and 50.';
  const s = C.flatten(draft.items); if (!s.length) return 'Add at least one step.'; if (s.some(x => !(x.dur >= 5))) return 'Each step must last at least 5 seconds.'; if (C.duration(draft.items) > 6 * 3600) return 'A workout can be 6 hours at most.';
  for (const x of s) for (const v of x.to != null ? [x.v, x.to] : [x.v]) if (!(v > 0) || v > (x.u === '%' ? 250 : 2000)) return 'Each target must be above 0, up to 250% or 2000 W.';
  return null;
}
document.addEventListener('input', e => {
  const { p, f } = e.target.dataset; if (e.target.id === 'wname') draft.name = e.target.value; if (e.target.id === 'free') settings.free = Math.min(600, Math.max(50, Math.round(+e.target.value) || 120));
  if (!p || !draft) return; const { list, i } = at(p), s = list[i], v = Math.round(Number(e.target.value)) || 0;
  if (f === 'u') { const ftp = settings.ftp; if (ftp && s.u !== e.target.value) for (const k of ['v', 'to']) if (s[k] != null) s[k] = Math.round(e.target.value === 'W' ? s[k] * ftp / 100 : s[k] / ftp * 100); s.u = e.target.value; delete s.n; show('edit'); return; }
  if (f === 'min') s.dur = Math.max(0, v) * 60 + s.dur % 60; else if (f === 'sec') s.dur = Math.floor(s.dur / 60) * 60 + Math.max(0, Math.min(59, v)); else { s[f] = v; if (f !== 'rep') delete s.n; }
  if (!check()) $('#preview').innerHTML = preview();
});

// ---------- export ----------
async function share(bytes, name, type) {
  const file = new File([bytes], name, { type });
  try { await navigator.share({ files: [file] }); return true; }
  catch (e) {
    if (e && e.name === 'AbortError') return false;
    if (!navigator.share) { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click(); return true; }
    await ask(`<h2>The file could not be shared</h2><p>${esc(e && e.message || e)}</p>`, [['ok', 'OK', 'main']]); return false;
  }
}
const stamp = t => { const d = new Date(t), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`; };
document.addEventListener('change', async e => {
  if (e.target.id !== 'restore' || !e.target.files[0]) return;
  try {
    const b = JSON.parse(await e.target.files[0].text()); if (b.app !== 'indoor-trainer' || !Array.isArray(b.rides) || !Array.isArray(b.workouts)) throw new Error('This is not a backup from this app.');
    if (await ask(`<h2>Restore this backup?</h2><p>It has ${b.rides.length} rides and ${b.workouts.length} own workouts. They are added to what is already here, and settings are replaced.</p>`, [['yes', 'Restore', 'main'], ['no', 'Cancel']]) !== 'yes') return;
    for (const r of b.rides) await rides.put(r); mine = [...mine.filter(w => !b.workouts.some(x => x.id === w.id)), ...b.workouts]; put('workouts', mine); Object.assign(settings, b.settings); save(); show('history');
  } catch (err) { ask(`<h2>Backup not restored</h2><p>${esc(err.message)}</p>`, [['ok', 'OK', 'main']]); }
});

// ---------- taps ----------
const actions = {
  tab: v => show(v), filter: v => { const y = scrollY; filter = v; show('workouts').then(() => scrollTo(0, y)); }, open: v => show('workout', v),
  async device(k) {
    if (Ble.simulated) return; const l = Ble.links[k];
    if (l.state === 'off' && !l.error) return l.choose(false);
    const v = await ask(`<h2>${{ trainer: 'Trainer', cadence: 'Cadence sensor', heart: 'Heart rate monitor' }[k]}</h2><p>${l.name ? esc(l.name) + ': ' : ''}${{ off: 'not connected', busy: 'connecting…', on: 'connected', lost: 'reconnecting…' }[l.state]}</p>${l.error ? `<p class="bad">${esc(l.error)}</p>` : ''}`, [['pick', l.state === 'off' ? 'Try again' : 'Choose another device', 'main'], ['all', 'Show all Bluetooth devices'], ...(l.state === 'off' ? [] : [['off', 'Disconnect', 'danger']]), ['x', 'Close']]);
    if (v === 'pick') l.choose(false); if (v === 'all') l.choose(true); if (v === 'off') l.drop();
  },
  async ftp() { const v = await ask(`<h2>Your FTP</h2><p class="dim">The highest power you could hold for about an hour.</p><input type="number" inputmode="numeric" aria-label="FTP in watts" style="width:100%" value="${settings.ftp || ''}">`, [['ok', 'Save', 'main'], ['x', 'Cancel']]); if (v === 'x') return; const n = Math.round(+v); if (n >= 50 && n <= 600) { settings.ftp = n; save(); show(screen, arg); } else ask('<p>Enter a value between 50 and 600 W.</p>', [['ok', 'OK', 'main']]); },
  async kg() { const v = await ask(`<h2>Body weight</h2><p class="dim">In kg. Applies to new rides.</p><input type="number" inputmode="decimal" step="0.1" aria-label="Body weight in kg" style="width:100%" value="${settings.kg || ''}">`, [['ok', 'Save', 'main'], ['x', 'Cancel']]); if (v === 'x') return; const n = Math.round(parseFloat(String(v).replace(',', '.')) * 10) / 10; if (n >= 30 && n <= 200) { settings.kg = n; save(); show('settings'); } else ask('<p>Enter a weight between 30 and 200 kg.</p>', [['ok', 'OK', 'main']]); },
  useftp(v) { settings.ftp = +v; save(); show('log', shown); },
  start(v) { save(); const w = find(v); if (Ble.state('trainer') === 'off') { initSound(); return actions.device('trainer'); } begin(JSON.parse(JSON.stringify(w))); },
  pause: () => { ride.pause(); saveLive(); loop(); }, resume: () => { initSound(); ride.resume(); loop(); }, skip: () => { if (ride.skip() === 'done') end(); else { beep(1320, .4); loop(); } }, less: () => { ride.adjust(-1); loop(); }, more: () => { ride.adjust(1); loop(); },
  async finish() { if (!ride.p.length) return end(); if (await ask('<h2>Finish this ride?</h2><p>It will be saved in your history.</p>', [['yes', 'Finish ride', 'main'], ['no', 'Keep riding'], ['drop', 'Discard ride', 'danger']]).then(v => { if (v === 'drop') ride.p = []; return v !== 'no'; })) end(); },
  new: () => edit(null, true), copy: v => edit(find(v), true), edit: v => edit(find(v), false), cancel: () => show('workouts'),
  savew() { const e = check(); if (e) return ask(`<p>${e}</p>`, [['ok', 'OK', 'main']]); const w = { id: draft.id, name: draft.name.trim() || 'My workout', items: draft.items }; mine = mine.some(x => x.id === w.id) ? mine.map(x => x.id === w.id ? w : x) : [...mine, w]; put('workouts', mine); filter = 'All'; show('workout', w.id); },
  async delw(v) { if (await ask('<h2>Delete this workout?</h2>', [['yes', 'Delete', 'danger'], ['no', 'Cancel']]) === 'yes') { mine = mine.filter(w => w.id !== v); put('workouts', mine); show('workouts'); } },
  rm: p => { const { list, i } = at(p); list.splice(i, 1); draft.items = draft.items.filter(x => !x.rep || x.steps.length); redraw(); }, up: p => { const { list, i } = at(p); if (i) list.splice(i - 1, 0, ...list.splice(i, 1)); redraw(); }, dup: p => { const { list, i } = at(p); list.splice(i, 0, { ...list[i] }); redraw(); },
  grad: p => { const { list, i } = at(p), s = list[i]; if (s.to != null) delete s.to; else s.to = s.v; redraw(); }, addin: n => { draft.items[n].steps.push(blank()); redraw(); }, addstep: () => { draft.items.push(blank()); redraw(); }, addrep: () => { draft.items.push({ rep: 3, steps: [blank(90), blank(55, 180)] }); redraw(); },
  ridelog: v => show('log', v), async fit() { const r = shown; if (await share(C.toFit(r), `ride-${stamp(r.start)}.fit`, 'application/octet-stream')) { r.exported = true; rides.put(r).catch(() => {}); } },
  async delride(v) { if (await ask('<h2>Delete this ride?</h2><p>This cannot be undone.</p>', [['yes', 'Delete', 'danger'], ['no', 'Cancel']]) === 'yes') { await rides.del(v); show('history'); } },
  beep: () => { settings.beep = !settings.beep; save(); initSound(); beep(880, .2); show('settings'); }, restore: () => $('#restore').click(),
  async backup() { share(JSON.stringify({ app: 'indoor-trainer', version: 1, saved: new Date().toISOString(), settings, workouts: mine, rides: await rides.all() }), `indoor-trainer-backup-${stamp(Date.now())}.json`, 'application/json'); },
  async diag() { const t = Ble.report(); try { await navigator.clipboard.writeText(t); ask('<p>Diagnostics copied.</p>', [['ok', 'OK', 'main']]); } catch (e) { ask(`<textarea readonly style="width:100%;height:260px;font-size:13px">${esc(t)}</textarea>`, [['ok', 'Close', 'main']]); } },
  demo: () => { Ble.simulate(); if (!settings.ftp) settings.ftp = 200; show('workouts'); }, reload: () => location.reload(),
};
const redraw = () => { const y = scrollY; show('edit').then(() => scrollTo(0, y)); };
document.addEventListener('click', e => { const m = e.target.closest('#r-msg'); if (m && Ble.state('trainer') === 'off') return actions.device('trainer'); if (m && Ble.state('trainer') === 'lost') return Ble.links.trainer.choose(false); const b = e.target.closest('[data-a]'); if (b && !b.disabled) actions[b.dataset.a](b.dataset.v); });
for (const g of ['gesturestart', 'dblclick']) document.addEventListener(g, e => { if (screen === 'ride') e.preventDefault(); }, { passive: false }); // no zoom while riding
Ble.onchange = () => { const d = $('.devices'); if (d) d.outerHTML = devices(); };

// ---------- start ----------
show('workouts');
live.get().then(async s => {
  if (!s || !s.p || !s.p.length) return;
  const v = await ask(`<h2>Unfinished ride</h2><p>${esc(s.workout.name)}, ${C.fmt(s.p.length)} ridden on ${date(s.start)}.</p>`, [['go', 'Continue', 'main'], ['end', 'Finish and save'], ['drop', 'Discard', 'danger']]);
  if (v === 'drop') return live.clear(); begin(s.workout, s); if (v === 'end') end();
}).catch(e => Ble.note('storage: ' + (e && e.message)));
})();
