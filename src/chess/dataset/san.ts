/**
 * FIREBRAND — Native Independent SAN Parser & Formatter.
 *
 * Resolves Standard Algebraic Notation (SAN) directly against
 * `FirebrandCore.getDecodedLegalMoves()` using FIREBRAND's own 0x88 engine
 * core, zero `chess.js` dependency.
 */

import {CorePieceType, type DecodedMove} from '../engine/core/types';
import type {FirebrandCore} from '../engine/core/FirebrandCore';

const PIECE_LETTER_TO_TYPE: Readonly<Record<string, CorePieceType>> = {
  N: CorePieceType.Knight,
  B: CorePieceType.Bishop,
  R: CorePieceType.Rook,
  Q: CorePieceType.Queen,
  K: CorePieceType.King,
};

const PIECE_TYPE_TO_LETTER: Readonly<Record<CorePieceType, string>> = {
  [CorePieceType.None]: '',
  [CorePieceType.Pawn]: '',
  [CorePieceType.Knight]: 'N',
  [CorePieceType.Bishop]: 'B',
  [CorePieceType.Rook]: 'R',
  [CorePieceType.Queen]: 'Q',
  [CorePieceType.King]: 'K',
};

const PROMO_LETTER_TO_TYPE: Readonly<Record<string, CorePieceType>> = {
  Q: CorePieceType.Queen,
  R: CorePieceType.Rook,
  B: CorePieceType.Bishop,
  N: CorePieceType.Knight,
};

export interface ResolveSanOptions {
  /** Require `x` iff move is a capture (default true for strict PGN validation). */
  readonly strictCaptureFlag?: boolean;
  /**
   * Check/checkmate suffix validation mode:
   * - `'none'` (default): match move legality cleanly while reporting mismatches
   * - `'reject_false_claims'`: reject `+` when not in check or `#` when not checkmate
   * - `'strict_exact'`: require exact match for `+`, `#`, or empty suffix
   */
  readonly checkSuffixMode?: 'none' | 'reject_false_claims' | 'strict_exact';
}

export type SanCheckSuffixMismatch =
  | 'false_check_claim'
  | 'false_checkmate_claim'
  | 'missing_check_suffix'
  | 'missing_checkmate_suffix';

export interface SanResolutionResult {
  readonly ok: boolean;
  readonly move?: DecodedMove;
  readonly canonicalSan?: string;
  readonly actualCheckSuffix?: '' | '+' | '#';
  readonly checkSuffixMismatch?: SanCheckSuffixMismatch;
  readonly error?: string;
}

interface ParsedSanToken {
  readonly kind: 'castle_king' | 'castle_queen' | 'standard';
  readonly piece: CorePieceType;
  readonly fromFile?: string;
  readonly fromRank?: string;
  readonly isCapture: boolean;
  readonly toAlgebraic?: string;
  readonly promotion: CorePieceType;
  readonly checkSuffix: '' | '+' | '#';
}

function parseSanToken(rawToken: string): ParsedSanToken | null {
  let token = rawToken.trim();
  if (!token) return null;

  // Strip trailing move annotation glyphs (!, ?, !?, ?!)
  token = token.replace(/[!?]+$/, '');

  let checkSuffix: '' | '+' | '#' = '';
  if (token.endsWith('+') || token.endsWith('#')) {
    checkSuffix = token[token.length - 1] as '+' | '#';
    token = token.slice(0, -1);
  }

  // Strip optional en-passant suffix like e.p.
  token = token.replace(/(?:\s*e\.p\.)$/i, '');

  if (token === 'O-O' || token === '0-0') {
    return {
      kind: 'castle_king',
      piece: CorePieceType.King,
      isCapture: false,
      promotion: CorePieceType.None,
      checkSuffix,
    };
  }
  if (token === 'O-O-O' || token === '0-0-0') {
    return {
      kind: 'castle_queen',
      piece: CorePieceType.King,
      isCapture: false,
      promotion: CorePieceType.None,
      checkSuffix,
    };
  }

  // Check optional promotion suffix (=Q, =N, /Q, or bare e8Q)
  let promotion = CorePieceType.None;
  const eqMatch = /=([NBRQ])$/i.exec(token);
  if (eqMatch) {
    promotion = PROMO_LETTER_TO_TYPE[eqMatch[1].toUpperCase()];
    token = token.slice(0, -2);
  } else {
    const slashMatch = /\/([NBRQ])$/i.exec(token);
    if (slashMatch) {
      promotion = PROMO_LETTER_TO_TYPE[slashMatch[1].toUpperCase()];
      token = token.slice(0, -2);
    } else if (/^[a-h][18][NBRQ]$/i.test(token) || /^[a-h]x[a-h][18][NBRQ]$/i.test(token)) {
      promotion = PROMO_LETTER_TO_TYPE[token[token.length - 1].toUpperCase()];
      token = token.slice(0, -1);
    }
  }

  // Piece move: [NBRQK][a-h]?[1-8]?x?[a-h][1-8]
  const pieceMatch = /^([NBRQK])([a-h]?)([1-8]?)(x?)([a-h][1-8])$/.exec(token);
  if (pieceMatch) {
    const piece = PIECE_LETTER_TO_TYPE[pieceMatch[1]];
    return {
      kind: 'standard',
      piece,
      fromFile: pieceMatch[2] || undefined,
      fromRank: pieceMatch[3] || undefined,
      isCapture: pieceMatch[4] === 'x',
      toAlgebraic: pieceMatch[5],
      promotion,
      checkSuffix,
    };
  }

  // Pawn move: ([a-h]x)?[a-h][1-8]
  const pawnMatch = /^(?:([a-h])(x))?([a-h][1-8])$/.exec(token);
  if (pawnMatch) {
    return {
      kind: 'standard',
      piece: CorePieceType.Pawn,
      fromFile: pawnMatch[1] || undefined,
      isCapture: pawnMatch[2] === 'x',
      toAlgebraic: pawnMatch[3],
      promotion,
      checkSuffix,
    };
  }

  return null;
}

export function formatDecodedMoveAsSan(
  core: FirebrandCore,
  move: DecodedMove,
  legalMoves?: readonly DecodedMove[],
): string {
  if (move.isCastleKingside) {
    return `O-O${computeCheckSuffix(core, move)}`;
  }
  if (move.isCastleQueenside) {
    return `O-O-O${computeCheckSuffix(core, move)}`;
  }

  const moves = legalMoves ?? core.getDecodedLegalMoves();
  const pieceLetter = PIECE_TYPE_TO_LETTER[move.piece];
  const captureMarker = move.isCapture ? 'x' : '';
  const promoSuffix =
    move.promotion !== CorePieceType.None ? `=${PIECE_TYPE_TO_LETTER[move.promotion]}` : '';

  let disambig = '';
  if (move.piece === CorePieceType.Pawn) {
    if (move.isCapture) {
      disambig = move.fromAlgebraic[0];
    }
  } else {
    const peers = moves.filter(
      (candidate) =>
        candidate.piece === move.piece &&
        candidate.to === move.to &&
        candidate.from !== move.from,
    );
    if (peers.length > 0) {
      const sameFile = peers.some((p) => p.fromAlgebraic[0] === move.fromAlgebraic[0]);
      const sameRank = peers.some((p) => p.fromAlgebraic[1] === move.fromAlgebraic[1]);
      if (!sameFile) {
        disambig = move.fromAlgebraic[0];
      } else if (!sameRank) {
        disambig = move.fromAlgebraic[1];
      } else {
        disambig = move.fromAlgebraic;
      }
    }
  }

  return `${pieceLetter}${disambig}${captureMarker}${move.toAlgebraic}${promoSuffix}${computeCheckSuffix(core, move)}`;
}

function computeCheckSuffix(core: FirebrandCore, move: DecodedMove): '' | '+' | '#' {
  core.makeMove(move.encoded);
  try {
    if (!core.isInCheck()) return '';
    return core.getLegalMoves().length === 0 ? '#' : '+';
  } finally {
    core.unmakeMove();
  }
}

export function resolveSanMove(
  core: FirebrandCore,
  rawSan: string,
  options: ResolveSanOptions = {},
): SanResolutionResult {
  const parsed = parseSanToken(rawSan);
  if (!parsed) {
    return {ok: false, error: `Invalid SAN syntax "${rawSan}".`};
  }

  const strictCaptureFlag = options.strictCaptureFlag ?? true;
  const legalMoves = core.getDecodedLegalMoves();

  const matches = legalMoves.filter((m) => {
    if (parsed.kind === 'castle_king') return m.isCastleKingside;
    if (parsed.kind === 'castle_queen') return m.isCastleQueenside;

    if (m.piece !== parsed.piece) return false;
    if (m.toAlgebraic !== parsed.toAlgebraic) return false;
    if (m.promotion !== parsed.promotion) return false;
    if (parsed.fromFile && m.fromAlgebraic[0] !== parsed.fromFile) return false;
    if (parsed.fromRank && m.fromAlgebraic[1] !== parsed.fromRank) return false;
    if (strictCaptureFlag && m.isCapture !== parsed.isCapture) return false;
    return true;
  });

  if (matches.length === 0) {
    return {
      ok: false,
      error: `Illegal SAN move "${rawSan}" in position ${core.toFen()}.`,
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      error: `Ambiguous SAN move "${rawSan}" matches ${matches.length} legal moves.`,
    };
  }

  const move = matches[0];
  const canonicalSan = formatDecodedMoveAsSan(core, move, legalMoves);
  const actualCheckSuffix: '' | '+' | '#' = canonicalSan.endsWith('#')
    ? '#'
    : canonicalSan.endsWith('+')
      ? '+'
      : '';

  let checkSuffixMismatch: SanCheckSuffixMismatch | undefined;
  if (parsed.checkSuffix === '+' && actualCheckSuffix === '') {
    checkSuffixMismatch = 'false_check_claim';
  } else if (parsed.checkSuffix === '#' && actualCheckSuffix !== '#') {
    checkSuffixMismatch = 'false_checkmate_claim';
  } else if (parsed.checkSuffix === '' && actualCheckSuffix === '+') {
    checkSuffixMismatch = 'missing_check_suffix';
  } else if (parsed.checkSuffix === '' && actualCheckSuffix === '#') {
    checkSuffixMismatch = 'missing_checkmate_suffix';
  }

  const suffixMode = options.checkSuffixMode ?? 'none';
  if (
    suffixMode === 'reject_false_claims' &&
    (checkSuffixMismatch === 'false_check_claim' || checkSuffixMismatch === 'false_checkmate_claim')
  ) {
    return {
      ok: false,
      actualCheckSuffix,
      checkSuffixMismatch,
      error: `SAN check/mate suffix mismatch for "${rawSan}": actual position suffix is "${actualCheckSuffix || 'none'}" (canonical "${canonicalSan}").`,
    };
  }
  if (suffixMode === 'strict_exact' && parsed.checkSuffix !== actualCheckSuffix) {
    return {
      ok: false,
      actualCheckSuffix,
      checkSuffixMismatch,
      error: `Strict SAN suffix mismatch for "${rawSan}": expected "${canonicalSan}".`,
    };
  }

  return {
    ok: true,
    move,
    canonicalSan,
    actualCheckSuffix,
    checkSuffixMismatch,
  };
}

/**
 * Resolve a strict UCI move string (e.g. "e2e4", "a7a8q") directly against
 * FirebrandCore legal moves without external libraries.
 */
export function resolveUciMove(
  core: FirebrandCore,
  rawUci: string,
): SanResolutionResult {
  const normalized = rawUci.trim().toLowerCase();
  if (!/^[a-h][1-8][a-h][1-8][nbrq]?$/.test(normalized)) {
    return {ok: false, error: `Invalid UCI move syntax "${rawUci}".`};
  }

  const legalMoves = core.getDecodedLegalMoves();
  const match = legalMoves.find((m) => m.uci === normalized);
  if (!match) {
    return {
      ok: false,
      error: `Illegal UCI move "${rawUci}" in position ${core.toFen()}.`,
    };
  }

  const canonicalSan = formatDecodedMoveAsSan(core, match, legalMoves);
  const actualCheckSuffix: '' | '+' | '#' = canonicalSan.endsWith('#')
    ? '#'
    : canonicalSan.endsWith('+')
      ? '+'
      : '';

  return {
    ok: true,
    move: match,
    canonicalSan,
    actualCheckSuffix,
  };
}
