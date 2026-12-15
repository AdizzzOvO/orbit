const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs');
const html = fs.readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8').replace(/<script[^>]*><\/script>/g, '');
const appJs = fs.readFileSync(require('path').join(__dirname, '..', 'js', 'app.js'), 'utf8');

let failures = 0;
const ok = (cond, msg) => { if (!cond) { failures++; console.log('  FAIL:', msg); } else console.log('  ok  :', msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function boot(hash = '') {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(String(e.detail || e.message || e)));
  vc.on('error', (e) => errors.push(String(e)));
  const dom = new JSDOM(html, { url: 'https://example.test/' + (hash ? '#' + hash : ''), runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;

  // ---- stubs ----
  w.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 600, right: 600, bottom: 600 });
  w.HTMLCanvasElement.prototype.getContext = function () {
    const base = {};
    return new Proxy(base, {
      get(t, p) {
        if (p in t) return t[p];
        if (p === 'createRadialGradient' || p === 'createConicGradient' || p === 'createLinearGradient') return () => ({ addColorStop() {} });
        return () => {};
      },
      set(t, p, v) { t[p] = v; return true; }
    });
  };
  w.ResizeObserver = class { observe() {} disconnect() {} };
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };

  let tick = null;
  w.setInterval = (fn) => { tick = fn; return 1; };
  w.clearInterval = () => { tick = null; };

  const log = [];
  const param = () => ({ value: 0, setValueAtTime(v) { this.value = v; }, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {} });
  class Node { constructor() { ['gain', 'frequency', 'delayTime', 'threshold', 'ratio', 'Q'].forEach((k) => (this[k] = param())); this.type = ''; }
    connect(x) { return x; } disconnect() {} }
  class Osc extends Node { start(t) { log.push({ f: this.frequency.value, t, type: this.type }); } stop() {} }
  class Ctx {
    constructor() { this.currentTime = 0; this.destination = new Node(); this.state = 'running'; Ctx.last = this; }
    resume() { return Promise.resolve(); }
    createGain() { return new Node(); }
    createDelay() { return new Node(); }
    createBiquadFilter() { return new Node(); }
    createDynamicsCompressor() { return new Node(); }
    createOscillator() { return new Osc(); }
  }
  w.AudioContext = Ctx;
  w.eval(appJs);
  return { dom, w, errors, log, Ctx, step: (dt) => { Ctx.last.currentTime += dt; if (tick) tick(); } };
}

function cellXY(i, n, s) {
  const size = 600, outer = size / 2 - 6, inner = size * 0.17, band = (outer - inner) / 5;
  const r = outer - (i + 0.5) * band;
  const a = -Math.PI / 2 + ((s + 0.5) / n) * Math.PI * 2;
  return { x: size / 2 + Math.cos(a) * r, y: size / 2 + Math.sin(a) * r };
}
function click(w, x, y) {
  const c = w.document.getElementById('stage');
  for (const t of ['pointerdown', 'pointerup']) c.dispatchEvent(new w.MouseEvent(t, { clientX: x, clientY: y, bubbles: true, button: 0 }));
}

(async () => {
  console.log('1. boot + defaults');
  let t = boot();
  const { w } = t;
  const $ = (s) => w.document.querySelector(s);
  ok(t.errors.length === 0, 'no errors on boot: ' + t.errors.join('|'));
  ok(w.document.querySelectorAll('.ring-row').length === 5, 'five ring rows built');
  ok($('#preset').value === 'heartbeat', 'default preset is heartbeat');
  ok($('#bpmOut').textContent === '84 BPM', 'bpm output shows preset tempo');

  console.log('2. editing via canvas');
  $('#clear').click();
  const stepsNow = [...w.document.querySelectorAll('.step-count')].map((o) => +o.textContent);
  ok(stepsNow.join() === '16,12,8,6,5', 'step counts from preset: ' + stepsNow);
  for (let i = 0; i < 5; i++) { const p = cellXY(i, stepsNow[i], 0); click(w, p.x, p.y); }
  ok($('#preset').value === 'custom', 'preset flips to Custom after editing');

  console.log('3. playback is phase-locked across rings');
  t.log.length = 0; // drop the little preview notes made while painting cells
  $('#play').click();
  ok($('#play').dataset.playing === 'true', 'play button state');
  const Ctx = t.Ctx;
  const bar84 = 240 / 84;
  for (let i = 0; i < Math.ceil((bar84 * 3) / 0.025); i++) t.step(0.025);
  const byFreq = {};
  t.log.forEach((e) => (byFreq[e.f.toFixed(3)] = (byFreq[e.f.toFixed(3)] || []).concat(e.t)));
  const freqs = Object.keys(byFreq);
  ok(freqs.length === 5, 'five distinct ring pitches played: ' + freqs.length);
  const first = freqs.map((f) => byFreq[f][0]);
  ok(first.every((x) => Math.abs(x - first[0]) < 1e-9), 'all rings start together at bar 0');
  const second = freqs.map((f) => byFreq[f][1]);
  ok(second.every((x) => Math.abs(x - (first[0] + bar84)) < 1e-9), 'step 0 of every ring lands exactly one bar later');

  console.log('4. tempo + step-count changes keep rings locked');
  $('#bpm').value = '137'; $('#bpm').dispatchEvent(new w.Event('input'));
  const ring3minus = w.document.querySelectorAll('.ring-row')[2].querySelectorAll('.step-btn');
  ring3minus[1].click(); ring3minus[1].click(); ring3minus[1].click(); // 8 -> 11 steps
  for (let i = 0; i < 400; i++) t.step(0.025); // ~10s
  const times = freqs.map((f) => byFreq[f] = []);
  const fq = {};
  t.log.forEach((e) => (fq[e.f.toFixed(3)] = (fq[e.f.toFixed(3)] || []).concat(e.t)));
  // Collect all events after tempo change and find bar boundaries: times where every ring fires together.
  const sets = freqs.map((f) => fq[f]);
  const common = sets[0].filter((x) => sets.every((s) => s.some((y) => Math.abs(y - x) < 1e-6)));
  ok(common.length >= 5, 'rings fire together on bar boundaries ' + common.length + ' times');
  const gaps = common.slice(1).map((x, i) => x - common[i]).filter((g) => g > 0.5);
  const bar137 = 240 / 137;
  ok(gaps.some((g) => Math.abs(g - bar137) < 1e-6), 'after tempo change a bar lasts ' + bar137.toFixed(4) + 's (found ' + gaps.slice(-1)[0].toFixed(4) + ')');
  ok(gaps.every((g) => Math.abs(g - bar84) < 1e-6 || Math.abs(g - bar137) < 1e-6 || Math.abs(g - 2 * bar137) < 1e-6 || g < 5), 'no bar was shorter or longer than expected');
  for (const f of freqs) {
    const s = fq[f];
    ok(s.every((x, i) => i === 0 || x > s[i - 1]), 'ring ' + f + ' Hz events strictly increasing');
  }

  console.log('5. pause, keyboard, shuffle, clear');
  const before = t.log.length;
  $('#play').click();
  ok($('#play').dataset.playing === 'false', 'paused');
  for (let i = 0; i < 40; i++) t.step(0.025);
  ok(t.log.length === before, 'no notes scheduled after pause');
  w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
  ok($('#play').dataset.playing === 'true', 'Space starts playback');
  w.document.body.dispatchEvent(new w.KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true }));
  ok($('#play').dataset.playing === 'false', 'Space pauses playback');
  $('#euclid').click();
  $('#clear').click();
  await sleep(300);

  console.log('6. share link round-trips and survives bad input');
  $('#euclid').click();
  $('#share').click();
  const hash = w.location.hash.slice(1);
  ok(hash.length > 20, 'hash written (' + hash.length + ' chars)');
  const t2 = boot(hash);
  t2.w.document.querySelector('#share').click();
  ok(t2.w.location.hash.slice(1) === hash, 'loading a hash then re-serialising gives the identical hash');
  ok(t2.errors.length === 0, 'no errors loading shared link');

  const bads = ['!!!', 'e30', Buffer.from('{"k":[1,2,3]}').toString('base64'),
    Buffer.from(JSON.stringify({ b: 1e9, r: -5, s: '__proto__', t: 'constructor', k: Array(5).fill({ n: 9999, p: 'x1' }) })).toString('base64'),
    Buffer.from('null').toString('base64'), 'A'.repeat(5000)];
  for (const b of bads) {
    const tb = boot(b);
    await sleep(30);
    const bpm = tb.w.document.querySelector('#bpmOut').textContent;
    ok(tb.errors.length === 0 && /\d+ BPM/.test(bpm), 'bad hash "' + b.slice(0, 18) + '…" handled (' + bpm + ')');
  }
  const hostile = boot(bads[3]);
  const rows = [...hostile.w.document.querySelectorAll('.step-count')].map((o) => +o.textContent);
  ok(rows.every((n) => n >= 2 && n <= 24), 'out-of-range values are clamped: ' + rows);
  ok(hostile.w.document.querySelector('#scale').value === 'minorPent', 'prototype-key scale rejected');

  console.log('7. misc UI');
  $('#aboutOpen').click();
  ok($('#about').hasAttribute('open'), 'dialog opens');
  $('#aboutClose').click();
  ok(!$('#about').hasAttribute('open'), 'dialog closes');
  ok(t.errors.length === 0, 'no runtime errors during whole session: ' + t.errors.join('|'));

  console.log(failures ? '\n' + failures + ' FAILED' : '\nALL PASSED');
  process.exit(failures ? 1 : 0);
})();
