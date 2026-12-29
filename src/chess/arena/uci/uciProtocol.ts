/**
 * FIREBRAND Stage 5 — Pure UCI Protocol Parser & Command Formatter.
 *
 * Implements standard Universal Chess Interface (UCI) command serialization
 * and stdout response line parsing cleanly without browser, Node, or React
 * dependencies.
 */

import type {IntegrationScore} from '../../engine/integration';
import type {ValidatedSearchConfig} from '../../engine/integration';

export type UciOptionType = 'check' | 'spin' | 'combo' | 'button' | 'string';

export interface UciOptionDefinition {
  readonly name: string;
  readonly type: UciOptionType;
  readonly defaultValue?: string | number | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly vars?: readonly string[];
}

export interface UciInfoLine {
  readonly depth?: number;
  readonly selectiveDepth?: number;
  readonly multipv?: number;
  readonly score?: IntegrationScore;
  readonly nodes?: number;
  readonly nps?: number;
  readonly timeMs?: number;
  readonly hashfullPerMille?: number;
  readonly pvUci?: readonly string[];
  readonly currmove?: string;
  readonly stringMessage?: string;
}

export type ParsedUciMessage =
  | {readonly kind: 'id'; readonly field: 'name' | 'author'; readonly value: string}
  | {readonly kind: 'uciok'}
  | {readonly kind: 'readyok'}
  | {readonly kind: 'option'; readonly option: UciOptionDefinition}
  | {readonly kind: 'bestmove'; readonly bestMoveUci: string | null; readonly ponderMoveUci: string | null}
  | {readonly kind: 'info'; readonly info: UciInfoLine}
  | {readonly kind: 'copyprotection'; readonly status: string}
  | {readonly kind: 'registration'; readonly status: string}
  | {readonly kind: 'unknown'; readonly raw: string};

const UCI_INFO_KEYWORDS = new Set([
  'depth',
  'seldepth',
  'time',
  'nodes',
  'pv',
  'multipv',
  'score',
  'currmove',
  'currmovenumber',
  'hashfull',
  'nps',
  'tbhits',
  'sbhits',
  'cpuload',
  'string',
  'refutation',
  'currline',
]);

export function formatUciCommandInit(): string {
  return 'uci';
}

export function formatUciCommandIsReady(): string {
  return 'isready';
}

export function formatUciCommandNewGame(): string {
  return 'ucinewgame';
}

export function formatUciCommandStop(): string {
  return 'stop';
}

export function formatUciCommandQuit(): string {
  return 'quit';
}

export function formatUciSetOption(
  name: string,
  value?: string | number | boolean,
): string {
  const cleanName = name.replace(/[\r\n]+/g, ' ').trim();
  if (value === undefined) {
    return `setoption name ${cleanName}`;
  }
  const cleanVal = String(value).replace(/[\r\n]+/g, ' ').trim();
  return `setoption name ${cleanName} value ${cleanVal}`;
}

export function formatUciPosition(params: {
  readonly startingFen: string;
  readonly movesUci?: readonly string[];
  readonly isStandardStart?: boolean;
}): string {
  const base = params.isStandardStart
    ? 'position startpos'
    : `position fen ${params.startingFen.trim()}`;
  if (!params.movesUci || params.movesUci.length === 0) {
    return base;
  }
  return `${base} moves ${params.movesUci.join(' ')}`;
}

export function formatUciGo(params: {
  readonly config?: ValidatedSearchConfig;
  readonly clock?: {
    readonly whiteTimeMs: number;
    readonly blackTimeMs: number;
    readonly whiteIncrementMs: number;
    readonly blackIncrementMs: number;
  };
}): string {
  const tokens: string[] = ['go'];
  const cfg = params.config;
  if (params.clock) {
    tokens.push(
      'wtime',
      String(Math.max(1, Math.floor(params.clock.whiteTimeMs))),
      'btime',
      String(Math.max(1, Math.floor(params.clock.blackTimeMs))),
      'winc',
      String(Math.max(0, Math.floor(params.clock.whiteIncrementMs))),
      'binc',
      String(Math.max(0, Math.floor(params.clock.blackIncrementMs))),
    );
  }
  if (cfg?.maxDepth !== undefined) {
    tokens.push('depth', String(Math.max(1, Math.floor(cfg.maxDepth))));
  }
  if (cfg?.maxNodes !== undefined) {
    tokens.push('nodes', String(Math.max(1, Math.floor(cfg.maxNodes))));
  }
  if (cfg?.maxTimeMs !== undefined && !params.clock) {
    tokens.push('movetime', String(Math.max(1, Math.floor(cfg.maxTimeMs))));
  }
  if (tokens.length === 1) {
    tokens.push('depth', '4');
  }
  return tokens.join(' ');
}

function parseUciOptionLine(rest: string): UciOptionDefinition | null {
  const typeMatch = /\btype\s+(check|spin|combo|button|string)\b/.exec(rest);
  if (!typeMatch) return null;

  const nameMatch = /^name\s+(.+?)\s+type\b/.exec(rest);
  if (!nameMatch) return null;

  const name = nameMatch[1].trim();
  const type = typeMatch[1] as UciOptionType;
  const afterType = rest.slice(typeMatch.index + typeMatch[0].length).trim();

  let defaultValue: string | number | boolean | undefined;
  let min: number | undefined;
  let max: number | undefined;
  const vars: string[] = [];

  if (type === 'spin') {
    const defMatch = /\bdefault\s+(-?\d+)/.exec(afterType);
    const minMatch = /\bmin\s+(-?\d+)/.exec(afterType);
    const maxMatch = /\bmax\s+(-?\d+)/.exec(afterType);
    if (defMatch) defaultValue = Number.parseInt(defMatch[1], 10);
    if (minMatch) min = Number.parseInt(minMatch[1], 10);
    if (maxMatch) max = Number.parseInt(maxMatch[1], 10);
  } else if (type === 'check') {
    const defMatch = /\bdefault\s+(true|false)\b/i.exec(afterType);
    if (defMatch) defaultValue = defMatch[1].toLowerCase() === 'true';
  } else if (type === 'string') {
    const defMatch = /\bdefault\s*(.*)$/.exec(afterType);
    if (defMatch) {
      const val = defMatch[1].trim();
      defaultValue = val === '<empty>' ? '' : val;
    }
  } else if (type === 'combo') {
    const defMatch = /\bdefault\s+(.+?)(?=\s+\bvar\b|$)/.exec(afterType);
    if (defMatch) defaultValue = defMatch[1].trim();
    const varMatches = afterType.matchAll(/\bvar\s+(.+?)(?=\s+\bvar\b|$)/g);
    for (const vm of varMatches) {
      vars.push(vm[1].trim());
    }
  }

  return {
    name,
    type,
    defaultValue,
    min,
    max,
    vars: vars.length > 0 ? vars : undefined,
  };
}

function parseUciInfoLine(tokens: readonly string[]): UciInfoLine {
  let depth: number | undefined;
  let selectiveDepth: number | undefined;
  let multipv: number | undefined;
  let score: IntegrationScore | undefined;
  let nodes: number | undefined;
  let nps: number | undefined;
  let timeMs: number | undefined;
  let hashfullPerMille: number | undefined;
  let pvUci: string[] | undefined;
  let currmove: string | undefined;
  let stringMessage: string | undefined;

  let i = 1; // skip "info"
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === 'depth' && i + 1 < tokens.length) {
      const v = Number.parseInt(tokens[i + 1], 10);
      if (!Number.isNaN(v)) depth = v;
      i += 2;
      continue;
    }
    if (tok === 'seldepth' && i + 1 < tokens.length) {
      const v = Number.parseInt(tokens[i + 1], 10);
      if (!Number.isNaN(v)) selectiveDepth = v;
      i += 2;
      continue;
    }
    if (tok === 'multipv' && i + 1 < tokens.length) {
      const v = Number.parseInt(tokens[i + 1], 10);
      if (!Number.isNaN(v)) multipv = v;
      i += 2;
      continue;
    }
    if (tok === 'nodes' && i + 1 < tokens.length) {
      const v = Number.parseInt(tokens[i + 1], 10);
      if (!Number.isNaN(v)) nodes = v;
      i += 2;
      continue;
    }
    if (tok === 'nps' && i + 1 < tokens.length) {
      const v = Number.parseInt(tokens[i + 1], 10);
      if (!Number.isNaN(v)) nps = v;
      i += 2;
      continue;
    }
    if (tok === 'time' && i + 1 < tokens.length) {
      const v = Number.parseInt(tokens[i + 1], 10);
      if (!Number.isNaN(v)) timeMs = v;
      i += 2;
      continue;
    }
    if (tok === 'hashfull' && i + 1 < tokens.length) {
      const v = Number.parseInt(tokens[i + 1], 10);
      if (!Number.isNaN(v)) hashfullPerMille = v;
      i += 2;
      continue;
    }
    if (tok === 'currmove' && i + 1 < tokens.length) {
      currmove = tokens[i + 1];
      i += 2;
      continue;
    }
    if (tok === 'score' && i + 2 < tokens.length) {
      const kind = tokens[i + 1];
      const val = Number.parseInt(tokens[i + 2], 10);
      let bound: 'lowerbound' | 'upperbound' | undefined;
      if (tokens[i + 3] === 'lowerbound' || tokens[i + 3] === 'upperbound') {
        bound = tokens[i + 3] as 'lowerbound' | 'upperbound';
      }
      if (!Number.isNaN(val)) {
        if (kind === 'cp') {
          score = {
            kind: 'centipawns',
            value: val,
            perspective: 'side_to_move',
            ...(bound ? {bound} : {}),
          };
        } else if (kind === 'mate') {
          score = {
            kind: 'mate',
            moves: val,
            perspective: 'side_to_move',
            ...(bound ? {bound} : {}),
          };
        }
      }
      i += bound ? 4 : 3;
      continue;
    }
    if (tok === 'pv') {
      const moves: string[] = [];
      let j = i + 1;
      while (j < tokens.length && !UCI_INFO_KEYWORDS.has(tokens[j])) {
        moves.push(tokens[j]);
        j += 1;
      }
      pvUci = moves;
      i = j;
      continue;
    }
    if (tok === 'string') {
      stringMessage = tokens.slice(i + 1).join(' ');
      break;
    }
    i += 1;
  }

  return {
    depth,
    selectiveDepth,
    multipv,
    score,
    nodes,
    nps,
    timeMs,
    hashfullPerMille,
    pvUci,
    currmove,
    stringMessage,
  };
}

export function parseUciLine(rawLine: string): ParsedUciMessage {
  const trimmed = rawLine.trim();
  if (!trimmed) {
    return {kind: 'unknown', raw: rawLine};
  }

  if (trimmed === 'uciok') {
    return {kind: 'uciok'};
  }
  if (trimmed === 'readyok') {
    return {kind: 'readyok'};
  }
  if (trimmed.startsWith('id name ')) {
    return {kind: 'id', field: 'name', value: trimmed.slice('id name '.length).trim()};
  }
  if (trimmed.startsWith('id author ')) {
    return {
      kind: 'id',
      field: 'author',
      value: trimmed.slice('id author '.length).trim(),
    };
  }
  if (trimmed.startsWith('option ')) {
    const parsed = parseUciOptionLine(trimmed.slice('option '.length));
    if (parsed) {
      return {kind: 'option', option: parsed};
    }
  }
  if (trimmed.startsWith('bestmove ')) {
    const tokens = trimmed.split(/\s+/);
    const bestTok = tokens[1];
    const bestMoveUci =
      !bestTok || bestTok === '(none)' || bestTok === '0000' ? null : bestTok;
    const ponderIdx = tokens.indexOf('ponder');
    const ponderTok =
      ponderIdx !== -1 && ponderIdx + 1 < tokens.length ? tokens[ponderIdx + 1] : null;
    const ponderMoveUci =
      !ponderTok || ponderTok === '(none)' || ponderTok === '0000' ? null : ponderTok;
    return {kind: 'bestmove', bestMoveUci, ponderMoveUci};
  }
  if (trimmed.startsWith('info ')) {
    const tokens = trimmed.split(/\s+/);
    return {kind: 'info', info: parseUciInfoLine(tokens)};
  }
  if (trimmed.startsWith('copyprotection ')) {
    return {
      kind: 'copyprotection',
      status: trimmed.slice('copyprotection '.length).trim(),
    };
  }
  if (trimmed.startsWith('registration ')) {
    return {
      kind: 'registration',
      status: trimmed.slice('registration '.length).trim(),
    };
  }

  return {kind: 'unknown', raw: rawLine};
}
