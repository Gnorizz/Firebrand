/**
 * FIREBRAND Stage 3 — Search & Evaluation Types.
 *
 * Pure TypeScript types decoupled from React, browser APIs, and chess.js.
 */

import type {EncodedMove, EnginePosition} from '../core';

/** Split 64-bit Zobrist hash key stored as two unsigned 32-bit integers (zero BigInt GC). */
export interface ZobristKey {
  readonly hi: number;
  readonly lo: number;
}

export enum BoundType {
  None = 0,
  Exact = 1,
  Lower = 2,
  Upper = 3,
}

export interface EvaluationTermPair {
  readonly mg: number;
  readonly eg: number;
  readonly tapered: number;
}

/**
 * Detailed breakdown of static evaluation components from White's perspective
 * plus the final side-to-move score used by negamax search.
 */
export interface EvaluationBreakdown {
  /** Game phase value in [0 (pure endgame), 24 (opening/full middlegame)]. */
  readonly phase: number;
  readonly material: EvaluationTermPair;
  readonly pieceSquare: EvaluationTermPair;
  readonly pawnStructure: EvaluationTermPair;
  readonly mobility: EvaluationTermPair;
  readonly bishopPair: EvaluationTermPair;
  readonly rookActivity: EvaluationTermPair;
  readonly kingSafety: EvaluationTermPair;
  readonly centerAndSpace: EvaluationTermPair;
  readonly development: EvaluationTermPair;
  readonly tempo: EvaluationTermPair;
  /** Final net score from White's perspective (centipawns). */
  readonly totalWhitePerspective: number;
  /** Final net score from the side-to-move perspective (centipawns). */
  readonly totalSideToMove: number;
}

/**
 * Minimal pluggable static position evaluator contract.
 *
 * Score convention:
 * - Units: centipawns (100 = 1 pawn).
 * - `evaluate(pos)` returns the score from the side-to-move perspective
 *   (negamax convention) and must avoid heap allocations in the hot path.
 * - `evaluateBreakdown(pos)` returns component totals from White's perspective
 *   plus `totalSideToMove` and `phase`.
 * - Implementations must never mutate `pos`.
 */
export interface Evaluator {
  readonly id: string;
  evaluate(pos: EnginePosition): number;
  evaluateBreakdown(pos: EnginePosition): EvaluationBreakdown;
}

export type ClockFn = () => number;

export interface SearchLimits {
  /** Maximum iterative-deepening depth in plies (defaults to 4 if no other limit). */
  maxDepth?: number;
  /** Soft/hard elapsed wall-clock limit in milliseconds. */
  maxTimeMs?: number;
  /** Maximum nodes searched (main + quiescence). */
  maxNodes?: number;
}

export interface SearchOptions {
  limits?: SearchLimits;
  /**
   * Optional prior position history (earliest to most recent, NOT required to
   * duplicate the current position) as FEN strings for accurate threefold
   * repetition detection across the real game history.
   */
  historyFens?: readonly string[];
  /** Optional prior Zobrist keys corresponding to earlier game positions. */
  historyKeys?: readonly ZobristKey[];
  /** Optional cancellation check invoked periodically during search. */
  shouldStop?: () => boolean;
  /** Optional injectable millisecond clock for deterministic testing. */
  nowMs?: ClockFn;
  /** Optional callback fired after each FULLY completed iterative-deepening iteration. */
  onIterationComplete?: (progress: SearchIterationProgress) => void;
  /** Optional custom TT size in bits (default 17 -> 131,072 entries). */
  ttSizeBits?: number;
  /** Optional reusable transposition table instance. */
  clearTable?: boolean;
  /** Enable or disable transposition table reads/writes (default true). */
  useTranspositionTable?: boolean;
  /**
   * Optional diagnostic/testing toggle for Late Move Reductions (defaults to `true`).
   * Intended strictly for controlled regression and benchmark comparisons.
   */
  enableLmr?: boolean;
  /**
   * Optional diagnostic/testing toggle for Null-Move Pruning (defaults to `true`).
   * Intended strictly for controlled regression and benchmark comparisons.
   */
  enableNullMovePruning?: boolean;
  /**
   * Optional diagnostic/testing toggle for Futility Pruning (defaults to `true`).
   * Intended strictly for controlled regression and benchmark comparisons.
   */
  enableFutilityPruning?: boolean;
  /**
   * Optional pluggable static evaluator override for this search.
   * Defaults to the engine instance's configured evaluator (baseline handcrafted).
   */
  evaluator?: Evaluator;
}

export type SearchStopReason =
  | 'depth_limit'
  | 'time_limit'
  | 'node_limit'
  | 'cancelled'
  | 'forced_mate'
  | 'no_legal_moves'
  | 'draw';

export interface SearchStats {
  readonly completedDepth: number;
  readonly nodes: number;
  readonly qNodes: number;
  readonly totalNodes: number;
  readonly elapsedMs: number;
  readonly nodesPerSecond: number;
  readonly ttHits: number;
  readonly ttCutoffs: number;
  readonly ttStores: number;
  readonly betaCutoffs: number;
  readonly nullWindowSearches?: number;
  readonly pvsScoutSearches?: number;
  readonly pvsReSearches?: number;
  readonly lmrReductions?: number;
  readonly lmrResearches?: number;
  readonly lmrResearchFailHigh?: number;
  readonly lmrReductionByDepth?: Readonly<Record<number, number>>;
  readonly nullMoveAttempts?: number;
  readonly nullMoveCutoffs?: number;
  readonly nullMoveVerificationSearches?: number;
  readonly nullMoveVerificationFailures?: number;
  readonly nullMoveEligibilityRejections?: number;
  readonly futilityPruningAttempts?: number;
  readonly futilityPrunedMoves?: number;
  readonly futilityPrunedByDepth?: Readonly<Record<number, number>>;
  readonly evalCalls?: number;
  readonly evalCacheHits?: number;
  readonly zobristRecomputations?: number;
  readonly endgameClassifications?: number;
}

export interface SearchIterationProgress {
  readonly depth: number;
  readonly bestMove: EncodedMove;
  readonly bestMoveUci: string;
  readonly scoreCp: number;
  readonly mateIn: number | null;
  readonly pv: readonly EncodedMove[];
  readonly pvUci: readonly string[];
  readonly stats: SearchStats;
}

export type ClaimableDrawKind = 'fifty_move' | 'threefold_repetition';

export interface SearchResult {
  /** Best encoded move found in the last completed iteration, or null if terminal. */
  readonly bestMove: EncodedMove | null;
  /** Best move in coordinate UCI notation (e.g. "e2e4", "e7e8q"), or null if terminal. */
  readonly bestMoveUci: string | null;
  /** Principal variation encoded moves from the last completed iteration. */
  readonly pv: readonly EncodedMove[];
  /** Principal variation moves in coordinate UCI notation. */
  readonly pvUci: readonly string[];
  /** Score from the root side-to-move perspective in centipawns. */
  readonly scoreCp: number;
  /** Mate distance in full moves (+N = mover mates in N, -N = mover gets mated in N), or null. */
  readonly mateIn: number | null;
  /** True iff the root position is automatically game-ending (checkmate, stalemate, insufficient material, 75-move, fivefold). */
  readonly isTerminal: boolean;
  /** True iff the root position is an automatic draw (stalemate, insufficient material, 75-move, fivefold). */
  readonly isAutomaticDraw: boolean;
  /** Claimable draws available at the root position (does NOT terminate search when legal moves exist). */
  readonly claimableDraws: readonly ClaimableDrawKind[];
  /** Detailed terminal classification when applicable. */
  readonly terminalKind:
    | 'none'
    | 'checkmate'
    | 'stalemate'
    | 'draw_insufficient'
    | 'draw_fifty_move'
    | 'draw_seventy_five_move'
    | 'draw_threefold'
    | 'draw_fivefold';
  readonly completedDepth: number;
  readonly stats: SearchStats;
  readonly stoppedReason: SearchStopReason;
}

export interface EvaluationProfile {
  readonly id: string;
  readonly name: string;
  // Reserved for future playing style multipliers in later stages.
  // Stage 3 implements NORMAL (baseline 1.0 weights) only.
}
