/*
 * Orbit – a polyrhythm sequencer.
 * Plain HTML5 + CSS3 + JavaScript. No dependencies, no build step, works from file://.
 *
 * Big ideas
 *  1. One bar = one revolution. A ring with n steps plays n notes per bar, so rings
 *     with different n drift apart and realign (a polyrhythm).
 *  2. Time is a single "phase" clock (in bars). Every ring derives its event times from
 *     that clock, so rings can never drift against each other, even while the tempo
 *     or a ring's step count is being changed.
 *  3. Audio is scheduled ahead of time on the Web Audio clock (look-ahead scheduler),
 *     never from setTimeout directly, so timing stays tight when the UI is busy.
 *  4. The whole pattern is serialised into the URL hash, so a link is a song.
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Constants
   * ------------------------------------------------------------------ */

  const RING_COUNT = 5;
  const MIN_STEPS = 2;
  const MAX_STEPS = 24;
  const MIN_BPM = 40;
  const MAX_BPM = 200;
  const LOOKAHEAD = 0.14;   // seconds of audio scheduled ahead of "now"
  const TICK_MS = 25;       // how often the scheduler wakes up
  const STORAGE_KEY = 'orbit:v1';
  const TAU = Math.PI * 2;
  const FONT = '"Avenir Next", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif';

  const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

  const SCALES = {
    minorPent: { label: 'Minor pentatonic', iv: [0, 3, 5, 7, 10] },
    pentatonic: { label: 'Major pentatonic', iv: [0, 2, 4, 7, 9] },
    major: { label: 'Major', iv: [0, 2, 4, 5, 7, 9, 11] },
    minor: { label: 'Natural minor', iv: [0, 2, 3, 5, 7, 8, 10] },
    dorian: { label: 'Dorian', iv: [0, 2, 3, 5, 7, 9, 10] },
    hirajoshi: { label: 'Hirajoshi', iv: [0, 2, 3, 7, 8] },
    wholeTone: { label: 'Whole tone', iv: [0, 2, 4, 6, 8, 10] }
  };

  const TIMBRES = {
    glass: { label: 'Glass', type: 'sine', peak: 0.32, decay: 1.4, cutoff: 8 },
    pluck: { label: 'Pluck', type: 'triangle', peak: 0.34, decay: 0.55, cutoff: 6 },
    chip: { label: 'Chip', type: 'square', peak: 0.11, decay: 0.22, cutoff: 5 },
    buzz: { label: 'Buzz', type: 'sawtooth', peak: 0.1, decay: 0.7, cutoff: 4 }
  };

  // Ring hues (outer ring first).
  const HUES = [338, 28, 150, 196, 262];

  // Presets are Euclidean: [steps, hits, rotation] per ring, outer ring first.
  const PRESETS = {
    heartbeat: {
      label: 'Heartbeat', bpm: 84, root: 0, scale: 'minorPent', timbre: 'glass',
      rings: [[16, 4, 0], [12, 3, 0], [8, 2, 1], [6, 1, 0], [5, 2, 0]]
    },
    clockwork: {
      label: 'Clockwork', bpm: 108, root: 7, scale: 'major', timbre: 'pluck',
      rings: [[16, 7, 0], [12, 5, 2], [10, 3, 0], [9, 4, 1], [7, 3, 0]]
    },
    rainfall: {
      label: 'Rainfall', bpm: 72, root: 2, scale: 'pentatonic', timbre: 'glass',
      rings: [[24, 9, 0], [20, 7, 3], [15, 6, 0], [11, 4, 2], [7, 3, 0]]
    },
    oddMeters: {
      label: 'Odd meters', bpm: 120, root: 9, scale: 'dorian', timbre: 'chip',
      rings: [[7, 3, 0], [9, 4, 0], [11, 5, 0], [13, 5, 0], [5, 2, 0]]
    },
    nightDrive: {
      label: 'Night drive', bpm: 96, root: 5, scale: 'hirajoshi', timbre: 'buzz',
      rings: [[16, 5, 0], [14, 4, 1], [12, 5, 0], [10, 3, 2], [3, 1, 0]]
    }
  };

  /* ------------------------------------------------------------------ *
   * Small helpers
   * ------------------------------------------------------------------ */

  const $ = (selector) => document.querySelector(selector);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const toInt = (v, lo, hi, fallback) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(Math.round(v), lo, hi) : fallback;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** Euclidean rhythm: spread k hits as evenly as possible over n steps, rotated by rot. */
  function euclid(n, k, rot) {
    const out = new Array(MAX_STEPS).fill(false);
    for (let i = 0; i < n; i++) out[(i + rot) % n] = (i * k) % n < k;
    return out;
  }

  /* ------------------------------------------------------------------ *
   * State
   * ------------------------------------------------------------------ */

  const state = {
    bpm: 90,
    root: 0,
    scale: 'minorPent',
    timbre: 'glass',
    volume: 0.7,
    preset: 'custom',
    rings: Array.from({ length: RING_COUNT }, () => ({
      steps: 16,
      on: new Array(MAX_STEPS).fill(false),
      mute: false
    }))
  };

  // Per-ring runtime data used only by the scheduler.
  const runtime = state.rings.map(() => ({ nextPhase: 0 }));

  function applyPreset(key) {
    const p = PRESETS[key];
    state.bpm = p.bpm;
    state.root = p.root;
    state.scale = p.scale;
    state.timbre = p.timbre;
    p.rings.forEach(([n, k, rot], i) => {
      const ring = state.rings[i];
      ring.steps = n;
      ring.on = euclid(n, k, rot);
      ring.mute = false;
    });
    state.preset = key;
  }

  /* ------------------------------------------------------------------ *
   * Persistence: URL hash + localStorage
   * ------------------------------------------------------------------ */

  function b64urlEncode(text) {
    return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function b64urlDecode(code) {
    let s = code.replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    return atob(s);
  }

  function serialize() {
    return b64urlEncode(JSON.stringify({
      v: 1,
      b: state.bpm,
      r: state.root,
      s: state.scale,
      t: state.timbre,
      g: Math.round(state.volume * 100),
      k: state.rings.map((ring) => ({
        n: ring.steps,
        m: ring.mute ? 1 : 0,
        p: ring.on.slice(0, ring.steps).map((x) => (x ? 1 : 0)).join('')
      }))
    }));
  }

  /** Parses and validates a code. Returns true and applies it only if it is fully valid. */
  function load(code) {
    try {
      const o = JSON.parse(b64urlDecode(code));
      if (!o || typeof o !== 'object' || !Array.isArray(o.k) || o.k.length !== RING_COUNT) return false;

      const next = {
        bpm: toInt(o.b, MIN_BPM, MAX_BPM, 90),
        root: toInt(o.r, 0, 11, 0),
        scale: typeof o.s === 'string' && has(SCALES, o.s) ? o.s : 'minorPent',
        timbre: typeof o.t === 'string' && has(TIMBRES, o.t) ? o.t : 'glass',
        volume: toInt(o.g, 0, 100, 70) / 100,
        rings: []
      };

      for (const k of o.k) {
        if (!k || typeof k !== 'object') return false;
        const steps = toInt(k.n, MIN_STEPS, MAX_STEPS, 16);
        const pattern = typeof k.p === 'string' ? k.p : '';
        const on = new Array(MAX_STEPS).fill(false);
        for (let i = 0; i < steps; i++) on[i] = pattern.charAt(i) === '1';
        next.rings.push({ steps, on, mute: k.m === 1 });
      }

      state.bpm = next.bpm;
      state.root = next.root;
      state.scale = next.scale;
      state.timbre = next.timbre;
      state.volume = next.volume;
      state.preset = 'custom';
      next.rings.forEach((r, i) => { state.rings[i] = r; });
      return true;
    } catch (err) {
      return false;
    }
  }

  let persistTimer = 0;
  let lastCode = '';

  function flushPersist() {
    clearTimeout(persistTimer);
    const code = serialize();
    lastCode = code;
    try { history.replaceState(null, '', '#' + code); } catch (err) { /* sandboxed: ignore */ }
    try { localStorage.setItem(STORAGE_KEY, code); } catch (err) { /* storage blocked: ignore */ }
    return code;
  }

  function persist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(flushPersist, 200);
  }

  /* ------------------------------------------------------------------ *
   * DOM references and UI construction
   * ------------------------------------------------------------------ */

  const ui = {
    canvas: $('#stage'),
    play: $('#play'),
    playLabel: $('#play .play-label'),
    bpm: $('#bpm'),
    bpmOut: $('#bpmOut'),
    root: $('#root'),
    scale: $('#scale'),
    timbre: $('#timbre'),
    volume: $('#volume'),
    preset: $('#preset'),
    euclid: $('#euclid'),
    clear: $('#clear'),
    share: $('#share'),
    ringList: $('#rings'),
    toast: $('#toast'),
    live: $('#live'),
    about: $('#about'),
    aboutOpen: $('#aboutOpen'),
    aboutClose: $('#aboutClose'),
    rows: []
  };

  function fillSelect(select, entries) {
    select.textContent = '';
    entries.forEach(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      select.appendChild(option);
    });
  }

  function buildControls() {
    fillSelect(ui.root, NOTE_NAMES.map((n, i) => [String(i), n]));
    fillSelect(ui.scale, Object.keys(SCALES).map((k) => [k, SCALES[k].label]));
    fillSelect(ui.timbre, Object.keys(TIMBRES).map((k) => [k, TIMBRES[k].label]));
    fillSelect(ui.preset, [['custom', 'Custom']].concat(Object.keys(PRESETS).map((k) => [k, PRESETS[k].label])));

    state.rings.forEach((ring, i) => {
      const li = el('li', 'ring-row');
      li.style.setProperty('--h', String(HUES[i]));

      const dot = el('span', 'dot');
      dot.setAttribute('aria-hidden', 'true');

      const name = el('span', 'ring-name', 'Ring ' + (i + 1));

      const stepper = el('div', 'stepper');
      stepper.setAttribute('role', 'group');
      stepper.setAttribute('aria-label', 'Ring ' + (i + 1) + ' steps');

      const minus = el('button', 'step-btn', '−');
      minus.type = 'button';
      minus.setAttribute('aria-label', 'Ring ' + (i + 1) + ': remove a step');

      const count = document.createElement('output');
      count.className = 'step-count';

      const plus = el('button', 'step-btn', '+');
      plus.type = 'button';
      plus.setAttribute('aria-label', 'Ring ' + (i + 1) + ': add a step');

      const mute = el('button', 'mute-btn', 'Mute');
      mute.type = 'button';
      mute.setAttribute('aria-pressed', 'false');
      mute.setAttribute('aria-label', 'Mute ring ' + (i + 1));

      minus.addEventListener('click', () => changeSteps(i, -1));
      plus.addEventListener('click', () => changeSteps(i, 1));
      mute.addEventListener('click', () => {
        const target = state.rings[i]; // look up fresh: loading a shared link replaces ring objects
        target.mute = !target.mute;
        markCustom();
        syncUI();
        persist();
      });

      stepper.append(minus, count, plus);
      li.append(dot, name, stepper, mute);
      ui.ringList.appendChild(li);
      ui.rows.push({ li, count, minus, plus, mute });
    });
  }

  function syncPlayButton() {
    ui.play.dataset.playing = String(playing);
    ui.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    ui.playLabel.textContent = playing ? 'Pause' : 'Play';
  }

  function syncUI() {
    ui.bpm.value = String(state.bpm);
    ui.bpmOut.textContent = state.bpm + ' BPM';
    ui.root.value = String(state.root);
    ui.scale.value = state.scale;
    ui.timbre.value = state.timbre;
    ui.volume.value = String(Math.round(state.volume * 100));
    ui.preset.value = state.preset;
    state.rings.forEach((ring, i) => {
      const row = ui.rows[i];
      row.count.textContent = String(ring.steps);
      row.minus.disabled = ring.steps <= MIN_STEPS;
      row.plus.disabled = ring.steps >= MAX_STEPS;
      row.mute.setAttribute('aria-pressed', String(ring.mute));
      row.li.classList.toggle('is-muted', ring.mute);
    });
    applyVolume();
    updateDelay();
  }

  function markCustom() {
    if (state.preset !== 'custom') {
      state.preset = 'custom';
      ui.preset.value = 'custom';
    }
  }

  let toastTimer = 0;
  function toast(message) {
    ui.toast.textContent = message;
    ui.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast.classList.remove('show'), 2600);
  }

  function announce(message) {
    ui.live.textContent = message;
  }

  /* ------------------------------------------------------------------ *
   * Audio engine (Web Audio API)
   * ------------------------------------------------------------------ */

  let audio = null;          // { ctx, master, delay, live }
  let bus = null;            // per-play-session gain so a pause cuts cleanly
  let playing = false;
  let timer = null;

  // Phase clock. phase(t) = p0 + (t - t0) / bar. A new segment is added when the tempo changes.
  let clock = null;
  let segments = [];
  let lastHorizon = 0;
  let pending = [];          // audible events waiting to be shown on screen: { t, i, s, n }

  function ensureAudio() {
    if (audio) return audio;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      let ctx;
      try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { ctx = new AC(); }

      const master = ctx.createGain();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.ratio.value = 4;

      // Tempo-synced echo gives the dry sine/triangle voices some space.
      const delay = ctx.createDelay(2);
      const feedback = ctx.createGain();
      feedback.gain.value = 0.36;
      const tone = ctx.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = 2200;
      const wet = ctx.createGain();
      wet.gain.value = 0.32;
      delay.connect(tone);
      tone.connect(feedback);
      feedback.connect(delay);
      tone.connect(wet);
      wet.connect(master);

      master.connect(comp);
      comp.connect(ctx.destination);

      // Always-on input used for the little preview notes when you paint a step.
      const live = ctx.createGain();
      live.connect(master);
      live.connect(delay);

      audio = { ctx, master, delay, live };
      applyVolume();
      updateDelay();
      return audio;
    } catch (err) {
      audio = null;
      return null;
    }
  }

  function resumeContext() {
    if (!audio || !audio.ctx.resume) return;
    try {
      const p = audio.ctx.resume();
      if (p && p.catch) p.catch(() => {});
    } catch (err) { /* ignore */ }
  }

  function applyVolume() {
    if (!audio) return;
    audio.master.gain.setTargetAtTime(state.volume * state.volume * 0.55, audio.ctx.currentTime, 0.02);
  }

  function updateDelay() {
    if (!audio) return;
    const time = clamp(0.75 * 60 / state.bpm, 0.05, 1.9); // dotted eighth
    audio.delay.delayTime.setTargetAtTime(time, audio.ctx.currentTime, 0.05);
  }

  function ringFrequency(i) {
    const iv = SCALES[state.scale].iv;
    const idx = i * 2;
    const midi = 48 + state.root + 12 * Math.floor(idx / iv.length) + iv[idx % iv.length];
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function playNote(i, t, destination) {
    const ctx = audio.ctx;
    const timbre = TIMBRES[state.timbre];
    const freq = ringFrequency(i);

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = timbre.type;
    osc.frequency.setValueAtTime(freq, t);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(freq * timbre.cutoff, 14000), t);
    filter.Q.value = 0.7;

    const peak = timbre.peak * (1 - i * 0.06);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(peak, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + timbre.decay);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    osc.start(t);
    osc.stop(t + timbre.decay + 0.05);
    osc.onended = () => {
      osc.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
  }

  let lastPreview = 0;
  function preview(i) {
    const a = ensureAudio();
    if (!a) return;
    resumeContext();
    const now = performance.now();
    if (now - lastPreview < 45) return;
    lastPreview = now;
    playNote(i, a.ctx.currentTime + 0.005, a.live);
  }

  /* ---- scheduler ---- */

  const timeOf = (phase) => clock.t0 + (phase - clock.p0) * clock.bar;

  function schedule() {
    const ctx = audio.ctx;
    const now = ctx.currentTime;
    const horizon = now + LOOKAHEAD;
    const bar = 240 / state.bpm; // 4 beats per bar

    // Tempo change: start a new clock segment at the edge of what is already scheduled,
    // so phase stays continuous and nothing already queued has to move.
    if (bar !== clock.bar) {
      const phaseAtHorizon = clock.p0 + (lastHorizon - clock.t0) / clock.bar;
      clock = { t0: lastHorizon, p0: phaseAtHorizon, bar };
      segments.push(clock);
      updateDelay();
    }

    state.rings.forEach((ring, i) => {
      const rt = runtime[i];

      // After a long stall (backgrounded tab) skip whole bars so rings stay aligned.
      const lag = now - timeOf(rt.nextPhase);
      if (lag > 0.5) rt.nextPhase += Math.floor(lag / clock.bar);

      for (let guard = 0; guard < 2000; guard++) {
        const t = timeOf(rt.nextPhase);
        if (!(t < horizon)) break;
        const n = ring.steps;
        const k = Math.round(rt.nextPhase * n);
        const s = ((k % n) + n) % n;
        if (ring.on[s] && !ring.mute && t > now - 0.05) {
          playNote(i, t, bus);
          pending.push({ t, i, s, n });
        }
        rt.nextPhase = (k + 1) / n;
      }
    });

    lastHorizon = horizon;
    if (pending.length > 200) pending.splice(0, pending.length - 200);
  }

  /** Keep a ring locked to the bar after its step count changes. */
  function realign(i) {
    const n = state.rings[i].steps;
    runtime[i].nextPhase = Math.ceil(runtime[i].nextPhase * n - 1e-9) / n;
  }

  function start() {
    const a = ensureAudio();
    if (!a) {
      toast('This browser does not support Web Audio, so Orbit cannot play sound.');
      return;
    }
    resumeContext();

    const t0 = a.ctx.currentTime + 0.1;
    clock = { t0, p0: 0, bar: 240 / state.bpm };
    segments = [clock];
    lastHorizon = t0;
    pending = [];
    lastHit.fill(null);
    runtime.forEach((rt) => { rt.nextPhase = 0; });

    bus = a.ctx.createGain();
    bus.connect(a.master);
    bus.connect(a.delay);

    updateDelay();
    playing = true;
    timer = setInterval(schedule, TICK_MS);
    schedule();
    syncPlayButton();
  }

  function stop() {
    if (!playing) return;
    playing = false;
    clearInterval(timer);
    timer = null;
    if (bus && audio) {
      const b = bus;
      bus = null;
      b.gain.setTargetAtTime(0, audio.ctx.currentTime, 0.015);
      setTimeout(() => { try { b.disconnect(); } catch (err) { /* already gone */ } }, 300);
    }
    pending = [];
    lastHit.fill(null);
    syncPlayButton();
  }

  function togglePlay() {
    if (playing) stop(); else start();
  }

  /* ------------------------------------------------------------------ *
   * Pattern editing
   * ------------------------------------------------------------------ */

  function changeSteps(i, delta) {
    const ring = state.rings[i];
    const next = clamp(ring.steps + delta, MIN_STEPS, MAX_STEPS);
    if (next === ring.steps) return;
    ring.steps = next;
    if (playing) realign(i);
    markCustom();
    syncUI();
    persist();
    announce('Ring ' + (i + 1) + ' has ' + next + ' steps');
  }

  function shuffle() {
    state.rings.forEach((ring) => {
      const n = ring.steps;
      const k = 1 + Math.floor(Math.random() * Math.max(1, Math.floor(n * 0.6)));
      ring.on = euclid(n, k, Math.floor(Math.random() * n));
    });
    markCustom();
    persist();
    announce('Pattern shuffled');
  }

  function clearPattern() {
    state.rings.forEach((ring) => ring.on.fill(false));
    markCustom();
    persist();
    announce('Pattern cleared');
  }

  /* ------------------------------------------------------------------ *
   * Canvas rendering
   * ------------------------------------------------------------------ */

  const c2d = ui.canvas.getContext('2d');
  const layout = { size: 0, cx: 0, cy: 0, inner: 0, outer: 0, band: 0, dpr: 1 };
  const lastHit = new Array(RING_COUNT).fill(null); // { s, n, born } per ring
  const ripples = [];                               // { x, y, hue, born }
  let hover = null;                                 // { ring, step }
  const kb = { ring: 0, step: 0, active: false };
  const reduceMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  function resizeCanvas() {
    const rect = ui.canvas.getBoundingClientRect();
    const size = Math.floor(rect.width);
    if (size < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const px = Math.round(size * dpr);
    if (ui.canvas.width !== px || ui.canvas.height !== px) {
      ui.canvas.width = px;
      ui.canvas.height = px;
    }
    layout.dpr = dpr;
    layout.size = size;
    layout.cx = size / 2;
    layout.cy = size / 2;
    layout.outer = size / 2 - 6;
    layout.inner = size * 0.17;
    layout.band = (layout.outer - layout.inner) / RING_COUNT;
  }

  function cellGeometry(i, s, n) {
    const rOut = layout.outer - i * layout.band - 1.5;
    const rIn = layout.outer - (i + 1) * layout.band + 1.5;
    const rMid = (rIn + rOut) / 2;
    const step = TAU / n;
    const pad = 1.6 / rMid;
    const start = -Math.PI / 2 + s * step;
    return { rOut, rIn, rMid, a0: start + pad, a1: start + step - pad, aMid: start + step / 2 };
  }

  function cellPath(g) {
    c2d.beginPath();
    c2d.arc(layout.cx, layout.cy, g.rOut, g.a0, g.a1);
    c2d.arc(layout.cx, layout.cy, g.rIn, g.a1, g.a0, true);
    c2d.closePath();
  }

  function visualTime() {
    if (!audio) return 0;
    const ctx = audio.ctx;
    const latency = Math.min(ctx.outputLatency || ctx.baseLatency || 0, 0.25);
    return ctx.currentTime - latency;
  }

  function visualPhase(vt) {
    while (segments.length > 1 && segments[1].t0 <= vt) segments.shift();
    const seg = segments[0];
    return seg.p0 + (vt - seg.t0) / seg.bar;
  }

  function drawFrame() {
    requestAnimationFrame(drawFrame);
    if (!layout.size) { resizeCanvas(); if (!layout.size) return; }

    const c = c2d;
    const L = layout;
    const nowMs = performance.now();
    c.setTransform(L.dpr, 0, 0, L.dpr, 0, 0);
    c.clearRect(0, 0, L.size, L.size);

    // Where is the playhead (fraction of the bar), if playing?
    let frac = null;
    let angle = 0;
    if (playing && audio) {
      const vt = visualTime();
      const phase = visualPhase(vt);
      if (phase >= 0) {
        frac = phase - Math.floor(phase);
        angle = -Math.PI / 2 + frac * TAU;
      }

      // Turn events whose time has come into glows and ripples.
      if (pending.length) {
        const due = [];
        const later = [];
        for (const e of pending) (e.t <= vt ? due : later).push(e);
        pending = later;
        for (const e of due) {
          lastHit[e.i] = { s: e.s, n: e.n, born: nowMs };
          if (!reduceMotion.matches) {
            const g = cellGeometry(e.i, e.s, e.n);
            ripples.push({
              x: L.cx + Math.cos(g.aMid) * g.rMid,
              y: L.cy + Math.sin(g.aMid) * g.rMid,
              hue: HUES[e.i],
              born: nowMs
            });
          }
        }
        if (ripples.length > 80) ripples.splice(0, ripples.length - 80);
      }
    }

    let pulse = 0;

    // Rings
    for (let i = 0; i < RING_COUNT; i++) {
      const ring = state.rings[i];
      const hue = HUES[i];
      const n = ring.steps;
      const current = frac === null ? -1 : Math.min(n - 1, Math.floor(frac * n));
      const hit = lastHit[i];
      const glowFor = (k) => {
        if (!hit || hit.n !== n || hit.s !== k) return 0;
        return Math.max(0, 1 - (nowMs - hit.born) / 450);
      };

      for (let k = 0; k < n; k++) {
        const g = cellGeometry(i, k, n);
        const isOn = ring.on[k];
        const isCurrent = k === current;
        const glow = isOn && !ring.mute ? glowFor(k) : 0;
        if (glow > pulse) pulse = glow;

        cellPath(g);
        if (isOn) {
          if (ring.mute) {
            c.fillStyle = 'hsla(' + hue + ', 10%, 55%, 0.28)';
          } else {
            const light = 56 + (isCurrent ? 10 : 0) + glow * 22;
            c.fillStyle = 'hsl(' + hue + ', 88%, ' + light + '%)';
          }
        } else {
          c.fillStyle = isCurrent ? 'rgba(255,255,255,0.17)' : 'rgba(255,255,255,0.055)';
        }
        if (glow > 0) {
          c.shadowColor = 'hsl(' + hue + ', 95%, 65%)';
          c.shadowBlur = 22 * glow;
        }
        c.fill();
        c.shadowBlur = 0;

        if (hover && hover.ring === i && hover.step === k) {
          c.lineWidth = 1.5;
          c.strokeStyle = 'rgba(255,255,255,0.85)';
          c.stroke();
        }
        if (kb.active && kb.ring === i && Math.min(kb.step, n - 1) === k) {
          c.lineWidth = 2;
          c.strokeStyle = '#ffffff';
          c.setLineDash([4, 3]);
          c.stroke();
          c.setLineDash([]);
        }
      }
    }

    // Sweep: a soft trailing wedge and a thin line.
    if (frac !== null) {
      if (typeof c.createConicGradient === 'function') {
        const trail = 1.1;
        const grad = c.createConicGradient(angle - trail, L.cx, L.cy);
        const span = trail / TAU;
        grad.addColorStop(0, 'rgba(255,255,255,0)');
        grad.addColorStop(span, 'rgba(255,255,255,0.13)');
        grad.addColorStop(Math.min(1, span + 0.0001), 'rgba(255,255,255,0)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        c.fillStyle = grad;
        c.beginPath();
        c.arc(L.cx, L.cy, L.outer, 0, TAU);
        c.closePath();
        c.moveTo(L.cx + L.inner, L.cy);
        c.arc(L.cx, L.cy, L.inner, 0, TAU, true);
        c.closePath();
        c.fill();
      }
      c.beginPath();
      c.moveTo(L.cx + Math.cos(angle) * L.inner, L.cy + Math.sin(angle) * L.inner);
      c.lineTo(L.cx + Math.cos(angle) * L.outer, L.cy + Math.sin(angle) * L.outer);
      c.lineWidth = 1.5;
      c.strokeStyle = 'rgba(255,255,255,0.6)';
      c.stroke();
    }

    // Ripples
    for (let r = ripples.length - 1; r >= 0; r--) {
      const rp = ripples[r];
      const age = (nowMs - rp.born) / 650;
      if (age >= 1) { ripples.splice(r, 1); continue; }
      c.beginPath();
      c.arc(rp.x, rp.y, 5 + age * 26, 0, TAU);
      c.lineWidth = 1.5;
      c.strokeStyle = 'hsla(' + rp.hue + ', 95%, 70%, ' + (0.7 * (1 - age)) + ')';
      c.stroke();
    }

    // Centre
    const core = c.createRadialGradient(L.cx, L.cy, 0, L.cx, L.cy, L.inner);
    core.addColorStop(0, 'rgba(139,151,255,' + (0.20 + 0.35 * pulse) + ')');
    core.addColorStop(1, 'rgba(139,151,255,0)');
    c.fillStyle = core;
    c.beginPath();
    c.arc(L.cx, L.cy, L.inner, 0, TAU);
    c.fill();

    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = 'rgba(236,234,246,0.94)';
    c.font = '300 ' + Math.round(L.inner * 0.66) + 'px ' + FONT;
    c.fillText(String(state.bpm), L.cx, L.cy - L.inner * 0.06);
    c.fillStyle = 'rgba(155,157,181,0.95)';
    c.font = '500 ' + Math.round(L.inner * 0.2) + 'px ' + FONT;
    c.fillText('beats per minute', L.cx, L.cy + L.inner * 0.46);
  }

  /* ------------------------------------------------------------------ *
   * Pointer + keyboard interaction with the canvas
   * ------------------------------------------------------------------ */

  function cellAt(event) {
    const rect = ui.canvas.getBoundingClientRect();
    if (!rect.width) return null;
    const scale = layout.size / rect.width;
    const dx = (event.clientX - rect.left) * scale - layout.cx;
    const dy = (event.clientY - rect.top) * scale - layout.cy;
    const r = Math.hypot(dx, dy);
    if (r < layout.inner || r > layout.outer) return null;
    const ring = clamp(Math.floor((layout.outer - r) / layout.band), 0, RING_COUNT - 1);
    const n = state.rings[ring].steps;
    let a = Math.atan2(dy, dx) + Math.PI / 2;
    a = ((a % TAU) + TAU) % TAU;
    const step = clamp(Math.floor(a / (TAU / n)), 0, n - 1);
    return { ring, step };
  }

  let paint = null; // { mode: boolean, id: number }

  function setCell(cell, value) {
    const ring = state.rings[cell.ring];
    if (ring.on[cell.step] === value) return false;
    ring.on[cell.step] = value;
    markCustom();
    persist();
    if (value) preview(cell.ring);
    return true;
  }

  ui.canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const cell = cellAt(e);
    if (!cell) return;
    kb.active = false;
    try { ui.canvas.setPointerCapture(e.pointerId); } catch (err) { /* not supported */ }
    paint = { mode: !state.rings[cell.ring].on[cell.step], id: e.pointerId };
    hover = cell;
    setCell(cell, paint.mode);
  });

  ui.canvas.addEventListener('pointermove', (e) => {
    const cell = cellAt(e);
    hover = e.pointerType === 'mouse' || paint ? cell : null;
    ui.canvas.style.cursor = cell ? 'pointer' : 'default';
    if (paint && e.pointerId === paint.id && cell) setCell(cell, paint.mode);
  });

  const endPaint = (e) => {
    if (paint && e.pointerId === paint.id) paint = null;
    if (e.pointerType !== 'mouse') hover = null;
  };
  ui.canvas.addEventListener('pointerup', endPaint);
  ui.canvas.addEventListener('pointercancel', endPaint);
  ui.canvas.addEventListener('pointerleave', (e) => { if (!paint) hover = null; });

  ui.canvas.addEventListener('blur', () => { kb.active = false; });

  ui.canvas.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const n = state.rings[kb.ring].steps;
    kb.step = Math.min(kb.step, n - 1);

    switch (e.key) {
      case 'ArrowLeft': kb.step = (kb.step - 1 + n) % n; break;
      case 'ArrowRight': kb.step = (kb.step + 1) % n; break;
      case 'ArrowUp': kb.ring = (kb.ring - 1 + RING_COUNT) % RING_COUNT; break;
      case 'ArrowDown': kb.ring = (kb.ring + 1) % RING_COUNT; break;
      case 'Enter': {
        e.preventDefault();
        kb.active = true;
        const ring = state.rings[kb.ring];
        setCell({ ring: kb.ring, step: kb.step }, !ring.on[kb.step]);
        announce('Ring ' + (kb.ring + 1) + ', step ' + (kb.step + 1) + (ring.on[kb.step] ? ' on' : ' off'));
        return;
      }
      default: return;
    }

    e.preventDefault();
    kb.active = true;
    kb.step = Math.min(kb.step, state.rings[kb.ring].steps - 1);
    const ring = state.rings[kb.ring];
    announce('Ring ' + (kb.ring + 1) + ', step ' + (kb.step + 1) + ' of ' + ring.steps + (ring.on[kb.step] ? ', on' : ', off'));
  });

  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    if (ui.about.open) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (e.code === 'Space' || e.key === ' ') {
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY') return; // let the button's own click run
      e.preventDefault();
      togglePlay();
    } else if (e.key === 'r' || e.key === 'R') {
      shuffle();
    } else if (e.key === 'c' || e.key === 'C') {
      clearPattern();
    }
  });

  /* ------------------------------------------------------------------ *
   * Controls wiring
   * ------------------------------------------------------------------ */

  function copyText(text) {
    const fallback = () => {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(area);
      return ok;
    };
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true, () => fallback());
    }
    return Promise.resolve(fallback());
  }

  ui.play.addEventListener('click', togglePlay);

  ui.bpm.addEventListener('input', () => {
    state.bpm = toInt(Number(ui.bpm.value), MIN_BPM, MAX_BPM, state.bpm);
    ui.bpmOut.textContent = state.bpm + ' BPM';
    markCustom();
    persist();
  });

  ui.root.addEventListener('change', () => {
    state.root = toInt(Number(ui.root.value), 0, 11, 0);
    markCustom(); persist();
  });

  ui.scale.addEventListener('change', () => {
    if (has(SCALES, ui.scale.value)) state.scale = ui.scale.value;
    markCustom(); persist();
  });

  ui.timbre.addEventListener('change', () => {
    if (has(TIMBRES, ui.timbre.value)) state.timbre = ui.timbre.value;
    markCustom(); persist();
    preview(2);
  });

  ui.volume.addEventListener('input', () => {
    state.volume = toInt(Number(ui.volume.value), 0, 100, 70) / 100;
    applyVolume();
    persist();
  });

  ui.preset.addEventListener('change', () => {
    const key = ui.preset.value;
    if (!has(PRESETS, key)) return;
    applyPreset(key);
    if (playing) state.rings.forEach((_, i) => realign(i));
    syncUI();
    persist();
    announce('Loaded ' + PRESETS[key].label);
  });

  ui.euclid.addEventListener('click', shuffle);
  ui.clear.addEventListener('click', clearPattern);

  ui.share.addEventListener('click', () => {
    const code = flushPersist();
    const url = location.href.split('#')[0] + '#' + code;
    copyText(url).then((ok) => {
      toast(ok ? 'Link copied. Anyone who opens it hears your pattern.' : 'Copy the address from your browser bar to share this pattern.');
    });
  });

  ui.aboutOpen.addEventListener('click', () => {
    if (typeof ui.about.showModal === 'function') ui.about.showModal();
    else ui.about.setAttribute('open', '');
  });
  const closeAbout = () => {
    if (typeof ui.about.close === 'function') ui.about.close();
    else ui.about.removeAttribute('open');
  };
  ui.aboutClose.addEventListener('click', closeAbout);
  ui.about.addEventListener('click', (e) => { if (e.target === ui.about) closeAbout(); });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && playing) resumeContext();
  });

  window.addEventListener('hashchange', () => {
    const code = location.hash.slice(1);
    if (!code || code === lastCode) return;
    if (load(code)) {
      lastCode = code;
      if (playing) state.rings.forEach((_, i) => realign(i));
      syncUI();
      try { localStorage.setItem(STORAGE_KEY, code); } catch (err) { /* ignore */ }
    }
  });

  window.addEventListener('resize', resizeCanvas);
  if (typeof ResizeObserver === 'function') new ResizeObserver(resizeCanvas).observe(ui.canvas);

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */

  buildControls();

  (function restore() {
    const fromHash = location.hash.slice(1);
    if (fromHash && load(fromHash)) return;
    let saved = null;
    try { saved = localStorage.getItem(STORAGE_KEY); } catch (err) { saved = null; }
    if (saved && load(saved)) return;
    applyPreset('heartbeat');
  })();

  syncUI();
  syncPlayButton();
  resizeCanvas();
  requestAnimationFrame(drawFrame);
})();
