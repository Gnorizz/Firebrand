/**
 * FIREBRAND — Reproducible Position Benchmark & Test Suite Runner.
 *
 * Pure TypeScript compatible with browser main thread, Web Workers, Node.js,
 * and Bun. Never invents unavailable metrics (missing fields are `null`).
 *
 * Features:
 * - Frozen default benchmark suite covering opening, middlegame, quiet, tactic,
 *   and special endgame positions.
 * - Fixed-depth, fixed-node, and fixed-time modes.
 * - Cold-start vs warmed-up measurements with multi-round timing summaries
 *   (median, mean, min, max, standard deviation).
 * - Isolated `FirebrandSearchEngine` execution (never contaminates gameplay).
 * - Optional `EngineSearchSession` mode for browser Worker-backed verification.
 * - Reusable EPD/multi-category test suite runner distinguishing trusted answers
 *   from subjective positional probes.
 */

import {FIREBRAND_ENGINE_INFO, type EngineSearchSession} from '../engine/integration';
import {
  DEFAULT_TT_SIZE_BITS,
  FirebrandSearchEngine,
  defaultEvaluator,
  type ClockFn,
  type Evaluator,
} from '../engine/search';
import {validateFenString} from '../notation/FenService';
import {DEFAULT_TEST_SUITE_POSITIONS, resolveMoveTokenToUci, resolveUciToSan} from './epd';
import {roundTo} from './stats';
import {
  BENCHMARK_SCHEMA_VERSION,
  type BenchmarkLimitMode,
  type BenchmarkPositionInput,
  type BenchmarkPositionRecord,
  type BenchmarkSearchConfig,
  type BenchmarkSuiteRun,
  type CategorySuiteSummary,
  type EpdEntry,
  type PositionBenchmarkSummary,
  type RuntimeContext,
  type SuitePositionResult,
  type TestSuiteCategory,
  type TestSuiteSummary,
  type TimingSummary,
} from './types';

export const DEFAULT_BENCHMARK_POSITIONS: readonly BenchmarkPositionInput[] = [
  {
    id: 'start',
    label: 'Starting position',
    fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    maxDepth: 5,
  },
  {
    id: 'kiwipete',
    label: 'Kiwipete tactical middlegame',
    fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
    maxDepth: 4,
  },
  {
    id: 'italian',
    label: 'Italian Game (Giuoco Piano)',
    fen: 'r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 4 7',
    maxDepth: 5,
  },
  {
    id: 'sicilian_najdorf',
    label: 'Sicilian Najdorf',
    fen: 'rnbqkb1r/1p2pppp/p2p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R w KQkq - 0 6',
    maxDepth: 5,
  },
  {
    id: 'middlegame_attack',
    label: 'Sharp middlegame attack',
    fen: 'r1bqk2r/pp2bppp/2n1pn2/2pp4/3P1B2/2NBPN2/PPP2PPP/R2QK2R w KQkq - 4 7',
    maxDepth: 4,
  },
  {
    id: 'quiet_structure',
    label: 'Quiet closed structure',
    fen: 'r2q1rk1/pp2bppp/2n1pn2/2pp4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 w - - 0 9',
    maxDepth: 5,
  },
  {
    id: 'endgame_kp',
    label: 'King and pawn endgame',
    fen: '8/5pk1/6p1/3P4/4K3/8/2P5/8 w - - 0 40',
    maxDepth: 6,
  },
  {
    id: 'endgame_rook',
    label: 'Rook endgame',
    fen: '8/8/3k1pp1/3p4/p2P4/P4PP1/4RK2/4r3 w - - 0 40',
    maxDepth: 5,
  },
  {
    id: 'endgame_2n_vs_k',
    label: 'Two knights vs king (special)',
    fen: '8/8/8/4k3/8/2N1N3/8/4K3 w - - 0 1',
    maxDepth: 5,
  },
  {
    id: 'endgame_wrong_b',
    label: 'Wrong-coloured bishop (special)',
    fen: '7k/8/5K2/8/7P/8/8/4B3 b - - 0 1',
    maxDepth: 5,
  },
];

let runCounter = 0;
export function createBenchmarkRunId(prefix = 'bench'): string {
  runCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${runCounter}`;
}

/**
 * Capture honest runtime/hardware metadata available in the current host.
 * Missing attributes are explicitly `null` — never invented.
 */
export function captureRuntimeContext(options?: {
  readonly buildId?: string | null;
  readonly isWarmRun?: boolean;
}): RuntimeContext {
  let runtime: RuntimeContext['runtime'] = 'unknown';
  let runtimeVersion: string | null = null;
  let platform: string | null = null;
  let arch: string | null = null;
  let logicalCores: number | null = null;
  let userAgent: string | null = null;

  const g = globalThis as {
    process?: {
      versions?: {node?: string; bun?: string};
      platform?: string;
      arch?: string;
    };
    navigator?: {hardwareConcurrency?: number; userAgent?: string};
    window?: unknown;
    WorkerGlobalScope?: unknown;
    importScripts?: unknown;
  };

  if (g.process?.versions?.bun) {
    runtime = 'bun';
    runtimeVersion = g.process.versions.bun;
    platform = g.process.platform ?? null;
    arch = g.process.arch ?? null;
  } else if (g.process?.versions?.node) {
    runtime = 'node';
    runtimeVersion = g.process.versions.node;
    platform = g.process.platform ?? null;
    arch = g.process.arch ?? null;
  } else if (typeof g.importScripts === 'function') {
    runtime = 'worker';
  } else if (typeof g.window !== 'undefined') {
    runtime = 'browser';
  }

  if (typeof g.navigator?.hardwareConcurrency === 'number') {
    logicalCores = g.navigator.hardwareConcurrency;
  }
  if (typeof g.navigator?.userAgent === 'string') {
    userAgent = g.navigator.userAgent;
  }

  return {
    engineName: FIREBRAND_ENGINE_INFO.name,
    engineVersion: FIREBRAND_ENGINE_INFO.version,
    author: FIREBRAND_ENGINE_INFO.author,
    buildId: options?.buildId ?? null,
    runtime,
    runtimeVersion,
    platform,
    arch,
    logicalCores,
    userAgent,
    capturedAt: new Date().toISOString(),
    isWarmRun: options?.isWarmRun ?? false,
  };
}

export function computeTimingSummary(
  valuesMs: readonly number[],
  totalNodes: number | null,
): TimingSummary {
  if (valuesMs.length === 0) {
    return {
      rounds: 0,
      valuesMs: [],
      medianMs: 0,
      meanMs: 0,
      minMs: 0,
      maxMs: 0,
      stdDevMs: 0,
      medianNps: null,
    };
  }
  const sorted = [...valuesMs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianMs =
    sorted.length % 2 === 1
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const meanMs = sum / sorted.length;
  const variance =
    sorted.reduce((acc, v) => acc + Math.pow(v - meanMs, 2), 0) / sorted.length;
  const stdDevMs = Math.sqrt(variance);
  const medianNps =
    totalNodes !== null && medianMs > 0
      ? Math.round((totalNodes * 1000) / medianMs)
      : null;

  return {
    rounds: sorted.length,
    valuesMs: valuesMs.map((v) => roundTo(v, 3)),
    medianMs: roundTo(medianMs, 3),
    meanMs: roundTo(meanMs, 3),
    minMs: roundTo(sorted[0], 3),
    maxMs: roundTo(sorted[sorted.length - 1], 3),
    stdDevMs: roundTo(stdDevMs, 3),
    medianNps,
  };
}

function inferLimitMode(params: {
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxTimeMs?: number;
  readonly positions?: readonly BenchmarkPositionInput[];
}): BenchmarkLimitMode {
  const hasDepth = params.maxDepth !== undefined;
  const hasNodes = params.maxNodes !== undefined;
  const hasTime = params.maxTimeMs !== undefined;
  const count = (hasDepth ? 1 : 0) + (hasNodes ? 1 : 0) + (hasTime ? 1 : 0);
  if (count === 1) {
    if (hasDepth) return 'fixed_depth';
    if (hasNodes) return 'fixed_nodes';
    return 'fixed_time';
  }
  if (count === 0 && params.positions && params.positions.length > 0) {
    const allDepthOnly = params.positions.every(
      (p) => p.maxDepth !== undefined && p.maxNodes === undefined && p.maxTimeMs === undefined,
    );
    if (allDepthOnly) return 'fixed_depth';
    const allNodesOnly = params.positions.every(
      (p) => p.maxNodes !== undefined && p.maxDepth === undefined && p.maxTimeMs === undefined,
    );
    if (allNodesOnly) return 'fixed_nodes';
    const allTimeOnly = params.positions.every(
      (p) => p.maxTimeMs !== undefined && p.maxDepth === undefined && p.maxNodes === undefined,
    );
    if (allTimeOnly) return 'fixed_time';
  }
  return 'mixed';
}

export interface RunPositionBenchmarkOptions {
  readonly label?: string;
  readonly runId?: string;
  readonly buildId?: string | null;
  readonly positions?: readonly BenchmarkPositionInput[];
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxTimeMs?: number;
  readonly ttSizeBits?: number;
  readonly useTranspositionTable?: boolean;
  readonly clearTableBetweenPositions?: boolean;
  readonly enableLmr?: boolean;
  readonly enableNullMovePruning?: boolean;
  readonly enableFutilityPruning?: boolean;
  readonly evaluator?: Evaluator;
  readonly evaluatorConfigSummary?: string | null;
  readonly randomSeed?: number | null;
  readonly timingRounds?: number;
  readonly warmupRounds?: number;
  readonly nowMs?: ClockFn;
  readonly notes?: string | null;
}

export function summarisePositionRecords(
  records: readonly BenchmarkPositionRecord[],
): PositionBenchmarkSummary {
  let errorCount = 0;
  let totalNodes = 0;
  let totalMainNodes = 0;
  let totalQNodes = 0;
  let totalElapsedMs = 0;
  let totalTtHits = 0;
  let totalTtCutoffs = 0;
  let totalTtStores = 0;
  let evalCallsSum = 0;
  let evalCallsSeen = false;
  let evalCacheHitsSum = 0;
  let evalCacheHitsSeen = false;
  let zobristSum = 0;
  let zobristSeen = false;
  let endgameSum = 0;
  let endgameSeen = false;
  let depthSum = 0;
  let depthCount = 0;
  let maxRoundSpread = 0;
  let roundCount = 0;

  for (const r of records) {
    if (r.errorMessage !== null) {
      errorCount += 1;
      continue;
    }
    totalNodes += r.totalNodes ?? 0;
    totalMainNodes += r.nodes ?? 0;
    totalQNodes += r.qNodes ?? 0;
    totalElapsedMs += r.elapsedMs ?? 0;
    if (r.completedDepth !== null) {
      depthSum += r.completedDepth;
      depthCount += 1;
    }
    if (r.timingSummary && r.timingSummary.rounds > 1) {
      roundCount = Math.max(roundCount, r.timingSummary.rounds);
      if (r.timingSummary.medianMs > 0) {
        const relSpread =
          (r.timingSummary.maxMs - r.timingSummary.minMs) / r.timingSummary.medianMs;
        maxRoundSpread = Math.max(maxRoundSpread, relSpread);
      }
    }
    if (r.stats) {
      totalTtHits += r.stats.ttHits;
      totalTtCutoffs += r.stats.ttCutoffs;
      totalTtStores += r.stats.ttStores;
      if (r.stats.evalCalls !== undefined) {
        evalCallsSum += r.stats.evalCalls;
        evalCallsSeen = true;
      }
      if (r.stats.evalCacheHits !== undefined) {
        evalCacheHitsSum += r.stats.evalCacheHits;
        evalCacheHitsSeen = true;
      }
      if (r.stats.zobristRecomputations !== undefined) {
        zobristSum += r.stats.zobristRecomputations;
        zobristSeen = true;
      }
      if (r.stats.endgameClassifications !== undefined) {
        endgameSum += r.stats.endgameClassifications;
        endgameSeen = true;
      }
    }
  }

  const totalEvalProbes = evalCallsSum + evalCacheHitsSum;
  const aggregateNps =
    totalElapsedMs > 0 ? Math.round((totalNodes * 1000) / totalElapsedMs) : null;

  return {
    positionCount: records.length,
    errorCount,
    totalNodes,
    totalMainNodes,
    totalQNodes,
    totalElapsedMs: roundTo(totalElapsedMs, 3),
    medianTotalElapsedMs: roundTo(totalElapsedMs, 3),
    aggregateNps,
    avgCompletedDepth: depthCount > 0 ? roundTo(depthSum / depthCount, 2) : null,
    totalTtHits,
    totalTtCutoffs,
    totalTtStores,
    totalEvalCalls: evalCallsSeen ? evalCallsSum : null,
    totalEvalCacheHits: evalCacheHitsSeen ? evalCacheHitsSum : null,
    totalZobristRecomputations: zobristSeen ? zobristSum : null,
    totalEndgameClassifications: endgameSeen ? endgameSum : null,
    evalCacheHitRate:
      evalCallsSeen && evalCacheHitsSeen && totalEvalProbes > 0
        ? roundTo((evalCacheHitsSum / totalEvalProbes) * 100, 2)
        : null,
    timingVarianceNote:
      roundCount > 1
        ? `Multi-round timing (${roundCount} rounds/position); max relative min–max spread: ${(maxRoundSpread * 100).toFixed(1)}%.`
        : 'Single timing round (no multi-round variance measured).',
  };
}

/**
 * Execute a deterministic, reproducible benchmark across a fixed set of positions
 * using isolated `FirebrandSearchEngine` instances (zero shared gameplay state).
 */
export function runPositionBenchmark(
  options: RunPositionBenchmarkOptions = {},
): BenchmarkSuiteRun {
  const positions = options.positions ?? DEFAULT_BENCHMARK_POSITIONS;
  const ttSizeBits = options.ttSizeBits ?? DEFAULT_TT_SIZE_BITS;
  const useTranspositionTable = options.useTranspositionTable ?? true;
  const clearTableBetweenPositions = options.clearTableBetweenPositions ?? true;
  const enableLmr = options.enableLmr ?? true;
  const enableNullMovePruning = options.enableNullMovePruning ?? true;
  const enableFutilityPruning = options.enableFutilityPruning ?? true;
  const evaluator = options.evaluator ?? defaultEvaluator;
  const timingRounds = Math.max(1, Math.trunc(options.timingRounds ?? 1));
  const warmupRounds = Math.max(0, Math.trunc(options.warmupRounds ?? 0));

  const searchConfig: BenchmarkSearchConfig = {
    limitMode: inferLimitMode({
      maxDepth: options.maxDepth,
      maxNodes: options.maxNodes,
      maxTimeMs: options.maxTimeMs,
      positions,
    }),
    maxDepth: options.maxDepth ?? null,
    maxNodes: options.maxNodes ?? null,
    maxTimeMs: options.maxTimeMs ?? null,
    ttSizeBits,
    useTranspositionTable,
    clearTable: clearTableBetweenPositions,
    enableLmr,
    enableNullMovePruning,
    enableFutilityPruning,
    evaluatorId: evaluator.id,
    evaluatorConfigSummary: options.evaluatorConfigSummary ?? null,
    openingBookMode: 'book_off',
    openingBook: null,
    randomSeed: options.randomSeed ?? null,
    timingRounds,
    warmupRounds,
  };

  const runtime = captureRuntimeContext({
    buildId: options.buildId ?? null,
    isWarmRun: warmupRounds > 0,
  });

  const engine = new FirebrandSearchEngine(ttSizeBits, evaluator);
  const records: BenchmarkPositionRecord[] = [];

  for (const pos of positions) {
    const requestedDepth = options.maxDepth ?? pos.maxDepth ?? (options.maxNodes === undefined && options.maxTimeMs === undefined ? 4 : undefined);
    const requestedNodes = options.maxNodes ?? pos.maxNodes;
    const requestedTimeMs = options.maxTimeMs ?? pos.maxTimeMs;

    const fenCheck = validateFenString(pos.fen);
    if (!fenCheck.valid || !fenCheck.normalizedFen) {
      records.push({
        positionId: pos.id,
        positionLabel: pos.label ?? null,
        fen: pos.fen,
        engineName: FIREBRAND_ENGINE_INFO.name,
        engineVersion: FIREBRAND_ENGINE_INFO.version,
        buildId: options.buildId ?? null,
        searchConfig,
        evaluatorId: evaluator.id,
        ttEnabled: useTranspositionTable,
        ttSizeBits,
        openingBookMode: 'book_off',
        openingBookPolicy: null,
        randomSeed: options.randomSeed ?? null,
        requestedDepth: requestedDepth ?? null,
        requestedNodes: requestedNodes ?? null,
        requestedTimeMs: requestedTimeMs ?? null,
        completedDepth: null,
        nodes: null,
        qNodes: null,
        totalNodes: null,
        nodesPerSecond: null,
        elapsedMs: null,
        timingSummary: null,
        bestMoveUci: null,
        pvUci: [],
        scoreCp: null,
        mateIn: null,
        stoppedReason: null,
        terminalKind: null,
        claimableDraws: [],
        stats: null,
        errorMessage: fenCheck.error ?? 'Invalid FEN position.',
      });
      continue;
    }

    const searchOpts = {
      limits: {
        maxDepth: requestedDepth,
        maxNodes: requestedNodes,
        maxTimeMs: requestedTimeMs,
      },
      historyFens: pos.historyFens,
      clearTable: clearTableBetweenPositions,
      useTranspositionTable,
      enableLmr,
      enableNullMovePruning,
      enableFutilityPruning,
      nowMs: options.nowMs,
    };

    try {
      for (let w = 0; w < warmupRounds; w += 1) {
        engine.searchFen(fenCheck.normalizedFen, searchOpts);
      }

      const timesMs: number[] = [];
      let lastResult = engine.searchFen(fenCheck.normalizedFen, searchOpts);
      timesMs.push(lastResult.stats.elapsedMs);

      for (let r = 1; r < timingRounds; r += 1) {
        lastResult = engine.searchFen(fenCheck.normalizedFen, searchOpts);
        timesMs.push(lastResult.stats.elapsedMs);
      }

      const timingSummary = computeTimingSummary(timesMs, lastResult.stats.totalNodes);
      const effectiveElapsedMs = timingSummary.medianMs;
      const effectiveNps =
        effectiveElapsedMs > 0
          ? Math.round((lastResult.stats.totalNodes * 1000) / effectiveElapsedMs)
          : lastResult.stats.nodesPerSecond;

      records.push({
        positionId: pos.id,
        positionLabel: pos.label ?? null,
        fen: fenCheck.normalizedFen,
        engineName: FIREBRAND_ENGINE_INFO.name,
        engineVersion: FIREBRAND_ENGINE_INFO.version,
        buildId: options.buildId ?? null,
        searchConfig,
        evaluatorId: evaluator.id,
        ttEnabled: useTranspositionTable,
        ttSizeBits,
        openingBookMode: 'book_off',
        openingBookPolicy: null,
        randomSeed: options.randomSeed ?? null,
        requestedDepth: requestedDepth ?? null,
        requestedNodes: requestedNodes ?? null,
        requestedTimeMs: requestedTimeMs ?? null,
        completedDepth: lastResult.completedDepth,
        nodes: lastResult.stats.nodes,
        qNodes: lastResult.stats.qNodes,
        totalNodes: lastResult.stats.totalNodes,
        nodesPerSecond: effectiveNps,
        elapsedMs: effectiveElapsedMs,
        timingSummary,
        bestMoveUci: lastResult.bestMoveUci,
        pvUci: [...lastResult.pvUci],
        scoreCp: lastResult.scoreCp,
        mateIn: lastResult.mateIn,
        stoppedReason: lastResult.stoppedReason,
        terminalKind: lastResult.terminalKind,
        claimableDraws: [...lastResult.claimableDraws],
        stats: lastResult.stats,
        errorMessage: null,
      });
    } catch (error) {
      records.push({
        positionId: pos.id,
        positionLabel: pos.label ?? null,
        fen: fenCheck.normalizedFen,
        engineName: FIREBRAND_ENGINE_INFO.name,
        engineVersion: FIREBRAND_ENGINE_INFO.version,
        buildId: options.buildId ?? null,
        searchConfig,
        evaluatorId: evaluator.id,
        ttEnabled: useTranspositionTable,
        ttSizeBits,
        openingBookMode: 'book_off',
        openingBookPolicy: null,
        randomSeed: options.randomSeed ?? null,
        requestedDepth: requestedDepth ?? null,
        requestedNodes: requestedNodes ?? null,
        requestedTimeMs: requestedTimeMs ?? null,
        completedDepth: null,
        nodes: null,
        qNodes: null,
        totalNodes: null,
        nodesPerSecond: null,
        elapsedMs: null,
        timingSummary: null,
        bestMoveUci: null,
        pvUci: [],
        scoreCp: null,
        mateIn: null,
        stoppedReason: null,
        terminalKind: null,
        claimableDraws: [],
        stats: null,
        errorMessage: error instanceof Error ? error.message : 'Unexpected benchmark search error.',
      });
    }
  }

  return {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    runId: options.runId ?? createBenchmarkRunId('pos-bench'),
    label: options.label ?? `Position benchmark (${positions.length} positions)`,
    kind: 'position_bench',
    createdAt: new Date().toISOString(),
    runtime,
    searchConfig,
    positionRecords: records,
    positionSummary: summarisePositionRecords(records),
    suiteResults: [],
    suiteSummary: null,
    matchResult: null,
    notes: options.notes ?? null,
  };
}

/**
 * Execute a position benchmark via an existing `EngineSearchSession` (supports
 * isolated browser Web Workers without blocking the UI thread).
 * Note: SearchStats fields not exposed across the worker diagnostics boundary
 * are faithfully recorded as `null` rather than invented.
 */
export async function runWorkerPositionBenchmark(options: {
  readonly session: EngineSearchSession;
  readonly label?: string;
  readonly runId?: string;
  readonly positions?: readonly BenchmarkPositionInput[];
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxTimeMs?: number;
  readonly useTranspositionTable?: boolean;
  readonly onProgress?: (completed: number, total: number, positionId: string) => void;
}): Promise<BenchmarkSuiteRun> {
  const positions = options.positions ?? DEFAULT_BENCHMARK_POSITIONS;
  const useTT = options.useTranspositionTable ?? true;

  await options.session.initialize();
  const runtime = captureRuntimeContext({
    isWarmRun: false,
  });

  const searchConfig: BenchmarkSearchConfig = {
    limitMode: inferLimitMode({
      maxDepth: options.maxDepth,
      maxNodes: options.maxNodes,
      maxTimeMs: options.maxTimeMs,
      positions,
    }),
    maxDepth: options.maxDepth ?? null,
    maxNodes: options.maxNodes ?? null,
    maxTimeMs: options.maxTimeMs ?? null,
    ttSizeBits: DEFAULT_TT_SIZE_BITS,
    useTranspositionTable: useTT,
    clearTable: true,
    enableLmr: true,
    enableNullMovePruning: true,
    enableFutilityPruning: true,
    evaluatorId: 'handcrafted-default',
    evaluatorConfigSummary: null,
    openingBookMode: 'book_off',
    openingBook: null,
    randomSeed: null,
    timingRounds: 1,
    warmupRounds: 0,
  };

  const records: BenchmarkPositionRecord[] = [];
  for (let i = 0; i < positions.length; i += 1) {
    const pos = positions[i];
    const requestedDepth = options.maxDepth ?? pos.maxDepth ?? (options.maxNodes === undefined && options.maxTimeMs === undefined ? 4 : undefined);
    const requestedNodes = options.maxNodes ?? pos.maxNodes;
    const requestedTimeMs = options.maxTimeMs ?? pos.maxTimeMs;

    options.session.notifyNewGame(pos.fen);
    const res = await options.session.startSearch({
      fen: pos.fen,
      historyFens: pos.historyFens,
      config: {
        maxDepth: requestedDepth,
        maxNodes: requestedNodes,
        maxTimeMs: requestedTimeMs,
        clearTable: true,
        useTranspositionTable: useTT,
        openingBook: {enabled: false},
      },
    });

    if (!res.ok) {
      records.push({
        positionId: pos.id,
        positionLabel: pos.label ?? null,
        fen: pos.fen,
        engineName: FIREBRAND_ENGINE_INFO.name,
        engineVersion: FIREBRAND_ENGINE_INFO.version,
        buildId: null,
        searchConfig,
        evaluatorId: 'handcrafted-default',
        ttEnabled: useTT,
        ttSizeBits: DEFAULT_TT_SIZE_BITS,
        openingBookMode: 'book_off',
        openingBookPolicy: null,
        randomSeed: null,
        requestedDepth: requestedDepth ?? null,
        requestedNodes: requestedNodes ?? null,
        requestedTimeMs: requestedTimeMs ?? null,
        completedDepth: null,
        nodes: null,
        qNodes: null,
        totalNodes: null,
        nodesPerSecond: null,
        elapsedMs: null,
        timingSummary: null,
        bestMoveUci: null,
        pvUci: [],
        scoreCp: null,
        mateIn: null,
        stoppedReason: null,
        terminalKind: null,
        claimableDraws: [],
        stats: null,
        errorMessage: res.errorMessage,
      });
    } else {
      const d = res.diagnostics;
      records.push({
        positionId: pos.id,
        positionLabel: pos.label ?? null,
        fen: pos.fen,
        engineName: FIREBRAND_ENGINE_INFO.name,
        engineVersion: FIREBRAND_ENGINE_INFO.version,
        buildId: null,
        searchConfig,
        evaluatorId: 'handcrafted-default',
        ttEnabled: useTT,
        ttSizeBits: DEFAULT_TT_SIZE_BITS,
        openingBookMode: 'book_off',
        openingBookPolicy: null,
        randomSeed: null,
        requestedDepth: requestedDepth ?? null,
        requestedNodes: requestedNodes ?? null,
        requestedTimeMs: requestedTimeMs ?? null,
        completedDepth: d.completedDepth,
        nodes: d.nodes,
        qNodes: d.qNodes,
        totalNodes: d.totalNodes,
        nodesPerSecond: d.nodesPerSecond,
        elapsedMs: d.elapsedMs,
        timingSummary: computeTimingSummary([d.elapsedMs], d.totalNodes),
        bestMoveUci: res.bestMoveUci,
        pvUci: [...d.pvUci],
        scoreCp: d.score.kind === 'centipawns' ? d.score.value : null,
        mateIn: d.score.kind === 'mate' ? d.score.moves : null,
        stoppedReason: d.stoppedReason,
        terminalKind: d.terminalKind,
        claimableDraws: [...d.claimableDraws],
        stats: {
          completedDepth: d.completedDepth,
          nodes: d.nodes,
          qNodes: d.qNodes,
          totalNodes: d.totalNodes,
          elapsedMs: d.elapsedMs,
          nodesPerSecond: d.nodesPerSecond,
          ttHits: d.ttStats.hits,
          ttCutoffs: d.ttStats.cutoffs,
          ttStores: d.ttStats.stores,
          betaCutoffs: d.betaCutoffs,
        },
        errorMessage: null,
      });
    }
    options.onProgress?.(i + 1, positions.length, pos.id);
  }

  return {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    runId: options.runId ?? createBenchmarkRunId('worker-bench'),
    label: options.label ?? `Worker benchmark (${positions.length} positions)`,
    kind: 'position_bench',
    createdAt: new Date().toISOString(),
    runtime: {
      ...runtime,
      runtime: options.session.isUsingWorker() ? 'worker' : runtime.runtime,
    },
    searchConfig,
    positionRecords: records,
    positionSummary: summarisePositionRecords(records),
    suiteResults: [],
    suiteSummary: null,
    matchResult: null,
    notes: 'Executed via EngineSearchSession (cache-hygiene sub-counters omitted if not exposed by worker diagnostics).',
  };
}

export interface RunTacticalSuiteOptions {
  readonly suiteName?: string;
  readonly entries?: readonly EpdEntry[];
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxTimeMs?: number;
  readonly ttSizeBits?: number;
  readonly useTranspositionTable?: boolean;
  readonly evaluator?: Evaluator;
  readonly nowMs?: ClockFn;
  readonly runId?: string;
  readonly label?: string;
  readonly notes?: string | null;
}

/**
 * Run a structured tactical/positional/endgame/draw-rule test suite against an
 * isolated `FirebrandSearchEngine`. Clearly separates tactical-suite solve rates
 * from overall playing strength.
 */
export function runTacticalSuite(
  options: RunTacticalSuiteOptions = {},
): BenchmarkSuiteRun {
  const entries = options.entries ?? DEFAULT_TEST_SUITE_POSITIONS;
  const suiteName = options.suiteName ?? 'FIREBRAND Default Multi-Category Suite';
  const ttSizeBits = options.ttSizeBits ?? DEFAULT_TT_SIZE_BITS;
  const useTranspositionTable = options.useTranspositionTable ?? true;
  const evaluator = options.evaluator ?? defaultEvaluator;
  const maxDepth = options.maxDepth ?? (options.maxNodes === undefined && options.maxTimeMs === undefined ? 4 : undefined);

  const searchConfig: BenchmarkSearchConfig = {
    limitMode: inferLimitMode({
      maxDepth,
      maxNodes: options.maxNodes,
      maxTimeMs: options.maxTimeMs,
    }),
    maxDepth: maxDepth ?? null,
    maxNodes: options.maxNodes ?? null,
    maxTimeMs: options.maxTimeMs ?? null,
    ttSizeBits,
    useTranspositionTable,
    clearTable: true,
    enableLmr: true,
    enableNullMovePruning: true,
    enableFutilityPruning: true,
    evaluatorId: evaluator.id,
    evaluatorConfigSummary: null,
    openingBookMode: 'book_off',
    openingBook: null,
    randomSeed: null,
    timingRounds: 1,
    warmupRounds: 0,
  };

  const engine = new FirebrandSearchEngine(ttSizeBits, evaluator);
  const results: SuitePositionResult[] = [];

  for (const entry of entries) {
    try {
      const searchResult = engine.searchFen(entry.fen, {
        limits: {
          maxDepth,
          maxNodes: options.maxNodes,
          maxTimeMs: options.maxTimeMs,
        },
        historyFens: entry.historyFens.length > 0 ? entry.historyFens : undefined,
        clearTable: true,
        useTranspositionTable,
        nowMs: options.nowMs,
      });

      const actualBestUci = searchResult.bestMoveUci;
      const actualBestSan = resolveUciToSan(entry.fen, actualBestUci);

      const expectedBmUcis = entry.bestMoves
        .map((m) => resolveMoveTokenToUci(entry.fen, m))
        .filter((m): m is string => m !== null);
      const expectedAmUcis = entry.avoidMoves
        .map((m) => resolveMoveTokenToUci(entry.fen, m))
        .filter((m): m is string => m !== null);

      let solved: boolean | null = null;
      let avoidedMistake: boolean | null = null;

      if (expectedAmUcis.length > 0) {
        avoidedMistake = actualBestUci === null || !expectedAmUcis.includes(actualBestUci);
      }

      if (entry.expectedTerminalKind !== null) {
        solved = searchResult.terminalKind === entry.expectedTerminalKind;
      } else if (entry.expectedClaimableDraw !== null) {
        solved = searchResult.claimableDraws.includes(entry.expectedClaimableDraw);
      } else if (expectedBmUcis.length > 0) {
        const bmHit = actualBestUci !== null && expectedBmUcis.includes(actualBestUci);
        solved = avoidedMistake === null ? bmHit : bmHit && avoidedMistake;
      } else if (avoidedMistake !== null) {
        solved = avoidedMistake;
      }

      results.push({
        entryId: entry.id,
        category: entry.category,
        description: entry.description,
        fen: entry.fen,
        hasTrustedAnswer: entry.hasTrustedAnswer,
        expectedBestMoves: entry.bestMoves,
        expectedAvoidMoves: entry.avoidMoves,
        expectedTerminalKind: entry.expectedTerminalKind,
        expectedClaimableDraw: entry.expectedClaimableDraw,
        actualBestMoveUci: actualBestUci,
        actualBestMoveSan: actualBestSan,
        actualTerminalKind: searchResult.terminalKind,
        actualClaimableDraws: [...searchResult.claimableDraws],
        solved,
        avoidedMistake,
        completedDepth: searchResult.completedDepth,
        nodes: searchResult.stats.nodes,
        qNodes: searchResult.stats.qNodes,
        totalNodes: searchResult.stats.totalNodes,
        elapsedMs: searchResult.stats.elapsedMs,
        nodesPerSecond: searchResult.stats.nodesPerSecond,
        scoreCp: searchResult.scoreCp,
        mateIn: searchResult.mateIn,
        pvUci: [...searchResult.pvUci],
        stoppedReason: searchResult.stoppedReason,
        errorMessage: null,
      });
    } catch (error) {
      results.push({
        entryId: entry.id,
        category: entry.category,
        description: entry.description,
        fen: entry.fen,
        hasTrustedAnswer: entry.hasTrustedAnswer,
        expectedBestMoves: entry.bestMoves,
        expectedAvoidMoves: entry.avoidMoves,
        expectedTerminalKind: entry.expectedTerminalKind,
        expectedClaimableDraw: entry.expectedClaimableDraw,
        actualBestMoveUci: null,
        actualBestMoveSan: null,
        actualTerminalKind: null,
        actualClaimableDraws: [],
        solved: null,
        avoidedMistake: null,
        completedDepth: 0,
        nodes: 0,
        qNodes: 0,
        totalNodes: 0,
        elapsedMs: 0,
        nodesPerSecond: 0,
        scoreCp: null,
        mateIn: null,
        pvUci: [],
        stoppedReason: 'cancelled',
        errorMessage: error instanceof Error ? error.message : 'Test suite search error.',
      });
    }
  }

  const byCat = new Map<TestSuiteCategory, SuitePositionResult[]>();
  for (const r of results) {
    const list = byCat.get(r.category) ?? [];
    list.push(r);
    byCat.set(r.category, list);
  }

  const byCategory: CategorySuiteSummary[] = Array.from(byCat.entries()).map(
    ([category, items]) => {
      const scored = items.filter((i) => i.solved !== null);
      const solved = scored.filter((i) => i.solved === true).length;
      const totalNodes = items.reduce((acc, i) => acc + i.totalNodes, 0);
      const totalElapsedMs = roundTo(items.reduce((acc, i) => acc + i.elapsedMs, 0), 3);
      return {
        category,
        total: items.length,
        scoredPositions: scored.length,
        solved,
        solveRate: scored.length > 0 ? roundTo((solved / scored.length) * 100, 1) : null,
        totalNodes,
        totalElapsedMs,
      };
    },
  );

  const scoredAll = results.filter((r) => r.solved !== null);
  const solvedCount = scoredAll.filter((r) => r.solved === true).length;
  const errorCount = results.filter((r) => r.errorMessage !== null).length;
  const totalNodes = results.reduce((acc, r) => acc + r.totalNodes, 0);
  const totalElapsedMs = roundTo(results.reduce((acc, r) => acc + r.elapsedMs, 0), 3);

  const suiteSummary: TestSuiteSummary = {
    suiteName,
    totalPositions: results.length,
    scoredPositions: scoredAll.length,
    solvedCount,
    unsolvedCount: scoredAll.length - solvedCount,
    unscoredCount: results.length - scoredAll.length,
    errorCount,
    solveRate:
      scoredAll.length > 0 ? roundTo((solvedCount / scoredAll.length) * 100, 1) : null,
    totalNodes,
    totalElapsedMs,
    aggregateNps:
      totalElapsedMs > 0 ? Math.round((totalNodes * 1000) / totalElapsedMs) : null,
    byCategory,
    disclaimer:
      'Tactical/positional suite solve rates measure targeted pattern recognition and rule integrity — they do NOT substitute for controlled match games when estimating playing strength.',
  };

  return {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    runId: options.runId ?? createBenchmarkRunId('suite'),
    label: options.label ?? suiteName,
    kind: 'tactical_suite',
    createdAt: new Date().toISOString(),
    runtime: captureRuntimeContext({isWarmRun: false}),
    searchConfig,
    positionRecords: [],
    positionSummary: null,
    suiteResults: results,
    suiteSummary,
    matchResult: null,
    notes: options.notes ?? null,
  };
}
