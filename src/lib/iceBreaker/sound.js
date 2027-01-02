// Placeholder sounds for Ice Breaker (system_3 #15474).
//
// Each sound is a few oscillator notes through WebAudio, so no audio file is
// committed that the operator's clips later replace. #15477 (E1) swaps in the
// real clips behind the same playSound(name) call.
//
// Browsers start audio only after a user gesture. The play view calls this
// from its pointer handlers, so the context is created inside one. A browser
// with no WebAudio plays nothing and throws nothing.

export const SOUND_NAMES = Object.freeze(['chime', 'mend', 'sink', 'win']);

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

export function playSound(name) {
  const notes = NOTES[name];
  if (!notes) throw new RangeError(`Unknown Ice Breaker sound: ${name}`);
  const ctx = audio();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime;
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
  } catch {
    return false;
  }
}
