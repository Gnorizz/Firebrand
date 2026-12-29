/**
 * Draw detection utilities for FIREBRAND search:
 * - Insufficient material (K vs K, K+B vs K, K+N vs K, K+B vs K+B same color)
 * - Fifty-move rule (halfMoveClock >= 100)
 * - Repetition detection along the current search path & supplied game history
 *
 * Deliberate simplification note:
 *   Repetition uses full 64-bit Zobrist keys bounded by the halfmove clock.
 *   This is standard in chess engines and avoids unrelated branch leaks by
 *   storing keys strictly along the active game/search path.
 */

import {
  ALL_SQUARES_0X88,
  CorePieceType,
  EMPTY_SQUARE,
  getPieceType,
  squareFile,
  squareRank,
  type EnginePosition,
} from '../core';
import {
  FIFTY_MOVE_HALF_MOVES,
  SEVENTY_FIVE_MOVE_HALF_MOVES,
} from './constants';

export type RepetitionStatus =
  | 'none'
  | 'twofold_cycle'
  | 'threefold_claimable'
  | 'fivefold_automatic';

/**
 * Return true if neither side has sufficient material to ever deliver checkmate.
 */
export function isInsufficientMaterial(pos: EnginePosition): boolean {
  let bishops = 0;
  let knights = 0;
  let bishopColorParity = -1;
  let allBishopsSameColor = true;
  const board = pos.board;

  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq = ALL_SQUARES_0X88[i];
    const code = board[sq];
    if (code === EMPTY_SQUARE) continue;

    const type = getPieceType(code);
    if (type === CorePieceType.King) continue;

    // Any pawn, rook, or queen is sufficient mating material
    if (
      type === CorePieceType.Pawn ||
      type === CorePieceType.Rook ||
      type === CorePieceType.Queen
    ) {
      return false;
    }

    if (type === CorePieceType.Knight) {
      knights += 1;
      if (knights >= 2) return false;
    } else if (type === CorePieceType.Bishop) {
      bishops += 1;
      const parity = (squareRank(sq) + squareFile(sq)) & 1;
      if (bishopColorParity === -1) {
        bishopColorParity = parity;
      } else if (bishopColorParity !== parity) {
        allBishopsSameColor = false;
      }
    }
  }

  // K vs K
  if (bishops === 0 && knights === 0) return true;
  // K+N vs K or K+B vs K
  if (bishops + knights === 1) return true;
  // K+B* vs K+B* all on same square color
  if (knights === 0 && bishops >= 2 && allBishopsSameColor) return true;

  return false;
}

/**
 * Return true when the halfmove clock has reached the claimable 50-move threshold
 * (100 half-moves). Under FIDE rules this is a CLAIMABLE draw, not automatic,
 * until 150 half-moves (75-move rule).
 */
export function isFiftyMoveRule(pos: EnginePosition): boolean {
  return pos.halfMoveClock >= FIFTY_MOVE_HALF_MOVES;
}

/**
 * Return true when the position is strictly inside the claimable-only 50-move
 * window (`100 <= halfMoveClock < 150`).
 */
export function isFiftyMoveClaimable(pos: EnginePosition): boolean {
  return (
    pos.halfMoveClock >= FIFTY_MOVE_HALF_MOVES &&
    pos.halfMoveClock < SEVENTY_FIVE_MOVE_HALF_MOVES
  );
}

/**
 * Return true when the automatic 75-move rule threshold (150 half-moves) has
 * been reached. Checkmate still takes precedence over this automatic draw.
 */
export function isSeventyFiveMoveRule(pos: EnginePosition): boolean {
  return pos.halfMoveClock >= SEVENTY_FIVE_MOVE_HALF_MOVES;
}

/**
 * Classify repetition count from `countHistoryRepetitions` (number of PRIOR
 * occurrences matching the current position within the reversible window):
 * - 0 -> `'none'` (1st occurrence)
 * - 1 -> `'twofold_cycle'` (2nd occurrence; search-path cycle only, NOT official threefold)
 * - 2..3 -> `'threefold_claimable'` (3rd or 4th occurrence; official claimable threefold repetition)
 * - >= 4 -> `'fivefold_automatic'` (5th+ occurrence; automatic FIDE Article 9.6.1 draw)
 */
export function classifyRepetition(priorOccurrences: number): RepetitionStatus {
  if (priorOccurrences >= 4) return 'fivefold_automatic';
  if (priorOccurrences >= 2) return 'threefold_claimable';
  if (priorOccurrences === 1) return 'twofold_cycle';
  return 'none';
}

/**
 * Count how many times `(hi, lo)` occurred earlier in the active history stack
 * within the current reversible window (`halfMoveClock` plies).
 */
export function countHistoryRepetitions(
  historyHi: Uint32Array,
  historyLo: Uint32Array,
  currentIndex: number,
  hi: number,
  lo: number,
  halfMoveClock: number,
): number {
  const minIndex = Math.max(0, currentIndex - halfMoveClock);
  let matches = 0;

  // Step by 2 because only positions with the same side to move can repeat
  for (let i = currentIndex - 2; i >= minIndex; i -= 2) {
    if (historyHi[i] === (hi >>> 0) && historyLo[i] === (lo >>> 0)) {
      matches += 1;
    }
  }

  return matches;
}
