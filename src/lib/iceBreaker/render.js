// Drawing and hit-testing for the Ice Breaker play view (system_3 #15474).
//
// The board lives in board units with y up (shatter.js); the canvas lives in
// CSS pixels with y down. layoutBoard() fits the board, plus a snow bank on
// the start and goal sides, into a given CSS width, and every function here
// converts through that layout. No Vue: the play component and the admin
// console (#15482) both draw with these, and the e2e spec imports the layout
// to find a piece's pixel.
//
// The canvas is the game's art, not the site's chrome, so its colours are
// fixed and the same in both themes (system_3 design conventions §3.204,
// Decision 2).

import { BANK } from './rules.js';
import { RIM_ALPHA, TEXTURE_ALPHA, TEXTURE_COMPOSITE } from './assets.js';

// A piece that holds the penguin is ICE_WHITE. One that does not ramps from
// ICE_BLUE at stability 0 to ICE_RAMP_TOP just under 1, linearly in sRGB, so
// "holds or not" is a step (3.05:1 between the ramp's top and white, the
// non-text contrast floor) and the ramp below it shows how close a piece is
// (design ack c102078 on system_3 #15474, point 1).
export const ICE_BLUE = Object.freeze([28, 79, 143]); // #1c4f8f
export const ICE_RAMP_TOP = Object.freeze([106, 150, 207]); // #6a96cf
export const ICE_WHITE = Object.freeze([255, 255, 255]);
export const WATER = '#0b2540';
export const CRACK_EDGE = '#ffffff';
// Neither ice nor water: 3.78:1 against white, 4.11:1 against the water.
export const BANK_FILL = '#8c8273';
// A rim strip is 48px deep (assets.js RIM_STRIPS).
const RIM_STRIP_PX = 48;
// The reach mark and the focus cursor take the site's card and on-dark ink,
// read from the tokens at mount; these are the tokens' values as fallbacks.
export const DEFAULT_MARK_TONES = Object.freeze({ core: '#424242', edge: '#ffffff' });

// A bank is this many board units deep, whatever the board's size.
export const BANK_UNITS = 6;
// A press within this many CSS px of a crack can mend it.
export const EDGE_HIT_PX = 16;
// A tap within this many CSS px of a piece a step away steps onto it.
export const TAP_HIT_PX = 24;

// rules.js stability() is 1 exactly when the piece's group holds the penguin.
export function stabilityColour(s) {
  if (s >= 1) return ICE_WHITE.slice();
  const t = s <= 0 ? 0 : s;
  return ICE_BLUE.map((c, k) => Math.round(c + (ICE_RAMP_TOP[k] - c) * t));
}

function rgb([r, g, b]) {
  return `rgb(${r}, ${g}, ${b})`;
}

// Fit the board and its two banks into `cssWidth` CSS px.
export function layoutBoard(board, rules, cssWidth) {
  const banks = { left: 0, right: 0, top: 0, bottom: 0 };
  banks[rules.startSide] = BANK_UNITS;
  banks[rules.goalSide] = BANK_UNITS;
  const unitsX = banks.left + board.width + banks.right;
  const unitsY = banks.top + board.height + banks.bottom;
  const scale = cssWidth / unitsX;
  return {
    scale,
    width: cssWidth,
    height: unitsY * scale,
    banks,
    boardWidth: board.width,
    boardHeight: board.height,
    startSide: rules.startSide,
    goalSide: rules.goalSide,
  };
}

// Board units (y up) to CSS px (y down), and back.
export function toPx(layout, x, y) {
  return {
    x: (layout.banks.left + x) * layout.scale,
    y: (layout.banks.top + layout.boardHeight - y) * layout.scale,
  };
}

export function toBoard(layout, px, py) {
  return {
    x: px / layout.scale - layout.banks.left,
    y: layout.banks.top + layout.boardHeight - py / layout.scale,
  };
}

// The rectangle of a bank, in CSS px.
export function bankRect(layout, side) {
  const s = layout.scale;
  const { left, right, top, bottom } = layout.banks;
  const bw = layout.boardWidth * s;
  const bh = layout.boardHeight * s;
  switch (side) {
    case 'left':
      return { x: 0, y: top * s, w: left * s, h: bh };
    case 'right':
      return { x: left * s + bw, y: top * s, w: right * s, h: bh };
    case 'top':
      return { x: left * s, y: 0, w: bw, h: top * s };
    default:
      return { x: left * s, y: top * s + bh, w: bw, h: bottom * s };
  }
}

// Where the penguin stands: a piece's centroid, or the middle of the start
// bank when it is on the bank.
export function penguinPoint(layout, board, position) {
  if (position === BANK) {
    const r = bankRect(layout, layout.startSide);
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }
  const c = board.pieces[position].centroid;
  return toPx(layout, c.x, c.y);
}

export function pointInPolygon(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// The piece under a CSS px point, or -1.
export function pieceAt(layout, board, px, py) {
  const { x, y } = toBoard(layout, px, py);
  for (const piece of board.pieces) if (pointInPolygon(piece.polygon, x, y)) return piece.id;
  return -1;
}

function segmentDistance(px, py, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2));
  const ex = a.x + t * dx - px;
  const ey = a.y + t * dy - py;
  return Math.sqrt(ex * ex + ey * ey);
}

// The nearest unmended shared edge within `radius` CSS px of a point, or -1.
export function edgeAt(layout, board, label, px, py, radius = EDGE_HIT_PX) {
  let best = -1;
  let bestD = radius;
  for (const e of board.edges) {
    if (label[e.a] === label[e.b]) continue;
    const d = segmentDistance(
      px,
      py,
      toPx(layout, e.from.x, e.from.y),
      toPx(layout, e.to.x, e.to.y)
    );
    if (d <= bestD) {
      best = e.id;
      bestD = d;
    }
  }
  return best;
}

export function edgeMidpoint(layout, edge) {
  const a = toPx(layout, edge.from.x, edge.from.y);
  const b = toPx(layout, edge.to.x, edge.to.y);
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

// A piece's polygon in CSS px.
export function piecePx(layout, piece) {
  return piece.polygon.map((v) => toPx(layout, v.x, v.y));
}

export function pieceCentrePx(layout, piece) {
  return toPx(layout, piece.centroid.x, piece.centroid.y);
}

// Distance in CSS px from a point to a piece: 0 inside it.
export function pieceDistance(layout, piece, px, py) {
  const { x, y } = toBoard(layout, px, py);
  if (pointInPolygon(piece.polygon, x, y)) return 0;
  const poly = piecePx(layout, piece);
  let best = Infinity;
  for (let k = 0; k < poly.length; k++) {
    const d = segmentDistance(px, py, poly[k], poly[(k + 1) % poly.length]);
    if (d < best) best = d;
  }
  return best;
}

// Where a tap lands (design ack c102078, point 4): the piece under the
// finger when it is a step away; otherwise the nearest piece a step away
// within `radius` CSS px; otherwise -1. `reachable` is a Set of piece ids.
export function tapTarget(layout, board, reachable, px, py, radius = TAP_HIT_PX) {
  const under = pieceAt(layout, board, px, py);
  if (under >= 0 && reachable.has(under)) return under;
  let best = -1;
  let bestD = radius;
  for (const id of reachable) {
    const d = pieceDistance(layout, board.pieces[id], px, py);
    if (d <= bestD) {
      best = id;
      bestD = d;
    }
  }
  return best;
}

// The piece whose centre lies nearest in an arrow's direction from piece
// `from`, or -1. Off-axis distance counts double, so Right prefers the piece
// straight across over one diagonally nearer.
export const ARROWS = Object.freeze({
  ArrowRight: { x: 1, y: 0 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowDown: { x: 0, y: 1 },
  ArrowUp: { x: 0, y: -1 },
});

export function pieceInDirection(layout, board, from, key) {
  const dir = ARROWS[key];
  if (!dir) return -1;
  const o = pieceCentrePx(layout, board.pieces[from]);
  let best = -1;
  let bestScore = Infinity;
  for (const piece of board.pieces) {
    if (piece.id === from) continue;
    const c = pieceCentrePx(layout, piece);
    const dx = c.x - o.x;
    const dy = c.y - o.y;
    const along = dx * dir.x + dy * dir.y;
    if (along <= 0.5) continue;
    const perp = Math.abs(dx * dir.y - dy * dir.x);
    const score = along + 2 * perp;
    if (score < bestScore) {
      best = piece.id;
      bestScore = score;
    }
  }
  return best;
}

// A convex polygon moved `d` CSS px inward, or null where it would fold over
// (a piece too small for the inset).
export function insetPolygon(poly, d) {
  const n = poly.length;
  let cx = 0;
  let cy = 0;
  for (const p of poly) {
    cx += p.x / n;
    cy += p.y / n;
  }
  const lines = [];
  for (let k = 0; k < n; k++) {
    const a = poly[k];
    const b = poly[(k + 1) % n];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    if (len < 1e-9) continue;
    let nx = -ey / len;
    let ny = ex / len;
    if (nx * (cx - a.x) + ny * (cy - a.y) < 0) {
      nx = -nx;
      ny = -ny;
    }
    lines.push({ px: a.x + nx * d, py: a.y + ny * d, ex, ey, nx, ny });
  }
  const out = [];
  for (let k = 0; k < lines.length; k++) {
    const l1 = lines[(k + lines.length - 1) % lines.length];
    const l2 = lines[k];
    const den = l1.ex * l2.ey - l1.ey * l2.ex;
    if (Math.abs(den) < 1e-9) {
      out.push({ x: l2.px, y: l2.py });
      continue;
    }
    const t = ((l2.px - l1.px) * l2.ey - (l2.py - l1.py) * l2.ex) / den;
    out.push({ x: l1.px + l1.ex * t, y: l1.py + l1.ey * t });
  }
  // Every inset vertex must lie at least d inside every original edge.
  for (const v of out) {
    for (const l of lines) {
      if ((v.x - l.px) * l.nx + (v.y - l.py) * l.ny < -1e-6) return null;
    }
  }
  return out;
}

function tracePx(ctx, poly) {
  ctx.beginPath();
  poly.forEach((p, k) => {
    if (k === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  });
  ctx.closePath();
}

function tracePolygon(ctx, layout, poly) {
  tracePx(
    ctx,
    poly.map((v) => toPx(layout, v.x, v.y))
  );
}

function strokeEdge(ctx, layout, edge, colour, width) {
  const a = toPx(layout, edge.from.x, edge.from.y);
  const b = toPx(layout, edge.to.x, edge.to.y);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();
}

// A two-tone line: `core` px of the core tone between 1px edges.
function strokeTwoTone(ctx, tones, core) {
  ctx.strokeStyle = tones.edge;
  ctx.lineWidth = core + 2;
  ctx.stroke();
  ctx.strokeStyle = tones.core;
  ctx.lineWidth = core;
  ctx.stroke();
}

// An outline inset inside a piece: the reach mark (solid, 3px in) and the
// keyboard cursor (dashed, further in). A piece too small for the inset
// takes the smallest inset that fits, down to 2px.
function insetMark(ctx, layout, piece, tones, inset, dashed) {
  const px = piecePx(layout, piece);
  let poly = null;
  for (let d = inset; d >= 2 && !poly; d -= 1) poly = insetPolygon(px, d);
  if (!poly) return;
  ctx.save();
  ctx.lineJoin = 'round';
  if (dashed) ctx.setLineDash([5, 4]);
  tracePx(ctx, poly);
  strokeTwoTone(ctx, tones, 2);
  ctx.restore();
}

// ---------- texture pieces (#15477) ----------

// One pattern per image piece. An image that is missing, still loading or
// failed to decode gives null, and the board draws its plain fills.
const patterns = new WeakMap();
function texturePattern(ctx, img, repeat) {
  if (!img || !img.complete || !img.naturalWidth) return null;
  let p = patterns.get(img);
  if (p === undefined) {
    try {
      p = ctx.createPattern(img, repeat);
    } catch {
      p = null;
    }
    patterns.set(img, p);
  }
  return p;
}

// Draw a texture over what is already there, the way #15601 measured it.
function overlay(ctx, pattern, paint, alpha = TEXTURE_ALPHA) {
  ctx.save();
  ctx.globalCompositeOperation = TEXTURE_COMPOSITE;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pattern;
  paint();
  ctx.restore();
}

// A rim strip along a bank's water-facing side: its top edge (the strong one)
// on the water line, running into the bank.
function drawRim(ctx, r, side, pattern) {
  // origin on the water line, u along it, v into the bank
  const frames = {
    left: [r.x + r.w, r.y, 0, 1, -1, 0, r.h, r.w],
    right: [r.x, r.y, 0, 1, 1, 0, r.h, r.w],
    top: [r.x, r.y + r.h, 1, 0, 0, -1, r.w, r.h],
    bottom: [r.x, r.y, 1, 0, 0, 1, r.w, r.h],
  };
  const [ox, oy, ux, uy, vx, vy, length, depth] = frames[side] ?? frames.bottom;
  const h = Math.min(RIM_STRIP_PX, depth);
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  ctx.transform(ux, uy, vx, vy, ox, oy);
  overlay(ctx, pattern, () => ctx.fillRect(0, 0, length, h), RIM_ALPHA);
  ctx.restore();
}

function drawPenguin(ctx, x, y, r, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = '#1b1b1f';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = WATER;
  ctx.stroke();
  ctx.beginPath();
  ctx.ellipse(x, y + r * 0.18, r * 0.6, r * 0.7, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x - r * 0.22, y - r * 0.2);
  ctx.lineTo(x + r * 0.22, y - r * 0.2);
  ctx.lineTo(x, y + r * 0.12);
  ctx.closePath();
  ctx.fillStyle = '#f29b1d';
  ctx.fill();
  ctx.restore();
}

// Draw one frame. `view` holds what the frame shows:
//   board, layout, label, position      the round (rules.js state)
//   stability(i)                        0..1 per piece
//   targets                             Set of piece ids one step away
//   tones                               { core, edge } for marks (tokens)
//   reveal                              0..1: how far the shatter has spread
//   snowball                            null, or 0..1 through its drop
//   holdEdge, holdProgress, holdPoint   a press on a crack, or holdEdge -1
//   cursor                              the keyboard cursor's piece, or -1
//   penguinAlpha, penguinScale          1, 1 unless the penguin is sinking
//   textures                            optional { grain, rim }: loaded image
//                                       pieces (assets.js); either may be null
export function drawFrame(ctx, view) {
  const { board, layout, label } = view;
  const tones = view.tones ?? DEFAULT_MARK_TONES;
  const grain = texturePattern(ctx, view.textures?.grain, 'repeat');
  const rim = texturePattern(ctx, view.textures?.rim, 'repeat-x');
  ctx.clearRect(0, 0, layout.width, layout.height);
  ctx.fillStyle = WATER;
  ctx.fillRect(0, 0, layout.width, layout.height);

  for (const side of [layout.startSide, layout.goalSide]) {
    const r = bankRect(layout, side);
    ctx.fillStyle = BANK_FILL;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    if (rim) drawRim(ctx, r, side, rim);
  }

  const impact = toPx(layout, board.impact.x, board.impact.y);
  let far = 1;
  const dist = board.pieces.map((p) => {
    const c = pieceCentrePx(layout, p);
    const d = Math.hypot(c.x - impact.x, c.y - impact.y);
    if (d > far) far = d;
    return d;
  });
  const shown = (i) => view.reveal >= 1 || dist[i] / far <= view.reveal;

  if (view.reveal > 0) {
    for (const piece of board.pieces) {
      if (!shown(piece.id)) continue;
      const fill = rgb(stabilityColour(view.stability(piece.id)));
      tracePolygon(ctx, layout, piece.polygon);
      ctx.fillStyle = fill;
      ctx.fill();
      if (grain) overlay(ctx, grain, () => ctx.fill());
      // Seal the seam with the piece's own colour; the cracks go on top.
      ctx.strokeStyle = fill;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  if (view.reveal >= 1 && view.targets) {
    for (const id of view.targets) insetMark(ctx, layout, board.pieces[id], tones, 5, false);
  }

  if (view.reveal > 0) {
    for (const e of board.edges) {
      if (!shown(e.a) || !shown(e.b)) continue;
      if (label[e.a] === label[e.b]) continue; // mended: one floe, no line
      strokeEdge(ctx, layout, e, CRACK_EDGE, 4);
      strokeEdge(ctx, layout, e, WATER, 2);
    }
  }

  if (view.reveal >= 1 && view.cursor >= 0)
    insetMark(ctx, layout, board.pieces[view.cursor], tones, 9, true);

  if (view.holdEdge >= 0) {
    const e = board.edges[view.holdEdge];
    strokeEdge(ctx, layout, e, tones.edge, 8);
    strokeEdge(ctx, layout, e, tones.core, 5);
    if (view.holdPoint) {
      const { x, y } = view.holdPoint;
      ctx.beginPath();
      ctx.arc(x, y, 22, 0, Math.PI * 2);
      ctx.strokeStyle = tones.edge;
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * view.holdProgress);
      ctx.strokeStyle = tones.core;
      ctx.lineWidth = 4;
      ctx.stroke();
    }
  }

  if (view.snowball !== null && view.snowball !== undefined && view.snowball < 1) {
    const t = view.snowball;
    const y = impact.y * t;
    const r = Math.max(4, layout.scale * 4 * (1.6 - 0.6 * t));
    ctx.beginPath();
    ctx.arc(impact.x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = WATER;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  if (view.reveal >= 1) {
    const p = penguinPoint(layout, board, view.position);
    const r = Math.max(6, Math.min(14, layout.scale * 2.6)) * (view.penguinScale ?? 1);
    drawPenguin(ctx, p.x, p.y, r, view.penguinAlpha ?? 1);
  }
}
