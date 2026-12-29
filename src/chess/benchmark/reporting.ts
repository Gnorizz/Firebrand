/**
 * FIREBRAND — Benchmark Reports, Run Comparisons, Persistence & JSON/CSV Export.
 *
 * Strictly separates:
 * 1. Search efficiency changes (time, NPS, nodes, TT/eval cache telemetry).
 * 2. Evaluation / behaviour changes (best-move agreement, score diffs, suite solve rate).
 * 3. Actual playing-strength match results (W/D/L, Elo delta, 95% CI, SPRT).
 *
 * Never collapses these distinct dimensions into a single misleading score.
 */

import {roundTo} from './stats';
import {
  BENCHMARK_SCHEMA_VERSION,
  type BenchmarkRunComparison,
  type BenchmarkSuiteRun,
  type MetricDelta,
} from './types';

export const BENCHMARK_RUNS_STORAGE_KEY = 'firebrand.benchmark.runs.v1';
const MAX_PERSISTED_RUNS = 40;

function computeMetricDelta(
  baseline: number | null | undefined,
  candidate: number | null | undefined,
): MetricDelta {
  const b = typeof baseline === 'number' && Number.isFinite(baseline) ? baseline : null;
  const c = typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : null;
  if (b === null || c === null) {
    return {
      baseline: b,
      candidate: c,
      absoluteDelta: null,
      percentDelta: null,
    };
  }
  const absoluteDelta = roundTo(c - b, 3);
  const percentDelta = b !== 0 ? roundTo(((c - b) / Math.abs(b)) * 100, 2) : null;
  return {
    baseline: b,
    candidate: c,
    absoluteDelta,
    percentDelta,
  };
}

/**
 * Compare two saved benchmark runs while keeping search efficiency, evaluation/
 * behaviour agreement, and playing-strength match results strictly separate.
 */
export function compareBenchmarkRuns(
  baseline: BenchmarkSuiteRun,
  candidate: BenchmarkSuiteRun,
): BenchmarkRunComparison {
  const baseMap = new Map(baseline.positionRecords.map((r) => [r.positionId, r]));
  const sharedPairs: {
    base: (typeof baseline.positionRecords)[number];
    cand: (typeof candidate.positionRecords)[number];
  }[] = [];

  for (const cand of candidate.positionRecords) {
    const base = baseMap.get(cand.positionId);
    if (base) {
      sharedPairs.push({base, cand});
    }
  }

  let comparabilityWarning: string | null = null;
  let comparable = true;
  if (baseline.searchConfig && candidate.searchConfig) {
    if (baseline.searchConfig.limitMode !== candidate.searchConfig.limitMode) {
      comparable = false;
      comparabilityWarning = `Different search limit modes (${baseline.searchConfig.limitMode} vs ${candidate.searchConfig.limitMode}) — raw node/time deltas are not directly equivalent.`;
    } else if (
      baseline.searchConfig.maxDepth !== candidate.searchConfig.maxDepth ||
      baseline.searchConfig.maxNodes !== candidate.searchConfig.maxNodes ||
      baseline.searchConfig.maxTimeMs !== candidate.searchConfig.maxTimeMs
    ) {
      comparable = false;
      comparabilityWarning =
        'Different search limits detected between baseline and candidate runs — compare efficiency metrics with caution.';
    }
  } else if (baseline.kind !== candidate.kind) {
    comparable = false;
    comparabilityWarning = `Different run kinds (${baseline.kind} vs ${candidate.kind}).`;
  }

  let bestMoveMatches = 0;
  let scoreDiffSum = 0;
  let maxScoreDiff = 0;
  let scoreDiffCount = 0;
  let depthDeltaSum = 0;
  let depthDeltaCount = 0;
  const divergingPositions: {
    positionId: string;
    baselineBestMove: string | null;
    candidateBestMove: string | null;
    baselineScoreCp: number | null;
    candidateScoreCp: number | null;
    scoreDiffCp: number | null;
  }[] = [];

  for (const {base, cand} of sharedPairs) {
    const moveSame =
      base.bestMoveUci !== null &&
      cand.bestMoveUci !== null &&
      base.bestMoveUci === cand.bestMoveUci;
    if (moveSame) {
      bestMoveMatches += 1;
    }

    let diffCp: number | null = null;
    if (base.scoreCp !== null && cand.scoreCp !== null) {
      diffCp = cand.scoreCp - base.scoreCp;
      const absDiff = Math.abs(diffCp);
      scoreDiffSum += absDiff;
      maxScoreDiff = Math.max(maxScoreDiff, absDiff);
      scoreDiffCount += 1;
    }

    if (base.completedDepth !== null && cand.completedDepth !== null) {
      depthDeltaSum += cand.completedDepth - base.completedDepth;
      depthDeltaCount += 1;
    }

    if (!moveSame || (diffCp !== null && diffCp !== 0)) {
      divergingPositions.push({
        positionId: base.positionId,
        baselineBestMove: base.bestMoveUci,
        candidateBestMove: cand.bestMoveUci,
        baselineScoreCp: base.scoreCp,
        candidateScoreCp: cand.scoreCp,
        scoreDiffCp: diffCp,
      });
    }
  }

  const baseSum = baseline.positionSummary;
  const candSum = candidate.positionSummary;

  const suiteSolvedDelta =
    baseline.suiteSummary && candidate.suiteSummary
      ? candidate.suiteSummary.solvedCount - baseline.suiteSummary.solvedCount
      : null;
  const suiteSolveRateDeltaPct =
    baseline.suiteSummary?.solveRate !== null &&
    baseline.suiteSummary?.solveRate !== undefined &&
    candidate.suiteSummary?.solveRate !== null &&
    candidate.suiteSummary?.solveRate !== undefined
      ? roundTo(candidate.suiteSummary.solveRate - baseline.suiteSummary.solveRate, 2)
      : null;

  const hasMatchData = Boolean(baseline.matchResult || candidate.matchResult);

  return {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    baselineRunId: baseline.runId,
    baselineLabel: baseline.label,
    candidateRunId: candidate.runId,
    candidateLabel: candidate.label,
    generatedAt: new Date().toISOString(),
    searchEfficiency: {
      comparable,
      comparabilityWarning,
      sharedPositions: sharedPairs.length,
      totalNodes: computeMetricDelta(baseSum?.totalNodes, candSum?.totalNodes),
      mainNodes: computeMetricDelta(baseSum?.totalMainNodes, candSum?.totalMainNodes),
      qNodes: computeMetricDelta(baseSum?.totalQNodes, candSum?.totalQNodes),
      totalElapsedMs: computeMetricDelta(baseSum?.totalElapsedMs, candSum?.totalElapsedMs),
      aggregateNps: computeMetricDelta(baseSum?.aggregateNps, candSum?.aggregateNps),
      ttHits: computeMetricDelta(baseSum?.totalTtHits, candSum?.totalTtHits),
      ttCutoffs: computeMetricDelta(baseSum?.totalTtCutoffs, candSum?.totalTtCutoffs),
      evalCalls: computeMetricDelta(baseSum?.totalEvalCalls, candSum?.totalEvalCalls),
      evalCacheHits: computeMetricDelta(baseSum?.totalEvalCacheHits, candSum?.totalEvalCacheHits),
      zobristRecomputations: computeMetricDelta(
        baseSum?.totalZobristRecomputations,
        candSum?.totalZobristRecomputations,
      ),
      endgameClassifications: computeMetricDelta(
        baseSum?.totalEndgameClassifications,
        candSum?.totalEndgameClassifications,
      ),
    },
    evaluationBehaviour: {
      sharedPositions: sharedPairs.length,
      bestMoveMatches,
      bestMoveAgreementPct:
        sharedPairs.length > 0
          ? roundTo((bestMoveMatches / sharedPairs.length) * 100, 1)
          : null,
      meanAbsScoreDiffCp:
        scoreDiffCount > 0 ? roundTo(scoreDiffSum / scoreDiffCount, 2) : null,
      maxAbsScoreDiffCp: scoreDiffCount > 0 ? maxScoreDiff : null,
      avgCompletedDepthDelta:
        depthDeltaCount > 0 ? roundTo(depthDeltaSum / depthDeltaCount, 2) : null,
      suiteSolvedDelta,
      suiteSolveRateDeltaPct,
      divergingPositions,
    },
    playingStrength: {
      hasMatchData,
      baselineMatchSummary: baseline.matchResult?.stats ?? null,
      candidateMatchSummary: candidate.matchResult?.stats ?? null,
      note: hasMatchData
        ? 'Playing-strength claims must rely exclusively on controlled match games with reported confidence intervals — never on NPS, node counts, or suite solve rates alone.'
        : 'No controlled match data present in either run; no playing-strength delta can be inferred from position benchmarks or tactical suites.',
    },
    summaryNote:
      'Efficiency, evaluation behaviour, and playing strength are reported independently and are never combined into a single score.',
  };
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsvRow(cells: readonly unknown[]): string {
  return cells.map(escapeCsvCell).join(',');
}

export function exportBenchmarkRunToJson(run: BenchmarkSuiteRun): string {
  return JSON.stringify(run, null, 2);
}

export function exportComparisonToJson(comparison: BenchmarkRunComparison): string {
  return JSON.stringify(comparison, null, 2);
}

export function exportPositionRecordsToCsv(run: BenchmarkSuiteRun): string {
  const header = [
    'runId',
    'positionId',
    'positionLabel',
    'fen',
    'engineName',
    'engineVersion',
    'evaluatorId',
    'ttEnabled',
    'ttSizeBits',
    'openingBookMode',
    'requestedDepth',
    'requestedNodes',
    'requestedTimeMs',
    'completedDepth',
    'nodes',
    'qNodes',
    'totalNodes',
    'elapsedMs',
    'nodesPerSecond',
    'bestMoveUci',
    'scoreCp',
    'mateIn',
    'stoppedReason',
    'ttHits',
    'ttCutoffs',
    'evalCalls',
    'evalCacheHits',
    'zobristRecomputations',
    'endgameClassifications',
    'pvUci',
    'errorMessage',
  ];

  const rows = run.positionRecords.map((r) =>
    toCsvRow([
      run.runId,
      r.positionId,
      r.positionLabel,
      r.fen,
      r.engineName,
      r.engineVersion,
      r.evaluatorId,
      r.ttEnabled,
      r.ttSizeBits,
      r.openingBookMode,
      r.requestedDepth,
      r.requestedNodes,
      r.requestedTimeMs,
      r.completedDepth,
      r.nodes,
      r.qNodes,
      r.totalNodes,
      r.elapsedMs,
      r.nodesPerSecond,
      r.bestMoveUci,
      r.scoreCp,
      r.mateIn,
      r.stoppedReason,
      r.stats?.ttHits ?? null,
      r.stats?.ttCutoffs ?? null,
      r.stats?.evalCalls ?? null,
      r.stats?.evalCacheHits ?? null,
      r.stats?.zobristRecomputations ?? null,
      r.stats?.endgameClassifications ?? null,
      r.pvUci.join(' '),
      r.errorMessage,
    ]),
  );

  return [toCsvRow(header), ...rows].join('\n') + '\n';
}

export function exportSuiteResultsToCsv(run: BenchmarkSuiteRun): string {
  const header = [
    'runId',
    'entryId',
    'category',
    'description',
    'fen',
    'hasTrustedAnswer',
    'expectedBestMoves',
    'actualBestMoveUci',
    'actualBestMoveSan',
    'expectedTerminalKind',
    'actualTerminalKind',
    'solved',
    'avoidedMistake',
    'completedDepth',
    'nodes',
    'qNodes',
    'totalNodes',
    'elapsedMs',
    'nodesPerSecond',
    'scoreCp',
    'mateIn',
    'stoppedReason',
    'errorMessage',
  ];

  const rows = run.suiteResults.map((r) =>
    toCsvRow([
      run.runId,
      r.entryId,
      r.category,
      r.description,
      r.fen,
      r.hasTrustedAnswer,
      r.expectedBestMoves.join(' '),
      r.actualBestMoveUci,
      r.actualBestMoveSan,
      r.expectedTerminalKind,
      r.actualTerminalKind,
      r.solved,
      r.avoidedMistake,
      r.completedDepth,
      r.nodes,
      r.qNodes,
      r.totalNodes,
      r.elapsedMs,
      r.nodesPerSecond,
      r.scoreCp,
      r.mateIn,
      r.stoppedReason,
      r.errorMessage,
    ]),
  );

  return [toCsvRow(header), ...rows].join('\n') + '\n';
}

export function exportMatchGamesToCsv(run: BenchmarkSuiteRun): string {
  const header = [
    'runId',
    'gameId',
    'gameIndex',
    'pairIndex',
    'openingId',
    'openingEco',
    'openingName',
    'whiteSide',
    'blackSide',
    'whiteLabel',
    'blackLabel',
    'outcomeKind',
    'result',
    'winnerSide',
    'termination',
    'failureKind',
    'failureMessage',
    'plyCount',
    'gameSeed',
    'whiteBookSeed',
    'blackBookSeed',
    'whiteTotalNodes',
    'blackTotalNodes',
    'whiteTotalTimeMs',
    'blackTotalTimeMs',
    'bookMovesWhite',
    'bookMovesBlack',
  ];

  const games = run.matchResult?.games ?? [];
  const rows = games.map((g) =>
    toCsvRow([
      run.runId,
      g.gameId,
      g.gameIndex,
      g.pairIndex,
      g.openingId,
      g.openingEco,
      g.openingName,
      g.whiteSide,
      g.blackSide,
      g.whiteLabel,
      g.blackLabel,
      g.outcomeKind,
      g.result,
      g.winnerSide,
      g.termination,
      g.failureKind,
      g.failureMessage,
      g.plyCount,
      g.gameSeed,
      g.whiteBookSeed,
      g.blackBookSeed,
      g.whiteTotalNodes,
      g.blackTotalNodes,
      g.whiteTotalTimeMs,
      g.blackTotalTimeMs,
      g.bookMovesWhite,
      g.bookMovesBlack,
    ]),
  );

  return [toCsvRow(header), ...rows].join('\n') + '\n';
}

function canUseLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function isValidBenchmarkSuiteRun(raw: unknown): raw is BenchmarkSuiteRun {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    obj.schemaVersion === BENCHMARK_SCHEMA_VERSION &&
    typeof obj.runId === 'string' &&
    obj.runId.length > 0 &&
    typeof obj.label === 'string' &&
    (obj.kind === 'position_bench' || obj.kind === 'tactical_suite' || obj.kind === 'match') &&
    typeof obj.createdAt === 'string' &&
    Boolean(obj.runtime && typeof obj.runtime === 'object') &&
    Array.isArray(obj.positionRecords) &&
    Array.isArray(obj.suiteResults)
  );
}

/**
 * Parse a persisted JSON string representing a single `BenchmarkSuiteRun`,
 * recovering cleanly with an error object if malformed.
 */
export function parseBenchmarkRunJson(
  rawJson: string,
): {readonly ok: true; readonly run: BenchmarkSuiteRun} | {readonly ok: false; readonly error: string} {
  try {
    const parsed = JSON.parse(rawJson);
    if (!isValidBenchmarkSuiteRun(parsed)) {
      return {
        ok: false,
        error: 'JSON payload does not match the FIREBRAND BenchmarkSuiteRun v1 schema.',
      };
    }
    return {ok: true, run: parsed};
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Malformed benchmark JSON.',
    };
  }
}

export function loadSavedBenchmarkRuns(): BenchmarkSuiteRun[] {
  if (!canUseLocalStorage()) return [];
  try {
    const raw = window.localStorage.getItem(BENCHMARK_RUNS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidBenchmarkSuiteRun);
  } catch {
    return [];
  }
}

export function saveBenchmarkRun(run: BenchmarkSuiteRun): BenchmarkSuiteRun[] {
  const existing = loadSavedBenchmarkRuns().filter((r) => r.runId !== run.runId);
  const next = [run, ...existing].slice(0, MAX_PERSISTED_RUNS);
  if (canUseLocalStorage()) {
    try {
      window.localStorage.setItem(BENCHMARK_RUNS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors gracefully
    }
  }
  return next;
}

export function deleteSavedBenchmarkRun(runId: string): BenchmarkSuiteRun[] {
  const next = loadSavedBenchmarkRuns().filter((r) => r.runId !== runId);
  if (canUseLocalStorage()) {
    try {
      window.localStorage.setItem(BENCHMARK_RUNS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors gracefully
    }
  }
  return next;
}

export function triggerTextDownload(
  content: string,
  filename: string,
  mimeType: string,
): {readonly initiated: boolean; readonly error?: string} {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return {initiated: false, error: 'Browser file download is unavailable in this environment.'};
  }
  let url: string | null = null;
  let anchor: HTMLAnchorElement | null = null;
  try {
    const blob = new Blob([content], {type: mimeType});
    url = URL.createObjectURL(blob);
    anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    return {initiated: true};
  } catch (error) {
    return {
      initiated: false,
      error: error instanceof Error ? error.message : 'Failed to initiate download.',
    };
  } finally {
    if (anchor?.parentNode) anchor.parentNode.removeChild(anchor);
    if (url) {
      const objectUrl = url;
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    }
  }
}
