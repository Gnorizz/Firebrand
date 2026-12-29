/**
 * FIREBRAND — Polyglot Move Encoding and Decoding.
 *
 * Implements canonical 16-bit Polyglot move format:
 *   bits  0..2: to_file (0=a..7=h)
 *   bits  3..5: to_row (0=1..7=8)
 *   bits  6..8: from_file (0=a..7=h)
 *   bits  9..11: from_row (0=1..7=8)
 *   bits 12..14: promotion piece (0=none, 1=knight, 2=bishop, 3=rook, 4=queen)
 *   bit  15: unused (0)
 *
 * Canonical Castling Rule:
 *   In Polyglot books, castling is encoded as King capturing its own Rook:
 *     - White O-O:   e1h1 (from e1, to h1) -> standard UCI "e1g1"
 *     - White O-O-O: e1a1 (from e1, to a1) -> standard UCI "e1c1"
 *     - Black O-O:   e8h8 (from e8, to h8) -> standard UCI "e8g8"
 *     - Black O-O-O: e8a8 (from e8, to a8) -> standard UCI "e8c8"
 */

import {
  serializePositionToFen,
  type EnginePosition,
} from '../engine/core';
import {FILE_CHARS, RANK_CHARS} from '../engine/core/squares';
import {FirebrandCore} from '../engine/core/FirebrandCore';

export interface PolyglotMoveInfo {
  readonly raw: number;
  readonly uci: string;
  readonly fromSq64: number;
  readonly toSq64: number;
  readonly fromAlgebraic: string;
  readonly toAlgebraic: string;
  readonly promotion?: 'n' | 'b' | 'r' | 'q';
}

const PROMO_CODES: Record<string, number> = {
  n: 1,
  b: 2,
  r: 3,
  q: 4,
};

const CODE_TO_PROMO: Record<number, 'n' | 'b' | 'r' | 'q'> = {
  1: 'n',
  2: 'b',
  3: 'r',
  4: 'q',
};

/**
 * Decode a 16-bit Polyglot move into standard UCI format and square coordinates.
 * If position or core is provided, validates that the move is strictly legal.
 */
export function decodePolyglotMove(
  rawMove: number,
  posOrCore?: EnginePosition | FirebrandCore,
): PolyglotMoveInfo | null {
  if (rawMove < 0 || rawMove > 0xffff) {
    return null;
  }

  const toFile = rawMove & 7;
  const toRow = (rawMove >> 3) & 7;
  const fromFile = (rawMove >> 6) & 7;
  const fromRow = (rawMove >> 9) & 7;
  const promoCode = (rawMove >> 12) & 7;

  const fromAlgebraic = FILE_CHARS[fromFile] + RANK_CHARS[fromRow];
  let toAlgebraic = FILE_CHARS[toFile] + RANK_CHARS[toRow];
  const promoChar = CODE_TO_PROMO[promoCode];

  // Canonical Polyglot castling translation:
  // King capturing own rook -> standard UCI king destination
  if (fromAlgebraic === 'e1' && toAlgebraic === 'h1' && !promoChar) {
    toAlgebraic = 'g1';
  } else if (fromAlgebraic === 'e1' && toAlgebraic === 'a1' && !promoChar) {
    toAlgebraic = 'c1';
  } else if (fromAlgebraic === 'e8' && toAlgebraic === 'h8' && !promoChar) {
    toAlgebraic = 'g8';
  } else if (fromAlgebraic === 'e8' && toAlgebraic === 'a8' && !promoChar) {
    toAlgebraic = 'c8';
  }

  const uci = promoChar ? `${fromAlgebraic}${toAlgebraic}${promoChar}` : `${fromAlgebraic}${toAlgebraic}`;
  const fromSq64 = fromRow * 8 + fromFile;
  const toSq64 = toRow * 8 + toFile;

  // If a position or core is provided, confirm legality
  if (posOrCore) {
    const core =
      posOrCore instanceof FirebrandCore
        ? posOrCore
        : FirebrandCore.fromFen(serializePositionToFen(posOrCore));
    const legalUcis = core.getLegalMovesUci();
    if (!legalUcis.includes(uci)) {
      return null;
    }
  }

  return {
    raw: rawMove,
    uci,
    fromSq64,
    toSq64,
    fromAlgebraic,
    toAlgebraic,
    promotion: promoChar,
  };
}

/**
 * Encode a standard UCI move string (e.g. "e2e4", "e1g1", "e7e8q") into a 16-bit Polyglot move.
 */
export function encodePolyglotMove(uciMove: string): number {
  const clean = uciMove.trim().toLowerCase();
  if (clean.length < 4 || clean.length > 5) {
    throw new RangeError(`Invalid UCI move format: "${uciMove}"`);
  }

  const fromAlg = clean.substring(0, 2);
  let toAlg = clean.substring(2, 4);
  const promoStr = clean.length === 5 ? clean.substring(4, 5) : '';

  // Canonical Polyglot castling encoding:
  // Standard UCI king move -> King to rook square
  if (fromAlg === 'e1' && toAlg === 'g1' && !promoStr) {
    toAlg = 'h1';
  } else if (fromAlg === 'e1' && toAlg === 'c1' && !promoStr) {
    toAlg = 'a1';
  } else if (fromAlg === 'e8' && toAlg === 'g8' && !promoStr) {
    toAlg = 'h8';
  } else if (fromAlg === 'e8' && toAlg === 'c8' && !promoStr) {
    toAlg = 'a8';
  }

  const fromFile = fromAlg.charCodeAt(0) - 97; // 'a'=0
  const fromRow = fromAlg.charCodeAt(1) - 49;  // '1'=0
  const toFile = toAlg.charCodeAt(0) - 97;
  const toRow = toAlg.charCodeAt(1) - 49;

  if (fromFile < 0 || fromFile > 7 || fromRow < 0 || fromRow > 7 ||
      toFile < 0 || toFile > 7 || toRow < 0 || toRow > 7) {
    throw new RangeError(`Invalid squares in UCI move: "${uciMove}"`);
  }

  const promoCode = promoStr ? (PROMO_CODES[promoStr] ?? 0) : 0;

  return (
    (toFile & 7) |
    ((toRow & 7) << 3) |
    ((fromFile & 7) << 6) |
    ((fromRow & 7) << 9) |
    ((promoCode & 7) << 12)
  );
}
