// The operator's sound and image pieces for Ice Breaker (system_3 #15477).
//
// Generated from the private asset store's catalogue.json, rows with
// review: keep (the operator's answers, c102505-c102513 on #15601/#15600).
// Each piece was cut from the operator's own uploads 233, 235 and 236-243;
// the files under public/games/ice-breaker/ match the catalogue's sha256.
// [id, bytes] per piece; tiles also carry their width in px.

export const ASSET_BASE = '/games/ice-breaker';

export const SOUND_PIECES = Object.freeze({
  ambient: Object.freeze([
    ['snd-233-026', 11546],
    ['snd-233-027', 12393],
    ['snd-233-028', 11839],
  ]),
  break: Object.freeze([
    ['snd-233-009', 1421],
    ['snd-233-010', 5159],
    ['snd-233-011', 5743],
    ['snd-233-012', 5109],
    ['snd-233-013', 6083],
    ['snd-233-014', 5687],
    ['snd-233-015', 5305],
    ['snd-233-017', 7274],
  ]),
  crack: Object.freeze([
    ['snd-233-001', 1078],
    ['snd-233-002', 1552],
    ['snd-233-003', 1392],
    ['snd-233-004', 1450],
    ['snd-233-005', 1521],
    ['snd-233-006', 2045],
    ['snd-233-007', 1319],
    ['snd-233-008', 896],
    ['snd-233-009', 1421],
    ['snd-233-013', 6083],
  ]),
  mend: Object.freeze([
    ['snd-235-001', 1029],
    ['snd-235-002', 1030],
    ['snd-235-003', 1143],
    ['snd-235-004', 1144],
    ['snd-235-005', 1022],
    ['snd-235-006', 1149],
    ['snd-235-007', 1135],
    ['snd-235-008', 1141],
    ['snd-235-009', 3522],
    ['snd-235-010', 3752],
    ['snd-235-011', 4761],
    ['snd-235-012', 4354],
  ]),
  move: Object.freeze([
    ['snd-233-019', 4047],
    ['snd-233-020', 2897],
    ['snd-233-021', 2873],
    ['snd-233-022', 3808],
    ['snd-233-023', 2583],
    ['snd-233-024', 2277],
    ['snd-233-025', 2848],
  ]),
  sink: Object.freeze([
    ['snd-233-016', 5493],
    ['snd-233-017', 7274],
    ['snd-233-018', 3739],
    ['snd-233-019', 4047],
  ]),
});

// Seamless grain tiles, drawn as a repeating pattern over every piece.
export const GRAIN_TILES = Object.freeze([
  ['img-236-002', 5588, 128],
  ['img-236-003', 3442, 128],
  ['img-236-004', 20240, 256],
  ['img-238-002', 4930, 128],
  ['img-238-003', 20800, 256],
  ['img-238-004', 17840, 256],
  ['img-239-002', 3126, 128],
  ['img-239-003', 15178, 256],
  ['img-239-004', 5194, 128],
  ['img-240-002', 24710, 256],
  ['img-240-003', 19448, 256],
  ['img-240-004', 5044, 128],
  ['img-241-002', 19496, 256],
  ['img-241-003', 6836, 128],
  ['img-241-004', 4662, 128],
  ['img-242-002', 19644, 256],
  ['img-242-003', 5474, 128],
  ['img-242-004', 23520, 256],
  ['img-243-002', 5796, 128],
  ['img-243-003', 5188, 128],
  ['img-243-004', 19240, 256],
  ['img-237-002', 6270, 128],
  ['img-237-003', 7048, 128],
  ['img-237-004', 6378, 128],
  ['img-237-005', 25960, 256],
  ['img-237-006', 25884, 256],
  ['img-237-007', 25248, 256],
  ['img-237-008', 6812, 128],
  ['img-237-009', 26098, 256],
]);

// 512x48 strips, seamless along x and strongest at the top edge: a bank rim.
export const RIM_STRIPS = Object.freeze([
  ['img-236-005', 5706],
  ['img-240-005', 6458],
  ['img-242-005', 5374],
  ['img-243-005', 5244],
]);

export function soundUrl(id) {
  return `${ASSET_BASE}/sounds/${id}.ogg`;
}

export function imageUrl(id) {
  return `${ASSET_BASE}/images/${id}.webp`;
}

// How a texture piece is drawn: over the fill, at the opacity #15601's checks
// were measured at (white, #1c4f8f and #6a96cf stay apart). A higher alpha
// voids those checks.
export const TEXTURE_COMPOSITE = 'hard-light';
export const TEXTURE_ALPHA = 0.16;
// The bank rim is lighter still: over #8c8273 at 0.16 its darkest pixels fall
// to 2.92:1 against holding white, under the 3:1 non-text floor (WCAG 1.4.11,
// design ack c102790). At 0.12 every pixel of all four strips keeps at least
// 3.11:1 against white and against the water.
export const RIM_ALPHA = 0.12;

// A round's look, picked from a 32-bit number (the board's digest): the same
// board always gets the same grain tile, rim strip and ambient loop.
export function pickLook(digest) {
  const n = digest >>> 0;
  const ambient = SOUND_PIECES.ambient;
  return {
    grain: GRAIN_TILES[n % GRAIN_TILES.length][0],
    rim: RIM_STRIPS[Math.floor(n / GRAIN_TILES.length) % RIM_STRIPS.length][0],
    ambient: ambient[Math.floor(n / (GRAIN_TILES.length * RIM_STRIPS.length)) % ambient.length][0],
  };
}

// Load an image piece. Resolves to the element, or to null when it cannot be
// fetched or decoded: the board then draws its plain fills.
export function loadImage(id) {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = imageUrl(id);
  });
}
