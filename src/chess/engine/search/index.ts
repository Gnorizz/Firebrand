/**
 * Public exports for FIREBRAND Stage 3 independent search & evaluation engine.
 * Pure TypeScript — zero React, DOM, browser, network, or chess.js dependencies.
 */

export {
  FirebrandSearchEngine,
  scoreToMateInMoves,
  searchPosition,
} from './search';
export {
  HandcraftedEvaluator,
  createHandcraftedEvaluator,
  defaultEvaluator,
  evaluate,
  evaluateBreakdown,
} from './evaluation';
export {
  DEFAULT_EVAL_WEIGHTS,
  cloneEvalWeights,
  type EvalBishopPairWeights,
  type EvalCenterWeights,
  type EvalDevelopmentWeights,
  type EvalKingSafetyWeights,
  type EvalMobilityWeights,
  type EvalPawnWeights,
  type EvalPstTables,
  type EvalRookWeights,
  type EvalTempoWeights,
  type EvalWeights,
} from './evalWeights';
export {
  DEFAULT_ENDGAME_WEIGHTS,
  classifySpecialEndgame,
  scaleEndgameScore,
  type EvalEndgameWeights,
  type SpecialEndgameKind,
} from './endgame';
export {
  getPstEg,
  getPstMg,
  squareToPstIndex,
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
export {
  MoveOrderingTables,
  pickBestMove,
  scoreMvvLva,
} from './moveOrdering';
export {quiescenceSearch, type QuiescenceState} from './quiescence';
export {
  SEE_ILLEGAL_CAPTURE,
  SEE_PIECE_VALUES,
  getSeePieceValue,
  staticExchangeEvaluation,
  staticExchangeSign,
} from './see';
export {
  STATIC_EVAL_NONE,
  TranspositionTable,
  decodeMateScoreFromTT,
  encodeMateScoreForTT,
  type TTProbeResult,
} from './transpositionTable';
export {
  computeZobristKey,
  getEffectiveEnPassantFile,
  updateZobristAfterMoveInto,
  updateZobristAfterNullMoveInto,
  zobristKeyToHex,
  zobristKeysEqual,
  type MutableZobristKey,
} from './zobrist';
export {
  classifyRepetition,
  countHistoryRepetitions,
  isFiftyMoveClaimable,
  isFiftyMoveRule,
  isInsufficientMaterial,
  isSeventyFiveMoveRule,
  type RepetitionStatus,
} from './draws';
export {
  DEFAULT_TT_SIZE_BITS,
  FIFTY_MOVE_HALF_MOVES,
  MATERIAL_EG,
  MATERIAL_MG,
  MAX_GAME_PHASE,
  MAX_QUIESCENCE_DEPTH,
  MAX_SEARCH_DEPTH,
  MAX_SEARCH_PLY,
  PHASE_WEIGHTS,
  SCORE_DRAW,
  SCORE_INFINITE,
  SCORE_MATE,
  SCORE_MATE_THRESHOLD,
  SEVENTY_FIVE_MOVE_HALF_MOVES,
  TEMPO_BONUS_EG,
  TEMPO_BONUS_MG,
} from './constants';
export {
  BoundType,
  type ClaimableDrawKind,
  type ClockFn,
  type EvaluationBreakdown,
  type EvaluationProfile,
  type EvaluationTermPair,
  type Evaluator,
  type SearchIterationProgress,
  type SearchLimits,
  type SearchOptions,
  type SearchResult,
  type SearchStats,
  type SearchStopReason,
  type ZobristKey,
} from './types';
