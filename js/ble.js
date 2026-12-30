// Bluetooth: trainer (FTMS), cadence sensor and heart rate monitor, with automatic reconnection.
(() => {
'use strict';
// Full 128-bit IDs: Bluefy rejects the short numeric ones.
const id = n => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
const wait = ms => new Promise(r => setTimeout(r, ms));
const errText = e => e && e.message ? e.message : 'code ' + String(e); // Bluefy can reject with a bare number
const limit = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(what + ' took too long')), ms); })]).finally(() => clearTimeout(t)); };
const hex = dv => [...new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength)].map(b => b.toString(16).padStart(2, '0')).join(' ');

const log = [];
const note = m => { log.push(new Date().toTimeString().slice(0, 8) + ' ' + m); if (log.length > 300) log.shift(); try { localStorage.setItem('btlog', JSON.stringify(log.slice(-150))); } catch (e) {} };
try { log.push(...JSON.parse(localStorage.getItem('btlog') || '[]')); } catch (e) {}

let changed = () => {};
class Link {
  constructor(key, service, names, setup) { Object.assign(this, { key, service, names, setup, state: 'off', name: '', error: '', device: null, gen: 0, at: 0, raw: 0 }); }
  set(state, error = '') { this.state = state; this.error = error; changed(); }
  async choose(all) {
    if (!navigator.bluetooth) { this.set('off', 'No Bluetooth here. Open this page in Bluefy.'); return; }
    const optionalServices = [id(this.service)]; let device;
    try {
      device = await navigator.bluetooth.requestDevice(all ? { acceptAllDevices: true, optionalServices }
        : { filters: [{ services: [id(this.service)] }, ...this.names.map(namePrefix => ({ namePrefix }))], optionalServices });
    } catch (e) { note(`${this.key}: nothing chosen (${errText(e)})`); this.error = 'No device chosen'; changed(); return; }
    this.drop(); const gen = this.gen;
    this.device = device; this.name = device.name || 'Unnamed device';
    device.addEventListener('gattserverdisconnected', () => { if (gen === this.gen && this.state === 'on') { note(this.key + ': connection lost'); this.recover(gen); } });
    this.set('busy');
    try { await this.attach(gen); }
    catch (e) { if (gen !== this.gen) return; note(`${this.key}: ${errText(e)}`); this.release(); await wait(1500); if (gen === this.gen) this.recover(gen, 3); }
  }
  async attach(gen, patient) {
    // iOS keeps a connection attempt open until the device wakes up. Abandoning one makes every later attempt
    // in Bluefy fail at once with code 2, so while reconnecting we wait for as long as it takes.
    const open = this.device.gatt.connect();
    const server = await (patient ? open : limit(open, 25000, 'Connecting'));
    if (gen !== this.gen) return;
    const svc = await limit(server.getPrimaryService(id(this.service)), 10000, 'Finding the service');
    if (gen !== this.gen) return;
    await limit(this.setup(svc, this), 15000, 'Starting data');
    if (gen !== this.gen) return;
    this.at = Date.now(); note(`${this.key}: connected to ${this.name}`); this.set('on');
  }
  release() { try { this.device.gatt.disconnect(); } catch (e) {} }
  async recover(gen, tries = Infinity) {
    this.set('lost'); if (this.onlost) this.onlost();
    for (let i = 1; i <= tries && gen === this.gen; i++) {
      await wait(Math.min(5000, 1000 * i)); if (gen !== this.gen) return;
      try { if (i === 1) note(this.key + ': waiting for it to come back'); await this.attach(gen, tries === Infinity); return; }
      catch (e) { if (gen !== this.gen) return; if (i < 6 || i % 10 === 0) note(`${this.key}: attempt ${i} failed (${errText(e)})`); }
    }
    if (gen === this.gen) { this.release(); this.set('off', 'Could not connect. Wake the device and try again.'); }
  }
  drop() { this.gen++; if (this.device) this.release(); this.device = null; if (this.onlost) this.onlost(); this.set('off'); }
  // The D100 goes quiet when the wheel stops, with the link still open. Only give up on the link when data
  // is missing although the rider is pedalling, or after a long silence when that can't be known.
  check(t, pedalling) {
    const quiet = t - this.at; if (this.state !== 'on' || quiet < 12000) { this.missing = 0; return; }
    if (!this.missing) { this.missing = t; note(this.key + ': quiet'); }
    if (pedalling === false) { this.missing = t; return; }
    if (t - this.missing >= (pedalling ? 10000 : 60000)) { this.missing = 0; note(this.key + ': no data, reconnecting'); this.release(); this.recover(this.gen); }
  }
  async listen(svc, uuid, fn) {
    const c = await svc.getCharacteristic(id(uuid));
    if (this['h' + uuid]) { const [oc, oh] = this['h' + uuid]; try { oc.removeEventListener('characteristicvaluechanged', oh); } catch (e) {} }
    const h = e => { const dv = (e.target && e.target.value) || c.value; if (!dv) return; this.at = Date.now(); try { fn(dv); } catch (err) { note(`${this.key}: unreadable data ${hex(dv)}`); } };
    this['h' + uuid] = [c, h]; c.addEventListener('characteristicvaluechanged', h); await c.startNotifications(); return c;
  }
}

// ---------- trainer ----------
const now = { power: null, powerAt: 0, tCadence: null, cadence: null, cadenceAt: 0, hr: null, hrAt: 0 };
let control = null, owned = false, pending = null, wanted = null, sent = null, sending = false, range = [50, 600], refused = false;
async function write(bytes) {
  const reply = new Promise((ok, no) => { pending = { op: bytes[0], done: c => c === 1 ? ok() : no(new Error('refused, code ' + c)) }; });
  reply.catch(() => {});
  const data = new Uint8Array(bytes);
  await limit((async () => { await (control.writeValueWithResponse ? control.writeValueWithResponse(data) : control.writeValue(data)); await reply; })(), 4000, 'Trainer reply');
}
async function pump() {
  if (sending) return; sending = true;
  while (control && wanted != null && wanted !== sent) {
    const w = wanted;
    try {
      if (!owned) { await write([0]); try { await write([7]); } catch (e) {} owned = true; }
      await write([5, w & 255, w >> 8]); sent = w; if (refused) { refused = false; changed(); }
    } catch (e) { note(`trainer: target ${w} W not set (${errText(e)})`); owned = false; if (!refused) { refused = true; changed(); } await wait(1500); }
  }
  sending = false;
}
const trainer = new Link('trainer', 0x1826, ['VANRYSEL', 'VAN RYSEL', 'Van Rysel', 'D100', 'T110', 'KICKR'], async (svc, me) => {
  try { const v = await (await svc.getCharacteristic(id(0x2ad8))).readValue(); const lo = v.getInt16(0, true), hi = v.getInt16(2, true); if (hi > lo && hi >= 100) range = [Math.max(0, lo), hi]; } catch (e) {}
  await me.listen(svc, 0x2ad2, dv => {
    const d = Core.parseBikeData(dv); if (now.powerAt && Date.now() - now.powerAt > 8000 && control) { note('trainer: data is back'); owned = false; sent = null; pump(); } // it may have forgotten its target
    now.power = d.power; now.powerAt = Date.now(); if (d.cadence != null) now.tCadence = d.cadence;
    if (d.power > 0 && me.raw < 5) { me.raw++; note(`trainer sample: ${d.power} W from ${hex(dv)}`); }
  });
  const c = await me.listen(svc, 0x2ad9, dv => { if (dv.getUint8(0) === 0x80 && pending && pending.op === dv.getUint8(1)) { const p = pending; pending = null; p.done(dv.getUint8(2)); } });
  control = c; owned = false; sent = null; pump();
});
trainer.onlost = () => { control = null; owned = false; sent = null; now.power = null; now.powerAt = 0; now.tCadence = null; };
let meter = null;
const cadence = new Link('cadence', 0x1816, ['Magene', 'S3', 'CAD', '4131'], (svc, me) => { meter = Core.crankMeter(); return me.listen(svc, 0x2a5b, dv => {
  const v = meter(dv, Date.now()); if (v === undefined) { if (!me.error) { me.error = 'In speed mode: switch the sensor to cadence mode'; changed(); } return; } now.cadence = v; now.cadenceAt = Date.now(); }); });
cadence.onlost = () => { now.cadence = null; };
const heart = new Link('heart', 0x180d, ['Magene', 'H6', 'H3', 'HRM'], (svc, me) => me.listen(svc, 0x2a37, dv => { now.hr = Core.parseHeart(dv); now.hrAt = Date.now(); }));
heart.onlost = () => { now.hr = null; };
const links = { trainer, cadence, heart };
// true or false from the cadence sensor, undefined when it has nothing to say
const pedalling = t => cadence.state === 'on' && now.cadence != null && t - now.cadenceAt < 5000 ? now.cadence > 0 : undefined;
setInterval(() => { const t = Date.now(); for (const l of Object.values(links)) l.check(t, l === trainer ? pedalling(t) : undefined); }, 2000);

// ---------- simulated devices for trying the app without a bike ----------
const sim = { on: false, pedal: true, w: 60, hr: 95, target: 60 };
function simulate() {
  sim.on = true; let last = Date.now();
  setInterval(() => {
    const t = Date.now(), dt = Math.min(1, (t - last) / 1000); last = t;
    sim.w += ((sim.pedal ? sim.target : 0) - sim.w) * Math.min(1, dt * .9);
    sim.hr += (95 + sim.w * .28 - sim.hr) * Math.min(1, dt / 25);
  }, 250);
  changed();
}

window.Ble = {
  links, note,
  set onchange(f) { changed = f; },
  get range() { return range; }, get refused() { return refused; }, get simulated() { return sim.on; }, sim, simulate,
  state: k => sim.on ? 'on' : links[k].state,
  read() {
    if (sim.on) return { trainer: true, power: Math.round(Math.max(0, sim.w + (sim.pedal ? Math.random() * 10 - 5 : 0))), cadence: sim.pedal ? 88 + Math.round(Math.random() * 4) : 0, hr: Math.round(sim.hr) };
    const t = Date.now(), fresh = (v, at, ms) => t - at < ms ? v : null, power = fresh(now.power, now.powerAt, 5000);
    const own = cadence.state === 'on' ? fresh(now.cadence, now.cadenceAt, 5000) : null;
    return { trainer: trainer.state === 'on' && (power != null || pedalling(t) === false), power, cadence: own != null ? own : now.tCadence, hr: heart.state === 'on' ? fresh(now.hr, now.hrAt, 6000) : null };
  },
  target(w) { if (sim.on) sim.target = w; else { wanted = w; pump(); } },
  async stop() { wanted = null; if (sim.on) { sim.target = 60; return; } if (control && owned) { try { await write([8, 1]); } catch (e) {} owned = false; sent = null; } },
  report: () => ['INDOOR TRAINER DIAGNOSTICS', navigator.userAgent, `Trainer range ${range.join('-')} W`, ...Object.values(links).map(l => `${l.key}: ${l.state} ${l.name} ${l.error}`), '', ...log].join('\n'),
};
})();
