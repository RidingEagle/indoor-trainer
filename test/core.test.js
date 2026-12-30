// node --test test/core.test.js
const test = require('node:test'), assert = require('assert'), fs = require('fs'), C = require('../js/core.js');
const on = (o = {}) => ({ trainer: true, power: 200, cadence: 90, hr: 140, ...o });
const go = (r, sec, s, t = r.last) => { const ev = []; for (let i = 0; i < sec * 4; i++) ev.push(...r.tick(t += 250, typeof s === 'function' ? s(r) : s)); return ev; };
const W = items => ({ name: 'T', items });
const step = (dur, v, extra) => ({ dur, v, u: 'W', ...extra });

test('library: 23 workouts, lengths as promised, unique ids', () => {
  assert.equal(C.LIBRARY.length, 23); assert.equal(new Set(C.LIBRARY.map(w => w.id)).size, 23);
  for (const w of C.LIBRARY) assert.equal(C.duration(w.items) / 60, Number(w.id.match(/\d+$/)[0]), w.id);
});
test('starts on pedalling, runs steps, beeps and finishes', () => {
  const r = new C.Ride(W([step(10, 100), step(10, 200)]), 200, 0);
  assert.deepEqual(go(r, 5, on({ cadence: 0, power: 0 })), []); assert.equal(r.command(), 50);
  const ev = go(r, 22, on());
  assert.deepEqual(ev, ['resume', 'beep', 'beep', 'beep', 'step', 'beep', 'beep', 'beep', 'done']);
  assert.equal(r.p.length, 20); assert.deepEqual(r.laps.map(l => [l.from, l.to, l.target]), [[0, 10, 100], [10, 20, 200]]);
});
test('auto-pause, easing after resume, pauses not counted', () => {
  const r = new C.Ride(W([step(600, 200)]), 200, 0); go(r, 30, on()); const n = r.p.length;
  go(r, 60, on({ cadence: 0, power: 0 })); assert.equal(r.state, 'waiting'); assert.equal(r.reason, 'pedals'); assert(r.p.length - n <= 4);
  go(r, 1, on()); assert.equal(r.state, 'running'); assert(r.command() <= 110); go(r, 11, on()); assert.equal(r.command(), 200);
  assert(r.ts.at(-1) > 90 && r.p.length < 50);
});
test('manual pause waits for a tap', () => {
  const r = new C.Ride(W([step(600, 200)]), 200, 0); go(r, 5, on()); r.pause(); go(r, 10, on()); assert.equal(r.state, 'paused'); r.resume(); go(r, 1, on()); assert.equal(r.state, 'running');
});
test('trainer loss and phone lock pause the ride', () => {
  const r = new C.Ride(W([step(600, 200)]), 200, 0); go(r, 5, on()); go(r, 1, { trainer: false, power: null, cadence: 90, hr: 140 }); assert.equal(r.reason, 'trainer');
  go(r, 2, on()); assert.equal(r.state, 'running'); const e = r.elapsedMs; r.tick(r.last + 60000, on()); assert.equal(r.reason, 'gap'); assert.equal(r.elapsedMs, e);
});
test('sensor loss keeps going and is left out of averages', () => {
  const r = new C.Ride(W([step(600, 200)]), 200, 0); go(r, 11, on()); go(r, 10, on({ hr: null, cadence: null })); assert.equal(r.state, 'running'); assert.equal(C.mean(r.h), 140); assert.equal(r.h.at(-1), null);
});
test('low cadence eases a hard interval but not an easy one', () => {
  const r = new C.Ride(W([step(600, 200), step(600, 100)]), 200, 0); go(r, 5, on()); go(r, 4, on({ cadence: 40 })); assert.equal(r.command(), 120);
  go(r, 6, on()); assert.equal(r.command(), 200); r.skip(); go(r, 5, on({ cadence: 40 })); assert.equal(r.command(), 100);
});
test('intensity, FTP percentages, gradual steps and trainer limits', () => {
  const r = new C.Ride(W([{ dur: 100, v: 50, to: 100, u: '%' }, { dur: 10, v: 400, u: '%' }, { dur: 10, v: 10, u: '%' }]), 200, 0);
  assert.equal(r.target(), 100); go(r, 51, on()); assert(Math.abs(r.target() - 150) <= 1); r.adjust(-1); assert(Math.abs(r.target() - 142) <= 2);
  assert.equal(r.target(r.steps[1]), 600); assert.equal(r.target(r.steps[2]), 50);
});
test('ramp test ends by itself and estimates FTP', () => {
  const r = new C.Ride(C.RAMP, null, 0); go(r, 301, r => on({ power: r.target() }));
  while (r.state === 'running' && r.target() < 300) go(r, 1, r => on({ power: r.target() }));
  go(r, 61, r => on({ power: 300 })); go(r, 8, on({ cadence: 30, power: 150 })); assert.equal(r.state, 'done'); assert(Math.abs(r.rampFtp() - 225) <= 2, r.rampFtp());
});
test('a restored ride continues where it stopped', () => {
  const a = new C.Ride(W([step(10, 100), step(60, 200)]), 200, 0); go(a, 20, on());
  const b = new C.Ride(a.workout, 200, 1e6, JSON.parse(JSON.stringify(a.snapshot()))); assert.equal(b.step, 1); assert.equal(b.state, 'waiting'); const n = b.p.length; go(b, 5, on()); assert(b.p.length > n); assert.equal(b.start, a.start);
});
test('estimated speed and distance', () => {
  const at = (w, kg) => { const n = 600; return C.motion(Array(n).fill(w), Array.from({ length: n }, (_, i) => i + 1), kg).speed.at(-1); };
  for (const [w, kg] of [[100, 75], [200, 75], [300, 90]]) { const v = at(w, kg); assert(Math.abs(.192 * v ** 3 + .005 * (kg + 9) * 9.81 * v - w) < 1, 'power balance at ' + w); }
  assert(at(200, 90) < at(200, 60)); assert.equal(at(0, 75), 0);
  const r = new C.Ride(W([step(600, 200)]), 200, 0); r.kg = 80; go(r, 60, on()); go(r, 30, on({ cadence: 0, power: 0 })); go(r, 60, on());
  const d = C.motion(r.p, r.ts, 80).dist.at(-1); assert(Math.abs(d - r.dist) < 1e-6);
  const b = new C.Ride(r.workout, 200, 1e6, JSON.parse(JSON.stringify(r.snapshot()))); assert(Math.abs(b.dist - d) < 1e-6); assert.equal(b.kg, 80);
});
test('sensor messages', () => {
  const dv = h => new DataView(Uint8Array.from(h.split(' ').map(x => parseInt(x, 16))).buffer);
  assert.deepEqual(C.parseBikeData(dv('40 00 00 00 c6 00 00 00 00 00 00 00 1c 00 e8 03')), { power: 198, cadence: null }); // D100 layout
  assert.equal(C.parseHeart(dv('14 00 00 00')), null); assert.equal(C.parseHeart(dv('16 94 00 00')), 148);
  const m = C.crankMeter(); m(dv('02 ff ff 00 ff'), 0); assert.equal(m(dv('02 01 00 55 04'), 1000), 90); assert.equal(m(dv('02 01 00 55 04'), 2000), 90); assert.equal(m(dv('02 01 00 55 04'), 4000), 0);
});
test('writes a FIT file', () => {
  const r = new C.Ride(W([step(60, 150), step(60, 220)]), 200, Date.UTC(2026, 11, 30, 10)); go(r, 40, on({ power: 150 })); go(r, 30, on({ power: 0, cadence: 0 })); go(r, 200, r => on({ power: r.target(), hr: r.step ? 150 : null }));
  fs.writeFileSync(process.env.FIT_OUT || '/tmp/ride.fit', C.toFit(C.summary(r)));
});
