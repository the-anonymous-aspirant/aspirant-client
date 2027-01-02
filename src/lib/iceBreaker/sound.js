// Sounds for Ice Breaker (system_3 #15474, real bites from #15477).
//
// Each game sound plays one of the operator's soundbites for its event
// (assets.js SOUND_PIECES), never the same bite twice in a row. The bites are
// loudness-matched per family in the store, so no gain is set here. A name
// with no bites (`chime`, `win`: the audio had none), or whose bite cannot be
// fetched or decoded, plays the oscillator notes C1 shipped.
//
// Browsers start audio only after a user gesture. The play view calls
// wakeSound() from its pointer and key handlers: that creates the context
// inside the gesture and starts fetching the bites. A browser with no WebAudio
// plays nothing and throws nothing.
//
// One switch turns every game sound off, the ambient loop included (WCAG
// 1.4.2), and is kept in localStorage for the next visit.

import { SOUND_PIECES, soundUrl } from './assets.js';

export const SOUND_NAMES = Object.freeze([
  'break',
  'chime',
  'crack',
  'mend',
  'move',
  'sink',
  'win',
]);

// How long a sound may wait for its bite to arrive before it is dropped: a
// late crack would play after the thing it belongs to.
const LATE_MS = 250;
const AMBIENT_RAMP_S = 1;
export const SOUND_STORAGE_KEY = 'ice-breaker-sound';

// name -> [frequency Hz, start s, length s, wave][]
const NOTES = Object.freeze({
  chime: [
    [1318.5, 0, 0.18, 'sine'],
    [1975.5, 0.09, 0.28, 'sine'],
  ],
  mend: [[392, 0, 0.09, 'triangle']],
  sink: [[220, 0, 0.45, 'sine']],
  win: [
    [784, 0, 0.14, 'triangle'],
    [988, 0.12, 0.14, 'triangle'],
    [1175, 0.24, 0.3, 'triangle'],
  ],
});

let context = null;
let enabled = readEnabled();
const buffers = new Map(); // bite id -> Promise<AudioBuffer | null>
const lastBite = new Map(); // event -> bite id
let ambient = null; // { id, source, gain }
let ambientWanted = null; // the loop id to play while awake and enabled

function readEnabled() {
  try {
    return globalThis.localStorage?.getItem(SOUND_STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

function audio() {
  if (context) return context;
  const Ctor =
    typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;
  if (!Ctor) return null;
  try {
    context = new Ctor();
  } catch {
    context = null;
  }
  return context;
}

function decode(ctx, bytes) {
  // The callback form too: older WebKit has no promise form.
  return new Promise((resolve) => {
    const out = ctx.decodeAudioData(bytes, resolve, () => resolve(null));
    if (out && typeof out.then === 'function') out.then(resolve, () => resolve(null));
  });
}

function load(id) {
  let p = buffers.get(id);
  if (p) return p;
  const ctx = audio();
  if (!ctx || typeof fetch !== 'function') return Promise.resolve(null);
  p = fetch(soundUrl(id))
    .then((r) => (r.ok ? r.arrayBuffer() : null))
    .then((bytes) => (bytes ? decode(ctx, bytes) : null))
    .catch(() => null);
  buffers.set(id, p);
  return p;
}

export function soundEnabled() {
  return enabled;
}

export function setSoundEnabled(on) {
  enabled = !!on;
  try {
    globalThis.localStorage?.setItem(SOUND_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // A browser that refuses storage keeps the choice for this page only.
  }
  if (!enabled) stopLoop();
  else if (context && ambientWanted) startLoop(ambientWanted);
}

// Call from inside a user gesture: creates the context and starts fetching
// every bite, so the first sound of each kind is ready when it is needed.
export function wakeSound() {
  if (!enabled) return false;
  const ctx = audio();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') ctx.resume();
  } catch {
    // Nothing to do: the next gesture tries again.
  }
  for (const list of Object.values(SOUND_PIECES)) for (const [id] of list) load(id);
  if (ambientWanted && !ambient) startLoop(ambientWanted);
  return true;
}

function pickBite(name) {
  const list = SOUND_PIECES[name];
  if (!list || list.length === 0) return null;
  const last = lastBite.get(name);
  const pool = list.length > 1 ? list.filter(([id]) => id !== last) : list;
  const id = pool[Math.floor(Math.random() * pool.length)][0];
  lastBite.set(name, id);
  return id;
}

function playNotes(ctx, name, delay = 0) {
  const notes = NOTES[name];
  if (!notes) return false;
  const t0 = ctx.currentTime + delay;
  for (const [freq, start, length, wave] of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(freq, t0 + start);
    if (name === 'sink') osc.frequency.exponentialRampToValueAtTime(70, t0 + start + length);
    gain.gain.setValueAtTime(0.0001, t0 + start);
    gain.gain.exponentialRampToValueAtTime(0.18, t0 + start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + start + length);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0 + start);
    osc.stop(t0 + start + length + 0.02);
  }
  return true;
}

// Play one game sound, `delay` seconds from now. Returns whether anything was
// scheduled (a bite still loading counts).
export function playSound(name, delay = 0) {
  if (!SOUND_NAMES.includes(name)) throw new RangeError(`Unknown Ice Breaker sound: ${name}`);
  if (!enabled) return false;
  // Only a gesture makes the context (wakeSound): a sound asked for before
  // the first one, such as the opening on arrival, stays silent.
  const ctx = context;
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const id = pickBite(name);
    if (!id) return playNotes(ctx, name, delay);
    const asked = performance.now();
    load(id).then((buffer) => {
      if (!enabled) return;
      try {
        if (!buffer) {
          playNotes(ctx, name, delay);
          return;
        }
        const waited = (performance.now() - asked) / 1000;
        if (waited * 1000 > LATE_MS + delay * 1000) return;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        src.start(ctx.currentTime + Math.max(0, delay - waited));
      } catch {
        // A sound that fails to play is dropped; the game goes on.
      }
    });
    return true;
  } catch {
    return false;
  }
}

function startLoop(id) {
  const ctx = context;
  if (!ctx || !enabled) return;
  if (ambient?.id === id) return;
  stopLoop();
  const token = { id, source: null, gain: null };
  ambient = token;
  load(id).then((buffer) => {
    if (ambient !== token || !buffer || !enabled) return;
    try {
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(1, ctx.currentTime + AMBIENT_RAMP_S);
      gain.connect(ctx.destination);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(gain);
      src.start();
      token.source = src;
      token.gain = gain;
    } catch {
      if (ambient === token) ambient = null;
    }
  });
}

function stopLoop() {
  const a = ambient;
  ambient = null;
  if (!a?.source) return;
  try {
    a.source.stop();
    a.gain.disconnect();
  } catch {
    // Already stopped.
  }
}

// The ambient loop to play while sound is awake and on; null stops it. The
// play view sets it per round (assets.js pickLook) and clears it on a win and
// on leaving.
export function setAmbient(id) {
  ambientWanted = id;
  if (!id) stopLoop();
  else if (context && enabled) startLoop(id);
}
