/**
 * FIREBRAND — Teacher Evaluation Score Normalisation (Phase F3).
 *
 * Converts raw centipawn and mate scores into unambiguous White-relative scores
 * while preserving the original raw score, original side-to-move perspective,
 * minimax bounds (`exact`, `lowerbound`, `upperbound`), and exact mate-in-N
 * semantics (never converting mate scores into arbitrary centipawn constants).
 */

import type {IntegrationScore} from '../engine/integration';
import type {
  NormalisedWhiteScore,
  ScoreBound,
  ScorePerspective,
  TeacherRawScore,
} from './types';

export function invertBoundForSideFlip(bound: ScoreBound): ScoreBound {
  if (bound === 'lowerbound') return 'upperbound';
  if (bound === 'upperbound') return 'lowerbound';
  return 'exact';
}

export function isValidScoreBound(value: unknown): value is ScoreBound {
  return value === 'exact' || value === 'lowerbound' || value === 'upperbound';
}

export function parseTeacherScoreFromUci(
  score: IntegrationScore | null | undefined,
  perspective: ScorePerspective = 'side_to_move',
): {readonly ok: true; readonly raw: TeacherRawScore} | {readonly ok: false; readonly error: string} {
  if (!score) {
    return {ok: false, error: 'Missing UCI evaluation score.'};
  }
  const bound: ScoreBound = score.bound ?? 'exact';
  if (!isValidScoreBound(bound)) {
    return {ok: false, error: `Unsupported score bound "${String(score.bound)}".`};
  }

  if (score.kind === 'centipawns') {
    if (!Number.isFinite(score.value) || !Number.isInteger(score.value)) {
      return {
        ok: false,
        error: `Invalid centipawn value (${String(score.value)}): expected finite integer.`,
      };
    }
    return {
      ok: true,
      raw: {
        type: 'centipawns',
        centipawns: score.value,
        perspective,
        bound,
      },
    };
  }

  if (score.kind === 'mate') {
    if (!Number.isFinite(score.moves) || !Number.isInteger(score.moves)) {
      return {
        ok: false,
        error: `Invalid mate distance (${String(score.moves)}): expected finite integer.`,
      };
    }
    return {
      ok: true,
      raw: {
        type: 'mate',
        mateInMoves: score.moves,
        perspective,
        bound,
      },
    };
  }

  return {ok: false, error: 'Malformed or unrecognised UCI score payload.'};
}

export function normaliseScoreToWhitePerspective(
  rawScore: TeacherRawScore,
  sideToMove: 'w' | 'b',
):
  | {readonly ok: true; readonly whiteScore: NormalisedWhiteScore}
  | {readonly ok: false; readonly error: string} {
  if (sideToMove !== 'w' && sideToMove !== 'b') {
    return {ok: false, error: `Invalid sideToMove "${String(sideToMove)}".`};
  }
  if (!isValidScoreBound(rawScore.bound)) {
    return {ok: false, error: `Invalid score bound "${String(rawScore.bound)}".`};
  }
  if (rawScore.perspective !== 'side_to_move' && rawScore.perspective !== 'white') {
    return {
      ok: false,
      error: `Ambiguous or unsupported score perspective "${String(rawScore.perspective)}".`,
    };
  }

  const flipNeeded = rawScore.perspective === 'side_to_move' && sideToMove === 'b';

  if (rawScore.type === 'centipawns') {
    if (!Number.isFinite(rawScore.centipawns) || !Number.isInteger(rawScore.centipawns)) {
      return {
        ok: false,
        error: `Invalid centipawn score "${String(rawScore.centipawns)}".`,
      };
    }
    const whiteCp = flipNeeded
      ? rawScore.centipawns === 0
        ? 0
        : -rawScore.centipawns
      : rawScore.centipawns;
    return {
      ok: true,
      whiteScore: {
        type: 'centipawns',
        whiteRelativeCentipawns: whiteCp,
        bound: flipNeeded ? invertBoundForSideFlip(rawScore.bound) : rawScore.bound,
        originalSideToMove: sideToMove,
        originalPerspective: rawScore.perspective,
        originalCentipawns: rawScore.centipawns,
      },
    };
  }

  if (rawScore.type === 'mate') {
    if (!Number.isFinite(rawScore.mateInMoves) || !Number.isInteger(rawScore.mateInMoves)) {
      return {
        ok: false,
        error: `Invalid mate distance "${String(rawScore.mateInMoves)}".`,
      };
    }
    if (rawScore.mateInMoves === 0) {
      return {
        ok: true,
        whiteScore: {
          type: 'mate',
          whiteRelativeMateInMoves: 0,
          matedSide: sideToMove,
          bound: flipNeeded ? invertBoundForSideFlip(rawScore.bound) : rawScore.bound,
          originalSideToMove: sideToMove,
          originalPerspective: rawScore.perspective,
          originalMateInMoves: 0,
        },
      };
    }
    const whiteMate = flipNeeded ? -rawScore.mateInMoves : rawScore.mateInMoves;
    return {
      ok: true,
      whiteScore: {
        type: 'mate',
        whiteRelativeMateInMoves: whiteMate,
        bound: flipNeeded ? invertBoundForSideFlip(rawScore.bound) : rawScore.bound,
        originalSideToMove: sideToMove,
        originalPerspective: rawScore.perspective,
        originalMateInMoves: rawScore.mateInMoves,
      },
    };
  }

  return {ok: false, error: 'Unsupported raw score type.'};
}

/**
 * Determine whether two valid White-relative evaluations of the same position
 * disagree beyond `thresholdCp` (or predict opposite mate winners).
 * Never stores synthetic centipawns back onto records.
 */
export function areWhiteScoresConflicting(
  a: NormalisedWhiteScore,
  b: NormalisedWhiteScore,
  thresholdCp: number = 150,
): boolean {
  if (a.type === 'centipawns' && b.type === 'centipawns') {
    return Math.abs(a.whiteRelativeCentipawns - b.whiteRelativeCentipawns) > thresholdCp;
  }
  if (a.type === 'mate' && b.type === 'mate') {
    if (a.whiteRelativeMateInMoves === 0 && b.whiteRelativeMateInMoves === 0) {
      return a.matedSide !== b.matedSide;
    }
    return Math.sign(a.whiteRelativeMateInMoves) !== Math.sign(b.whiteRelativeMateInMoves);
  }
  // One centipawn score vs one mate score
  const cpScore = a.type === 'centipawns' ? a : b;
  const mateScore = a.type === 'mate' ? a : b;
  if (cpScore.type !== 'centipawns' || mateScore.type !== 'mate') {
    return false;
  }
  const cpSide = cpScore.whiteRelativeCentipawns;
  const mateSide = mateScore.whiteRelativeMateInMoves;
  if (mateSide === 0) return true;
  // Forced mate for White paired with negative/near-zero cp or low cp (< 300cp) is conflicting
  if (mateSide > 0 && cpSide < 300) return true;
  if (mateSide < 0 && cpSide > -300) return true;
  return false;
}
