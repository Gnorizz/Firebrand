/**
 * Independent pseudo-legal and legal move generation for the 0x88 representation.
 *
 * Zero dependencies on React, DOM, browser APIs, or chess.js.
 */

import {isInCheck, isSquareAttacked} from './attacks';
import {makeMove, unmakeMove} from './makeMove';
import {
  ALL_SQUARES_0X88,
  BISHOP_OFFSETS,
  KING_OFFSETS,
  KNIGHT_OFFSETS,
  ROOK_OFFSETS,
  SQ_A1,
  SQ_A8,
  SQ_B1,
  SQ_B8,
  SQ_C1,
  SQ_C8,
  SQ_D1,
  SQ_D8,
  SQ_E1,
  SQ_E8,
  SQ_F1,
  SQ_F8,
  SQ_G1,
  SQ_G8,
  SQ_H1,
  SQ_H8,
  isOnBoard,
  moveToUci,
  squareRank,
  squareToAlgebraic,
} from './squares';
import {
  CASTLE_BK,
  CASTLE_BQ,
  CASTLE_WK,
  CASTLE_WQ,
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  MOVE_FLAG_CAPTURE,
  MOVE_FLAG_CASTLE_KING,
  MOVE_FLAG_CASTLE_QUEEN,
  MOVE_FLAG_DOUBLE_PUSH,
  MOVE_FLAG_EN_PASSANT,
  MOVE_FLAG_NONE,
  MOVE_FLAG_PROMOTION,
  NO_SQUARE,
  PIECE_BK,
  PIECE_BR,
  PIECE_WK,
  PIECE_WR,
  encodeMove,
  getPieceColor,
  getPieceType,
  isCaptureMove,
  isCastleKingsideMove,
  isCastleQueensideMove,
  isDoublePushMove,
  isEnPassantMove,
  isPromotionMove,
  moveCaptured,
  moveFrom,
  movePiece,
  movePromotion,
  moveTo,
  oppositeColor,
  type DecodedMove,
  type EncodedMove,
} from './types';
import type {EnginePosition} from './position';

const PROMOTION_TYPES: readonly CorePieceType[] = [
  CorePieceType.Queen,
  CorePieceType.Rook,
  CorePieceType.Bishop,
  CorePieceType.Knight,
];

function emitPromotions(
  out: number[] | Int32Array,
  count: number,
  from: number,
  to: number,
  captured: CorePieceType,
  flags: number,
): number {
  let idx = count;
  for (let i = 0; i < PROMOTION_TYPES.length; i += 1) {
    out[idx] = encodeMove(
      from,
      to,
      CorePieceType.Pawn,
      captured,
      PROMOTION_TYPES[i],
      flags | MOVE_FLAG_PROMOTION,
    );
    idx += 1;
  }
  return idx;
}

/**
 * Generate all pseudo-legal moves for the side to move into `out`,
 * returning the number of moves written.
 */
export function generatePseudoLegalMovesInto(
  pos: EnginePosition,
  out: number[] | Int32Array,
): number {
  const board = pos.board;
  const side = pos.sideToMove;
  const enemy = oppositeColor(side);
  const epSq = pos.enPassantSq;
  let count = 0;

  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq = ALL_SQUARES_0X88[i];
    const code = board[sq];
    if (code === EMPTY_SQUARE || getPieceColor(code) !== side) {
      continue;
    }

    const type = getPieceType(code);

    if (type === CorePieceType.Pawn) {
      const rank = squareRank(sq);
      const isWhite = side === CoreColor.White;
      const forward = isWhite ? 16 : -16;
      const startRank = isWhite ? 1 : 6;
      const promoRank = isWhite ? 6 : 1;
      const isPromoMove = rank === promoRank;

      // Single push
      const oneStep = sq + forward;
      if (isOnBoard(oneStep) && board[oneStep] === EMPTY_SQUARE) {
        if (isPromoMove) {
          count = emitPromotions(
            out,
            count,
            sq,
            oneStep,
            CorePieceType.None,
            MOVE_FLAG_NONE,
          );
        } else {
          out[count] = encodeMove(sq, oneStep, CorePieceType.Pawn);
          count += 1;

          // Double push from starting rank
          if (rank === startRank) {
            const twoStep = oneStep + forward;
            if (isOnBoard(twoStep) && board[twoStep] === EMPTY_SQUARE) {
              out[count] = encodeMove(
                sq,
                twoStep,
                CorePieceType.Pawn,
                CorePieceType.None,
                CorePieceType.None,
                MOVE_FLAG_DOUBLE_PUSH,
              );
              count += 1;
            }
          }
        }
      }

      // Diagonal captures & en passant
      const capLeft = isWhite ? 15 : -17;
      const capRight = isWhite ? 17 : -15;
      for (let d = 0; d < 2; d += 1) {
        const target = sq + (d === 0 ? capLeft : capRight);
        if (!isOnBoard(target)) continue;

        const targetCode = board[target];
        if (targetCode !== EMPTY_SQUARE && getPieceColor(targetCode) === enemy) {
          const capType = getPieceType(targetCode);
          if (isPromoMove) {
            count = emitPromotions(
              out,
              count,
              sq,
              target,
              capType,
              MOVE_FLAG_CAPTURE,
            );
          } else {
            out[count] = encodeMove(
              sq,
              target,
              CorePieceType.Pawn,
              capType,
              CorePieceType.None,
              MOVE_FLAG_CAPTURE,
            );
            count += 1;
          }
        } else if (epSq !== NO_SQUARE && target === epSq) {
          out[count] = encodeMove(
            sq,
            target,
            CorePieceType.Pawn,
            CorePieceType.Pawn,
            CorePieceType.None,
            MOVE_FLAG_CAPTURE | MOVE_FLAG_EN_PASSANT,
          );
          count += 1;
        }
      }
      continue;
    }

    if (type === CorePieceType.Knight) {
      for (let d = 0; d < KNIGHT_OFFSETS.length; d += 1) {
        const target = sq + KNIGHT_OFFSETS[d];
        if (!isOnBoard(target)) continue;
        const targetCode = board[target];
        if (targetCode === EMPTY_SQUARE) {
          out[count] = encodeMove(sq, target, CorePieceType.Knight);
          count += 1;
        } else if (getPieceColor(targetCode) === enemy) {
          out[count] = encodeMove(
            sq,
            target,
            CorePieceType.Knight,
            getPieceType(targetCode),
            CorePieceType.None,
            MOVE_FLAG_CAPTURE,
          );
          count += 1;
        }
      }
      continue;
    }

    if (
      type === CorePieceType.Bishop ||
      type === CorePieceType.Rook ||
      type === CorePieceType.Queen
    ) {
      const offsets =
        type === CorePieceType.Bishop
          ? BISHOP_OFFSETS
          : type === CorePieceType.Rook
            ? ROOK_OFFSETS
            : undefined;

      if (offsets) {
        for (let d = 0; d < offsets.length; d += 1) {
          const offset = offsets[d];
          let target = sq + offset;
          while (isOnBoard(target)) {
            const targetCode = board[target];
            if (targetCode === EMPTY_SQUARE) {
              out[count] = encodeMove(sq, target, type);
              count += 1;
            } else {
              if (getPieceColor(targetCode) === enemy) {
                out[count] = encodeMove(
                  sq,
                  target,
                  type,
                  getPieceType(targetCode),
                  CorePieceType.None,
                  MOVE_FLAG_CAPTURE,
                );
                count += 1;
              }
              break;
            }
            target += offset;
          }
        }
      } else {
        // Queen = bishop rays + rook rays
        for (let d = 0; d < KING_OFFSETS.length; d += 1) {
          const offset = KING_OFFSETS[d];
          let target = sq + offset;
          while (isOnBoard(target)) {
            const targetCode = board[target];
            if (targetCode === EMPTY_SQUARE) {
              out[count] = encodeMove(sq, target, CorePieceType.Queen);
              count += 1;
            } else {
              if (getPieceColor(targetCode) === enemy) {
                out[count] = encodeMove(
                  sq,
                  target,
                  CorePieceType.Queen,
                  getPieceType(targetCode),
                  CorePieceType.None,
                  MOVE_FLAG_CAPTURE,
                );
                count += 1;
              }
              break;
            }
            target += offset;
          }
        }
      }
      continue;
    }

    if (type === CorePieceType.King) {
      for (let d = 0; d < KING_OFFSETS.length; d += 1) {
        const target = sq + KING_OFFSETS[d];
        if (!isOnBoard(target)) continue;
        const targetCode = board[target];
        if (targetCode === EMPTY_SQUARE) {
          out[count] = encodeMove(sq, target, CorePieceType.King);
          count += 1;
        } else if (getPieceColor(targetCode) === enemy) {
          out[count] = encodeMove(
            sq,
            target,
            CorePieceType.King,
            getPieceType(targetCode),
            CorePieceType.None,
            MOVE_FLAG_CAPTURE,
          );
          count += 1;
        }
      }

      // Castling generation (verifies rights, empty path, unattacked king & transit squares)
      if (side === CoreColor.White && sq === SQ_E1 && board[SQ_E1] === PIECE_WK) {
        if (
          (pos.castlingRights & CASTLE_WK) !== 0 &&
          board[SQ_H1] === PIECE_WR &&
          board[SQ_F1] === EMPTY_SQUARE &&
          board[SQ_G1] === EMPTY_SQUARE &&
          !isSquareAttacked(pos, SQ_E1, CoreColor.Black) &&
          !isSquareAttacked(pos, SQ_F1, CoreColor.Black) &&
          !isSquareAttacked(pos, SQ_G1, CoreColor.Black)
        ) {
          out[count] = encodeMove(
            SQ_E1,
            SQ_G1,
            CorePieceType.King,
            CorePieceType.None,
            CorePieceType.None,
            MOVE_FLAG_CASTLE_KING,
          );
          count += 1;
        }

        if (
          (pos.castlingRights & CASTLE_WQ) !== 0 &&
          board[SQ_A1] === PIECE_WR &&
          board[SQ_B1] === EMPTY_SQUARE &&
          board[SQ_C1] === EMPTY_SQUARE &&
          board[SQ_D1] === EMPTY_SQUARE &&
          !isSquareAttacked(pos, SQ_E1, CoreColor.Black) &&
          !isSquareAttacked(pos, SQ_D1, CoreColor.Black) &&
          !isSquareAttacked(pos, SQ_C1, CoreColor.Black)
        ) {
          out[count] = encodeMove(
            SQ_E1,
            SQ_C1,
            CorePieceType.King,
            CorePieceType.None,
            CorePieceType.None,
            MOVE_FLAG_CASTLE_QUEEN,
          );
          count += 1;
        }
      } else if (
        side === CoreColor.Black &&
        sq === SQ_E8 &&
        board[SQ_E8] === PIECE_BK
      ) {
        if (
          (pos.castlingRights & CASTLE_BK) !== 0 &&
          board[SQ_H8] === PIECE_BR &&
          board[SQ_F8] === EMPTY_SQUARE &&
          board[SQ_G8] === EMPTY_SQUARE &&
          !isSquareAttacked(pos, SQ_E8, CoreColor.White) &&
          !isSquareAttacked(pos, SQ_F8, CoreColor.White) &&
          !isSquareAttacked(pos, SQ_G8, CoreColor.White)
        ) {
          out[count] = encodeMove(
            SQ_E8,
            SQ_G8,
            CorePieceType.King,
            CorePieceType.None,
            CorePieceType.None,
            MOVE_FLAG_CASTLE_KING,
          );
          count += 1;
        }

        if (
          (pos.castlingRights & CASTLE_BQ) !== 0 &&
          board[SQ_A8] === PIECE_BR &&
          board[SQ_B8] === EMPTY_SQUARE &&
          board[SQ_C8] === EMPTY_SQUARE &&
          board[SQ_D8] === EMPTY_SQUARE &&
          !isSquareAttacked(pos, SQ_E8, CoreColor.White) &&
          !isSquareAttacked(pos, SQ_D8, CoreColor.White) &&
          !isSquareAttacked(pos, SQ_C8, CoreColor.White)
        ) {
          out[count] = encodeMove(
            SQ_E8,
            SQ_C8,
            CorePieceType.King,
            CorePieceType.None,
            CorePieceType.None,
            MOVE_FLAG_CASTLE_QUEEN,
          );
          count += 1;
        }
      }
    }
  }

  return count;
}

/** Return a fresh array of all pseudo-legal encoded moves. */
export function generatePseudoLegalMoves(pos: EnginePosition): EncodedMove[] {
  const moves: EncodedMove[] = [];
  const count = generatePseudoLegalMovesInto(pos, moves);
  moves.length = count;
  return moves;
}

/**
 * Generate all strictly legal moves into `out` (returns count written).
 * Filters out any move leaving the moving side's king in check — accurately
 * covering pins, check evasions, double check, en passant pins, and king moves.
 */
export function generateLegalMovesInto(
  pos: EnginePosition,
  out: number[] | Int32Array,
  scratch?: Int32Array,
): number {
  const pseudo = scratch ?? new Int32Array(256);
  const pseudoCount = generatePseudoLegalMovesInto(pos, pseudo);
  const moverColor = pos.sideToMove;
  let legalCount = 0;

  for (let i = 0; i < pseudoCount; i += 1) {
    const move = pseudo[i];
    makeMove(pos, move);
    const illegal = isInCheck(pos, moverColor);
    unmakeMove(pos);
    if (!illegal) {
      out[legalCount] = move;
      legalCount += 1;
    }
  }

  return legalCount;
}

/** Return a fresh array of all strictly legal encoded moves. */
export function generateLegalMoves(pos: EnginePosition): EncodedMove[] {
  const buffer = new Int32Array(256);
  const count = generateLegalMovesInto(pos, buffer);
  const result: EncodedMove[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    result[i] = buffer[i];
  }
  return result;
}

/** Decode a packed EncodedMove into a structured, human-readable object. */
export function decodeMove(move: EncodedMove): DecodedMove {
  const from = moveFrom(move);
  const to = moveTo(move);
  return {
    encoded: move,
    from,
    to,
    fromAlgebraic: squareToAlgebraic(from),
    toAlgebraic: squareToAlgebraic(to),
    uci: moveToUci(move),
    piece: movePiece(move),
    captured: moveCaptured(move),
    promotion: movePromotion(move),
    isCapture: isCaptureMove(move),
    isEnPassant: isEnPassantMove(move),
    isCastleKingside: isCastleKingsideMove(move),
    isCastleQueenside: isCastleQueensideMove(move),
    isDoublePush: isDoublePushMove(move),
    isPromotion: isPromotionMove(move),
  };
}
