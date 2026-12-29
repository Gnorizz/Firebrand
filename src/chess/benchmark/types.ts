/**
 * FIREBRAND — Benchmark & Measurement Infrastructure Types (Pure TypeScript).
 *
 * Part of the separate Chess Learning & Neural Evaluation Improvement Programme.
 * This is NOT a numbered stage in FIREBRAND's official roadmap.
 *
 * Pure contracts independent of React, DOM, Node-only APIs, and external engines.
 * Unavailable measurements are explicitly represented as `null` — never invented.
 */

import type {BookSelectionPolicy} from '../book/bookPolicy';
import type {ArenaFailureKind} from '../arena/arenaTypes';
import type {
  IntegrationScore,
  OpeningBookSearchConfig,
} from '../engine/integration';
import type {
  ClaimableDrawKind,
  SearchResult,
  SearchStats,
  SearchStopReason,
} from '../engine/search';
import type {GameStatusInfo, PieceColor} from '../types/chess.types';

export const BENCHMARK_SCHEMA_VERSION = 1 as const;

export type BenchmarkRunKind = 'position_bench' | 'tactical_suite' | 'match';

export type BenchmarkLimitMode =
  | 'fixed_depth'
  | 'fixed_nodes'
  | 'fixed_time'
  | 'mixed';

export type BenchmarkOpeningBookMode =
  | 'book_off'
  | 'book_on'
  | 'repertoire';

export type TestSuiteCategory =
  | 'tactical'
  | 'mate'
  | 'material'
  | 'defensive'
  | 'positional'
  | 'pawn_structure'
  | 'king_safety'
  | 'endgame'
  | 'draw_recognition'
  | 'repetition_fifty_seventy_five'
  | 'special_endgame';

export type MatchOutcomeKind =
  | 'completed'
  | 'drawn'
  | 'abandoned'
  | 'failed'
  | 'unfinished';

export type MatchMode =
  | 'self_play'
  | 'config_vs_config'
  | 'version_vs_version'
  | 'firebrand_vs_uci';

export interface RuntimeContext {
  readonly engineName: string;
  readonly engineVersion: string;
  readonly author: string;
  readonly buildId: string | null;
  readonly runtime: 'browser' | 'worker' | 'node' | 'bun' | 'unknown';
  readonly runtimeVersion: string | null;
  readonly platform: string | null;
  readonly arch: string | null;
  readonly logicalCores: number | null;
  readonly userAgent: string | null;
  readonly capturedAt: string;
  readonly isWarmRun: boolean;
}

export interface BenchmarkSearchConfig {
  readonly limitMode: BenchmarkLimitMode;
  readonly maxDepth: number | null;
  readonly maxNodes: number | null;
  readonly maxTimeMs: number | null;
  readonly ttSizeBits: number;
  readonly useTranspositionTable: boolean;
  readonly clearTable: boolean;
  readonly enableLmr: boolean;
  readonly enableNullMovePruning: boolean;
  readonly enableFutilityPruning: boolean;
  readonly evaluatorId: string;
  readonly evaluatorConfigSummary: string | null;
  readonly openingBookMode: BenchmarkOpeningBookMode;
  readonly openingBook: OpeningBookSearchConfig | null;
  readonly randomSeed: number | null;
  readonly timingRounds: number;
  readonly warmupRounds: number;
}

export interface TimingSummary {
  readonly rounds: number;
  readonly valuesMs: readonly number[];
  readonly medianMs: number;
  readonly meanMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly stdDevMs: number;
  readonly medianNps: number | null;
}

export interface BenchmarkPositionInput {
  readonly id: string;
  readonly label?: string;
  readonly fen: string;
  readonly historyFens?: readonly string[];
  readonly category?: TestSuiteCategory;
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxTimeMs?: number;
}

export interface BenchmarkPositionRecord {
  readonly positionId: string;
  readonly positionLabel: string | null;
  readonly fen: string;
  readonly engineName: string;
  readonly engineVersion: string;
  readonly buildId: string | null;
  readonly searchConfig: BenchmarkSearchConfig;
  readonly evaluatorId: string;
  readonly ttEnabled: boolean;
  readonly ttSizeBits: number;
  readonly openingBookMode: BenchmarkOpeningBookMode;
  readonly openingBookPolicy: BookSelectionPolicy | null;
  readonly randomSeed: number | null;
  readonly requestedDepth: number | null;
  readonly requestedNodes: number | null;
  readonly requestedTimeMs: number | null;
  readonly completedDepth: number | null;
  readonly nodes: number | null;
  readonly qNodes: number | null;
  readonly totalNodes: number | null;
  readonly nodesPerSecond: number | null;
  readonly elapsedMs: number | null;
  readonly timingSummary: TimingSummary | null;
  readonly bestMoveUci: string | null;
  readonly pvUci: readonly string[];
  readonly scoreCp: number | null;
  readonly mateIn: number | null;
  readonly stoppedReason: SearchStopReason | null;
  readonly terminalKind: SearchResult['terminalKind'] | null;
  readonly claimableDraws: readonly ClaimableDrawKind[];
  readonly stats: SearchStats | null;
  readonly errorMessage: string | null;
}

export interface PositionBenchmarkSummary {
  readonly positionCount: number;
  readonly errorCount: number;
  readonly totalNodes: number;
  readonly totalMainNodes: number;
  readonly totalQNodes: number;
  readonly totalElapsedMs: number;
  readonly medianTotalElapsedMs: number | null;
  readonly aggregateNps: number | null;
  readonly avgCompletedDepth: number | null;
  readonly totalTtHits: number;
  readonly totalTtCutoffs: number;
  readonly totalTtStores: number;
  readonly totalEvalCalls: number | null;
  readonly totalEvalCacheHits: number | null;
  readonly totalZobristRecomputations: number | null;
  readonly totalEndgameClassifications: number | null;
  readonly evalCacheHitRate: number | null;
  readonly timingVarianceNote: string | null;
}

export interface BalancedOpeningEntry {
  readonly id: string;
  readonly name: string;
  readonly eco: string;
  readonly startingFen: string;
  readonly movesSummary: string;
  readonly category: 'open' | 'semi_open' | 'closed' | 'indian' | 'flank';
  readonly source: string;
}

export interface EpdEntry {
  readonly id: string;
  readonly fen: string;
  readonly category: TestSuiteCategory;
  readonly description: string;
  /** Expected best moves in SAN or UCI. Empty when no single indisputable answer exists. */
  readonly bestMoves: readonly string[];
  /** Moves to avoid in SAN or UCI. */
  readonly avoidMoves: readonly string[];
  readonly mateInMoves: number | null;
  readonly expectedEvalCp: number | null;
  readonly expectedTerminalKind: SearchResult['terminalKind'] | null;
  readonly expectedClaimableDraw: ClaimableDrawKind | null;
  readonly historyFens: readonly string[];
  readonly eco: string | null;
  readonly comments: readonly string[];
  readonly rawLine: string | null;
  readonly hasTrustedAnswer: boolean;
}

export interface SuitePositionResult {
  readonly entryId: string;
  readonly category: TestSuiteCategory;
  readonly description: string;
  readonly fen: string;
  readonly hasTrustedAnswer: boolean;
  readonly expectedBestMoves: readonly string[];
  readonly expectedAvoidMoves: readonly string[];
  readonly expectedTerminalKind: SearchResult['terminalKind'] | null;
  readonly expectedClaimableDraw: ClaimableDrawKind | null;
  readonly actualBestMoveUci: string | null;
  readonly actualBestMoveSan: string | null;
  readonly actualTerminalKind: SearchResult['terminalKind'] | null;
  readonly actualClaimableDraws: readonly ClaimableDrawKind[];
  readonly solved: boolean | null;
  readonly avoidedMistake: boolean | null;
  readonly completedDepth: number;
  readonly nodes: number;
  readonly qNodes: number;
  readonly totalNodes: number;
  readonly elapsedMs: number;
  readonly nodesPerSecond: number;
  readonly scoreCp: number | null;
  readonly mateIn: number | null;
  readonly pvUci: readonly string[];
  readonly stoppedReason: SearchStopReason;
  readonly errorMessage: string | null;
}

export interface CategorySuiteSummary {
  readonly category: TestSuiteCategory;
  readonly total: number;
  readonly scoredPositions: number;
  readonly solved: number;
  readonly solveRate: number | null;
  readonly totalNodes: number;
  readonly totalElapsedMs: number;
}

export interface TestSuiteSummary {
  readonly suiteName: string;
  readonly totalPositions: number;
  readonly scoredPositions: number;
  readonly solvedCount: number;
  readonly unsolvedCount: number;
  readonly unscoredCount: number;
  readonly errorCount: number;
  readonly solveRate: number | null;
  readonly totalNodes: number;
  readonly totalElapsedMs: number;
  readonly aggregateNps: number | null;
  readonly byCategory: readonly CategorySuiteSummary[];
  readonly disclaimer: string;
}

export interface BenchmarkSideConfig {
  readonly participantId: string;
  readonly label: string;
  readonly engineId: string;
  readonly engineName: string;
  readonly engineVersion: string;
  readonly buildId: string | null;
  readonly protocol: 'internal_direct' | 'internal_worker' | 'uci_external';
  readonly searchConfig: {
    readonly maxDepth?: number;
    readonly maxNodes?: number;
    readonly maxTimeMs?: number;
    readonly ttSizeBits?: number;
    readonly useTranspositionTable?: boolean;
    readonly clearTable?: boolean;
    readonly enableLmr?: boolean;
    readonly enableNullMovePruning?: boolean;
    readonly enableFutilityPruning?: boolean;
    readonly evaluatorId?: string;
    readonly evaluatorConfigSummary?: string | null;
    readonly openingBook?: OpeningBookSearchConfig;
  };
}

export interface BenchmarkMatchConfig {
  readonly matchId?: string;
  readonly name: string;
  readonly mode: MatchMode;
  readonly sideA: BenchmarkSideConfig;
  readonly sideB: BenchmarkSideConfig;
  readonly gameCount: number;
  readonly allowSmallSampleForTesting?: boolean;
  readonly alternateColors: boolean;
  readonly pairOpenings: boolean;
  readonly openingSuite: readonly BalancedOpeningEntry[];
  readonly masterSeed: number;
  readonly openingBookMode: BenchmarkOpeningBookMode;
  readonly openingBookConfig: OpeningBookSearchConfig | null;
  readonly maxPlies: number;
  readonly timeControl:
    | {readonly kind: 'none'}
    | {readonly kind: 'fischer'; readonly baseMs: number; readonly incrementMs: number};
  readonly sprt?: SprtConfig;
  readonly notes?: string;
}

export interface BenchmarkMatchGameRecord {
  readonly gameId: string;
  readonly gameIndex: number;
  readonly pairIndex: number;
  readonly openingId: string;
  readonly openingName: string;
  readonly openingEco: string;
  readonly startingFen: string;
  readonly whiteSide: 'A' | 'B';
  readonly blackSide: 'A' | 'B';
  readonly whiteLabel: string;
  readonly blackLabel: string;
  readonly outcomeKind: MatchOutcomeKind;
  readonly result: GameStatusInfo['result'];
  readonly winnerSide: 'A' | 'B' | 'draw' | null;
  readonly termination: string | null;
  readonly failureKind: ArenaFailureKind | null;
  readonly failureMessage: string | null;
  readonly plyCount: number;
  readonly gameSeed: number;
  readonly whiteBookSeed: number;
  readonly blackBookSeed: number;
  readonly whiteMovesCount: number;
  readonly blackMovesCount: number;
  readonly whiteTotalNodes: number;
  readonly blackTotalNodes: number;
  readonly whiteTotalTimeMs: number;
  readonly blackTotalTimeMs: number;
  readonly bookMovesWhite: number;
  readonly bookMovesBlack: number;
  readonly pgn: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly lastScoreWhitePov: IntegrationScore | null;
}

export interface ColourSplitStats {
  readonly color: PieceColor;
  readonly games: number;
  readonly wins: number;
  readonly draws: number;
  readonly losses: number;
  readonly points: number;
  readonly scorePercentage: number | null;
}

export interface OpeningSplitStats {
  readonly openingId: string;
  readonly openingName: string;
  readonly eco: string;
  readonly games: number;
  readonly winsA: number;
  readonly draws: number;
  readonly lossesA: number;
  readonly pointsA: number;
  readonly scorePercentageA: number | null;
}

export interface ConfidenceInterval {
  readonly confidenceLevel: 0.95;
  readonly lowerScore: number;
  readonly upperScore: number;
  readonly lowerElo: number | null;
  readonly upperElo: number | null;
  readonly marginElo: number | null;
  readonly method: string;
}

export interface EloEstimate {
  readonly available: boolean;
  readonly isOfficialRating: false;
  readonly sampleSize: number;
  readonly rawScore: number | null;
  readonly effectiveScore: number | null;
  readonly isRegularised: boolean;
  readonly isAllDraws: boolean;
  readonly eloDelta: number | null;
  readonly confidenceInterval95: ConfidenceInterval | null;
  readonly pValueTwoSided: number | null;
  readonly statisticallySignificant95: boolean | null;
  readonly smallSampleWarning: boolean;
  readonly uncertaintyLevel: 'none' | 'low' | 'moderate' | 'high' | 'insufficient';
  readonly formula: string;
  readonly note: string;
}

export interface SprtConfig {
  readonly elo0: number;
  readonly elo1: number;
  readonly alpha: number;
  readonly beta: number;
}

export interface SprtResult {
  readonly config: SprtConfig;
  readonly status: 'H1' | 'H0' | 'inconclusive' | 'insufficient_data';
  readonly llr: number;
  readonly lowerBound: number;
  readonly upperBound: number;
  readonly games: number;
  readonly model: string;
  readonly note: string;
}

export interface MatchStatistics {
  readonly sideALabel: string;
  readonly sideBLabel: string;
  readonly totalScheduled: number;
  readonly countedGames: number;
  readonly winsA: number;
  readonly draws: number;
  readonly lossesA: number;
  readonly pointsA: number;
  readonly pointsB: number;
  readonly scorePercentageA: number | null;
  readonly scorePercentageB: number | null;
  readonly abandonedGames: number;
  readonly failedGames: number;
  readonly unfinishedGames: number;
  readonly averageGamePlies: number | null;
  readonly sideAAsWhite: ColourSplitStats;
  readonly sideAAsBlack: ColourSplitStats;
  readonly byOpening: readonly OpeningSplitStats[];
  readonly eloEstimate: EloEstimate;
  readonly sprt: SprtResult | null;
}

export interface BenchmarkMatchResult {
  readonly config: BenchmarkMatchConfig;
  readonly games: readonly BenchmarkMatchGameRecord[];
  readonly stats: MatchStatistics;
  readonly combinedPgn: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly disclaimer: string;
}

export interface BenchmarkSuiteRun {
  readonly schemaVersion: typeof BENCHMARK_SCHEMA_VERSION;
  readonly runId: string;
  readonly label: string;
  readonly kind: BenchmarkRunKind;
  readonly createdAt: string;
  readonly runtime: RuntimeContext;
  readonly searchConfig: BenchmarkSearchConfig | null;
  readonly positionRecords: readonly BenchmarkPositionRecord[];
  readonly positionSummary: PositionBenchmarkSummary | null;
  readonly suiteResults: readonly SuitePositionResult[];
  readonly suiteSummary: TestSuiteSummary | null;
  readonly matchResult: BenchmarkMatchResult | null;
  readonly notes: string | null;
}

export interface MetricDelta {
  readonly baseline: number | null;
  readonly candidate: number | null;
  readonly absoluteDelta: number | null;
  readonly percentDelta: number | null;
}

export interface SearchEfficiencyComparison {
  readonly comparable: boolean;
  readonly comparabilityWarning: string | null;
  readonly sharedPositions: number;
  readonly totalNodes: MetricDelta;
  readonly mainNodes: MetricDelta;
  readonly qNodes: MetricDelta;
  readonly totalElapsedMs: MetricDelta;
  readonly aggregateNps: MetricDelta;
  readonly ttHits: MetricDelta;
  readonly ttCutoffs: MetricDelta;
  readonly evalCalls: MetricDelta;
  readonly evalCacheHits: MetricDelta;
  readonly zobristRecomputations: MetricDelta;
  readonly endgameClassifications: MetricDelta;
}

export interface EvaluationBehaviourComparison {
  readonly sharedPositions: number;
  readonly bestMoveMatches: number;
  readonly bestMoveAgreementPct: number | null;
  readonly meanAbsScoreDiffCp: number | null;
  readonly maxAbsScoreDiffCp: number | null;
  readonly avgCompletedDepthDelta: number | null;
  readonly suiteSolvedDelta: number | null;
  readonly suiteSolveRateDeltaPct: number | null;
  readonly divergingPositions: readonly {
    readonly positionId: string;
    readonly baselineBestMove: string | null;
    readonly candidateBestMove: string | null;
    readonly baselineScoreCp: number | null;
    readonly candidateScoreCp: number | null;
    readonly scoreDiffCp: number | null;
  }[];
}

export interface PlayingStrengthComparison {
  readonly hasMatchData: boolean;
  readonly baselineMatchSummary: MatchStatistics | null;
  readonly candidateMatchSummary: MatchStatistics | null;
  readonly note: string;
}

export interface BenchmarkRunComparison {
  readonly schemaVersion: typeof BENCHMARK_SCHEMA_VERSION;
  readonly baselineRunId: string;
  readonly baselineLabel: string;
  readonly candidateRunId: string;
  readonly candidateLabel: string;
  readonly generatedAt: string;
  /** Kept strictly separate — never merged into a single misleading score. */
  readonly searchEfficiency: SearchEfficiencyComparison;
  readonly evaluationBehaviour: EvaluationBehaviourComparison;
  readonly playingStrength: PlayingStrengthComparison;
  readonly summaryNote: string;
}
