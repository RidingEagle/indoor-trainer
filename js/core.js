// Training logic with no browser dependencies: workouts, ride engine, averages, FIT export.
(root => {
'use strict';

// ---------- workouts ----------
// A workout has items: steps { dur, v, u, to?, n? } or repeats { rep, steps }.
// dur = seconds (null = open-ended), v = target, u = '%' of FTP or 'W', to = target at the end of a gradual step.
const st = (min, v, n, to) => ({ dur: Math.round(min * 60), v, u: '%', ...(to ? { to } : {}), ...(n ? { n } : {}) });
const warm = min => st(min, 50, 'Warm-up', 75), cool = min => st(min, 60, 'Cool-down', 45);
const rep = (n, on, pct, off, name, rest = 55) => ({ rep: n, steps: [st(on, pct, name), st(off, rest, 'Easy')] });
const steady = min => { const out = []; for (let i = 0; min > 0; i++, min -= 10) out.push(st(Math.min(10, min), i % 2 ? 70 : 65, 'Endurance')); return out; };
const lib = (id, cat, name, info, items) => ({ id, cat, name, info, items, builtin: true });

const LIBRARY = [
  lib('oly60', 'Triathlon', 'Olympic race effort', '3 × 10 min at 90%', [warm(12), rep(3, 10, 90, 5, 'Race effort'), cool(3)]),
  lib('oly75', 'Triathlon', 'Olympic race effort, long', '3 × 15 min at 90%', [warm(12), rep(3, 15, 90, 5, 'Race effort'), cool(3)]),
  lib('half90', 'Triathlon', '70.3 race effort', '3 × 20 min at 80%', [warm(10), rep(3, 20, 80, 5, 'Race effort'), cool(5)]),
  lib('half120', 'Triathlon', '70.3 race effort, long', '4 × 20 min at 80%', [warm(12), rep(4, 20, 80, 5, 'Race effort'), cool(8)]),
  lib('end120', 'Triathlon', 'Long endurance', 'Steady at 65–70%', [warm(10), ...steady(105), cool(5)]),
  ...[20, 30, 45].map(m => lib('rec' + m, 'Recovery', 'Recovery', 'Easy spinning at 52%', [st(3, 45, 'Warm-up'), st(m - 6, 52, 'Recovery'), st(3, 45, 'Cool-down')])),
  ...[[30, 5, 3], [45, 5, 5], [60, 8, 5], [90, 10, 5]].map(([m, a, b]) => lib('end' + m, 'Endurance', 'Endurance', 'Steady at 65–70%', [warm(a), ...steady(m - a - b), cool(b)])),
  lib('tem45', 'Tempo', 'Tempo', '2 × 12 min at 83%', [warm(8), rep(2, 12, 83, 4, 'Tempo'), cool(5)]),
  lib('tem60', 'Tempo', 'Tempo', '3 × 12 min at 83%', [warm(8), rep(3, 12, 83, 4, 'Tempo'), cool(4)]),
  lib('ss45', 'Sweet spot', 'Sweet spot', '3 × 8 min at 90%', [warm(8), rep(3, 8, 90, 3, 'Sweet spot'), cool(4)]),
  lib('ss60', 'Sweet spot', 'Sweet spot', '4 × 8 min at 91%', [warm(10), rep(4, 8, 91, 3, 'Sweet spot'), cool(6)]),
  lib('ss75', 'Sweet spot', 'Sweet spot', '4 × 10 min at 91%', [warm(12), rep(4, 10, 91, 4, 'Sweet spot'), cool(7)]),
  lib('thr45', 'Threshold', 'Threshold', '2 × 10 min at 97%', [warm(12), rep(2, 10, 97, 5, 'Threshold'), cool(3)]),
  lib('thr60', 'Threshold', 'Threshold', '2 × 15 min at 97%', [warm(12), rep(2, 15, 97, 6, 'Threshold'), cool(6)]),
  lib('vo45', 'VO2max', 'VO2max', '5 × 3 min at 112%', [warm(10), rep(5, 3, 112, 3, 'VO2max', 50), cool(5)]),
  lib('vo60', 'VO2max', 'VO2max', '5 × 4 min at 110%', [warm(13), rep(5, 4, 110, 4, 'VO2max', 50), cool(7)]),
  lib('si30', 'Short intervals', 'Short intervals', '2 sets of 7 × 30 s at 120%', [warm(8), rep(7, .5, 120, .5, 'Hard', 50), st(3, 55, 'Easy'), rep(7, .5, 120, .5, 'Hard', 50), cool(5)]),
  lib('si45', 'Short intervals', 'Short intervals', '3 sets of 8 × 30 s at 120%', [warm(8), rep(8, .5, 120, .5, 'Hard', 50), st(4, 55, 'Easy'), rep(8, .5, 120, .5, 'Hard', 50), st(4, 55, 'Easy'), rep(8, .5, 120, .5, 'Hard', 50), cool(5)]),
];
const freeRide = watts => ({ id: 'free', kind: 'free', name: 'Free ride', items: [{ dur: null, v: watts, u: 'W', n: 'Free ride' }] });
const RAMP = { id: 'ramp', kind: 'ramp', name: 'Ramp test', items: [{ dur: 300, v: 70, u: 'W', n: 'Warm-up' },
  ...Array.from({ length: 26 }, (_, i) => ({ dur: 60, v: 100 + 20 * i, u: 'W', n: 'Ramp ' + (i + 1) }))] };

const flatten = items => items.flatMap(i => i.rep ? Array.from({ length: i.rep }, () => i.steps).flat() : [i]);
const duration = items => flatten(items).reduce((s, x) => s + (x.dur || 0), 0);
const toWatts = (v, u, ftp) => u === '%' ? v / 100 * (ftp || 0) : v;
const ZONES = [[56, 'Recovery', '#8497a8'], [76, 'Endurance', '#4aa8ff'], [91, 'Tempo', '#4fcf86'], [106, 'Threshold', '#f2cc4d'], [121, 'VO2max', '#ff9a4a'], [Infinity, 'Anaerobic', '#ff6b61']];
const zone = pct => { const z = ZONES.find(x => pct < x[0]); return { name: z[1], color: z[2] }; };
const stepPct = (s, ftp) => { const v = s.to ? (s.v + s.to) / 2 : s.v; return s.u === '%' ? v : ftp ? v / ftp * 100 : 65; };
const fmt = sec => { sec = Math.max(0, Math.round(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = String(sec % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`; };

// ---------- statistics ----------
const mean = (a, from = 0, to = a.length, skipZero = false) => { let s = 0, n = 0; for (let i = from; i < to; i++) { const v = a[i]; if (v == null || (skipZero && !v)) continue; s += v; n++; } return n ? s / n : null; };
const peak = (a, from = 0, to = a.length) => { let m = null; for (let i = from; i < to; i++) if (a[i] != null && (m == null || a[i] > m)) m = a[i]; return m; };
const best = (a, from, len) => { let s = 0, top = null; for (let i = from; i < a.length; i++) { s += a[i] || 0; if (i >= from + len) s -= a[i - len] || 0; if (i >= from + len - 1 && (top == null || s > top)) top = s; } return top == null ? null : top / len; };
const joules = (p, from = 0, to = p.length) => { let s = 0; for (let i = from; i < to; i++) s += p[i] || 0; return s; };
const kcal = j => j / 4184 / .24; // 24% is a typical efficiency for cycling

// ---------- estimated speed ----------
// A trainer's own speed depends on the gear, so speed is worked out from power: a flat road, no wind, CdA 0.32,
// rolling resistance 0.005, a 9 kg bike, and inertia. One step is one second. Speed in m/s.
const BIKE_KG = 9;
const nextSpeed = (v, watts, kg) => { const m = (kg || 75) + BIKE_KG; return Math.max(0, v + ((watts || 0) / Math.max(v, 1.5) - .5 * 1.2 * .32 * v * v - (v > 0 ? .005 * m * 9.81 : 0)) / m); };
// Speed and distance for every second; each stop longer than 2 s starts again from standstill.
function motion(p, ts, kg) { let v = 0, d = 0; const speed = [], dist = []; for (let i = 0; i < p.length; i++) { if (i && ts[i] - ts[i - 1] > 2) v = 0; v = nextSpeed(v, p[i], kg); d += v; speed.push(v); dist.push(d); } return { speed, dist }; }

// ---------- ride engine ----------
const STOP_MS = 4000, EASE_MS = 10000;
class Ride {
  constructor(workout, ftp, now, saved) {
    Object.assign(this, { workout, ftp, id: 'r' + now, start: null, state: 'waiting', reason: 'start', step: 0, stepMs: 0, elapsedMs: 0,
      intensity: 100, kg: 75, p: [], c: [], h: [], ts: [], laps: [], lapFrom: 0, range: [50, 600] }, saved || {});
    if (saved && this.state !== 'done') { this.state = 'waiting'; this.reason = 'start'; }
    const m = motion(this.p, this.ts, this.kg); this.speed = 0; this.dist = m.dist.length ? m.dist[m.dist.length - 1] : 0;
    this.steps = flatten(workout.items); this.last = now; this.idle = 0; this.active = 0; this.low = 0; this.relief = false; this.ease = null; this.acc = [];
  }
  snapshot() { const { workout, ftp, id, start, state, step, stepMs, elapsedMs, intensity, kg, p, c, h, ts, laps, lapFrom, range } = this; return { kg, workout, ftp, id, start, state, step, stepMs, elapsedMs, intensity, p, c, h, ts, laps, lapFrom, range }; }
  get current() { return this.steps[this.step]; }
  get inRamp() { return this.workout.kind === 'ramp' && this.step > 0; }
  get stepLeft() { return this.current.dur == null ? null : this.current.dur - this.stepMs / 1000; }
  get totalLeft() { return this.workout.kind ? null : this.steps.slice(this.step + 1).reduce((s, x) => s + x.dur, 0) + this.stepLeft; }
  clamp(w) { return Math.round(Math.min(this.range[1], Math.max(this.range[0], w))); }
  target(step = this.current, ms = step === this.current ? this.stepMs : 0) {
    const v = step.to ? step.v + (step.to - step.v) * Math.min(1, ms / 1000 / step.dur) : step.v;
    return this.clamp(toWatts(v, step.u, this.ftp) * (this.workout.kind ? 1 : this.intensity / 100));
  }
  // What the trainer is told: the lowest load unless riding, and softened after a pause or when bogged down.
  command() {
    if (this.state !== 'running') return this.range[0];
    let f = 1;
    if (this.relief) f = .6; else if (this.ease) f = this.ease.from + (1 - this.ease.from) * Math.min(1, this.ease.ms / this.ease.dur);
    return this.clamp(this.target() * f);
  }
  pause() { if (this.state === 'running') { this.state = 'paused'; this.reason = 'manual'; } }
  resume() { if (this.state === 'paused') { this.state = 'waiting'; this.reason = 'resume'; this.active = 0; } }
  adjust(dir) {
    if (this.workout.kind === 'free') this.current.v = this.clamp(this.current.v + dir * 5);
    else if (!this.workout.kind) this.intensity = Math.min(130, Math.max(50, this.intensity + dir * 5));
  }
  closeLap() {
    const s = this.current;
    if (this.p.length > this.lapFrom) this.laps.push({ from: this.lapFrom, to: this.p.length, name: s.n || zone(stepPct(s, this.ftp)).name, target: this.target(s, 0) });
    this.lapFrom = this.p.length;
  }
  next(carry = 0) {
    this.closeLap();
    if (this.step + 1 >= this.steps.length) { this.state = 'done'; return 'done'; }
    this.step++; this.stepMs = carry; this.relief = false; this.low = 0; return 'step';
  }
  skip() { return this.state === 'done' || this.workout.kind ? null : this.next(); }
  finish() { if (this.state !== 'done') { this.closeLap(); this.state = 'done'; } }

  // s = { power, cadence, hr, trainer }: null means no current reading. Returns events for sound and screen.
  tick(now, s) {
    const ev = [], gap = now - this.last; let dt = Math.max(0, gap); this.last = now;
    if (this.state === 'done') return ev;
    const moving = s.trainer && (s.cadence > 0 || s.power > (s.cadence == null ? 0 : 40));
    const stop = reason => { this.state = 'waiting'; this.reason = reason; this.active = 0; ev.push('pause'); };
    if (this.state === 'waiting') {
      this.active = moving ? this.active + Math.min(dt, 1000) : 0;
      if (this.active < 700) return ev;
      if (this.p.length) this.ease = { from: .5, ms: 0, dur: EASE_MS };
      if (!this.start) this.start = now;
      this.state = 'running'; this.idle = this.low = 0; this.relief = false; this.acc = []; ev.push('resume');
      return ev;
    }
    if (this.state !== 'running') return ev;
    if (!s.trainer) { stop('trainer'); return ev; }
    if (gap > 5000) { stop('gap'); return ev; } // phone was locked or the page was suspended
    this.idle = moving ? 0 : this.idle + dt;
    if (this.inRamp) {
      const failing = !moving || (s.cadence != null ? s.cadence < 40 : s.power < this.target() * .5);
      this.low = failing && this.stepMs > 3000 ? this.low + dt : 0;
      if (this.low >= 5000 || this.idle >= 5000) { this.finish(); ev.push('done'); return ev; }
    } else {
      if (this.idle >= STOP_MS) { stop('pedals'); return ev; }
      const hard = this.target() >= .75 * (this.ftp || 150);
      if (this.relief) { if (s.cadence == null || s.cadence >= 70 || !hard) { this.relief = false; this.low = 0; this.ease = { from: .6, ms: 0, dur: 5000 }; } }
      else { this.low = hard && s.cadence != null && s.cadence < 50 ? this.low + dt : 0; if (this.low >= 3000) this.relief = true; }
    }
    if (this.ease && !this.relief && (this.ease.ms += dt) >= this.ease.dur) this.ease = null;
    if (s.power != null) this.acc.push(s.power);
    const before = this.stepLeft, second = Math.floor(this.elapsedMs / 1000);
    this.stepMs += dt; this.elapsedMs += dt;
    for (let i = second; i < Math.floor(this.elapsedMs / 1000); i++) {
      const t = Math.round((now - this.start) / 1000), prev = this.ts.length ? this.ts[this.ts.length - 1] : -1;
      this.p.push(this.acc.length ? Math.round(mean(this.acc)) : s.power); this.c.push(s.cadence); this.h.push(s.hr); this.ts.push(Math.max(t, prev + 1));
      if (this.ts[this.ts.length - 1] - prev > 2) this.speed = 0;
      this.speed = nextSpeed(this.speed, this.p[this.p.length - 1], this.kg); this.dist += this.speed;
      this.acc = [];
    }
    if (before != null) {
      for (const n of [3, 2, 1]) if (before > n && this.stepLeft <= n) ev.push('beep');
      if (this.stepLeft <= 0) ev.push(this.next(-this.stepLeft * 1000));
    }
    return ev;
  }
  rampFtp() { const w = this.laps.length ? this.laps.find(l => l.name.startsWith('Ramp')) : null; const b = w && best(this.p, w.from, 60); return b ? Math.round(b * .75) : null; }
}

// Turns a finished ride into the record kept in the history.
function summary(r) {
  const j = joules(r.p);
  return { id: r.id, kg: r.kg, name: r.workout.name, kind: r.workout.kind || null, start: r.start, sec: r.p.length, ftp: r.ftp || null, avgP: mean(r.p), maxP: peak(r.p), avgH: mean(r.h), maxH: peak(r.h),
    avgC: mean(r.c, 0, r.c.length, true), kj: j / 1000, kcal: kcal(j), p: r.p, c: r.c, h: r.h, ts: r.ts, laps: r.laps };
}

// ---------- FIT export ----------
const CRC = [0, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];
const crc16 = bytes => { let c = 0; for (const b of bytes) for (const n of [b & 15, b >> 4]) { const t = CRC[c & 15]; c = ((c >> 4) & 0xfff) ^ t ^ CRC[n]; } return c; };
const SIZE = { e: [1, 0x00, 0xff], b: [1, 0x02, 0xff], h: [2, 0x84, 0xffff], w: [4, 0x86, 0xffffffff], z: [4, 0x8c, 0] };
function toFit(r) {
  const out = [], defined = {}, start = Math.round(r.start / 1000) - 631065600;
  const put = (v, n) => { for (let i = 0; i < n; i++) { out.push(v % 256); v = Math.floor(v / 256); } };
  // fields: [field number, type, value]
  const msg = (local, num, fields) => {
    const key = num + ':' + fields.map(f => f[0] + f[1]).join();
    if (defined[local] !== key) { defined[local] = key; out.push(0x40 | local, 0, 0); put(num, 2); out.push(fields.length); for (const [n, t] of fields) out.push(n, SIZE[t][0], SIZE[t][1]); }
    out.push(local);
    for (const [, t, v] of fields) put(v == null || !isFinite(v) ? SIZE[t][2] : Math.min(SIZE[t][2] ? SIZE[t][2] - 1 : 0xffffffff, Math.max(0, Math.round(v))), SIZE[t][0]);
  };
  const n = r.p.length, { speed, dist } = motion(r.p, r.ts, r.kg), end = start + (n ? r.ts[n - 1] : 0);
  msg(0, 0, [[0, 'e', 4], [1, 'h', 255], [2, 'h', 1], [3, 'z', start], [4, 'w', start]]);
  const timer = (t, type) => msg(1, 21, [[253, 'w', t], [0, 'e', 0], [1, 'e', type]]);
  timer(start, 0);
  const lap = (l, i) => {
    const from = r.ts[l.from] - 1, to = r.ts[l.to - 1];
    msg(3, 19, [[254, 'h', i], [253, 'w', start + to], [0, 'e', 9], [1, 'e', 1], [2, 'w', start + Math.max(0, from)], [7, 'w', (to - Math.max(0, from)) * 1000], [8, 'w', (l.to - l.from) * 1000], [11, 'h', kcal(joules(r.p, l.from, l.to))],
      [15, 'b', mean(r.h, l.from, l.to)], [16, 'b', peak(r.h, l.from, l.to)], [17, 'b', mean(r.c, l.from, l.to, true)], [19, 'h', mean(r.p, l.from, l.to)], [20, 'h', peak(r.p, l.from, l.to)], [9, 'w', (dist[l.to - 1] - (l.from ? dist[l.from - 1] : 0)) * 100]]);
  };
  let li = 0;
  for (let i = 0; i < n; i++) {
    if (i && r.ts[i] - r.ts[i - 1] > 2) { timer(start + r.ts[i - 1], 4); timer(start + r.ts[i] - 1, 0); }
    msg(2, 20, [[253, 'w', start + r.ts[i]], [7, 'h', r.p[i]], [3, 'b', r.h[i]], [4, 'b', r.c[i]], [6, 'h', speed[i] * 1000], [5, 'w', dist[i] * 100]]);
    if (r.laps[li] && r.laps[li].to === i + 1) { lap(r.laps[li], li); li++; }
  }
  timer(end, 4);
  msg(4, 18, [[254, 'h', 0], [253, 'w', end], [0, 'e', 8], [1, 'e', 1], [2, 'w', start], [5, 'e', 2], [6, 'e', 6], [7, 'w', (end - start) * 1000], [8, 'w', n * 1000], [11, 'h', r.kcal],
    [16, 'b', r.avgH], [17, 'b', r.maxH], [18, 'b', r.avgC], [20, 'h', r.avgP], [21, 'h', r.maxP], [25, 'h', 0], [26, 'h', r.laps.length], [48, 'w', r.kj * 1000], [9, 'w', dist[n - 1] * 100], [14, 'h', dist[n - 1] / n * 1000], [15, 'h', peak(speed) * 1000]]);
  msg(5, 34, [[253, 'w', end], [0, 'w', n * 1000], [1, 'h', 1], [2, 'e', 0], [3, 'e', 26], [4, 'e', 1], [5, 'w', end - new Date(r.start).getTimezoneOffset() * 60]]);
  const head = [14, 0x10, 0x64, 0, ...[0, 8, 16, 24].map(s => (out.length >>> s) & 255), 0x2e, 0x46, 0x49, 0x54], hc = crc16(head);
  const all = new Uint8Array(14 + out.length + 2); all.set([...head, hc & 255, hc >> 8]); all.set(out, 14);
  const c = crc16(all.subarray(0, 14 + out.length)); all[all.length - 2] = c & 255; all[all.length - 1] = c >> 8;
  return all;
}

// ---------- sensor data ----------
function parseBikeData(dv) {
  const f = dv.getUint16(0, true); let o = 2; const r = { power: null, cadence: null };
  if (!(f & 1)) o += 2;
  if (f & 2) o += 2;
  if (f & 4) { r.cadence = Math.round(dv.getUint16(o, true) / 2); o += 2; }
  if (f & 8) o += 2;
  if (f & 16) o += 3;
  if (f & 32) o += 2;
  if (f & 64) r.power = Math.max(0, dv.getInt16(o, true));
  return r;
}
const parseHeart = dv => (dv.getUint8(0) & 1 ? dv.getUint16(1, true) : dv.getUint8(1)) || null; // 0 = not worn
// Returns a function that turns crank messages into rpm (null while no new turn has been counted).
function crankMeter() {
  let last = null, turned = 0, rpm = 0;
  return (dv, now) => {
    const f = dv.getUint8(0); if (!(f & 2)) return undefined;
    const o = f & 1 ? 7 : 1, revs = dv.getUint16(o, true), time = dv.getUint16(o + 2, true);
    if (last) {
      const dr = (revs - last.revs) & 0xffff, dt = (time - last.time) & 0xffff;
      if (dr && dt && dr < 20) { const v = Math.round(dr * 61440 / dt); if (v < 220) { rpm = v; turned = now; } }
      else if (now - turned > 2500) rpm = 0;
    }
    last = { revs, time }; return rpm;
  };
}

const api = { LIBRARY, RAMP, freeRide, flatten, duration, toWatts, zone, stepPct, fmt, mean, peak, best, motion, Ride, summary, toFit, parseBikeData, parseHeart, crankMeter };
if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(typeof self !== 'undefined' ? self : this);
