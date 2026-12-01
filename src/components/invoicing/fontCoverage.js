// What a TrueType font can draw, read from its own cmap (system_3 #12323).
// pdfmake draws a character the font lacks as the font's "missing" glyph, an
// empty box, and says nothing; the Book's PDF checks its text first. Read
// from the font file itself, so a new font version cannot leave a stale
// list behind.

// The font's code points: the cmap's Unicode subtable, format 12 (all
// planes) when present, else format 4 (the Basic Multilingual Plane). Each
// range is [first, last, glyphOf] with glyph 0, "missing", left out.
export function cmapRanges(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = dv.getUint16(4);
  let cmap = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    const tag = String.fromCharCode(dv.getUint8(rec), dv.getUint8(rec + 1), dv.getUint8(rec + 2), dv.getUint8(rec + 3));
    if (tag === 'cmap') cmap = dv.getUint32(rec + 8);
  }
  if (cmap < 0) throw new Error('font has no cmap');
  const subtables = [];
  const n = dv.getUint16(cmap + 2);
  for (let i = 0; i < n; i++) {
    const rec = cmap + 4 + i * 8;
    const platform = dv.getUint16(rec);
    const encoding = dv.getUint16(rec + 2);
    const offset = cmap + dv.getUint32(rec + 4);
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    if (unicode) subtables.push({ offset, format: dv.getUint16(offset) });
  }
  const f12 = subtables.find((s) => s.format === 12);
  if (f12) return format12(dv, f12.offset);
  const f4 = subtables.find((s) => s.format === 4);
  if (f4) return format4(dv, f4.offset);
  throw new Error('font has no Unicode cmap');
}

function format12(dv, at) {
  const groups = dv.getUint32(at + 12);
  const out = [];
  for (let i = 0; i < groups; i++) {
    const g = at + 16 + i * 12;
    const first = dv.getUint32(g);
    const last = dv.getUint32(g + 4);
    const glyph = dv.getUint32(g + 8);
    // A group maps to consecutive glyphs from `glyph`; only glyph 0 is missing.
    if (glyph === 0) {
      if (last > first) out.push([first + 1, last]);
    } else out.push([first, last]);
  }
  return out;
}

function format4(dv, at) {
  const segs = dv.getUint16(at + 6) / 2;
  const ends = at + 14;
  const starts = ends + segs * 2 + 2;
  const deltas = starts + segs * 2;
  const offsets = deltas + segs * 2;
  const out = [];
  for (let i = 0; i < segs; i++) {
    const last = dv.getUint16(ends + i * 2);
    const first = dv.getUint16(starts + i * 2);
    if (first === 0xffff) continue;
    const delta = dv.getInt16(deltas + i * 2);
    const rangeOffset = dv.getUint16(offsets + i * 2);
    let runStart = -1;
    for (let c = first; c <= last; c++) {
      let glyph;
      if (rangeOffset === 0) glyph = (c + delta) & 0xffff;
      else {
        const p = offsets + i * 2 + rangeOffset + (c - first) * 2;
        glyph = dv.getUint16(p);
        if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
      }
      if (glyph !== 0 && runStart < 0) runStart = c;
      if (glyph === 0 && runStart >= 0) {
        out.push([runStart, c - 1]);
        runStart = -1;
      }
    }
    if (runStart >= 0) out.push([runStart, last]);
  }
  return out;
}

// A lookup over the code points that every one of `fonts` (TrueType bytes)
// can draw: the document mixes faces, so a character counts as printable
// only when each face has it.
export function coverage(...fonts) {
  const sets = fonts.map((bytes) => {
    const ranges = cmapRanges(bytes).sort((a, b) => a[0] - b[0]);
    return (cp) => {
      let lo = 0;
      let hi = ranges.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cp < ranges[mid][0]) hi = mid - 1;
        else if (cp > ranges[mid][1]) lo = mid + 1;
        else return true;
      }
      return false;
    };
  });
  return (cp) => sets.every((has) => has(cp));
}

// Characters a reader sees as one (an emoji with its joiners and modifiers,
// a letter with its accents), so each counts once (review point 2).
function graphemes(text) {
  const s = String(text || '');
  if (typeof Intl !== 'undefined' && Intl.Segmenter) return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].map((x) => x.segment);
  return [...s];
}

// Spaces, line breaks and the joiners and selectors that draw nothing never
// print a box: pdfmake does not draw them as glyphs.
const INVISIBLE = /^[\s\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufe00-\ufe0f\ufeff]$/u;

// The user-seen characters of `text` that `has` cannot print: a character
// with any code point the font lacks counts once.
export function unprintable(text, has) {
  const out = [];
  for (const g of graphemes(text)) {
    const missing = [...g].some((ch) => !INVISIBLE.test(ch) && !has(ch.codePointAt(0)));
    if (missing) out.push(g);
  }
  return out;
}
