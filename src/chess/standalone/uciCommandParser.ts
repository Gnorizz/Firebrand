/**
 * FIREBRAND Stage 8 — Engine-Side UCI Command Parser.
 *
 * Pure, crash-safe parser for incoming Universal Chess Interface (UCI) commands
 * received on standard input. Zero React, DOM, Node, or chess.js dependencies.
 */

export interface ParsedGoParams {
  readonly infinite: boolean;
  readonly ponder: boolean;
  readonly depth?: number;
  readonly nodes?: number;
  readonly movetime?: number;
  readonly wtime?: number;
  readonly btime?: number;
  readonly winc?: number;
  readonly binc?: number;
  readonly movestogo?: number;
  readonly mate?: number;
  readonly searchmoves?: readonly string[];
}

export type ParsedUciCommand =
  | {readonly kind: 'empty'}
  | {readonly kind: 'uci'}
  | {readonly kind: 'debug'; readonly enabled: boolean}
  | {readonly kind: 'isready'}
  | {readonly kind: 'ucinewgame'}
  | {readonly kind: 'stop'}
  | {readonly kind: 'ponderhit'}
  | {readonly kind: 'quit'}
  | {readonly kind: 'register'; readonly later: boolean; readonly name?: string; readonly code?: string}
  | {readonly kind: 'setoption'; readonly name: string; readonly value?: string}
  | {
      readonly kind: 'position';
      readonly isStartpos: boolean;
      readonly fen?: string;
      readonly moves: readonly string[];
    }
  | {readonly kind: 'go'; readonly params: ParsedGoParams}
  | {readonly kind: 'invalid'; readonly command: string; readonly reason: string}
  | {readonly kind: 'unknown'; readonly raw: string};

const GO_KEYWORDS = new Set([
  'searchmoves',
  'ponder',
  'wtime',
  'btime',
  'winc',
  'binc',
  'movestogo',
  'depth',
  'nodes',
  'mate',
  'movetime',
  'infinite',
]);

function parseNonNegativeInt(token: string | undefined): number | null {
  if (token === undefined || !/^-?\d+$/.test(token)) {
    return null;
  }
  const value = Number.parseInt(token, 10);
  if (!Number.isSafeInteger(value)) {
    return null;
  }
  return value;
}

function parseSetOption(tokens: readonly string[]): ParsedUciCommand {
  if (tokens.length < 3 || tokens[1].toLowerCase() !== 'name') {
    return {
      kind: 'invalid',
      command: 'setoption',
      reason: 'Expected syntax: setoption name <id> [value <x>].',
    };
  }

  let valueIdx = -1;
  for (let i = 2; i < tokens.length; i += 1) {
    if (tokens[i].toLowerCase() === 'value') {
      valueIdx = i;
      break;
    }
  }

  const nameTokens = valueIdx === -1 ? tokens.slice(2) : tokens.slice(2, valueIdx);
  const name = nameTokens.join(' ').trim();
  if (!name) {
    return {
      kind: 'invalid',
      command: 'setoption',
      reason: 'Option name must not be empty.',
    };
  }

  if (valueIdx === -1) {
    return {kind: 'setoption', name};
  }

  const value = tokens.slice(valueIdx + 1).join(' ').trim();
  return {kind: 'setoption', name, value};
}

function parsePosition(tokens: readonly string[]): ParsedUciCommand {
  if (tokens.length < 2) {
    return {
      kind: 'invalid',
      command: 'position',
      reason: 'Expected syntax: position [startpos | fen <fen>] [moves <m1> ...].',
    };
  }

  const sub = tokens[1].toLowerCase();
  let movesIdx = -1;
  for (let i = 2; i < tokens.length; i += 1) {
    if (tokens[i].toLowerCase() === 'moves') {
      movesIdx = i;
      break;
    }
  }

  const moves =
    movesIdx === -1
      ? []
      : tokens.slice(movesIdx + 1).map((m) => m.trim().toLowerCase()).filter(Boolean);

  if (sub === 'startpos') {
    if (movesIdx !== -1 && movesIdx !== 2) {
      return {
        kind: 'invalid',
        command: 'position',
        reason: 'Unexpected tokens between "startpos" and "moves".',
      };
    }
    if (movesIdx === -1 && tokens.length > 2) {
      return {
        kind: 'invalid',
        command: 'position',
        reason: 'Unexpected tokens after "startpos".',
      };
    }
    return {kind: 'position', isStartpos: true, moves};
  }

  if (sub === 'fen') {
    const fenTokens = movesIdx === -1 ? tokens.slice(2) : tokens.slice(2, movesIdx);
    const fen = fenTokens.join(' ').trim();
    if (!fen) {
      return {
        kind: 'invalid',
        command: 'position',
        reason: 'Missing FEN string after "position fen".',
      };
    }
    return {kind: 'position', isStartpos: false, fen, moves};
  }

  return {
    kind: 'invalid',
    command: 'position',
    reason: `Unknown position keyword "${tokens[1]}". Expected "startpos" or "fen".`,
  };
}

function parseRegister(tokens: readonly string[]): ParsedUciCommand {
  if (tokens.length === 1 || tokens[1].toLowerCase() === 'later') {
    return {kind: 'register', later: true};
  }
  let name: string | undefined;
  let code: string | undefined;
  let nameIdx = -1;
  let codeIdx = -1;
  for (let i = 1; i < tokens.length; i += 1) {
    const lower = tokens[i].toLowerCase();
    if (lower === 'name') nameIdx = i;
    else if (lower === 'code') codeIdx = i;
  }
  if (nameIdx !== -1) {
    const end = codeIdx > nameIdx ? codeIdx : tokens.length;
    name = tokens.slice(nameIdx + 1, end).join(' ').trim();
  }
  if (codeIdx !== -1) {
    const end = nameIdx > codeIdx ? nameIdx : tokens.length;
    code = tokens.slice(codeIdx + 1, end).join(' ').trim();
  }
  return {kind: 'register', later: false, name, code};
}

function parseGo(tokens: readonly string[]): ParsedUciCommand {
  let infinite = false;
  let ponder = false;
  let depth: number | undefined;
  let nodes: number | undefined;
  let movetime: number | undefined;
  let wtime: number | undefined;
  let btime: number | undefined;
  let winc: number | undefined;
  let binc: number | undefined;
  let movestogo: number | undefined;
  let mate: number | undefined;
  let searchmoves: string[] | undefined;

  let i = 1;
  while (i < tokens.length) {
    const kw = tokens[i].toLowerCase();
    if (kw === 'infinite') {
      infinite = true;
      i += 1;
      continue;
    }
    if (kw === 'ponder') {
      ponder = true;
      i += 1;
      continue;
    }
    if (kw === 'searchmoves') {
      const moves: string[] = [];
      let j = i + 1;
      while (j < tokens.length && !GO_KEYWORDS.has(tokens[j].toLowerCase())) {
        moves.push(tokens[j].toLowerCase());
        j += 1;
      }
      searchmoves = moves;
      i = j;
      continue;
    }

    if (
      kw === 'depth' ||
      kw === 'nodes' ||
      kw === 'movetime' ||
      kw === 'wtime' ||
      kw === 'btime' ||
      kw === 'winc' ||
      kw === 'binc' ||
      kw === 'movestogo' ||
      kw === 'mate'
    ) {
      const parsed = parseNonNegativeInt(tokens[i + 1]);
      if (parsed === null) {
        return {
          kind: 'invalid',
          command: 'go',
          reason: `Invalid integer value "${tokens[i + 1] ?? ''}" for "go ${kw}".`,
        };
      }
      if (kw === 'depth') depth = parsed;
      else if (kw === 'nodes') nodes = parsed;
      else if (kw === 'movetime') movetime = parsed;
      else if (kw === 'wtime') wtime = parsed;
      else if (kw === 'btime') btime = parsed;
      else if (kw === 'winc') winc = parsed;
      else if (kw === 'binc') binc = parsed;
      else if (kw === 'movestogo') movestogo = parsed;
      else if (kw === 'mate') mate = parsed;
      i += 2;
      continue;
    }

    return {
      kind: 'invalid',
      command: 'go',
      reason: `Unknown "go" parameter "${tokens[i]}".`,
    };
  }

  return {
    kind: 'go',
    params: {
      infinite,
      ponder,
      depth,
      nodes,
      movetime,
      wtime,
      btime,
      winc,
      binc,
      movestogo,
      mate,
      searchmoves,
    },
  };
}

/**
 * Parse a single raw line received on UCI stdin.
 * Never throws on malformed input.
 */
export function parseUciCommandLine(rawLine: string): ParsedUciCommand {
  const trimmed = rawLine.trim();
  if (!trimmed) {
    return {kind: 'empty'};
  }

  const tokens = trimmed.split(/\s+/);
  const cmd = tokens[0].toLowerCase();

  switch (cmd) {
    case 'uci':
      return {kind: 'uci'};
    case 'isready':
      return {kind: 'isready'};
    case 'ucinewgame':
      return {kind: 'ucinewgame'};
    case 'stop':
      return {kind: 'stop'};
    case 'ponderhit':
      return {kind: 'ponderhit'};
    case 'quit':
      return {kind: 'quit'};
    case 'debug': {
      const arg = tokens[1]?.toLowerCase();
      if (arg === 'on') return {kind: 'debug', enabled: true};
      if (arg === 'off') return {kind: 'debug', enabled: false};
      return {
        kind: 'invalid',
        command: 'debug',
        reason: 'Expected syntax: debug on | debug off.',
      };
    }
    case 'register':
      return parseRegister(tokens);
    case 'setoption':
      return parseSetOption(tokens);
    case 'position':
      return parsePosition(tokens);
    case 'go':
      return parseGo(tokens);
    default:
      return {kind: 'unknown', raw: rawLine};
  }
}
