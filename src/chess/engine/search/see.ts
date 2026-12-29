/**
 * FIREBRAND Advanced Search Optimisation 01 — Static Exchange Evaluation (SEE).
 *
 * Computes the expected static material outcome (in centipawns, from the
 * side-to-move's perspective) of an exchange sequence initiated by `move` on
 * its destination square, without mutating the caller's EnginePosition.
 *
 * Handles:
 * - Multi-step recapture sequences using the classic swap-list algorithm
 * - Newly revealed sliding x-ray attackers as pieces leave squares
 * - En passant captures (clearing both mover origin and captured pawn square)
 * - Capturing and quiet promotions (including pawn-to-back-rank recaptures)
 * - Pinned attackers (skipped when capture moves off the pin ray to their king)
 * - King captures (never allowing an illegal king capture into check)
 *
 * Pure TypeScript, zero-allocation hot path, zero external dependencies.
 */

import {
  BISHOP_OFFSETS,
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  KING_OFFSETS,
  KNIGHT_OFFSETS,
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
  ROOK_OFFSETS,
  encodePiece,
  getPieceColor,
  getPieceType,
  isCaptureMove,
  isEnPassantMove,
  isOnBoard,
  isPromotionMove,
  moveCaptured,
  moveFrom,
  movePiece,
  movePromotion,
  moveTo,
  oppositeColor,
  squareFile,
  squareRank,
  type EncodedMove,
  type EnginePosition,
} from '../core';
import {MATERIAL_MG} from './constants';

/**
 * Authoritative SEE piece values (centipawns), aligned directly with
 * FIREBRAND's `MATERIAL_MG` evaluation constants.
 */
export const SEE_PIECE_VALUES: Readonly<Record<CorePieceType, number>> = MATERIAL_MG;

/** Sentinel return score when the initial move illegally exposes the mover's king. */
export const SEE_ILLEGAL_CAPTURE = -20_000;

const MAX_SWAP_DEPTH = 32;

// Reusable module-level scratch buffers for zero-allocation SEE evaluation.
const SEE_BOARD = new Int8Array(128);
const SEE_GAIN = new Int32Array(MAX_SWAP_DEPTH);

export function getSeePieceValue(pieceType: CorePieceType): number {
  return SEE_PIECE_VALUES[pieceType] ?? 0;
}

/**
 * Raw attack check on the local `SEE_BOARD`.
 * Matches FIDE/0x88 attack semantics: even a pinned piece still gives check
 * to an enemy king attempting to move onto `targetSq`.
 */
function isSquareAttackedOnSeeBoard(
  board: Int8Array,
  targetSq: number,
  byColor: CoreColor,
): boolean {
  if (!isOnBoard(targetSq)) return false;

  if (byColor === CoreColor.White) {
    const left = targetSq - 17;
    if (isOnBoard(left) && board[left] === PIECE_WP) return true;
    const right = targetSq - 15;
    if (isOnBoard(right) && board[right] === PIECE_WP) return true;
  } else {
    const left = targetSq + 15;
    if (isOnBoard(left) && board[left] === PIECE_BP) return true;
    const right = targetSq + 17;
    if (isOnBoard(right) && board[right] === PIECE_BP) return true;
  }

  const enemyKnight = byColor === CoreColor.White ? PIECE_WN : PIECE_BN;
  for (let i = 0; i < KNIGHT_OFFSETS.length; i += 1) {
    const sq = targetSq + KNIGHT_OFFSETS[i];
    if (isOnBoard(sq) && board[sq] === enemyKnight) return true;
  }

  const enemyKing = byColor === CoreColor.White ? PIECE_WK : PIECE_BK;
  for (let i = 0; i < KING_OFFSETS.length; i += 1) {
    const sq = targetSq + KING_OFFSETS[i];
    if (isOnBoard(sq) && board[sq] === enemyKing) return true;
  }

  const enemyBishop = byColor === CoreColor.White ? PIECE_WB : PIECE_BB;
  const enemyQueen = byColor === CoreColor.White ? PIECE_WQ : PIECE_BQ;
  for (let i = 0; i < BISHOP_OFFSETS.length; i += 1) {
    const offset = BISHOP_OFFSETS[i];
    let sq = targetSq + offset;
    while (isOnBoard(sq)) {
      const code = board[sq];
      if (code !== EMPTY_SQUARE) {
        if (code === enemyBishop || code === enemyQueen) return true;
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
      const code = board[sq];
      if (code !== EMPTY_SQUARE) {
        if (code === enemyRook || code === enemyQueen) return true;
        break;
      }
      sq += offset;
    }
  }

  return false;
}

/**
 * Return true iff a non-king piece of `side` at `fromSq` is absolutely pinned
 * to `kingSq` AND moving to `targetSq` would leave that pin line illegally.
 */
function isPiecePinnedOffRay(
  board: Int8Array,
  kingSq: number,
  side: CoreColor,
  fromSq: number,
  targetSq: number,
): boolean {
  if (kingSq === NO_SQUARE || !isOnBoard(kingSq)) {
    return false;
  }

  const kr = squareRank(kingSq);
  const kf = squareFile(kingSq);
  const fr = squareRank(fromSq);
  const ff = squareFile(fromSq);

  const dr = fr - kr;
  const df = ff - kf;
  const isOrthogonal = dr === 0 || df === 0;
  const isDiagonal = !isOrthogonal && Math.abs(dr) === Math.abs(df);

  if (!isOrthogonal && !isDiagonal) {
    return false;
  }

  const stepR = dr > 0 ? 1 : dr < 0 ? -1 : 0;
  const stepF = df > 0 ? 1 : df < 0 ? -1 : 0;

  // If targetSq lies along the same ray away from kingSq, capturing along the pin line is legal.
  const tr = squareRank(targetSq);
  const tf = squareFile(targetSq);
  const tdr = tr - kr;
  const tdf = tf - kf;
  if (dr * tdf === df * tdr && tdr * stepR + tdf * stepF > 0) {
    return false;
  }

  const step = stepR * 16 + stepF;

  // Check if any blocker stands strictly between kingSq and fromSq
  let sq = kingSq + step;
  while (sq !== fromSq) {
    if (!isOnBoard(sq) || board[sq] !== EMPTY_SQUARE) {
      return false;
    }
    sq += step;
  }

  // Scan past fromSq for an enemy slider along this ray
  const enemy = oppositeColor(side);
  const targetSlider1 = isOrthogonal
    ? encodePiece(enemy, CorePieceType.Rook)
    : encodePiece(enemy, CorePieceType.Bishop);
  const targetSlider2 = encodePiece(enemy, CorePieceType.Queen);

  sq = fromSq + step;
  while (isOnBoard(sq)) {
    const code = board[sq];
    if (code !== EMPTY_SQUARE) {
      return code === targetSlider1 || code === targetSlider2;
    }
    sq += step;
  }

  return false;
}

/**
 * Find the square of the least-valuable legal attacker of `side` targeting
 * `targetSq` on `SEE_BOARD`. Returns NO_SQUARE if none exists.
 */
function findLeastValuableAttacker(
  board: Int8Array,
  targetSq: number,
  side: CoreColor,
  kingSq: number,
): number {
  // 1. Pawns (cost 100)
  if (side === CoreColor.White) {
    const p1 = targetSq - 17;
    if (
      isOnBoard(p1) &&
      board[p1] === PIECE_WP &&
      !isPiecePinnedOffRay(board, kingSq, side, p1, targetSq)
    ) {
      return p1;
    }
    const p2 = targetSq - 15;
    if (
      isOnBoard(p2) &&
      board[p2] === PIECE_WP &&
      !isPiecePinnedOffRay(board, kingSq, side, p2, targetSq)
    ) {
      return p2;
    }
  } else {
    const p1 = targetSq + 15;
    if (
      isOnBoard(p1) &&
      board[p1] === PIECE_BP &&
      !isPiecePinnedOffRay(board, kingSq, side, p1, targetSq)
    ) {
      return p1;
    }
    const p2 = targetSq + 17;
    if (
      isOnBoard(p2) &&
      board[p2] === PIECE_BP &&
      !isPiecePinnedOffRay(board, kingSq, side, p2, targetSq)
    ) {
      return p2;
    }
  }

  // 2. Knights (cost 320)
  const ownKnight = side === CoreColor.White ? PIECE_WN : PIECE_BN;
  for (let i = 0; i < KNIGHT_OFFSETS.length; i += 1) {
    const sq = targetSq + KNIGHT_OFFSETS[i];
    if (
      isOnBoard(sq) &&
      board[sq] === ownKnight &&
      !isPiecePinnedOffRay(board, kingSq, side, sq, targetSq)
    ) {
      return sq;
    }
  }

  // 3. Bishops (cost 335) & diagonal Queens (cost 940 tracked if no Bishop/Rook found)
  const ownBishop = side === CoreColor.White ? PIECE_WB : PIECE_BB;
  const ownQueen = side === CoreColor.White ? PIECE_WQ : PIECE_BQ;
  let validQueenSq = NO_SQUARE;

  for (let i = 0; i < BISHOP_OFFSETS.length; i += 1) {
    const offset = BISHOP_OFFSETS[i];
    let sq = targetSq + offset;
    while (isOnBoard(sq)) {
      const code = board[sq];
      if (code !== EMPTY_SQUARE) {
        if (code === ownBishop) {
          if (!isPiecePinnedOffRay(board, kingSq, side, sq, targetSq)) {
            return sq;
          }
        } else if (code === ownQueen && validQueenSq === NO_SQUARE) {
          if (!isPiecePinnedOffRay(board, kingSq, side, sq, targetSq)) {
            validQueenSq = sq;
          }
        }
        break;
      }
      sq += offset;
    }
  }

  // 4. Rooks (cost 500) & orthogonal Queens
  const ownRook = side === CoreColor.White ? PIECE_WR : PIECE_BR;
  for (let i = 0; i < ROOK_OFFSETS.length; i += 1) {
    const offset = ROOK_OFFSETS[i];
    let sq = targetSq + offset;
    while (isOnBoard(sq)) {
      const code = board[sq];
      if (code !== EMPTY_SQUARE) {
        if (code === ownRook) {
          if (!isPiecePinnedOffRay(board, kingSq, side, sq, targetSq)) {
            return sq;
          }
        } else if (code === ownQueen && validQueenSq === NO_SQUARE) {
          if (!isPiecePinnedOffRay(board, kingSq, side, sq, targetSq)) {
            validQueenSq = sq;
          }
        }
        break;
      }
      sq += offset;
    }
  }

  // 5. Queens (cost 940)
  if (validQueenSq !== NO_SQUARE) {
    return validQueenSq;
  }

  // 6. King — ONLY legal if targetSq is NOT attacked by any remaining enemy piece
  // (after clearing king's origin square so king-retreat x-rays are also checked).
  const ownKing = side === CoreColor.White ? PIECE_WK : PIECE_BK;
  if (kingSq !== NO_SQUARE && isOnBoard(kingSq) && board[kingSq] === ownKing) {
    for (let i = 0; i < KING_OFFSETS.length; i += 1) {
      if (targetSq + KING_OFFSETS[i] === kingSq) {
        board[kingSq] = EMPTY_SQUARE;
        const unsafe = isSquareAttackedOnSeeBoard(
          board,
          targetSq,
          oppositeColor(side),
        );
        board[kingSq] = ownKing;
        if (!unsafe) {
          return kingSq;
        }
        break;
      }
    }
  }

  return NO_SQUARE;
}

/**
 * Evaluate the static material outcome (in centipawns) of `move` on `pos`.
 *
 * Positive values indicate an expected material gain for the moving side;
 * negative values indicate a material loss.
 * Does NOT mutate `pos`.
 */
export function staticExchangeEvaluation(
  pos: EnginePosition,
  move: EncodedMove,
  assumeMoverNotInCheck: boolean = false,
): number {
  const isCapture = isCaptureMove(move);
  const isPromo = isPromotionMove(move);
  if (!isCapture && !isPromo) {
    return 0;
  }

  const from = moveFrom(move);
  const to = moveTo(move);
  if (!isOnBoard(from) || !isOnBoard(to)) {
    return 0;
  }

  const mover = pos.sideToMove;
  const enemy = oppositeColor(mover);
  const movingType = movePiece(move);
  const promoType = isPromo ? movePromotion(move) : CorePieceType.None;
  const isEp = isEnPassantMove(move);

  // Copy board into reusable scratch buffer (0x88 128 bytes)
  SEE_BOARD.set(pos.board);

  let whiteKingSq = pos.whiteKingSq;
  let blackKingSq = pos.blackKingSq;

  let capturedType = CorePieceType.None;
  if (isEp) {
    capturedType = CorePieceType.Pawn;
    const epCapSq = mover === CoreColor.White ? to - 16 : to + 16;
    if (isOnBoard(epCapSq)) {
      SEE_BOARD[epCapSq] = EMPTY_SQUARE;
    }
  } else if (isCapture) {
    const targetCode = SEE_BOARD[to];
    capturedType =
      targetCode !== EMPTY_SQUARE
        ? getPieceType(targetCode)
        : moveCaptured(move);
  }

  const placedType = isPromo ? promoType : movingType;

  // Apply move 0 on the virtual board
  SEE_BOARD[from] = EMPTY_SQUARE;
  SEE_BOARD[to] = encodePiece(mover, placedType);
  if (movingType === CorePieceType.King) {
    if (mover === CoreColor.White) {
      whiteKingSq = to;
    } else {
      blackKingSq = to;
    }
  }

  // Never treat an illegal initial capture (e.g., king capturing defended piece,
  // pinned piece capturing off-ray, or en passant exposing king) as valid.
  const moverKingSqAfter = mover === CoreColor.White ? whiteKingSq : blackKingSq;
  if (moverKingSqAfter !== NO_SQUARE) {
    if (assumeMoverNotInCheck && movingType !== CorePieceType.King && !isEp) {
      if (isPiecePinnedOffRay(SEE_BOARD, moverKingSqAfter, mover, from, to)) {
        return SEE_ILLEGAL_CAPTURE;
      }
    } else if (isSquareAttackedOnSeeBoard(SEE_BOARD, moverKingSqAfter, enemy)) {
      return SEE_ILLEGAL_CAPTURE;
    }
  }

  // Compute move 0 gain (captured piece + promotion material gain)
  const promoGain =
    isPromo && promoType !== CorePieceType.None
      ? SEE_PIECE_VALUES[promoType] - SEE_PIECE_VALUES[CorePieceType.Pawn]
      : 0;
  SEE_GAIN[0] = SEE_PIECE_VALUES[capturedType] + promoGain;

  let pieceValueOnTarget = SEE_PIECE_VALUES[placedType];
  let depth = 1;
  let sideToCapture = enemy;
  const targetRank = squareRank(to);

  while (depth < MAX_SWAP_DEPTH) {
    // Once a king is standing on the target square and survived legality above,
    // it could only have landed there if the enemy had no attackers left, and
    // Kings themselves are never capturable.
    if (getPieceType(SEE_BOARD[to]) === CorePieceType.King) {
      break;
    }

    const sideKingSq =
      sideToCapture === CoreColor.White ? whiteKingSq : blackKingSq;
    const attSq = findLeastValuableAttacker(
      SEE_BOARD,
      to,
      sideToCapture,
      sideKingSq,
    );
    if (attSq === NO_SQUARE) {
      break;
    }

    const attType = getPieceType(SEE_BOARD[attSq]);
    const isPawnPromotion =
      attType === CorePieceType.Pawn &&
      targetRank === (sideToCapture === CoreColor.White ? 7 : 0);

    const nextPieceType = isPawnPromotion ? CorePieceType.Queen : attType;
    const nextPromoGain = isPawnPromotion
      ? SEE_PIECE_VALUES[CorePieceType.Queen] - SEE_PIECE_VALUES[CorePieceType.Pawn]
      : 0;

    SEE_GAIN[depth] = pieceValueOnTarget - SEE_GAIN[depth - 1] + nextPromoGain;

    // If a king makes this recapture, it must be the final capture in the exchange.
    if (attType === CorePieceType.King) {
      depth += 1;
      break;
    }

    SEE_BOARD[attSq] = EMPTY_SQUARE;
    SEE_BOARD[to] = encodePiece(sideToCapture, nextPieceType);
    pieceValueOnTarget = SEE_PIECE_VALUES[nextPieceType];

    sideToCapture = oppositeColor(sideToCapture);
    depth += 1;
  }

  for (let i = depth - 1; i >= 1; i -= 1) {
    SEE_GAIN[i - 1] = -Math.max(-SEE_GAIN[i - 1], SEE_GAIN[i]);
  }

  return SEE_GAIN[0];
}

/**
 * Convenience predicate returning true iff `staticExchangeEvaluation(pos, move) >= threshold`.
 */
export function staticExchangeSign(
  pos: EnginePosition,
  move: EncodedMove,
  threshold: number = 0,
): boolean {
  return staticExchangeEvaluation(pos, move) >= threshold;
}
