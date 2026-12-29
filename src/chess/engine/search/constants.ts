/**
 * FIREBRAND Stage 3 — Search & Evaluation Constants.
 *
 * Score convention:
 * - Units: centipawns (100 = 1 pawn).
 * - Perspective: side to move (negamax convention). Positive favors the mover.
 * - Mate scores: +SCORE_MATE - ply for delivering mate; -SCORE_MATE + ply for
 *   being checkmated. Shorter mates always have strictly larger magnitudes.
 */

import {CorePieceType} from '../core';

export const SCORE_INFINITE = 32_000;
export const SCORE_MATE = 30_000;
export const SCORE_MATE_THRESHOLD = 29_000;
export const SCORE_DRAW = 0;

/** Hard safety bounds preventing unbounded recursion or stack overflow. */
export const MAX_SEARCH_DEPTH = 64;
export const MAX_SEARCH_PLY = 64;
export const MAX_QUIESCENCE_DEPTH = 16;

/** Halfmove-clock draw thresholds (FIDE Laws of Chess). */
export const FIFTY_MOVE_HALF_MOVES = 100; // Claimable draw (Article 9.3)
export const SEVENTY_FIVE_MOVE_HALF_MOVES = 150; // Automatic draw (Article 9.6.2)

/** Tapered game-phase weights (max combined phase = 24 at starting position). */
export const MAX_GAME_PHASE = 24;

export const PHASE_WEIGHTS: Readonly<Record<CorePieceType, number>> = {
  [CorePieceType.None]: 0,
  [CorePieceType.Pawn]: 0,
  [CorePieceType.Knight]: 1,
  [CorePieceType.Bishop]: 1,
  [CorePieceType.Rook]: 2,
  [CorePieceType.Queen]: 4,
  [CorePieceType.King]: 0,
};

/**
 * Relative piece material values (centipawns), tapered between middlegame (mg)
 * and endgame (eg). Kings are never treated as capturable material.
 */
export const MATERIAL_MG: Readonly<Record<CorePieceType, number>> = {
  [CorePieceType.None]: 0,
  [CorePieceType.Pawn]: 100,
  [CorePieceType.Knight]: 320,
  [CorePieceType.Bishop]: 335,
  [CorePieceType.Rook]: 500,
  [CorePieceType.Queen]: 940,
  [CorePieceType.King]: 0,
};

export const MATERIAL_EG: Readonly<Record<CorePieceType, number>> = {
  [CorePieceType.None]: 0,
  [CorePieceType.Pawn]: 100,
  [CorePieceType.Knight]: 310,
  [CorePieceType.Bishop]: 330,
  [CorePieceType.Rook]: 525,
  [CorePieceType.Queen]: 980,
  [CorePieceType.King]: 0,
};

/** Default transposition table size (power of 2 entries). 2^17 = 131,072 entries. */
export const DEFAULT_TT_SIZE_BITS = 17;

/** Frequency of elapsed-time checks inside the search loop (must be 2^k - 1). */
export const TIME_CHECK_NODE_MASK = 255;

/** Tempo bonus awarded to the side currently to move (centipawns). */
export const TEMPO_BONUS_MG = 10;
export const TEMPO_BONUS_EG = 6;
