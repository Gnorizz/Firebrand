/**
 * FIREBRAND — Deterministic Observable Board-State Feature Extractor.
 *
 * Pure TypeScript, browser/Worker-safe helper that computes strictly objective,
 * directly verifiable board geometry features from `FirebrandCore` state.
 *
 * Design guarantees:
 * - Zero fabricated tactical/strategic prose or unverified labels.
 * - Zero dependency on FIREBRAND evaluation weights, PSTs, or search heuristics.
 * - Material balance uses standard piece counting (Q=9, R=5, B=3, N=3, P=1)
 *   for descriptive dataset stratification only.
 */

import type {FirebrandCore} from '../engine/core/FirebrandCore';
import {ALL_SQUARES_0X88, squareFile, squareRank} from '../engine/core/squares';
import {
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  getPieceColor,
  getPieceType,
} from '../engine/core/types';
import type {ObservableBoardFeatures} from './types';

function standardUnitValue(piece: CorePieceType): number {
  switch (piece) {
    case CorePieceType.Pawn:
      return 1;
    case CorePieceType.Knight:
    case CorePieceType.Bishop:
      return 3;
    case CorePieceType.Rook:
      return 5;
    case CorePieceType.Queen:
      return 9;
    default:
      return 0;
  }
}

export function extractObservableBoardFeatures(core: FirebrandCore): ObservableBoardFeatures {
  const snap = core.snapshot();
  const board = snap.board;
  const legalMoveCount = core.getLegalMoves().length;
  const inCheck = core.isInCheck();
  const isDoubleCheck = inCheck ? core.isDoubleCheck() : false;
  const isCheckmate = inCheck && legalMoveCount === 0;
  const isStalemate = !inCheck && legalMoveCount === 0;
  const forcedSingleReply = legalMoveCount === 1;

  const whitePawnsByFile: number[] = Array(8).fill(0);
  const blackPawnsByFile: number[] = Array(8).fill(0);
  const whitePawnFilesAndRanks: {readonly file: number; readonly rank: number}[] = [];
  const blackPawnFilesAndRanks: {readonly file: number; readonly rank: number}[] = [];

  let whiteBishops = 0;
  let blackBishops = 0;
  let whiteLightBishop = false;
  let whiteDarkBishop = false;
  let blackLightBishop = false;
  let blackDarkBishop = false;
  let queens = 0;
  let rooks = 0;
  let minors = 0;
  let pawns = 0;
  let totalPieces = 0;
  let whiteUnits = 0;
  let blackUnits = 0;

  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq = ALL_SQUARES_0X88[i];
    const code = board[sq];
    if (code === EMPTY_SQUARE) continue;

    totalPieces += 1;
    const color = getPieceColor(code);
    const piece = getPieceType(code);
    const file = squareFile(sq);
    const rank = squareRank(sq);
    const units = standardUnitValue(piece);

    if (color === CoreColor.White) whiteUnits += units;
    else blackUnits += units;

    if (piece === CorePieceType.Pawn) {
      pawns += 1;
      if (color === CoreColor.White) {
        whitePawnsByFile[file] += 1;
        whitePawnFilesAndRanks.push({file, rank});
      } else {
        blackPawnsByFile[file] += 1;
        blackPawnFilesAndRanks.push({file, rank});
      }
    } else if (piece === CorePieceType.Bishop) {
      minors += 1;
      const isLight = (file + rank) % 2 === 1;
      if (color === CoreColor.White) {
        whiteBishops += 1;
        if (isLight) whiteLightBishop = true;
        else whiteDarkBishop = true;
      } else {
        blackBishops += 1;
        if (isLight) blackLightBishop = true;
        else blackDarkBishop = true;
      }
    } else if (piece === CorePieceType.Knight) {
      minors += 1;
    } else if (piece === CorePieceType.Rook) {
      rooks += 1;
    } else if (piece === CorePieceType.Queen) {
      queens += 1;
    }
  }

  let openFiles = 0;
  let halfOpenFilesWhite = 0;
  let halfOpenFilesBlack = 0;
  let whiteDoubledPawns = 0;
  let blackDoubledPawns = 0;
  let whiteIsolatedPawns = 0;
  let blackIsolatedPawns = 0;

  for (let f = 0; f < 8; f += 1) {
    const wp = whitePawnsByFile[f];
    const bp = blackPawnsByFile[f];
    if (wp === 0 && bp === 0) openFiles += 1;
    else if (wp === 0 && bp > 0) halfOpenFilesWhite += 1;
    else if (bp === 0 && wp > 0) halfOpenFilesBlack += 1;

    if (wp > 1) whiteDoubledPawns += wp - 1;
    if (bp > 1) blackDoubledPawns += bp - 1;

    const whiteHasAdj =
      (f > 0 && whitePawnsByFile[f - 1] > 0) || (f < 7 && whitePawnsByFile[f + 1] > 0);
    if (wp > 0 && !whiteHasAdj) whiteIsolatedPawns += wp;

    const blackHasAdj =
      (f > 0 && blackPawnsByFile[f - 1] > 0) || (f < 7 && blackPawnsByFile[f + 1] > 0);
    if (bp > 0 && !blackHasAdj) blackIsolatedPawns += bp;
  }

  let whitePassedPawns = 0;
  for (const wp of whitePawnFilesAndRanks) {
    let blockedOrChallenged = false;
    for (const bp of blackPawnFilesAndRanks) {
      if (Math.abs(bp.file - wp.file) <= 1 && bp.rank > wp.rank) {
        blockedOrChallenged = true;
        break;
      }
    }
    if (!blockedOrChallenged) whitePassedPawns += 1;
  }

  let blackPassedPawns = 0;
  for (const bp of blackPawnFilesAndRanks) {
    let blockedOrChallenged = false;
    for (const wp of whitePawnFilesAndRanks) {
      if (Math.abs(wp.file - bp.file) <= 1 && wp.rank < bp.rank) {
        blockedOrChallenged = true;
        break;
      }
    }
    if (!blockedOrChallenged) blackPassedPawns += 1;
  }

  const nonPawnPieces = Math.max(0, totalPieces - pawns - 2); // exclude both kings
  const isOppositeColouredBishops =
    whiteBishops === 1 &&
    blackBishops === 1 &&
    ((whiteLightBishop && blackDarkBishop) || (whiteDarkBishop && blackLightBishop));
  const isPawnEndgame = queens === 0 && rooks === 0 && minors === 0 && pawns > 0;
  const isRookEndgame = queens === 0 && minors === 0 && rooks > 0;

  return {
    classificationOrigin: 'deterministic_board_state',
    ruleVersion: 'firebrand-board-features-v1',
    inCheck,
    isDoubleCheck,
    legalMoveCount,
    forcedSingleReply,
    isCheckmate,
    isStalemate,
    whitePassedPawns,
    blackPassedPawns,
    openFiles,
    halfOpenFilesWhite,
    halfOpenFilesBlack,
    whiteIsolatedPawns,
    blackIsolatedPawns,
    whiteDoubledPawns,
    blackDoubledPawns,
    whiteBishopPair: whiteBishops >= 2,
    blackBishopPair: blackBishops >= 2,
    isOppositeColouredBishops,
    isPawnEndgame,
    isRookEndgame,
    materialBalanceWhiteUnits: whiteUnits - blackUnits,
    totalPieces,
    nonPawnPieces,
  };
}
