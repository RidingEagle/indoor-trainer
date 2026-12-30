// Runs the test page against simulated Bluetooth devices: node test/check.js
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');

function fakeBluetooth() {
  const sim = window.sim = { writes: [], devices: {}, refuse: false, silent: false };
  const full = u => { if (typeof u !== 'string' || u.length !== 36) throw 2; return parseInt(u.slice(4, 8), 16); }; // like Bluefy
  const dv = a => new DataView(new Uint8Array(a).buffer);
  class Char extends EventTarget {
    constructor(read) { super(); this.read = read; }
    async readValue() { return dv(this.read); }
    async startNotifications() { return this; }
    emit(a) { this.value = dv(a); this.dispatchEvent(new Event('characteristicvaluechanged')); }
    async writeValueWithResponse(d) {
      sim.writes.push([...d]);
      if (!sim.silent) setTimeout(() => this.emit([0x80, d[0], sim.refuse ? 5 : 1]), 20);
    }
  }
  const make = (name, services) => {
    const d = new EventTarget(); d.name = name; d.services = services; d.connects = 0;
    d.gatt = { connect: async () => { d.connects++; return { getPrimaryService: async u => { u = full(u);
      if (!services[u]) throw new Error('no service');
      return { getCharacteristic: async c => { c = full(c); if (!services[u][c]) throw new Error('no characteristic'); return services[u][c]; } };
    } }; } };
    return d;
  };
  sim.devices[0x1826] = make('VANRYSEL-D100', { 0x1826: {
    0x2acc: new Char([0, 0, 0, 0, 8, 0, 0, 0]), 0x2ad8: new Char([0, 0, 0x58, 2, 1, 0]), 0x2ad2: new Char(), 0x2ad9: new Char() } });
  sim.devices[0x1816] = make('S3+', { 0x1816: { 0x2a5b: new Char() } });
  sim.devices[0x180d] = make('H64', { 0x180d: { 0x2a37: new Char() } });
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async o => {
    o.optionalServices.forEach(full); if (sim.cancel) throw 2;
    return sim.devices[full(o.acceptAllDevices ? o.optionalServices[0] : o.filters[0].services[0])];
  } } });
}

(async () => {
  const server = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(fs.readFileSync(path.join(__dirname, 'index.html'))); }).listen(0);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(fakeBluetooth);
  await page.goto('http://localhost:' + server.address().port);
  const text = id => page.textContent('#' + id);
  const emit = (s, c, a) => page.evaluate(([s, c, a]) => sim.devices[s].services[s][c].emit(a), [s, c, a]);
  const has = (id, t) => page.waitForFunction(([id, t]) => document.getElementById(id).textContent.includes(t), [id, t], { timeout: 8000 });

  await page.evaluate(() => { sim.cancel = true; });
  await page.click('#cTrainer'); await has('sTrainer', 'Not connected: code 2');
  await page.evaluate(() => { sim.cancel = false; });
  await page.click('#cTrainer'); await has('sTrainer', 'Connected');
  await emit(0x1826, 0x2ad2, [0x44, 0, 0xc4, 9, 0xb4, 0, 0xc6, 0]); // speed, cadence 90, 198 W
  assert.equal(await text('vPower'), '198');
  await page.click('[data-w="160"]'); await has('sControl', 'accepted 160 W');
  assert.deepEqual(await page.evaluate(() => sim.writes), [[0], [7], [5, 160, 0]]);
  await page.evaluate(() => sim.refuse = true);
  await page.click('[data-w="80"]'); await has('sControl', 'refused, code 5');
  await page.evaluate(() => { sim.refuse = false; sim.silent = true; });
  await page.click('[data-w="80"]'); await has('sControl', 'no reply');
  await page.evaluate(() => { sim.silent = false; });

  await page.click('#cCadence'); await has('sCadence', 'Connected');
  await emit(0x1816, 0x2a5b, [2, 0xff, 0xff, 0, 0xff]);          // both counters about to wrap
  await emit(0x1816, 0x2a5b, [2, 1, 0, 0x55, 4]);                // 2 turns in 1365/1024 s = 90 rpm
  assert.equal(await text('vCadence'), '90');
  await page.waitForFunction(() => document.getElementById('vCadence').textContent === '0', null, { timeout: 5000 });
  await emit(0x1816, 0x2a5b, [1, 1, 0, 0, 0, 0, 1]); await has('sCadence', 'speed mode');

  await page.click('#aHeart'); await has('sHeart', 'Connected');
  await emit(0x180d, 0x2a37, [0, 148]); assert.equal(await text('vHeart'), '148');
  await emit(0x180d, 0x2a37, [1, 44, 1]); assert.equal(await text('vHeart'), '300');

  await page.click('[data-w="160"]'); await has('sControl', 'accepted 160 W');
  await page.evaluate(() => sim.devices[0x1826].dispatchEvent(new Event('gattserverdisconnected')));
  await has('sTrainer', 'Reconnecting'); assert(await page.isDisabled('[data-w="80"]'));
  await has('sTrainer', 'Connected'); assert(!await page.isDisabled('[data-w="80"]'));
  await page.evaluate(() => { sim.writes = []; });
  await page.click('[data-w="120"]'); await has('sControl', 'accepted 120 W');
  assert.deepEqual(await page.evaluate(() => sim.writes), [[0], [7], [5, 120, 0]]); // control requested again

  await page.click('#wake'); await has('sWake', 'running'); await page.click('#beep');
  if (process.argv[2]) await page.screenshot({ path: path.join(process.argv[2], 'page.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.reload(); await has('sStore', ': 2');
  assert.match(await page.inputValue('#report'), /Trainer: chose VANRYSEL-D100/); // log survives a reload
  assert.deepEqual(errors, []);
  console.log('All checks passed');
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
