/**
 * FIREBRAND — Transparent Board-Feature Game Phase Classifier (Phase E).
 *
 * Classifies chess positions into `'opening'`, `'middlegame'`, `'endgame'`, or
 * `'transitional_uncertain'` strictly from actual board geometry, remaining
 * piece/queen material, minor/rook development, pawn counts, and king presence —
 * never using arbitrary ply-number cutoffs alone.
 *
 * Explicitly labels results `isAutomatedHeuristic: true` so inferred phases are
 * never presented as human-verified annotations.
 */

import {FirebrandCore} from '../engine/core/FirebrandCore';
import {ALL_SQUARES_0X88, squareFile, squareRank} from '../engine/core/squares';
import {
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  getPieceColor,
  getPieceType,
  type PositionSnapshot,
} from '../engine/core/types';
import type {GamePhaseLabel, PhaseClassificationEvidence} from './types';

export interface ClassifiedGamePhase {
  readonly phase: GamePhaseLabel;
  readonly evidence: PhaseClassificationEvidence;
}

export function classifyPositionGamePhase(
  input: PositionSnapshot | string,
): ClassifiedGamePhase {
  const snapshot =
    typeof input === 'string'
      ? FirebrandCore.fromFen(input, {strict: true}).snapshot()
      : input;

  let whiteNonPawnMaterialPoints = 0;
  let blackNonPawnMaterialPoints = 0;
  let queensRemaining = 0;
  let rooksRemaining = 0;
  let minorPiecesRemaining = 0;
  let pawnsRemaining = 0;
  let minorPiecesOnBackRank = 0;
  let rooksOnBackRank = 0;
  let whiteKingAdvanced = false;
  let blackKingAdvanced = false;

  const board = snapshot.board;
  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq = ALL_SQUARES_0X88[i];
    const code = board[sq];
    if (code === EMPTY_SQUARE) continue;

    const color = getPieceColor(code);
    const piece = getPieceType(code);
    const rank = squareRank(sq);
    const file = squareFile(sq);
    const onBackRank = color === CoreColor.White ? rank === 0 : rank === 7;

    if (piece === CorePieceType.Pawn) {
      pawnsRemaining += 1;
      continue;
    }
    if (piece === CorePieceType.King) {
      if (color === CoreColor.White && rank >= 2 && file >= 1 && file <= 6) {
        whiteKingAdvanced = true;
      }
      if (color === CoreColor.Black && rank <= 5 && file >= 1 && file <= 6) {
        blackKingAdvanced = true;
      }
      continue;
    }

    let pts = 0;
    if (piece === CorePieceType.Queen) {
      pts = 9;
      queensRemaining += 1;
    } else if (piece === CorePieceType.Rook) {
      pts = 5;
      rooksRemaining += 1;
      if (onBackRank) rooksOnBackRank += 1;
    } else if (piece === CorePieceType.Bishop || piece === CorePieceType.Knight) {
      pts = 3;
      minorPiecesRemaining += 1;
      if (onBackRank) minorPiecesOnBackRank += 1;
    }

    if (color === CoreColor.White) {
      whiteNonPawnMaterialPoints += pts;
    } else {
      blackNonPawnMaterialPoints += pts;
    }
  }

  const totalNonPawnMaterialPoints = whiteNonPawnMaterialPoints + blackNonPawnMaterialPoints;
  const {phase, reason} = evaluatePhaseRules({
    totalNonPawnMaterialPoints,
    whiteNonPawnMaterialPoints,
    blackNonPawnMaterialPoints,
    queensRemaining,
    rooksRemaining,
    minorPiecesRemaining,
    pawnsRemaining,
    minorPiecesOnBackRank,
    rooksOnBackRank,
    bothKingsAdvanced: whiteKingAdvanced && blackKingAdvanced,
  });

  return {
    phase,
    evidence: {
      isAutomatedHeuristic: true,
      ruleVersion: 'firebrand-phase-heuristic-v1',
      totalNonPawnMaterialPoints,
      whiteNonPawnMaterialPoints,
      blackNonPawnMaterialPoints,
      queensRemaining,
      rooksRemaining,
      minorPiecesRemaining,
      pawnsRemaining,
      minorPiecesOnBackRank,
      rooksOnBackRank,
      reason,
    },
  };
}

function evaluatePhaseRules(f: {
  readonly totalNonPawnMaterialPoints: number;
  readonly whiteNonPawnMaterialPoints: number;
  readonly blackNonPawnMaterialPoints: number;
  readonly queensRemaining: number;
  readonly rooksRemaining: number;
  readonly minorPiecesRemaining: number;
  readonly pawnsRemaining: number;
  readonly minorPiecesOnBackRank: number;
  readonly rooksOnBackRank: number;
  readonly bothKingsAdvanced: boolean;
}): {readonly phase: GamePhaseLabel; readonly reason: string} {
  // 1. Clear Endgame states
  if (
    f.totalNonPawnMaterialPoints <= 13 ||
    (f.queensRemaining === 0 && f.totalNonPawnMaterialPoints <= 16) ||
    (f.queensRemaining === 0 &&
      f.minorPiecesRemaining === 0 &&
      f.rooksRemaining <= 4 &&
      f.totalNonPawnMaterialPoints <= 20) ||
    (f.queensRemaining <= 2 &&
      f.rooksRemaining === 0 &&
      f.minorPiecesRemaining === 0 &&
      f.totalNonPawnMaterialPoints <= 18) ||
    (f.queensRemaining === 0 && f.bothKingsAdvanced && f.totalNonPawnMaterialPoints <= 20)
  ) {
    return {
      phase: 'endgame',
      reason: `Low non-pawn material (${f.totalNonPawnMaterialPoints} pts), ${f.queensRemaining} queen(s), ${f.rooksRemaining} rook(s), ${f.minorPiecesRemaining} minor(s).`,
    };
  }

  // 2. Overlapping / Transitional boundaries (explicitly uncertain rather than forced)
  if (f.queensRemaining === 0 && f.totalNonPawnMaterialPoints > 16) {
    return {
      phase: 'transitional_uncertain',
      reason: `Queens exchanged with substantial remaining piece tension (${f.totalNonPawnMaterialPoints} non-pawn pts, ${f.rooksRemaining} rook(s), ${f.minorPiecesRemaining} minor(s)).`,
    };
  }

  if (f.queensRemaining >= 1 && f.totalNonPawnMaterialPoints <= 24) {
    return {
      phase: 'transitional_uncertain',
      reason: `Reduced-material queen boundary (${f.totalNonPawnMaterialPoints} non-pawn pts, ${f.queensRemaining} queen(s), ${f.rooksRemaining} rook(s), ${f.minorPiecesRemaining} minor(s)).`,
    };
  }

  // 3. Opening states (full/near-full material + undeveloped minor/rook cluster)
  if (
    f.totalNonPawnMaterialPoints >= 48 &&
    f.queensRemaining >= 2 &&
    (f.minorPiecesOnBackRank >= 3 ||
      (f.minorPiecesOnBackRank >= 2 && f.rooksOnBackRank >= 3 && f.pawnsRemaining >= 13))
  ) {
    return {
      phase: 'opening',
      reason: `High non-pawn material (${f.totalNonPawnMaterialPoints} pts, ${f.queensRemaining} queens) with ${f.minorPiecesOnBackRank} undeveloped back-rank minor(s) and ${f.rooksOnBackRank} back-rank rook(s).`,
    };
  }

  // 4. Middlegame
  return {
    phase: 'middlegame',
    reason: `Active piece tension (${f.totalNonPawnMaterialPoints} non-pawn pts, ${f.queensRemaining} queen(s), ${f.minorPiecesOnBackRank} back-rank minor(s)).`,
  };
}
