// Seeded random numbers for Ice Breaker (system_3 #15408).
//
// A board is generated from a string seed, and every player must get the same
// board from the same seed in every browser. So the stream uses integer
// operations only (Math.imul, xor, shifts), which every JavaScript engine
// computes identically, and its floats are one exact division of a 32-bit
// integer.

// FNV-1a over the seed's UTF-16 code units, as an unsigned 32-bit integer.
export function hashSeed(seed) {
  const text = String(seed);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// mulberry32: a function returning floats in [0, 1), each a multiple of 2^-32.
export function mulberry32(state) {
  let a = state >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seed) {
  return mulberry32(hashSeed(seed));
}
