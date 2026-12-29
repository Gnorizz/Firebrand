/**
 * 0x88 square indexing, bounds checking, algebraic conversion,
 * castling masks, and piece direction offset tables.
 */

import {
  CASTLE_ALL,
  CASTLE_BK,
  CASTLE_BQ,
  CASTLE_WK,
  CASTLE_WQ,
  CorePieceType,
  NO_SQUARE,
  moveFrom,
  movePromotion,
  moveTo,
  type EncodedMove,
} from './types';

export const BOARD_SIZE_0X88 = 128;

export const FILE_CHARS = 'abcdefgh';
export const RANK_CHARS = '12345678';

/** Build a 0x88 square index from rank (0=rank 1 .. 7=rank 8) and file (0=a .. 7=h). */
export function makeSquare(rank: number, file: number): number {
  return (rank << 4) | file;
}

/** Return true iff sq is a valid on-board 0x88 square. */
export function isOnBoard(sq: number): boolean {
  return (sq & 0x88) === 0;
}

export function squareRank(sq: number): number {
  return sq >> 4;
}

export function squareFile(sq: number): number {
  return sq & 7;
}

/** Convert 0x88 index to algebraic string ("a1".."h8"). Throws if off-board. */
export function squareToAlgebraic(sq: number): string {
  if (!isOnBoard(sq)) {
    throw new RangeError(`Square index ${sq} is outside the 0x88 board.`);
  }
  return FILE_CHARS[sq & 7] + RANK_CHARS[sq >> 4];
}

/** Parse algebraic string ("a1".."h8") to 0x88 index, or NO_SQUARE if invalid. */
export function algebraicToSquare(text: string): number {
  if (typeof text !== 'string' || text.length !== 2) {
    return NO_SQUARE;
  }
  const file = text.charCodeAt(0) - 97; // 'a' = 97
  const rank = text.charCodeAt(1) - 49; // '1' = 49
  if (file < 0 || file > 7 || rank < 0 || rank > 7) {
    return NO_SQUARE;
  }
  return makeSquare(rank, file);
}

/** Named 0x88 square constants commonly referenced by castling & rules. */
export const SQ_A1 = makeSquare(0, 0);
export const SQ_B1 = makeSquare(0, 1);
export const SQ_C1 = makeSquare(0, 2);
export const SQ_D1 = makeSquare(0, 3);
export const SQ_E1 = makeSquare(0, 4);
export const SQ_F1 = makeSquare(0, 5);
export const SQ_G1 = makeSquare(0, 6);
export const SQ_H1 = makeSquare(0, 7);

export const SQ_A8 = makeSquare(7, 0);
export const SQ_B8 = makeSquare(7, 1);
export const SQ_C8 = makeSquare(7, 2);
export const SQ_D8 = makeSquare(7, 3);
export const SQ_E8 = makeSquare(7, 4);
export const SQ_F8 = makeSquare(7, 5);
export const SQ_G8 = makeSquare(7, 6);
export const SQ_H8 = makeSquare(7, 7);

/** Precomputed direction offsets in 0x88 coordinates. */
export const KNIGHT_OFFSETS = new Int8Array([
  -33, -31, -18, -14, 14, 18, 31, 33,
]);

export const BISHOP_OFFSETS = new Int8Array([-17, -15, 15, 17]);

export const ROOK_OFFSETS = new Int8Array([-16, -1, 1, 16]);

export const QUEEN_OFFSETS = new Int8Array([
  -17, -16, -15, -1, 1, 15, 16, 17,
]);

export const KING_OFFSETS = new Int8Array([
  -17, -16, -15, -1, 1, 15, 16, 17,
]);

/**
 * Castling-rights update mask indexed by 0x88 square.
 * In makeMove: castlingRights &= CASTLING_MASK[from] & CASTLING_MASK[to].
 */
export const CASTLING_MASK = new Uint8Array(BOARD_SIZE_0X88);
CASTLING_MASK.fill(CASTLE_ALL);
CASTLING_MASK[SQ_A1] &= ~CASTLE_WQ;
CASTLING_MASK[SQ_E1] &= ~(CASTLE_WK | CASTLE_WQ);
CASTLING_MASK[SQ_H1] &= ~CASTLE_WK;
CASTLING_MASK[SQ_A8] &= ~CASTLE_BQ;
CASTLING_MASK[SQ_E8] &= ~(CASTLE_BK | CASTLE_BQ);
CASTLING_MASK[SQ_H8] &= ~CASTLE_BK;

/** Ordered list of all 64 valid 0x88 square indices (a1..h1, ..., a8..h8). */
export const ALL_SQUARES_0X88: readonly number[] = (() => {
  const list: number[] = [];
  for (let rank = 0; rank < 8; rank += 1) {
    for (let file = 0; file < 8; file += 1) {
      list.push(makeSquare(rank, file));
    }
  }
  return list;
})();

const PROMO_CHAR_BY_TYPE: Record<number, string> = {
  [CorePieceType.Knight]: 'n',
  [CorePieceType.Bishop]: 'b',
  [CorePieceType.Rook]: 'r',
  [CorePieceType.Queen]: 'q',
};

export function promotionTypeToChar(type: CorePieceType): string {
  return PROMO_CHAR_BY_TYPE[type] ?? '';
}

export function charToPromotionType(char: string): CorePieceType {
  switch (char.toLowerCase()) {
    case 'n':
      return CorePieceType.Knight;
    case 'b':
      return CorePieceType.Bishop;
    case 'r':
      return CorePieceType.Rook;
    case 'q':
      return CorePieceType.Queen;
    default:
      return CorePieceType.None;
  }
}

export function moveToUci(move: EncodedMove): string {
  const from = squareToAlgebraic(moveFrom(move));
  const to = squareToAlgebraic(moveTo(move));
  const promo = movePromotion(move);
  return promo !== CorePieceType.None
    ? `${from}${to}${promotionTypeToChar(promo)}`
    : `${from}${to}`;
}
