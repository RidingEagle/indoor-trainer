// node test/app.test.js ride|ramp|layout [screenshot folder]: runs the whole app against simulated Bluetooth devices.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..'), part = process.argv[2], out = process.argv[3];

function fakes() {
  const sim = window.sim = { target: 50, watts: null, cad: 90, hr: 140, targets: [], drops: 0, down: false, shared: [] };
  const full = u => { if (typeof u !== 'string' || u.length !== 36) throw 2; return parseInt(u.slice(4, 8), 16); };
  const dv = a => new DataView(new Uint8Array(a).buffer);
  class Char extends EventTarget {
    constructor(u) { super(); this.u = u; } async readValue() { return dv([50, 0, 0x58, 2, 1, 0]); } async startNotifications() { return this; }
    emit(a) { this.value = dv(a); this.dispatchEvent(new Event('characteristicvaluechanged')); }
    async writeValueWithResponse(d) { if (d[0] === 5) { sim.target = d[1] + d[2] * 256; sim.targets.push(sim.target); } setTimeout(() => this.emit([0x80, d[0], 1]), 10); }
  }
  const dev = (name, svc, chars) => { const d = new EventTarget(); d.name = name; d.c = {}; chars.forEach(u => d.c[u] = new Char(u)); d.open = false;
    d.gatt = { disconnect() { d.open = false; }, connect: async () => {
      if (d.pending) throw 2; // like Bluefy: an unfinished attempt blocks all later ones
      if (d === sim.t && sim.down) { d.pending = true; while (sim.down) await new Promise(r => setTimeout(r, 200)); d.pending = false; }
      d.open = true; return { getPrimaryService: async s => { if (full(s) !== svc) throw 2; return { getCharacteristic: async u => d.c[full(u)] || Promise.reject(2) }; } }; } }; return d; };
  sim.t = dev('VANRYSEL-HT-5f6c', 0x1826, [0x2ad2, 0x2ad8, 0x2ad9]); sim.cd = dev('4131-1', 0x1816, [0x2a5b]); sim.hd = dev('H613_30091', 0x180d, [0x2a37]);
  const by = { [0x1826]: sim.t, [0x1816]: sim.cd, [0x180d]: sim.hd };
  Object.defineProperty(navigator, 'bluetooth', { value: { requestDevice: async o => by[full(o.optionalServices[0])] } });
  sim.drop = () => { sim.down = true; sim.t.open = false; sim.t.dispatchEvent(new Event('gattserverdisconnected')); };
  let revs = 0, time = 0;
  setInterval(() => { const w = sim.cad ? sim.watts ?? sim.target : 0; if (sim.t.open && !sim.quiet) sim.t.c[0x2ad2].emit([0x40, 0, 0, 0, w & 255, w >> 8, 0, 0, 0, 0, 0, 0, 0x1c, 0, 0xe8, 3]); }, 250);
  setInterval(() => { if (sim.cad) { revs++; time += 61440 / sim.cad; } const t = Math.round(time) & 65535; if (sim.cd.open) sim.cd.c[0x2a5b].emit([2, revs & 255, revs >> 8, t & 255, t >> 8]); if (sim.hd.open) sim.hd.c[0x2a37].emit([0x16, sim.hr, 0, 0]); }, 700);
  navigator.share = async d => { const f = d.files[0]; sim.shared.push({ name: f.name, bytes: [...new Uint8Array(await f.arrayBuffer())] }); };
}

(async () => {
  const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' };
  const server = http.createServer((q, r) => { let f = q.url.split('?')[0]; if (f.endsWith('/')) f += 'index.html'; try { const b = fs.readFileSync(path.join(root, f)); r.setHeader('content-type', types[path.extname(f)] || 'text/plain'); r.end(b); } catch (e) { r.statusCode = 404; r.end(); } }).listen(0);
  const browser = await chromium.launch(), ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, deviceScaleFactor: 2 }), page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/favicon|404/.test(m.text())) errors.push(m.text()); });
  await page.clock.install({ time: new Date('2026-12-30T10:00:00') }); await page.addInitScript(fakes);
  const url = `http://localhost:${server.address().port}/`; await page.goto(url);
  const T = async id => (await page.textContent('#r-' + id)).trim(), tap = t => page.getByRole('button', { name: t, exact: true }).first().click(), run = s => page.clock.runFor(s * 1000);
  const shot = async n => { if (out) await page.screenshot({ path: path.join(out, n + '.png') }); };
  const wide = async n => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, n + ' scrolls sideways');

  // first use: enter FTP, connect all three
  await tap('Enter FTP'); await page.fill('#dialog input', '200'); await tap('Save');
  await tap('Settings'); await page.locator('[data-a=kg]').click(); await page.fill('#dialog input', '80.5'); await tap('Save'); await page.getByText('80.5 kg').waitFor(); await tap('Workouts'); await page.locator('.devices').waitFor();
  for (const n of ['Trainer', 'Cadence', 'Heart rate']) { await page.locator('.devices button', { hasText: n }).click(); await run(1); }
  assert.equal(await page.locator('.devices .ok').count(), 3); await wide('home'); await shot('1-home');

  if (part === 'ride') {
  // build a short workout and ride it
  await tap('New workout'); await wide('editor'); await shot('2-editor');
  await page.fill('#wname', 'Test <b>'); while (await page.locator('[data-a=rm]').count() > 1) await page.locator('[data-a=rm]').last().click();
  if (await page.getByRole('button', { name: 'Constant' }).count()) await tap('Constant');
  await page.fill('[data-f=min]', '0'); await page.fill('[data-f=sec]', '2'); await tap('Save'); assert.match(await page.textContent('#dialog'), /at least 5 seconds/); await tap('OK');
  await page.fill('[data-f=min]', '1'); await page.fill('[data-f=sec]', '0'); await page.fill('[data-f=v]', '60'); await tap('Copy'); await page.locator('[data-f=v]').nth(1).fill('100'); await page.locator('[data-f=min]').nth(1).fill('3'); await tap('Save');
  assert.match(await page.textContent('h2'), /Test <b> · 4 min/); await page.evaluate(() => { sim.cad = 0; }); await run(4);
  await tap('Start'); await run(2); assert.match(await T('msg'), /Start pedalling/); assert.equal(await T('total'), '0:00');
  await page.evaluate(() => { sim.cad = 90; }); await run(33); assert.match(await T('total'), /0:3[0-3]/); assert.equal(await T('p'), '120'); assert.equal(await T('t'), '120'); assert.equal(await T('h'), '140'); assert(Math.abs(await T('c') - 90) <= 1); assert.equal(await T('ah'), '140'); assert(+await T('v') > 15 && +await T('av') > 8 && +await T('d') > .05);
  await run(40); assert.equal(await T('t'), '200'); assert.equal(await page.evaluate(() => sim.target), 200);
  await tap('Harder'); await run(2); assert.equal(await T('t'), '210'); assert.equal(await page.evaluate(() => sim.target), 210); await tap('Easier');

  // trainer drops for a minute, then comes back by itself with its target
  await page.evaluate(() => sim.drop()); await run(3); assert.match(await T('msg'), /connection lost/); const frozen = await T('total'); for (let i = 0; i < 12; i++) await run(5); assert.equal(await T('total'), frozen); await shot('3-lost');
  await page.evaluate(() => { sim.down = false; sim.targets = []; }); for (let i = 0; i < 5; i++) await run(5); assert.notEqual(await T('total'), frozen);
  const back = await page.evaluate(() => sim.targets); assert(back.includes(200) && back.some(w => w > 95 && w < 130), 'eases back to target: ' + back);
  // rider stops for two minutes and the trainer goes quiet: the link must be kept and the target restored
  await page.evaluate(() => { sim.cad = 0; }); await run(4); await page.evaluate(() => { sim.quiet = true; sim.closed = 0; const f = sim.t.gatt.disconnect; sim.t.gatt.disconnect = () => { sim.closed++; f(); }; });
  for (let i = 0; i < 12; i++) await run(10); assert.match(await T('msg'), /Pedal to continue/); const held = await T('total');
  await page.evaluate(() => { sim.cad = 90; sim.targets = []; }); await run(3); await page.evaluate(() => { sim.quiet = false; }); await run(14); assert.notEqual(await T('total'), held); assert.equal(await page.evaluate(() => sim.closed), 0); assert.equal(await page.evaluate(() => sim.targets.at(-1)), 200);
  // quiet while pedalling: reconnects
  await page.evaluate(() => { sim.quiet = true; }); await run(30); assert(await page.evaluate(() => sim.closed) > 0); await page.evaluate(() => { sim.quiet = false; }); await run(16); assert(await page.locator('#r-msg').isHidden());
  // heart rate drops out: ride goes on
  await page.evaluate(() => { sim.hd.open = false; }); await run(8); assert.equal(await T('h'), '--'); assert(await page.locator('#r-msg').isHidden());

  // reload mid-ride and continue
  await run(6); await page.reload(); await page.getByText('Unfinished ride').waitFor(); await tap('Continue'); await run(1); assert.match(await T('msg'), /not connected/);
  await page.click('#r-msg'); await run(3); await run(20); assert.notEqual(await T('total'), '0:00');
  await tap('Pause'); await run(5); await shot('4-paused'); const p = await T('total'); await run(5); assert.equal(await T('total'), p); await tap('Resume'); await run(5); assert.notEqual(await T('total'), p);
  for (let i = 0; i < 24; i++) await run(10); await page.getByText('Export ride').waitFor(); assert.match(await page.textContent('.stats'), /4:00/); await shot('5-summary'); await wide('summary');
  await tap('Export ride (FIT file)'); await page.waitForFunction(() => sim.shared.length === 1);
  const fit = await page.evaluate(() => sim.shared[0]); assert.match(fit.name, /^ride-2026-12-30-\d{4}\.fit$/); if (out) fs.writeFileSync(path.join(out, 'app-ride.fit'), Buffer.from(fit.bytes));
  await page.reload(); await run(1); assert(await page.locator('#dialog').isHidden(), 'finished ride must not be offered again'); await tap('History'); await page.locator('h1', { hasText: 'History' }).waitFor(); assert.equal(await page.locator('.item').count(), 1); assert.match(await page.textContent('.item'), /exported/);

  // backup, wipe, restore
  await tap('Settings'); await tap('Back up everything'); await page.waitForFunction(() => sim.shared.length === 1); const b = Buffer.from(await page.evaluate(() => sim.shared[0].bytes));
  await tap('History'); await page.locator('h1', { hasText: 'History' }).waitFor(); await page.locator('.item').click(); await tap('Delete ride'); await tap('Delete'); await page.getByText('will appear here').waitFor();
  await tap('Settings'); await page.setInputFiles('#restore', { name: 'b.json', mimeType: 'application/json', buffer: b }); await tap('Restore'); await page.locator('.item').waitFor();

  } else if (part === 'ramp') {
  // ramp test
  await tap('Ramp test'); await tap('Start'); for (let i = 0; i < 90; i++) { await run(10); if (await page.evaluate(() => sim.target >= 300)) break; }
  await shot('6-ramp'); await run(50); await page.evaluate(() => { sim.cad = 0; }); await run(8); await page.getByText('Estimated FTP').waitFor(); const est = Number((await page.textContent('.card')).match(/(\d+) W/)[1]); assert(est > 200 && est <= 226, est); await tap('Save as my FTP'); await tap('Settings'); assert((await page.textContent('.card')).includes(est + ' W'));

  } else {
  // library workout and ride screen on a small phone; nothing may be cut off
  await page.evaluate(() => { sim.cad = 88; }); await tap('Workouts'); await page.locator('.item', { hasText: 'Olympic race effort' }).first().click(); await shot('7-workout'); await tap('Start'); await run(3); await run(20); await tap('Skip'); await run(75); assert.deepEqual(await page.evaluate(() => [...new Set([...document.querySelectorAll('#app.riding, #app.riding *')].map(e => getComputedStyle(e).touchAction))]), ['none']); for (let i = 0; i < 6; i++) await tap('Harder'); await run(1); assert.equal(await T('t'), '234'); for (let i = 0; i < 6; i++) await tap('Easier'); await run(1); assert.match(await T('name'), /Interval 2 of 8 · Race effort/); assert.equal(await T('t'), '180'); await shot('8-ride');
  for (const [w, h] of [[390, 664], [375, 553], [430, 780]]) { await page.setViewportSize({ width: w, height: h }); await run(1); const bad = await page.evaluate(() => [...document.querySelectorAll('.riding > *, .riding .pow > div, .riding .int > :not(.msg)')].filter(e => { const r = e.getBoundingClientRect(), p = e.parentElement.getBoundingClientRect(); return r.height && (r.bottom > innerHeight + 1 || r.right > innerWidth + 1 || r.top < p.top - 2 || r.bottom > p.bottom + 2); }).map(e => (e.id || e.className) + ' ' + JSON.stringify(e.getBoundingClientRect()))); assert.deepEqual(bad, [], `${w}x${h}`); }
  if (out) { await page.setViewportSize({ width: 375, height: 553 }); await run(1); await shot('9-small'); }
  }
  assert.deepEqual(errors, []); console.log('App checks passed'); await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
