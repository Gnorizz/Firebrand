/**
 * Independent attack and check detection for the 0x88 representation.
 *
 * Attacks are strictly distinct from legal moves: a pinned piece still attacks
 * every square reachable by its capture pattern.
 */

import {
  BISHOP_OFFSETS,
  KING_OFFSETS,
  KNIGHT_OFFSETS,
  ROOK_OFFSETS,
  isOnBoard,
} from './squares';
import {
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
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
  oppositeColor,
} from './types';
import type {EnginePosition} from './position';

/**
 * Return true iff `targetSq` is attacked by at least one piece of color `byColor`.
 */
export function isSquareAttacked(
  pos: EnginePosition,
  targetSq: number,
  byColor: CoreColor,
): boolean {
  if (!isOnBoard(targetSq)) return false;

  const board = pos.board;

  // 1. Pawn attacks (reverse direction from target square)
  if (byColor === CoreColor.White) {
    // White pawns attack +15 (up-left) and +17 (up-right), so look at -15 and -17
    const leftFrom = targetSq - 17;
    if (isOnBoard(leftFrom) && board[leftFrom] === PIECE_WP) return true;
    const rightFrom = targetSq - 15;
    if (isOnBoard(rightFrom) && board[rightFrom] === PIECE_WP) return true;
  } else {
    // Black pawns attack -17 (down-left) and -15 (down-right), so look at +17 and +15
    const leftFrom = targetSq + 15;
    if (isOnBoard(leftFrom) && board[leftFrom] === PIECE_BP) return true;
    const rightFrom = targetSq + 17;
    if (isOnBoard(rightFrom) && board[rightFrom] === PIECE_BP) return true;
  }

  // 2. Knight attacks
  const enemyKnight = byColor === CoreColor.White ? PIECE_WN : PIECE_BN;
  for (let i = 0; i < KNIGHT_OFFSETS.length; i += 1) {
    const sq = targetSq + KNIGHT_OFFSETS[i];
    if (isOnBoard(sq) && board[sq] === enemyKnight) return true;
  }

  // 3. King attacks (adjacent 8 squares)
  const enemyKing = byColor === CoreColor.White ? PIECE_WK : PIECE_BK;
  for (let i = 0; i < KING_OFFSETS.length; i += 1) {
    const sq = targetSq + KING_OFFSETS[i];
    if (isOnBoard(sq) && board[sq] === enemyKing) return true;
  }

  // 4. Diagonal sliders (bishop or queen)
  const enemyBishop = byColor === CoreColor.White ? PIECE_WB : PIECE_BB;
  const enemyQueen = byColor === CoreColor.White ? PIECE_WQ : PIECE_BQ;
  for (let i = 0; i < BISHOP_OFFSETS.length; i += 1) {
    const offset = BISHOP_OFFSETS[i];
    let sq = targetSq + offset;
    while (isOnBoard(sq)) {
      const piece = board[sq];
      if (piece !== EMPTY_SQUARE) {
        if (piece === enemyBishop || piece === enemyQueen) return true;
        break;
      }
      sq += offset;
    }
  }

  // 5. Orthogonal sliders (rook or queen)
  const enemyRook = byColor === CoreColor.White ? PIECE_WR : PIECE_BR;
  for (let i = 0; i < ROOK_OFFSETS.length; i += 1) {
    const offset = ROOK_OFFSETS[i];
    let sq = targetSq + offset;
    while (isOnBoard(sq)) {
      const piece = board[sq];
      if (piece !== EMPTY_SQUARE) {
        if (piece === enemyRook || piece === enemyQueen) return true;
        break;
      }
      sq += offset;
    }
  }

  return false;
}

/** Return true iff the king of `color` is currently in check. */
export function isInCheck(pos: EnginePosition, color: CoreColor): boolean {
  const kingSq = pos.getKingSquare(color);
  if (kingSq < 0) return false;
  return isSquareAttacked(pos, kingSq, oppositeColor(color));
}

/** Return true iff the side currently to move is in check. */
export function isSideToMoveInCheck(pos: EnginePosition): boolean {
  return isInCheck(pos, pos.sideToMove);
}

/**
 * Return all squares occupied by pieces of `byColor` attacking `targetSq`.
 * Useful for diagnostics, check/double-check tests, and future engine features.
 */
export function getAttackers(
  pos: EnginePosition,
  targetSq: number,
  byColor: CoreColor,
): number[] {
  const attackers: number[] = [];
  if (!isOnBoard(targetSq)) return attackers;

  const board = pos.board;

  if (byColor === CoreColor.White) {
    const leftFrom = targetSq - 17;
    if (isOnBoard(leftFrom) && board[leftFrom] === PIECE_WP) attackers.push(leftFrom);
    const rightFrom = targetSq - 15;
    if (isOnBoard(rightFrom) && board[rightFrom] === PIECE_WP) attackers.push(rightFrom);
  } else {
    const leftFrom = targetSq + 15;
    if (isOnBoard(leftFrom) && board[leftFrom] === PIECE_BP) attackers.push(leftFrom);
    const rightFrom = targetSq + 17;
    if (isOnBoard(rightFrom) && board[rightFrom] === PIECE_BP) attackers.push(rightFrom);
  }

  const enemyKnight = byColor === CoreColor.White ? PIECE_WN : PIECE_BN;
  for (let i = 0; i < KNIGHT_OFFSETS.length; i += 1) {
    const sq = targetSq + KNIGHT_OFFSETS[i];
    if (isOnBoard(sq) && board[sq] === enemyKnight) attackers.push(sq);
  }

  const enemyKing = byColor === CoreColor.White ? PIECE_WK : PIECE_BK;
  for (let i = 0; i < KING_OFFSETS.length; i += 1) {
    const sq = targetSq + KING_OFFSETS[i];
    if (isOnBoard(sq) && board[sq] === enemyKing) attackers.push(sq);
  }

  const enemyBishop = byColor === CoreColor.White ? PIECE_WB : PIECE_BB;
  const enemyQueen = byColor === CoreColor.White ? PIECE_WQ : PIECE_BQ;
  for (let i = 0; i < BISHOP_OFFSETS.length; i += 1) {
    const offset = BISHOP_OFFSETS[i];
    let sq = targetSq + offset;
    while (isOnBoard(sq)) {
      const piece = board[sq];
      if (piece !== EMPTY_SQUARE) {
        if (piece === enemyBishop || piece === enemyQueen) attackers.push(sq);
        break;
      }
      sq += offset;
    }
  }

  const enemyRook = byColor === CoreColor.White ? PIECE_WR : PIECE_BR;
  for (let i = 0; i < ROOK_OFFSETS.length; i += 1) {
    const offset = ROOK_OFFSETS[i];
    let sq = targetSq + offset;
    while (isOnBoard(sq)) {
      const piece = board[sq];
      if (piece !== EMPTY_SQUARE) {
        if (piece === enemyRook || piece === enemyQueen) attackers.push(sq);
        break;
      }
      sq += offset;
    }
  }

  return attackers;
}

/** Return true iff `color` is in double check (two or more attacking pieces). */
export function isDoubleCheck(pos: EnginePosition, color: CoreColor): boolean {
  const kingSq = pos.getKingSquare(color);
  if (kingSq < 0) return false;
  return getAttackers(pos, kingSq, oppositeColor(color)).length >= 2;
}

// Re-export CorePieceType check helper for convenience when inspecting attackers.
export {CorePieceType};
