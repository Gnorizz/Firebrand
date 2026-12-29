/**
 * Independent FEN parsing, validation, and serialisation for FIREBRAND Core.
 *
 * Validation distinction:
 * - Syntactic validation (`validateFenSyntax`): Checks format only (6 fields,
 *   8 ranks summing to 8 squares, valid piece letters, canonical integers,
 *   valid castling string, valid active color, valid en passant square format).
 * - Position legality validation (`strict = true` in `loadFen`): Additionally
 *   verifies static chess legality constraints:
 *     * Exactly 1 White king and 1 Black king.
 *     * No pawns on rank 1 or rank 8.
 *     * Castling flags match king/rook presence on home squares.
 *     * Side NOT to move is not currently in check.
 *     * En passant target square (if set) is empty, on the proper rank for the
 *       active side, with an enemy pawn directly ahead and an empty origin square.
 *
 * Note: Full retrograde reachability from the starting position is outside
 * static FEN validation.
 */

import {isInCheck} from './attacks';
import {
  SQ_A1,
  SQ_A8,
  SQ_E1,
  SQ_E8,
  SQ_H1,
  SQ_H8,
  algebraicToSquare,
  makeSquare,
  squareRank,
  squareToAlgebraic,
} from './squares';
import {
  CASTLE_BK,
  CASTLE_BQ,
  CASTLE_NONE,
  CASTLE_WK,
  CASTLE_WQ,
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  NO_SQUARE,
  PIECE_BB,
  PIECE_BK,
  PIECE_BN,
  PIECE_BP,
  PIECE_BQ,
  PIECE_BR,
  PIECE_WB,
  PIECE_WK,
  PIECE_WN,
  PIECE_WP,
  PIECE_WQ,
  PIECE_WR,
  encodePiece,
  oppositeColor,
  type FenParseResult,
} from './types';
import {EnginePosition} from './position';

export const CORE_STARTING_FEN =
  'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const CHAR_TO_PIECE: Record<string, number> = {
  P: PIECE_WP,
  N: PIECE_WN,
  B: PIECE_WB,
  R: PIECE_WR,
  Q: PIECE_WQ,
  K: PIECE_WK,
  p: PIECE_BP,
  n: PIECE_BN,
  b: PIECE_BB,
  r: PIECE_BR,
  q: PIECE_BQ,
  k: PIECE_BK,
};

const PIECE_TO_CHAR: Record<number, string> = {
  [PIECE_WP]: 'P',
  [PIECE_WN]: 'N',
  [PIECE_WB]: 'B',
  [PIECE_WR]: 'R',
  [PIECE_WQ]: 'Q',
  [PIECE_WK]: 'K',
  [PIECE_BP]: 'p',
  [PIECE_BN]: 'n',
  [PIECE_BB]: 'b',
  [PIECE_BR]: 'r',
  [PIECE_BQ]: 'q',
  [PIECE_BK]: 'k',
};

const NON_NEGATIVE_INT_RE = /^(0|[1-9][0-9]*)$/;
const POSITIVE_INT_RE = /^[1-9][0-9]*$/;
const CASTLING_CANONICAL_RE = /^(K?Q?k?q?)$/;

export interface LoadFenOptions {
  /**
   * When true (default), enforce static chess legality checks in addition to
   * syntactic FEN validity. Set to false only when inspecting syntactically
   * valid test fragments.
   */
  strict?: boolean;
}

/**
 * Validate FEN syntax without checking full static chess legality.
 */
export function validateFenSyntax(rawFen: string): FenParseResult {
  if (typeof rawFen !== 'string') {
    return {
      ok: false,
      errorKind: 'syntax',
      error: 'FEN input must be a string.',
    };
  }

  const trimmed = rawFen.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      errorKind: 'syntax',
      error: 'FEN string cannot be empty.',
    };
  }

  const fields = trimmed.split(/\s+/);
  if (fields.length !== 6) {
    return {
      ok: false,
      errorKind: 'syntax',
      error: `Expected 6 FEN fields, received ${fields.length}.`,
    };
  }

  const [placement, active, castling, ep, halfMove, fullMove] = fields;

  // 1. Piece placement
  const ranks = placement.split('/');
  if (ranks.length !== 8) {
    return {
      ok: false,
      errorKind: 'syntax',
      error: `Piece placement must contain 8 ranks, received ${ranks.length}.`,
    };
  }

  for (let r = 0; r < 8; r += 1) {
    const rankStr = ranks[r];
    if (rankStr.length === 0) {
      return {
        ok: false,
        errorKind: 'syntax',
        error: `Rank ${8 - r} is empty.`,
      };
    }

    let fileCount = 0;
    let prevWasDigit = false;
    for (let c = 0; c < rankStr.length; c += 1) {
      const ch = rankStr[c];
      if (ch >= '1' && ch <= '8') {
        if (prevWasDigit) {
          return {
            ok: false,
            errorKind: 'syntax',
            error: `Rank ${8 - r} contains consecutive empty-square digits.`,
          };
        }
        fileCount += ch.charCodeAt(0) - 48;
        prevWasDigit = true;
      } else if (Object.prototype.hasOwnProperty.call(CHAR_TO_PIECE, ch)) {
        fileCount += 1;
        prevWasDigit = false;
      } else {
        return {
          ok: false,
          errorKind: 'syntax',
          error: `Rank ${8 - r} contains invalid character "${ch}".`,
        };
      }
    }

    if (fileCount !== 8) {
      return {
        ok: false,
        errorKind: 'syntax',
        error: `Rank ${8 - r} must span exactly 8 squares, got ${fileCount}.`,
      };
    }
  }

  // 2. Active color
  if (active !== 'w' && active !== 'b') {
    return {
      ok: false,
      errorKind: 'syntax',
      error: `Active color must be "w" or "b", received "${active}".`,
    };
  }

  // 3. Castling availability
  if (castling !== '-') {
    if (castling.length === 0 || !CASTLING_CANONICAL_RE.test(castling)) {
      return {
        ok: false,
        errorKind: 'syntax',
        error: `Invalid castling rights field "${castling}". Expected "-" or canonical subset of "KQkq".`,
      };
    }
  }

  // 4. En passant target square syntax
  if (ep !== '-') {
    const epSq = algebraicToSquare(ep);
    if (epSq === NO_SQUARE) {
      return {
        ok: false,
        errorKind: 'syntax',
        error: `Invalid en passant square "${ep}".`,
      };
    }
    const epRank = squareRank(epSq);
    if (epRank !== 2 && epRank !== 5) {
      return {
        ok: false,
        errorKind: 'syntax',
        error: `En passant target square "${ep}" must lie on rank 3 or rank 6.`,
      };
    }
  }

  // 5. Halfmove clock
  if (!NON_NEGATIVE_INT_RE.test(halfMove)) {
    return {
      ok: false,
      errorKind: 'syntax',
      error: `Halfmove clock "${halfMove}" must be a non-negative integer.`,
    };
  }

  // 6. Fullmove number
  if (!POSITIVE_INT_RE.test(fullMove)) {
    return {
      ok: false,
      errorKind: 'syntax',
      error: `Fullmove number "${fullMove}" must be an integer >= 1.`,
    };
  }

  return {ok: true};
}

/**
 * Parse and load a FEN string into `pos`.
 * Does NOT mutate `pos` if validation fails.
 */
export function loadFenIntoPosition(
  pos: EnginePosition,
  rawFen: string,
  options: LoadFenOptions = {},
): FenParseResult {
  const strict = options.strict ?? true;
  const syntax = validateFenSyntax(rawFen);
  if (!syntax.ok) {
    return syntax;
  }

  const fields = rawFen.trim().split(/\s+/);
  const [placement, active, castling, ep, halfMove, fullMove] = fields;

  const candidate = new EnginePosition();
  const ranks = placement.split('/');
  let whiteKings = 0;
  let blackKings = 0;

  for (let r = 0; r < 8; r += 1) {
    const rankIndex = 7 - r;
    const rankStr = ranks[r];
    let fileIndex = 0;

    for (let c = 0; c < rankStr.length; c += 1) {
      const ch = rankStr[c];
      if (ch >= '1' && ch <= '8') {
        fileIndex += ch.charCodeAt(0) - 48;
      } else {
        const pieceCode = CHAR_TO_PIECE[ch];
        const sq = makeSquare(rankIndex, fileIndex);
        candidate.board[sq] = pieceCode;

        if (pieceCode === PIECE_WK) {
          whiteKings += 1;
          candidate.whiteKingSq = sq;
        } else if (pieceCode === PIECE_BK) {
          blackKings += 1;
          candidate.blackKingSq = sq;
        }

        fileIndex += 1;
      }
    }
  }

  candidate.sideToMove = active === 'w' ? CoreColor.White : CoreColor.Black;

  let rights = CASTLE_NONE;
  if (castling !== '-') {
    if (castling.includes('K')) rights |= CASTLE_WK;
    if (castling.includes('Q')) rights |= CASTLE_WQ;
    if (castling.includes('k')) rights |= CASTLE_BK;
    if (castling.includes('q')) rights |= CASTLE_BQ;
  }
  candidate.castlingRights = rights;
  candidate.enPassantSq = ep === '-' ? NO_SQUARE : algebraicToSquare(ep);
  candidate.halfMoveClock = Number.parseInt(halfMove, 10);
  candidate.fullMoveNumber = Number.parseInt(fullMove, 10);

  if (strict) {
    // 1. Exactly one king per side
    if (whiteKings !== 1 || blackKings !== 1) {
      return {
        ok: false,
        errorKind: 'legality',
        error: `Position must have exactly 1 White king and 1 Black king (found ${whiteKings} White, ${blackKings} Black).`,
      };
    }

    // 2. No pawns on rank 1 or rank 8
    for (let file = 0; file < 8; file += 1) {
      const p1 = candidate.board[makeSquare(0, file)];
      const p8 = candidate.board[makeSquare(7, file)];
      if (p1 === PIECE_WP || p1 === PIECE_BP || p8 === PIECE_WP || p8 === PIECE_BP) {
        return {
          ok: false,
          errorKind: 'legality',
          error: 'Pawns cannot occupy rank 1 or rank 8.',
        };
      }
    }

    // 3. Castling rights must match king and rook placement
    if ((rights & (CASTLE_WK | CASTLE_WQ)) !== 0 && candidate.board[SQ_E1] !== PIECE_WK) {
      return {
        ok: false,
        errorKind: 'legality',
        error: 'White castling rights require a White king on e1.',
      };
    }
    if ((rights & CASTLE_WK) !== 0 && candidate.board[SQ_H1] !== PIECE_WR) {
      return {
        ok: false,
        errorKind: 'legality',
        error: 'White kingside castling right requires a White rook on h1.',
      };
    }
    if ((rights & CASTLE_WQ) !== 0 && candidate.board[SQ_A1] !== PIECE_WR) {
      return {
        ok: false,
        errorKind: 'legality',
        error: 'White queenside castling right requires a White rook on a1.',
      };
    }
    if ((rights & (CASTLE_BK | CASTLE_BQ)) !== 0 && candidate.board[SQ_E8] !== PIECE_BK) {
      return {
        ok: false,
        errorKind: 'legality',
        error: 'Black castling rights require a Black king on e8.',
      };
    }
    if ((rights & CASTLE_BK) !== 0 && candidate.board[SQ_H8] !== PIECE_BR) {
      return {
        ok: false,
        errorKind: 'legality',
        error: 'Black kingside castling right requires a Black rook on h8.',
      };
    }
    if ((rights & CASTLE_BQ) !== 0 && candidate.board[SQ_A8] !== PIECE_BR) {
      return {
        ok: false,
        errorKind: 'legality',
        error: 'Black queenside castling right requires a Black rook on a8.',
      };
    }

    // 4. En passant consistency
    if (candidate.enPassantSq !== NO_SQUARE) {
      const epSq = candidate.enPassantSq;
      const epRank = squareRank(epSq);
      const expectedEpRank = candidate.sideToMove === CoreColor.White ? 5 : 2;
      if (epRank !== expectedEpRank) {
        return {
          ok: false,
          errorKind: 'legality',
          error: `En passant square "${ep}" does not match side to move "${active}".`,
        };
      }
      if (candidate.board[epSq] !== EMPTY_SQUARE) {
        return {
          ok: false,
          errorKind: 'legality',
          error: `En passant target square "${ep}" must be empty.`,
        };
      }
      const pushedSq = candidate.sideToMove === CoreColor.White ? epSq - 16 : epSq + 16;
      const originSq = candidate.sideToMove === CoreColor.White ? epSq + 16 : epSq - 16;
      const expectedPawn = encodePiece(
        oppositeColor(candidate.sideToMove),
        CorePieceType.Pawn,
      );
      if (candidate.board[pushedSq] !== expectedPawn) {
        return {
          ok: false,
          errorKind: 'legality',
          error: `En passant square "${ep}" has no opposing pawn on the adjacent pushed square.`,
        };
      }
      if (candidate.board[originSq] !== EMPTY_SQUARE) {
        return {
          ok: false,
          errorKind: 'legality',
          error: `En passant square "${ep}" requires its pawn origin square to be empty.`,
        };
      }
    }

    // 5. Opponent king cannot be left in check
    const opponent = oppositeColor(candidate.sideToMove);
    if (isInCheck(candidate, opponent)) {
      return {
        ok: false,
        errorKind: 'legality',
        error: `Illegal position: ${opponent === CoreColor.White ? 'White' : 'Black'} king is in check while opponent is to move.`,
      };
    }
  }

  // Commit atomically into destination position
  pos.board.set(candidate.board);
  pos.sideToMove = candidate.sideToMove;
  pos.castlingRights = candidate.castlingRights;
  pos.enPassantSq = candidate.enPassantSq;
  pos.halfMoveClock = candidate.halfMoveClock;
  pos.fullMoveNumber = candidate.fullMoveNumber;
  pos.whiteKingSq = candidate.whiteKingSq;
  pos.blackKingSq = candidate.blackKingSq;
  pos.undoStack.length = 0;

  return {ok: true};
}

/** Create a new EnginePosition from a FEN string (throws on invalid FEN). */
export function createPositionFromFen(
  rawFen: string,
  options: LoadFenOptions = {},
): EnginePosition {
  const pos = new EnginePosition();
  const result = loadFenIntoPosition(pos, rawFen, options);
  if (!result.ok) {
    throw new Error(result.error ?? 'Invalid FEN string.');
  }
  return pos;
}

/** Serialise an EnginePosition to its canonical 6-field FEN string. */
export function serializePositionToFen(pos: EnginePosition): string {
  const rankStrings: string[] = [];

  for (let r = 7; r >= 0; r -= 1) {
    let emptyRun = 0;
    let rankStr = '';

    for (let f = 0; f < 8; f += 1) {
      const code = pos.board[makeSquare(r, f)];
      if (code === EMPTY_SQUARE) {
        emptyRun += 1;
      } else {
        if (emptyRun > 0) {
          rankStr += String(emptyRun);
          emptyRun = 0;
        }
        rankStr += PIECE_TO_CHAR[code] ?? '?';
      }
    }

    if (emptyRun > 0) {
      rankStr += String(emptyRun);
    }
    rankStrings.push(rankStr);
  }

  const active = pos.sideToMove === CoreColor.White ? 'w' : 'b';

  let castling = '';
  if ((pos.castlingRights & CASTLE_WK) !== 0) castling += 'K';
  if ((pos.castlingRights & CASTLE_WQ) !== 0) castling += 'Q';
  if ((pos.castlingRights & CASTLE_BK) !== 0) castling += 'k';
  if ((pos.castlingRights & CASTLE_BQ) !== 0) castling += 'q';
  if (castling.length === 0) castling = '-';

  const ep = pos.enPassantSq === NO_SQUARE ? '-' : squareToAlgebraic(pos.enPassantSq);

  return `${rankStrings.join('/')} ${active} ${castling} ${ep} ${pos.halfMoveClock} ${pos.fullMoveNumber}`;
}
