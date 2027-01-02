// The Ice Breaker admin console's round (system_3 #15476, §3.204 Decision 5).
//
// A round is a seed, the parameters that differ from the game's defaults, and
// a list of commands: every step and mend, in order, applied through the
// engine's own move() and mend(). A cursor says how many of them are applied,
// so Undo and Redo move it and a new command drops those after it. The URL
// carries all of it, so a reload, Back or a shared link returns the same
// round. Nothing here is scored: the console never posts (Decision 7).
//
// Values are refused, never clamped (Decision 6). A link value the engine
// refuses is replaced by the default and the page says so, in fixed text that
// never repeats arbitrary text from the link (security c102603, point 4).
// Pure: no DOM, no Vue, no network.

import { DEFAULT_PARAMS, PARAM_BOUNDS, resolveParams } from './shatter.js';
import { DEFAULT_RULES, RULE_BOUNDS, createGame, mend, move, resolveRules } from './rules.js';
import { SEED_PATTERN } from './modes.js';

// aspirant-server refuses a submitted move list longer than this
// (`MaxMovesLength`, server/icebreaker/rules.go). A link's list is capped at
// the same length before it is replayed (security c102603, point 3).
export const MAX_COMMANDS_LENGTH = 4096;

// The number fields, in the panel's order, with the engine's bound for each.
export const NUMBER_PARAMS = Object.freeze(['width', 'height', 'cellCount', 'falloff', 'minEdgeLength']);
export const NUMBER_RULES = Object.freeze(['supportArea']);
export const CHOICE_RULES = Object.freeze(['startSide', 'goalSide', 'mend']);
// The impact point is two query keys; both empty means "drawn from the seed".
export const IMPACT_KEYS = Object.freeze(['impactX', 'impactY']);

const KNOWN_KEYS = new Set([
  'seed',
  ...NUMBER_PARAMS,
  ...NUMBER_RULES,
  ...CHOICE_RULES,
  ...IMPACT_KEYS,
  'cmds',
  'at',
]);

const NUMBER_TEXT = /^-?[0-9]+(\.[0-9]+)?$/;
// A refused value is repeated only when it is a short number.
const ECHOABLE = /^-?[0-9]{1,6}(\.[0-9]{1,4})?$/;
const COMMAND = /^([me])(0|[1-9][0-9]{0,3})$/;

export function boundFor(name) {
  return PARAM_BOUNDS[name] ?? RULE_BOUNDS[name];
}

// A number field's hint, read from the engine's bound: "1 to 400, whole",
// "0 to 100", "more than 0", "at least 0".
export function boundHint(bound) {
  let text;
  if (bound.max !== undefined) text = `${bound.min} to ${bound.max}`;
  else if (bound.minExclusive) text = `more than ${bound.min}`;
  else text = `at least ${bound.min}`;
  return bound.whole ? `${text}, whole` : text;
}

function firstText(raw) {
  if (raw === undefined || raw === null) return null;
  return Array.isArray(raw) ? String(raw[0] ?? '') : String(raw);
}

function refusedNotice(name, text, reason) {
  const value = ECHOABLE.test(text) ? ` ${text}` : '';
  return `The link's ${name}${value} was refused: ${reason}. Using the default.`;
}

// A commit from a field: the text as a number, or the engine's refusal.
// Empty text is refused too; the field's default is a value, not a blank.
export function parseNumberText(text) {
  const t = String(text ?? '').trim();
  return NUMBER_TEXT.test(t) ? Number(t) : NaN;
}

// The words of an engine refusal, or null when the engine accepts. The engine
// refuses a value by throwing a RangeError whose text it wrote itself
// (boundMessage, RULE_BOUNDS and the fixed sentences in shatter.js and
// rules.js), so that text is what a notice or a field shows. Any other error
// is a fault, not a refusal: it goes up, never onto the page.
export function engineRefusal(judge) {
  try {
    judge();
    return null;
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    return err.message;
  }
}

// Read a console URL's query. Returns the round it names and the notices to
// show above the board. `seed` is null when the link names none; the page
// then picks one and replaces the URL.
export function readConsoleQuery(query) {
  const notices = [];
  if (Object.keys(query).some((k) => !KNOWN_KEYS.has(k))) {
    notices.push('This link has a setting the console does not know. It was ignored.');
  }

  let seed = firstText(query.seed);
  if (seed !== null && !SEED_PATTERN.test(seed)) {
    notices.push("The link's seed was refused. Using a new seed.");
    seed = null;
  }

  const params = {};
  for (const name of NUMBER_PARAMS) {
    const text = firstText(query[name]);
    if (text === null) continue;
    const refusal = engineRefusal(() => resolveParams({ [name]: parseNumberText(text) }));
    if (refusal === null) params[name] = parseNumberText(text);
    else notices.push(refusedNotice(name, text, refusal));
  }

  const x = firstText(query.impactX);
  const y = firstText(query.impactY);
  if (x !== null || y !== null) {
    const impact = { x: parseNumberText(x), y: parseNumberText(y) };
    const refusal = engineRefusal(() => resolveParams({ ...params, impact }));
    if (refusal === null) params.impact = impact;
    else notices.push(`The link's impact point was refused: ${refusal}. Drawing it from the seed.`);
  }

  // Each rule alone first, then the pair of sides together: a link may set
  // both sides, and either one alone could meet the other's default.
  const rules = {};
  for (const name of NUMBER_RULES) {
    const text = firstText(query[name]);
    if (text === null) continue;
    const refusal = engineRefusal(() => resolveRules({ [name]: parseNumberText(text) }));
    if (refusal === null) rules[name] = parseNumberText(text);
    else notices.push(refusedNotice(name, text, refusal));
  }
  for (const name of CHOICE_RULES) {
    const text = firstText(query[name]);
    if (text === null) continue;
    const choices = RULE_BOUNDS[name].oneOf;
    if (choices.includes(text)) rules[name] = text;
    // Not echoed: only the engine's own words are ever shown.
    else notices.push(refusedNotice(name, '', `${name} must be one of ${choices.join(', ')}`));
  }
  const sidesRefusal = engineRefusal(() => resolveRules(rules));
  if (sidesRefusal !== null) {
    delete rules.startSide;
    delete rules.goalSide;
    notices.push(`The link's sides were refused: ${sidesRefusal}. Using the default sides.`);
  }

  let commands = [];
  const cmds = firstText(query.cmds);
  if (cmds !== null && cmds !== '') {
    if (cmds.length > MAX_COMMANDS_LENGTH) {
      notices.push("This link's command list is too long to replay.");
    } else {
      commands = cmds.split(',');
    }
  }

  let at = commands.length;
  const atText = firstText(query.at);
  if (atText !== null) {
    const n = /^[0-9]{1,4}$/.test(atText) ? Number(atText) : -1;
    if (n >= 0 && n <= commands.length) at = n;
    else notices.push("The link's command position was refused. Showing the last command.");
  }

  return { seed, params, rules, commands, at, notices };
}

function sameNumber(a, b) {
  return typeof a === 'number' && a === b;
}

// The query for a round: the seed, each value that differs from the game's
// default, the commands and, when some are undone, the cursor.
export function consoleQuery({ seed, params = {}, rules = {}, commands = [], at = commands.length }) {
  const q = { seed };
  for (const name of NUMBER_PARAMS) {
    if (name in params && !sameNumber(params[name], DEFAULT_PARAMS[name])) q[name] = String(params[name]);
  }
  if (params.impact) {
    q.impactX = String(params.impact.x);
    q.impactY = String(params.impact.y);
  }
  for (const name of [...NUMBER_RULES, ...CHOICE_RULES]) {
    if (name in rules && rules[name] !== DEFAULT_RULES[name]) q[name] = String(rules[name]);
  }
  if (commands.length) q.cmds = commands.join(',');
  if (at !== commands.length) q.at = String(at);
  return q;
}

// Whether a round is its seed alone, at the game's defaults, so the play
// route's random mode would build the same board (Decision 7).
export function isSeedOnly({ params = {}, rules = {} }) {
  const p = resolveParams(params);
  const r = resolveRules(rules);
  return (
    NUMBER_PARAMS.every((k) => p[k] === DEFAULT_PARAMS[k]) &&
    p.impact === null &&
    [...NUMBER_RULES, ...CHOICE_RULES].every((k) => r[k] === DEFAULT_RULES[k])
  );
}

export function parseCommand(token) {
  const m = COMMAND.exec(token);
  return m ? { kind: m[1] === 'm' ? 'move' : 'mend', id: Number(m[2]) } : null;
}

// Apply a command to a live game. Returns the engine's result, or a refusal
// for a token that is neither a step nor a mend.
export function applyCommand(game, token) {
  const c = parseCommand(token);
  if (!c) return { ok: false, reason: 'it is not a step or a mend' };
  return c.kind === 'move' ? move(game, c.id) : mend(game, c.id);
}

// Replay the first `at` commands on a fresh game. Stops at the first one the
// engine refuses and says which. `sank[i]` is true for a step that sank the
// penguin (the round then restarts, as in play).
export function replayCommands(board, rules, commands, at = commands.length) {
  const game = createGame(board, rules);
  const sank = [];
  for (let i = 0; i < at; i++) {
    const res = applyCommand(game, commands[i]);
    if (!res.ok) return { game, applied: i, sank, refused: { index: i, reason: res.reason } };
    sank[i] = !!res.sunk;
  }
  return { game, applied: at, sank, refused: null };
}

export function refusedCommandNotice(refused) {
  return `Command ${refused.index + 1} was refused: ${refused.reason}. The round stops before it.`;
}

// A command in words, for the panel's list.
export function commandWords(token, sank = false) {
  const c = parseCommand(token);
  if (!c) return 'Not a step or a mend';
  if (c.kind === 'mend') return `Mend crack ${c.id}`;
  return sank ? `Step onto piece ${c.id} · sank, round restarted` : `Step onto piece ${c.id}`;
}

// The solver's answer in words (§3.204 Decision 3).
// From this many seconds a running solve shows its count, as §3.152's
// "Thinking… <n>s" does: a wait with no number reads as broken.
export const SOLVER_COUNT_FROM_S = 3;

export function solverWords(result, elapsedS = 0) {
  if (!result) return elapsedS >= SOLVER_COUNT_FROM_S ? `Solving… ${Math.floor(elapsedS)}s` : 'Solving…';
  if (result.solved) return `Fewest moves: ${result.minMoves}`;
  return result.reason === 'unsolvable' ? 'Not solvable' : 'Solver gave up';
}

const SEED_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

// A fresh 8-character seed. The console does not insist on a winnable one:
// the solver's answer says whether it is.
export function newSeed(random) {
  let seed = '';
  for (let i = 0; i < 8; i++) seed += SEED_ALPHABET[Math.floor(random() * SEED_ALPHABET.length)];
  return seed;
}
