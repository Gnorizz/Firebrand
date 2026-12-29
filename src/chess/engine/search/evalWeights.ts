/**
 * FIREBRAND — Structured Evaluation Weights Configuration.
 *
 * Behaviour-preserving foundation for the separate Chess Learning & Neural
 * Evaluation Improvement Programme. Contains every handcrafted evaluation
 * constant used by FIREBRAND's baseline tapered static evaluator, with exact
 * unmodified numeric values, table contents, orientations, and score
 * conventions.
 *
 * Note: TypedArray fields are kept as `readonly` views in `DEFAULT_EVAL_WEIGHTS`
 * without calling `Object.freeze()` on them (JavaScript throws TypeError when
 * freezing typed array instances with elements). Call `cloneEvalWeights()` when
 * creating an isolated copy for offline tuning or experiments.
 */

import {CorePieceType} from '../core';
import {
  MATERIAL_EG,
  MATERIAL_MG,
  MAX_GAME_PHASE,
  PHASE_WEIGHTS,
  TEMPO_BONUS_EG,
  TEMPO_BONUS_MG,
} from './constants';
import {DEFAULT_ENDGAME_WEIGHTS, type EvalEndgameWeights} from './endgame';
import {
  PST_BISHOP_EG,
  PST_BISHOP_MG,
  PST_KING_EG,
  PST_KING_MG,
  PST_KNIGHT_EG,
  PST_KNIGHT_MG,
  PST_PAWN_EG,
  PST_PAWN_MG,
  PST_QUEEN_EG,
  PST_QUEEN_MG,
  PST_ROOK_EG,
  PST_ROOK_MG,
} from './pst';

export interface EvalPstTables {
  readonly pawnMg: Readonly<Int16Array>;
  readonly pawnEg: Readonly<Int16Array>;
  readonly knightMg: Readonly<Int16Array>;
  readonly knightEg: Readonly<Int16Array>;
  readonly bishopMg: Readonly<Int16Array>;
  readonly bishopEg: Readonly<Int16Array>;
  readonly rookMg: Readonly<Int16Array>;
  readonly rookEg: Readonly<Int16Array>;
  readonly queenMg: Readonly<Int16Array>;
  readonly queenEg: Readonly<Int16Array>;
  readonly kingMg: Readonly<Int16Array>;
  readonly kingEg: Readonly<Int16Array>;
}

export interface EvalBishopPairWeights {
  readonly mg: number;
  readonly eg: number;
}

export interface EvalPawnWeights {
  readonly doubledMg: number;
  readonly doubledEg: number;
  readonly isolatedMg: number;
  readonly isolatedEg: number;
  readonly backwardMg: number;
  readonly backwardEg: number;
  readonly protectedMg: number;
  readonly protectedEg: number;
  readonly connectedPassedMg: number;
  readonly connectedPassedEg: number;
  /** Indexed by relative rank (0 = home rank .. 7 = promotion rank). */
  readonly passedMg: readonly number[];
  /** Indexed by relative rank (0 = home rank .. 7 = promotion rank). */
  readonly passedEg: readonly number[];
}

export interface EvalRookWeights {
  readonly openFileMg: number;
  readonly openFileEg: number;
  readonly semiOpenFileMg: number;
  readonly semiOpenFileEg: number;
  readonly seventhRankMg: number;
  readonly seventhRankEg: number;
}

export interface EvalMobilityWeights {
  readonly knightMg: number;
  readonly knightEg: number;
  readonly knightOffset: number;
  /** MG extended-center target bonus per reachable knight square in c3-f6. */
  readonly knightCenterMg: number;
  readonly bishopMg: number;
  readonly bishopEg: number;
  readonly bishopOffset: number;
  readonly rookMg: number;
  readonly rookEg: number;
  readonly rookOffset: number;
  readonly queenMg: number;
  readonly queenEg: number;
  readonly queenOffset: number;
}

export interface EvalKingSafetyWeights {
  readonly shieldPawnCloseMg: number;
  readonly shieldPawnFarMg: number;
  readonly openFilePenaltyMg: number;
  readonly semiOpenFilePenaltyMg: number;
  /** Attacking piece weights inside enemy 3x3 king zone (indexed by CorePieceType). */
  readonly zoneAttackWeights: Readonly<Record<CorePieceType, number>>;
  /** Linear multiplier when exactly 1 piece attacks the enemy king zone (MG). */
  readonly attackSingleMultiplierMg: number;
  /** Quadratic factor (`units^2 * factor`) when >= 2 pieces attack the enemy king zone (MG). */
  readonly attackMultiFactorMg: number;
  /** Cap on multi-attacker king-zone attack bonus/penalty (MG). */
  readonly attackMaxMg: number;
}

export interface EvalCenterWeights {
  readonly pawnMg: number;
  readonly pawnEg: number;
  readonly extendedSpaceMg: number;
}

export interface EvalDevelopmentWeights {
  readonly minorUndevelopedPenaltyMg: number;
}

export interface EvalTempoWeights {
  readonly mg: number;
  readonly eg: number;
}

/**
 * Complete immutable configuration of every handcrafted evaluation weight and
 * table used by FIREBRAND's baseline evaluator.
 */
export interface EvalWeights {
  readonly id: string;
  readonly maxGamePhase: number;
  readonly phaseWeights: Readonly<Record<CorePieceType, number>>;
  readonly materialMg: Readonly<Record<CorePieceType, number>>;
  readonly materialEg: Readonly<Record<CorePieceType, number>>;
  readonly pst: EvalPstTables;
  readonly bishopPair: EvalBishopPairWeights;
  readonly pawn: EvalPawnWeights;
  readonly rook: EvalRookWeights;
  readonly mobility: EvalMobilityWeights;
  readonly kingSafety: EvalKingSafetyWeights;
  readonly center: EvalCenterWeights;
  readonly development: EvalDevelopmentWeights;
  readonly tempo: EvalTempoWeights;
  readonly endgame: EvalEndgameWeights;
}

/**
 * Baseline FIREBRAND evaluation weights — exact unmodified numeric values from
 * `constants.ts`, `pst.ts`, `evaluation.ts`, and `endgame.ts`.
 */
export const DEFAULT_EVAL_WEIGHTS: EvalWeights = Object.freeze({
  id: 'firebrand-baseline-v1',
  maxGamePhase: MAX_GAME_PHASE,
  phaseWeights: Object.freeze({...PHASE_WEIGHTS}),
  materialMg: Object.freeze({...MATERIAL_MG}),
  materialEg: Object.freeze({...MATERIAL_EG}),
  pst: Object.freeze({
    pawnMg: PST_PAWN_MG,
    pawnEg: PST_PAWN_EG,
    knightMg: PST_KNIGHT_MG,
    knightEg: PST_KNIGHT_EG,
    bishopMg: PST_BISHOP_MG,
    bishopEg: PST_BISHOP_EG,
    rookMg: PST_ROOK_MG,
    rookEg: PST_ROOK_EG,
    queenMg: PST_QUEEN_MG,
    queenEg: PST_QUEEN_EG,
    kingMg: PST_KING_MG,
    kingEg: PST_KING_EG,
  }),
  bishopPair: Object.freeze({
    mg: 35,
    eg: 50,
  }),
  pawn: Object.freeze({
    doubledMg: -12,
    doubledEg: -18,
    isolatedMg: -14,
    isolatedEg: -16,
    backwardMg: -10,
    backwardEg: -10,
    protectedMg: 6,
    protectedEg: 8,
    connectedPassedMg: 16,
    connectedPassedEg: 26,
    passedMg: Object.freeze([0, 6, 12, 22, 40, 68, 110, 0]),
    passedEg: Object.freeze([0, 12, 22, 38, 66, 110, 175, 0]),
  }),
  rook: Object.freeze({
    openFileMg: 22,
    openFileEg: 16,
    semiOpenFileMg: 12,
    semiOpenFileEg: 8,
    seventhRankMg: 20,
    seventhRankEg: 32,
  }),
  mobility: Object.freeze({
    knightMg: 4,
    knightEg: 4,
    knightOffset: 4,
    knightCenterMg: 1,
    bishopMg: 4,
    bishopEg: 5,
    bishopOffset: 6,
    rookMg: 2,
    rookEg: 4,
    rookOffset: 7,
    queenMg: 1,
    queenEg: 2,
    queenOffset: 12,
  }),
  kingSafety: Object.freeze({
    shieldPawnCloseMg: 12,
    shieldPawnFarMg: 6,
    openFilePenaltyMg: -18,
    semiOpenFilePenaltyMg: -9,
    zoneAttackWeights: Object.freeze({
      [CorePieceType.None]: 0,
      [CorePieceType.Pawn]: 0,
      [CorePieceType.Knight]: 2,
      [CorePieceType.Bishop]: 2,
      [CorePieceType.Rook]: 3,
      [CorePieceType.Queen]: 5,
      [CorePieceType.King]: 0,
    }),
    attackSingleMultiplierMg: 3,
    attackMultiFactorMg: 2,
    attackMaxMg: 180,
  }),
  center: Object.freeze({
    pawnMg: 14,
    pawnEg: 6,
    extendedSpaceMg: 4,
  }),
  development: Object.freeze({
    minorUndevelopedPenaltyMg: -12,
  }),
  tempo: Object.freeze({
    mg: TEMPO_BONUS_MG,
    eg: TEMPO_BONUS_EG,
  }),
  endgame: DEFAULT_ENDGAME_WEIGHTS,
});

/**
 * Create an isolated deep copy of an `EvalWeights` object (including all PST
 * Int16Arrays and passed-pawn arrays). Intended for offline tuning and tests —
 * never called in the search or evaluation hot path.
 */
export function cloneEvalWeights(
  weights: EvalWeights = DEFAULT_EVAL_WEIGHTS,
): EvalWeights {
  return Object.freeze({
    id: weights.id,
    maxGamePhase: weights.maxGamePhase,
    phaseWeights: Object.freeze({...weights.phaseWeights}),
    materialMg: Object.freeze({...weights.materialMg}),
    materialEg: Object.freeze({...weights.materialEg}),
    pst: Object.freeze({
      pawnMg: new Int16Array(weights.pst.pawnMg),
      pawnEg: new Int16Array(weights.pst.pawnEg),
      knightMg: new Int16Array(weights.pst.knightMg),
      knightEg: new Int16Array(weights.pst.knightEg),
      bishopMg: new Int16Array(weights.pst.bishopMg),
      bishopEg: new Int16Array(weights.pst.bishopEg),
      rookMg: new Int16Array(weights.pst.rookMg),
      rookEg: new Int16Array(weights.pst.rookEg),
      queenMg: new Int16Array(weights.pst.queenMg),
      queenEg: new Int16Array(weights.pst.queenEg),
      kingMg: new Int16Array(weights.pst.kingMg),
      kingEg: new Int16Array(weights.pst.kingEg),
    }),
    bishopPair: Object.freeze({...weights.bishopPair}),
    pawn: Object.freeze({
      ...weights.pawn,
      passedMg: Object.freeze([...weights.pawn.passedMg]),
      passedEg: Object.freeze([...weights.pawn.passedEg]),
    }),
    rook: Object.freeze({...weights.rook}),
    mobility: Object.freeze({...weights.mobility}),
    kingSafety: Object.freeze({
      ...weights.kingSafety,
      zoneAttackWeights: Object.freeze({...weights.kingSafety.zoneAttackWeights}),
    }),
    center: Object.freeze({...weights.center}),
    development: Object.freeze({...weights.development}),
    tempo: Object.freeze({...weights.tempo}),
    endgame: Object.freeze({...weights.endgame}),
  });
}
