/**
 * Deterministic 64-bit Zobrist hashing stored as split unsigned 32-bit halves
 * (hi, lo) for zero-allocation hashing in JavaScript / V8.
 *
 * Distinguishes:
 * - Piece placement (piece code 1..14 x 0x88 square 0..127)
 * - Side to move
 * - Castling rights (all 16 bitmask combinations 0..15)
 * - En passant file (0..7) ONLY when a pseudo-legal en passant capture exists
 *
 * Supports both full recomputation (`computeZobristKey`, used for root/history
 * seeding and independent oracle tests) and O(1) zero-allocation incremental
 * updates (`updateZobristAfterMoveInto`, `updateZobristAfterNullMoveInto`).
 */

import {
  ALL_SQUARES_0X88,
  CoreColor,
  EMPTY_SQUARE,
  MOVE_FLAG_CAPTURE,
  MOVE_FLAG_CASTLE_KING,
  MOVE_FLAG_CASTLE_QUEEN,
  MOVE_FLAG_EN_PASSANT,
  NO_SQUARE,
  PIECE_BP,
  PIECE_BR,
  PIECE_WP,
  PIECE_WR,
  SQ_A1,
  SQ_A8,
  SQ_D1,
  SQ_D8,
  SQ_F1,
  SQ_F8,
  SQ_H1,
  SQ_H8,
  encodePiece,
  moveFlags,
  moveFrom,
  movePiece,
  moveTo,
  squareFile,
} from '../core';
import type {EnginePosition, UndoState} from '../core';
import type {ZobristKey} from './types';

export interface MutableZobristKey {
  hi: number;
  lo: number;
}

/** Deterministic xorshift32 PRNG with a fixed non-zero seed. */
function createHashRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= (state << 13) >>> 0;
    state ^= state >>> 17;
    state ^= (state << 5) >>> 0;
    return state >>> 0;
  };
}

const rng = createHashRng(0x46495245); // "FIRE"

// Piece codes range 0..14 (15 slots) x 128 0x88 squares = 1,920 entries
const TABLE_PIECE_COUNT = 16;
const TABLE_SQ_COUNT = 128;

export const ZOBRIST_PIECE_HI = new Uint32Array(TABLE_PIECE_COUNT * TABLE_SQ_COUNT);
export const ZOBRIST_PIECE_LO = new Uint32Array(TABLE_PIECE_COUNT * TABLE_SQ_COUNT);

for (let p = 1; p < TABLE_PIECE_COUNT; p += 1) {
  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq = ALL_SQUARES_0X88[i];
    const idx = p * TABLE_SQ_COUNT + sq;
    ZOBRIST_PIECE_HI[idx] = rng();
    ZOBRIST_PIECE_LO[idx] = rng();
  }
}

export const ZOBRIST_SIDE_HI = rng();
export const ZOBRIST_SIDE_LO = rng();

export const ZOBRIST_CASTLE_HI = new Uint32Array(16);
export const ZOBRIST_CASTLE_LO = new Uint32Array(16);
for (let i = 0; i < 16; i += 1) {
  ZOBRIST_CASTLE_HI[i] = rng();
  ZOBRIST_CASTLE_LO[i] = rng();
}

export const ZOBRIST_EP_FILE_HI = new Uint32Array(8);
export const ZOBRIST_EP_FILE_LO = new Uint32Array(8);
for (let f = 0; f < 8; f += 1) {
  ZOBRIST_EP_FILE_HI[f] = rng();
  ZOBRIST_EP_FILE_LO[f] = rng();
}

/**
 * Return the en passant file (0..7) if and only if `pos.enPassantSq` is set AND
 * the side to move has a pawn positioned to capture en passant; otherwise -1.
 * Shared by both full recomputation and incremental updates to guarantee exact
 * en passant hashing parity.
 */
export function getEffectiveEnPassantFile(pos: EnginePosition): number {
  const epSq = pos.enPassantSq;
  if (epSq === NO_SQUARE) return -1;
  const board = pos.board;
  const isWhite = pos.sideToMove === CoreColor.White;
  const pawnCode = isWhite ? PIECE_WP : PIECE_BP;
  const leftSq = isWhite ? epSq - 17 : epSq + 15;
  const rightSq = isWhite ? epSq - 15 : epSq + 17;
  if (
    ((leftSq & 0x88) === 0 && board[leftSq] === pawnCode) ||
    ((rightSq & 0x88) === 0 && board[rightSq] === pawnCode)
  ) {
    return squareFile(epSq);
  }
  return -1;
}

/** Compute the full 64-bit split Zobrist hash for `pos` without mutating it. */
export function computeZobristKey(pos: EnginePosition): ZobristKey {
  let hi = 0;
  let lo = 0;
  const board = pos.board;

  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq = ALL_SQUARES_0X88[i];
    const code = board[sq];
    if (code === EMPTY_SQUARE) continue;
    const idx = code * TABLE_SQ_COUNT + sq;
    hi = (hi ^ ZOBRIST_PIECE_HI[idx]) >>> 0;
    lo = (lo ^ ZOBRIST_PIECE_LO[idx]) >>> 0;
  }

  if (pos.sideToMove === CoreColor.Black) {
    hi = (hi ^ ZOBRIST_SIDE_HI) >>> 0;
    lo = (lo ^ ZOBRIST_SIDE_LO) >>> 0;
  }

  const castle = pos.castlingRights & 0x0f;
  hi = (hi ^ ZOBRIST_CASTLE_HI[castle]) >>> 0;
  lo = (lo ^ ZOBRIST_CASTLE_LO[castle]) >>> 0;

  const epFile = getEffectiveEnPassantFile(pos);
  if (epFile >= 0) {
    hi = (hi ^ ZOBRIST_EP_FILE_HI[epFile]) >>> 0;
    lo = (lo ^ ZOBRIST_EP_FILE_LO[epFile]) >>> 0;
  }

  return {hi, lo};
}

/**
 * Incrementally update a split 64-bit Zobrist hash into `out` immediately after
 * calling `makeMove(posAfterMove, move)`.
 *
 * Caller MUST capture `prevEpFile = getEffectiveEnPassantFile(pos)` *before*
 * calling `makeMove` (only non-trivial when `pos.enPassantSq !== NO_SQUARE`).
 * Zero allocations.
 */
export function updateZobristAfterMoveInto(
  out: MutableZobristKey,
  prevHi: number,
  prevLo: number,
  posAfterMove: EnginePosition,
  undo: UndoState,
  prevEpFile: number,
): void {
  let hi = prevHi;
  let lo = prevLo;
  const move = undo.move;
  const from = moveFrom(move);
  const to = moveTo(move);
  const flags = moveFlags(move);
  const movingColor = undo.sideToMove;
  const movingCode = encodePiece(movingColor, movePiece(move));

  // Remove old en passant hash contribution (if any)
  if (prevEpFile >= 0) {
    hi ^= ZOBRIST_EP_FILE_HI[prevEpFile];
    lo ^= ZOBRIST_EP_FILE_LO[prevEpFile];
  }

  // Remove moving piece from origin
  const fromIdx = movingCode * TABLE_SQ_COUNT + from;
  hi ^= ZOBRIST_PIECE_HI[fromIdx];
  lo ^= ZOBRIST_PIECE_LO[fromIdx];

  // Remove captured piece (en passant or regular capture)
  if ((flags & MOVE_FLAG_EN_PASSANT) !== 0) {
    const capSq = movingColor === CoreColor.White ? to - 16 : to + 16;
    const capIdx = undo.capturedPieceCode * TABLE_SQ_COUNT + capSq;
    hi ^= ZOBRIST_PIECE_HI[capIdx];
    lo ^= ZOBRIST_PIECE_LO[capIdx];
  } else if ((flags & MOVE_FLAG_CAPTURE) !== 0) {
    const capIdx = undo.capturedPieceCode * TABLE_SQ_COUNT + to;
    hi ^= ZOBRIST_PIECE_HI[capIdx];
    lo ^= ZOBRIST_PIECE_LO[capIdx];
  }

  // Place moving (or promoted) piece on destination
  const destCode = posAfterMove.board[to];
  const toIdx = destCode * TABLE_SQ_COUNT + to;
  hi ^= ZOBRIST_PIECE_HI[toIdx];
  lo ^= ZOBRIST_PIECE_LO[toIdx];

  // Update castling rook transition
  if ((flags & MOVE_FLAG_CASTLE_KING) !== 0) {
    if (movingColor === CoreColor.White) {
      const h1Idx = PIECE_WR * TABLE_SQ_COUNT + SQ_H1;
      const f1Idx = PIECE_WR * TABLE_SQ_COUNT + SQ_F1;
      hi ^= ZOBRIST_PIECE_HI[h1Idx] ^ ZOBRIST_PIECE_HI[f1Idx];
      lo ^= ZOBRIST_PIECE_LO[h1Idx] ^ ZOBRIST_PIECE_LO[f1Idx];
    } else {
      const h8Idx = PIECE_BR * TABLE_SQ_COUNT + SQ_H8;
      const f8Idx = PIECE_BR * TABLE_SQ_COUNT + SQ_F8;
      hi ^= ZOBRIST_PIECE_HI[h8Idx] ^ ZOBRIST_PIECE_HI[f8Idx];
      lo ^= ZOBRIST_PIECE_LO[h8Idx] ^ ZOBRIST_PIECE_LO[f8Idx];
    }
  } else if ((flags & MOVE_FLAG_CASTLE_QUEEN) !== 0) {
    if (movingColor === CoreColor.White) {
      const a1Idx = PIECE_WR * TABLE_SQ_COUNT + SQ_A1;
      const d1Idx = PIECE_WR * TABLE_SQ_COUNT + SQ_D1;
      hi ^= ZOBRIST_PIECE_HI[a1Idx] ^ ZOBRIST_PIECE_HI[d1Idx];
      lo ^= ZOBRIST_PIECE_LO[a1Idx] ^ ZOBRIST_PIECE_LO[d1Idx];
    } else {
      const a8Idx = PIECE_BR * TABLE_SQ_COUNT + SQ_A8;
      const d8Idx = PIECE_BR * TABLE_SQ_COUNT + SQ_D8;
      hi ^= ZOBRIST_PIECE_HI[a8Idx] ^ ZOBRIST_PIECE_HI[d8Idx];
      lo ^= ZOBRIST_PIECE_LO[a8Idx] ^ ZOBRIST_PIECE_LO[d8Idx];
    }
  }

  // Update castling rights contribution if changed
  const oldCastle = undo.castlingRights & 0x0f;
  const newCastle = posAfterMove.castlingRights & 0x0f;
  if (oldCastle !== newCastle) {
    hi ^= ZOBRIST_CASTLE_HI[oldCastle] ^ ZOBRIST_CASTLE_HI[newCastle];
    lo ^= ZOBRIST_CASTLE_LO[oldCastle] ^ ZOBRIST_CASTLE_LO[newCastle];
  }

  // Flip side to move
  hi ^= ZOBRIST_SIDE_HI;
  lo ^= ZOBRIST_SIDE_LO;

  // Add new en passant hash contribution (if capturable)
  if (posAfterMove.enPassantSq !== NO_SQUARE) {
    const newEpFile = getEffectiveEnPassantFile(posAfterMove);
    if (newEpFile >= 0) {
      hi ^= ZOBRIST_EP_FILE_HI[newEpFile];
      lo ^= ZOBRIST_EP_FILE_LO[newEpFile];
    }
  }

  out.hi = hi >>> 0;
  out.lo = lo >>> 0;
}

/**
 * Incrementally update a split 64-bit Zobrist hash into `out` immediately after
 * calling `makeNullMove(pos)`.
 *
 * Caller MUST capture `prevEpFile = getEffectiveEnPassantFile(pos)` *before*
 * calling `makeNullMove`. Zero allocations.
 */
export function updateZobristAfterNullMoveInto(
  out: MutableZobristKey,
  prevHi: number,
  prevLo: number,
  prevEpFile: number,
): void {
  let hi = prevHi ^ ZOBRIST_SIDE_HI;
  let lo = prevLo ^ ZOBRIST_SIDE_LO;
  if (prevEpFile >= 0) {
    hi ^= ZOBRIST_EP_FILE_HI[prevEpFile];
    lo ^= ZOBRIST_EP_FILE_LO[prevEpFile];
  }
  out.hi = hi >>> 0;
  out.lo = lo >>> 0;
}

export function zobristKeysEqual(a: ZobristKey, b: ZobristKey): boolean {
  return a.hi === b.hi && a.lo === b.lo;
}

export function zobristKeyToHex(key: ZobristKey): string {
  return `${key.hi.toString(16).padStart(8, '0')}${key.lo.toString(16).padStart(8, '0')}`;
}
