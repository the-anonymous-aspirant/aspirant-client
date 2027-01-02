#!/usr/bin/env node
// Print an Ice Breaker board as SVG, to look at a seed's shatter (system_3 #15408).
//
//   node scripts/ice-breaker-board-svg.mjs <seed> ['{"cellCount":60}'] > board.svg
//
// The optional second argument is a JSON object of parameters (see
// DEFAULT_PARAMS in src/lib/iceBreaker/shatter.js). A dev tool: the app does
// not import it.

import { generateBoard } from '../src/lib/iceBreaker/board.js';

const [seed, json] = process.argv.slice(2);
if (seed === undefined) {
  process.stderr.write('usage: node scripts/ice-breaker-board-svg.mjs <seed> [params-json]\n');
  process.exit(2);
}

const board = generateBoard(seed, json ? JSON.parse(json) : {});
const scale = 8;
const pad = 12;
const W = board.width * scale;
const H = board.height * scale;
// Board y runs up; SVG y runs down.
const px = (x) => (pad + x * scale).toFixed(2);
const py = (y) => (pad + H - y * scale).toFixed(2);

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const maxArea = Math.max(...board.pieces.map((p) => p.area));
const lines = [];
lines.push(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W + 2 * pad}" height="${H + 2 * pad + 28}" viewBox="0 0 ${W + 2 * pad} ${H + 2 * pad + 28}" font-family="sans-serif">`,
);
lines.push(`<rect width="100%" height="100%" fill="#0b2a44"/>`);
for (const piece of board.pieces) {
  // Smaller pieces are paler, so the crowding round the impact shows.
  const light = 96 - Math.round(22 * (piece.area / maxArea));
  const points = piece.polygon.map((v) => `${px(v.x)},${py(v.y)}`).join(' ');
  lines.push(`<polygon points="${points}" fill="hsl(200 60% ${light}%)" stroke="#5b7f99" stroke-width="0.6"/>`);
}
for (const edge of board.edges) {
  lines.push(
    `<line x1="${px(edge.from.x)}" y1="${py(edge.from.y)}" x2="${px(edge.to.x)}" y2="${py(edge.to.y)}" stroke="#1d4f73" stroke-width="1.6" stroke-linecap="round"/>`,
  );
}
for (const piece of board.pieces) {
  lines.push(
    `<text x="${px(piece.centroid.x)}" y="${py(piece.centroid.y)}" font-size="9" text-anchor="middle" dominant-baseline="middle" fill="#123">${piece.id}</text>`,
  );
}
lines.push(`<circle cx="${px(board.impact.x)}" cy="${py(board.impact.y)}" r="5" fill="#e4572e" stroke="#fff" stroke-width="1.5"/>`);
lines.push(
  `<text x="${pad}" y="${H + 2 * pad + 18}" font-size="12" fill="#dfeaf2">seed &quot;${esc(board.seed)}&quot; · ${board.pieces.length} pieces · ${board.edges.length} shared edges · falloff ${board.params.falloff} · min edge ${board.params.minEdgeLength}</text>`,
);
lines.push('</svg>');
process.stdout.write(`${lines.join('\n')}\n`);
