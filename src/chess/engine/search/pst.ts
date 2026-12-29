/**
 * Tapered Middlegame (MG) / Endgame (EG) Piece-Square Tables (centipawns).
 *
 * Orientation:
 *   Index 0..7   = Rank 8 (from White's perspective)
 *   Index 56..63 = Rank 1 (from White's perspective)
 *
 * Tables are intentionally left-right symmetric so horizontally mirrored
 * positions receive identical scores. Black squares are looked up via vertical
 * rank mirroring (`sq ^ 0x70`).
 */

import {CoreColor, CorePieceType} from '../core';

// prettier-ignore
export const PST_PAWN_MG = new Int16Array([
   0,   0,   0,   0,   0,   0,   0,   0,
  50,  50,  50,  55,  55,  50,  50,  50,
  18,  20,  26,  34,  34,  26,  20,  18,
   8,  10,  16,  26,  26,  16,  10,   8,
   2,   4,  10,  22,  22,  10,   4,   2,
   0,   0,   2,   6,   6,   2,   0,   0,
   2,   4,   4, -14, -14,   4,   4,   2,
   0,   0,   0,   0,   0,   0,   0,   0,
]);

// prettier-ignore
export const PST_PAWN_EG = new Int16Array([
   0,   0,   0,   0,   0,   0,   0,   0,
  80,  80,  80,  85,  85,  80,  80,  80,
  52,  52,  54,  58,  58,  54,  52,  52,
  30,  30,  32,  34,  34,  32,  30,  30,
  16,  16,  18,  20,  20,  18,  16,  16,
   6,   6,   8,  10,  10,   8,   6,   6,
   0,   0,   0,   0,   0,   0,   0,   0,
   0,   0,   0,   0,   0,   0,   0,   0,
]);

// prettier-ignore
export const PST_KNIGHT_MG = new Int16Array([
 -45, -35, -25, -20, -20, -25, -35, -45,
 -30, -15,   0,   5,   5,   0, -15, -30,
 -20,   5,  14,  18,  18,  14,   5, -20,
 -18,   8,  18,  24,  24,  18,   8, -18,
 -18,   6,  16,  22,  22,  16,   6, -18,
 -20,   2,  12,  16,  16,  12,   2, -20,
 -30, -16,  -2,   2,   2,  -2, -16, -30,
 -45, -32, -24, -18, -18, -24, -32, -45,
]);

// prettier-ignore
export const PST_KNIGHT_EG = new Int16Array([
 -40, -30, -20, -16, -16, -20, -30, -40,
 -26, -12,   2,   8,   8,   2, -12, -26,
 -16,   2,  14,  18,  18,  14,   2, -16,
 -14,   6,  18,  24,  24,  18,   6, -14,
 -14,   6,  18,  24,  24,  18,   6, -14,
 -16,   2,  14,  18,  18,  14,   2, -16,
 -26, -12,   2,   8,   8,   2, -12, -26,
 -40, -30, -20, -16, -16, -20, -30, -40,
]);

// prettier-ignore
export const PST_BISHOP_MG = new Int16Array([
 -20, -10, -10, -10, -10, -10, -10, -20,
 -10,   4,   2,   2,   2,   2,   4, -10,
 -10,   4,  10,  12,  12,  10,   4, -10,
 -10,   6,  10,  14,  14,  10,   6, -10,
 -10,   4,  10,  14,  14,  10,   4, -10,
 -10,   8,   8,  10,  10,   8,   8, -10,
 -10,   8,   2,   2,   2,   2,   8, -10,
 -20, -10, -12, -10, -10, -12, -10, -20,
]);

// prettier-ignore
export const PST_BISHOP_EG = new Int16Array([
 -16, -10, -10, -10, -10, -10, -10, -16,
 -10,   2,   4,   6,   6,   4,   2, -10,
 -10,   4,  10,  12,  12,  10,   4, -10,
 -10,   6,  12,  16,  16,  12,   6, -10,
 -10,   6,  12,  16,  16,  12,   6, -10,
 -10,   4,  10,  12,  12,  10,   4, -10,
 -10,   2,   4,   6,   6,   4,   2, -10,
 -16, -10, -10, -10, -10, -10, -10, -16,
]);

// prettier-ignore
export const PST_ROOK_MG = new Int16Array([
   0,   0,   2,   6,   6,   2,   0,   0,
   8,  12,  12,  14,  14,  12,  12,   8,
  -4,   0,   0,   2,   2,   0,   0,  -4,
  -4,   0,   0,   2,   2,   0,   0,  -4,
  -4,   0,   0,   2,   2,   0,   0,  -4,
  -4,   0,   0,   2,   2,   0,   0,  -4,
  -4,   0,   0,   2,   2,   0,   0,  -4,
  -2,   0,   4,   8,   8,   4,   0,  -2,
]);

// prettier-ignore
export const PST_ROOK_EG = new Int16Array([
   4,   6,   8,  10,  10,   8,   6,   4,
  12,  14,  14,  16,  16,  14,  14,  12,
   0,   2,   4,   4,   4,   4,   2,   0,
   0,   2,   4,   4,   4,   4,   2,   0,
   0,   2,   4,   4,   4,   4,   2,   0,
   0,   2,   4,   4,   4,   4,   2,   0,
  -2,   0,   0,   0,   0,   0,   0,  -2,
  -6,  -4,  -2,   0,   0,  -2,  -4,  -6,
]);

// prettier-ignore
export const PST_QUEEN_MG = new Int16Array([
 -18, -10, -10,  -6,  -6, -10, -10, -18,
 -10,   0,   2,   2,   2,   2,   0, -10,
 -10,   2,   6,   6,   6,   6,   2, -10,
  -6,   0,   6,   8,   8,   6,   0,  -6,
  -6,   0,   6,   8,   8,   6,   0,  -6,
 -10,   2,   6,   6,   6,   6,   2, -10,
 -10,   0,   2,   2,   2,   2,   0, -10,
 -18, -10, -10,  -6,  -6, -10, -10, -18,
]);

// prettier-ignore
export const PST_QUEEN_EG = new Int16Array([
 -16, -10,  -8,  -6,  -6,  -8, -10, -16,
 -10,   0,   4,   4,   4,   4,   0, -10,
  -8,   4,   8,   8,   8,   8,   4,  -8,
  -6,   4,   8,  12,  12,   8,   4,  -6,
  -6,   4,   8,  12,  12,   8,   4,  -6,
  -8,   4,   8,   8,   8,   8,   4,  -8,
 -10,   0,   4,   4,   4,   4,   0, -10,
 -16, -10,  -8,  -6,  -6,  -8, -10, -16,
]);

// prettier-ignore
export const PST_KING_MG = new Int16Array([
 -36, -40, -40, -48, -48, -40, -40, -36,
 -32, -36, -38, -44, -44, -38, -36, -32,
 -28, -32, -36, -40, -40, -36, -32, -28,
 -24, -28, -32, -36, -36, -32, -28, -24,
 -18, -22, -26, -30, -30, -26, -22, -18,
  -8, -12, -16, -20, -20, -16, -12,  -8,
  14,  14,   4,  -6,  -6,   4,  14,  14,
  20,  28,  16,   0,   0,  16,  28,  20,
]);

// prettier-ignore
export const PST_KING_EG = new Int16Array([
 -40, -28, -20, -16, -16, -20, -28, -40,
 -28, -14,   0,   6,   6,   0, -14, -28,
 -20,   0,  16,  22,  22,  16,   0, -20,
 -16,   6,  22,  32,  32,  22,   6, -16,
 -16,   6,  22,  32,  32,  22,   6, -16,
 -20,   0,  16,  22,  22,  16,   0, -20,
 -28, -14,   0,   6,   6,   0, -14, -28,
 -40, -28, -20, -16, -16, -20, -28, -40,
]);

const MG_TABLES: Readonly<Record<CorePieceType, Int16Array | null>> = {
  [CorePieceType.None]: null,
  [CorePieceType.Pawn]: PST_PAWN_MG,
  [CorePieceType.Knight]: PST_KNIGHT_MG,
  [CorePieceType.Bishop]: PST_BISHOP_MG,
  [CorePieceType.Rook]: PST_ROOK_MG,
  [CorePieceType.Queen]: PST_QUEEN_MG,
  [CorePieceType.King]: PST_KING_MG,
};

const EG_TABLES: Readonly<Record<CorePieceType, Int16Array | null>> = {
  [CorePieceType.None]: null,
  [CorePieceType.Pawn]: PST_PAWN_EG,
  [CorePieceType.Knight]: PST_KNIGHT_EG,
  [CorePieceType.Bishop]: PST_BISHOP_EG,
  [CorePieceType.Rook]: PST_ROOK_EG,
  [CorePieceType.Queen]: PST_QUEEN_EG,
  [CorePieceType.King]: PST_KING_EG,
};

/**
 * Convert a 0x88 square index into a 0..63 PST index oriented for `color`.
 * White: rank 8 = row 0, rank 1 = row 7.
 * Black: vertically mirrored (rank 1 = row 0, rank 8 = row 7).
 */
export function squareToPstIndex(sq: number, color: CoreColor): number {
  const rank = sq >> 4;
  const file = sq & 7;
  const row = color === CoreColor.White ? 7 - rank : rank;
  return (row << 3) | file;
}

export function getPstMg(type: CorePieceType, sq: number, color: CoreColor): number {
  const table = MG_TABLES[type];
  if (!table) return 0;
  return table[squareToPstIndex(sq, color)];
}

export function getPstEg(type: CorePieceType, sq: number, color: CoreColor): number {
  const table = EG_TABLES[type];
  if (!table) return 0;
  return table[squareToPstIndex(sq, color)];
}
