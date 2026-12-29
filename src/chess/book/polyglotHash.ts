/**
 * FIREBRAND — Polyglot Zobrist Hash Implementation.
 *
 * Computes standard 64-bit Polyglot position hashes for opening-book lookups.
 * Follows the canonical Fabien Letouzey Polyglot specification.
 *
 * Verification reference:
 *   Starting position MUST evaluate to 0x463b96181691fc9cn.
 */

import {
  ALL_SQUARES_0X88,
  CASTLE_BK,
  CASTLE_BQ,
  CASTLE_WK,
  CASTLE_WQ,
  CoreColor,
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
  makeSquare,
  squareFile,
  squareRank,
  type EnginePosition,
  type PositionSnapshot,
} from '../engine/core';
import {
  POLYGLOT_CASTLE_OFFSET,
  POLYGLOT_EP_OFFSET,
  POLYGLOT_RANDOM_64,
  POLYGLOT_TURN_OFFSET,
} from './polyglotConstants';

/** Piece code mapping: Black is even (0, 2, 4, 6, 8, 10), White is odd (1, 3, 5, 7, 9, 11). */
const CODE_TO_POLYGLOT_PIECE = new Int8Array(16).fill(-1);
CODE_TO_POLYGLOT_PIECE[PIECE_BP] = 0;
CODE_TO_POLYGLOT_PIECE[PIECE_WP] = 1;
CODE_TO_POLYGLOT_PIECE[PIECE_BN] = 2;
CODE_TO_POLYGLOT_PIECE[PIECE_WN] = 3;
CODE_TO_POLYGLOT_PIECE[PIECE_BB] = 4;
CODE_TO_POLYGLOT_PIECE[PIECE_WB] = 5;
CODE_TO_POLYGLOT_PIECE[PIECE_BR] = 6;
CODE_TO_POLYGLOT_PIECE[PIECE_WR] = 7;
CODE_TO_POLYGLOT_PIECE[PIECE_BQ] = 8;
CODE_TO_POLYGLOT_PIECE[PIECE_WQ] = 9;
CODE_TO_POLYGLOT_PIECE[PIECE_BK] = 10;
CODE_TO_POLYGLOT_PIECE[PIECE_WK] = 11;

/**
 * Compute the 64-bit Polyglot Zobrist hash key for the given `EnginePosition`.
 * Does NOT mutate `pos`.
 */
export function computePolyglotKey(pos: EnginePosition | PositionSnapshot): bigint {
  let hash = 0n;
  const board = pos.board;

  // 1. Piece-square hashing
  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq0x88 = ALL_SQUARES_0X88[i];
    const code = board[sq0x88];
    if (code === EMPTY_SQUARE) continue;

    const pieceIdx = CODE_TO_POLYGLOT_PIECE[code];
    if (pieceIdx < 0) continue;

    // Polyglot square: rank * 8 + file (a1=0 .. h8=63)
    const rank = squareRank(sq0x88);
    const file = squareFile(sq0x88);
    const sq64 = (rank << 3) | file;

    const randIdx = pieceIdx * 64 + sq64;
    hash ^= POLYGLOT_RANDOM_64[randIdx];
  }

  // 2. Castling rights
  const castling = pos.castlingRights;
  if ((castling & CASTLE_WK) !== 0) {
    hash ^= POLYGLOT_RANDOM_64[POLYGLOT_CASTLE_OFFSET];
  }
  if ((castling & CASTLE_WQ) !== 0) {
    hash ^= POLYGLOT_RANDOM_64[POLYGLOT_CASTLE_OFFSET + 1];
  }
  if ((castling & CASTLE_BK) !== 0) {
    hash ^= POLYGLOT_RANDOM_64[POLYGLOT_CASTLE_OFFSET + 2];
  }
  if ((castling & CASTLE_BQ) !== 0) {
    hash ^= POLYGLOT_RANDOM_64[POLYGLOT_CASTLE_OFFSET + 3];
  }

  // 3. En passant file: only hashed if an opposing pawn is positioned to capture it
  const epSq = pos.enPassantSq;
  if (epSq !== NO_SQUARE && epSq >= 0) {
    const epFile = squareFile(epSq);
    const epRank = squareRank(epSq);
    let canCaptureEp = false;

    if (pos.sideToMove === CoreColor.White && epRank === 5) {
      // White to move, EP target on rank 6 (epRank=5). White pawn must be on rank 5 (rank=4) adjacent.
      if (epFile > 0 && board[makeSquare(4, epFile - 1)] === PIECE_WP) {
        canCaptureEp = true;
      } else if (epFile < 7 && board[makeSquare(4, epFile + 1)] === PIECE_WP) {
        canCaptureEp = true;
      }
    } else if (pos.sideToMove === CoreColor.Black && epRank === 2) {
      // Black to move, EP target on rank 3 (epRank=2). Black pawn must be on rank 4 (rank=3) adjacent.
      if (epFile > 0 && board[makeSquare(3, epFile - 1)] === PIECE_BP) {
        canCaptureEp = true;
      } else if (epFile < 7 && board[makeSquare(3, epFile + 1)] === PIECE_BP) {
        canCaptureEp = true;
      }
    }

    if (canCaptureEp) {
      hash ^= POLYGLOT_RANDOM_64[POLYGLOT_EP_OFFSET + epFile];
    }
  }

  // 4. Turn flag: hashed only if White is to move
  if (pos.sideToMove === CoreColor.White) {
    hash ^= POLYGLOT_RANDOM_64[POLYGLOT_TURN_OFFSET];
  }

  return hash;
}
