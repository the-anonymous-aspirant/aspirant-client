// A still of an Ice Breaker board at rest, as a PNG data URL (system_3
// #15475): the Game Center tile's image, drawn by the game's own renderer so
// the tile shows the game itself and needs no uploaded asset. The operator's
// own art (#15477) can replace it later.

import { generateBoard } from './board.js';
import { getLevel } from './levels.js';
import { drawFrame, layoutBoard } from './render.js';
import { BANK, createGame, stability } from './rules.js';

export function levelThumbnail(n = 1, cssWidth = 240) {
  const level = getLevel(n);
  const board = generateBoard(level.seed, level.params);
  const game = createGame(board, level.rules);
  const layout = layoutBoard(board, game.round.rules, cssWidth);
  const canvas = document.createElement('canvas');
  const scale = 2;
  canvas.width = Math.round(layout.width * scale);
  canvas.height = Math.round(layout.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  drawFrame(ctx, {
    board,
    layout,
    label: game.label,
    position: BANK,
    stability: (i) => stability(game.round, game.label, i),
    targets: [],
    reveal: 1,
    snowball: null,
    holdEdge: -1,
    holdProgress: 0,
    holdPoint: null,
    cursor: -1,
    penguinAlpha: 1,
    penguinScale: 1,
  });
  return canvas.toDataURL('image/png');
}
