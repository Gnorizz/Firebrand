/**
 * FIREBRAND — Teacher Evaluation Quality & Cross-Depth Consistency Analytics.
 *
 * Pure TypeScript, browser/Worker-safe (zero `node:*` imports).
 * Measures score stability across evaluation profiles (e.g. d10 vs d14 vs d18)
 * WITHOUT converting mate scores into fabricated centipawn values, and WITHOUT
 * inventing confidence scores or assuming deeper searches are universally right.
 */

import {extractCanonicalFourFieldKey} from './stratifiedSampling';
import type {TeacherEvaluationRecord} from './types';

export interface CrossDepthPairComparison {
  readonly lowDepth: number;
  readonly highDepth: number;
  readonly sharedCanonicalPositions: number;
  readonly comparedCpPairs: number;
  readonly comparedMatePairs: number;
  readonly cpToMateTransitions: number;
  readonly mateToCpTransitions: number;
  readonly meanAbsDeltaCp: number | null;
  readonly medianAbsDeltaCp: number | null;
  readonly p90AbsDeltaCp: number | null;
  readonly maxAbsDeltaCp: number | null;
  readonly signFlipCount: number;
  readonly signFlipRate: number | null;
  readonly largeDisagreementGe100CpCount: number;
  readonly mateSignMismatchCount: number;
  readonly mateDistanceChanges: number;
  readonly meanNodeGrowthRatio: number | null;
  readonly sampleDisagreements: readonly {
    readonly canonicalPositionKey: string;
    readonly fen: string;
    readonly lowWhiteCp?: number;
    readonly highWhiteCp?: number;
    readonly absDeltaCp?: number;
    readonly lowMateInMoves?: number;
    readonly highMateInMoves?: number;
    readonly note: string;
  }[];
}

export interface TeacherConsistencyReport {
  readonly totalRecords: number;
  readonly validRecords: number;
  readonly failedRecords: number;
  readonly uniqueCanonicalPositionsEvaluated: number;
  readonly uniqueDatasetPositionIdsEvaluated: number;
  readonly repeatedCanonicalPositionKeys: number;
  readonly depthHistogram: Readonly<Record<string, number>>;
  readonly boundDistribution: Readonly<Record<string, number>>;
  readonly scoreTypeDistribution: Readonly<{centipawns: number; mate: number}>;
  readonly matePositiveWhiteCount: number;
  readonly mateNegativeBlackCount: number;
  readonly mateTerminalZeroCount: number;
  readonly actualBelowRequestedDepthCount: number;
  readonly invalidOrEmptyPvCount: number;
  readonly incompleteEvaluationCount: number;
  readonly nodeStatsByDepth: Readonly<
    Record<
      string,
      {
        readonly count: number;
        readonly minNodes: number | null;
        readonly medianNodes: number | null;
        readonly meanNodes: number | null;
        readonly maxNodes: number | null;
        readonly meanTimeMs: number | null;
        readonly totalTimeMs: number;
      }
    >
  >;
  readonly crossDepthComparisons: readonly CrossDepthPairComparison[];
  readonly methodologyNote: string;
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return Math.round(sorted[idx] * 100) / 100;
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const v of values) sum += v;
  return Math.round((sum / values.length) * 100) / 100;
}

function hasPvInvalidDiagnostic(rec: TeacherEvaluationRecord): boolean {
  return (rec.diagnostics ?? []).some((d) => /pv|illegal/i.test(d));
}

export function analyzeTeacherConsistency(
  records: readonly TeacherEvaluationRecord[],
): TeacherConsistencyReport {
  let validRecords = 0;
  let failedRecords = 0;
  let matePositiveWhiteCount = 0;
  let mateNegativeBlackCount = 0;
  let mateTerminalZeroCount = 0;
  let actualBelowRequestedDepthCount = 0;
  let invalidOrEmptyPvCount = 0;
  let incompleteEvaluationCount = 0;

  const depthHistogram: Record<string, number> = {};
  const boundDistribution: Record<string, number> = {};
  const scoreTypeDistribution = {centipawns: 0, mate: 0};
  const uniqueCanonical = new Set<string>();
  const uniquePosIds = new Set<string>();
  const recordsByCanonical = new Map<string, TeacherEvaluationRecord[]>();
  const nodesByDepth = new Map<number, number[]>();
  const timeByDepth = new Map<number, number[]>();

  for (const r of records) {
    if (r.status !== 'valid' || !r.whiteScore) {
      failedRecords += 1;
      incompleteEvaluationCount += 1;
      if (!r.pvUci || r.pvUci.length === 0 || hasPvInvalidDiagnostic(r)) {
        invalidOrEmptyPvCount += 1;
      }
      continue;
    }

    validRecords += 1;
    const cKey = extractCanonicalFourFieldKey(r.canonicalFen);
    uniqueCanonical.add(cKey);
    uniquePosIds.add(r.datasetPositionId);

    const list = recordsByCanonical.get(cKey);
    if (list) list.push(r);
    else recordsByCanonical.set(cKey, [r]);

    const dKey = String(r.depth);
    depthHistogram[dKey] = (depthHistogram[dKey] ?? 0) + 1;

    const bound = r.whiteScore.bound ?? 'exact';
    boundDistribution[bound] = (boundDistribution[bound] ?? 0) + 1;

    if (r.whiteScore.type === 'mate') {
      scoreTypeDistribution.mate += 1;
      const m = r.whiteScore.whiteRelativeMateInMoves;
      if (m > 0) matePositiveWhiteCount += 1;
      else if (m < 0) mateNegativeBlackCount += 1;
      else mateTerminalZeroCount += 1;
    } else {
      scoreTypeDistribution.centipawns += 1;
    }

    if (
      r.searchLimits?.mode === 'fixed_depth' &&
      typeof r.searchLimits.depth === 'number' &&
      r.depth < r.searchLimits.depth
    ) {
      actualBelowRequestedDepthCount += 1;
    }
    if (!r.pvUci || r.pvUci.length === 0 || hasPvInvalidDiagnostic(r)) {
      invalidOrEmptyPvCount += 1;
    }

    if (typeof r.nodes === 'number' && Number.isFinite(r.nodes)) {
      const nList = nodesByDepth.get(r.depth);
      if (nList) nList.push(r.nodes);
      else nodesByDepth.set(r.depth, [r.nodes]);
    }
    if (typeof r.timeMs === 'number' && Number.isFinite(r.timeMs)) {
      const tList = timeByDepth.get(r.depth);
      if (tList) tList.push(r.timeMs);
      else timeByDepth.set(r.depth, [r.timeMs]);
    }
  }

  let repeatedCanonicalPositionKeys = 0;
  for (const list of recordsByCanonical.values()) {
    if (list.length > 1) repeatedCanonicalPositionKeys += 1;
  }

  const sortedDepths = Array.from(
    new Set([...nodesByDepth.keys(), ...Object.keys(depthHistogram).map(Number)]),
  ).sort((a, b) => a - b);

  const nodeStatsByDepth: Record<
    string,
    {
      readonly count: number;
      readonly minNodes: number | null;
      readonly medianNodes: number | null;
      readonly meanNodes: number | null;
      readonly maxNodes: number | null;
      readonly meanTimeMs: number | null;
      readonly totalTimeMs: number;
    }
  > = {};

  for (const d of sortedDepths) {
    const nArr = [...(nodesByDepth.get(d) ?? [])].sort((a, b) => a - b);
    const tArr = timeByDepth.get(d) ?? [];
    const totalTimeMs = Math.round(tArr.reduce((s, v) => s + v, 0));
    nodeStatsByDepth[String(d)] = {
      count: depthHistogram[String(d)] ?? 0,
      minNodes: nArr.length > 0 ? nArr[0] : null,
      medianNodes: percentile(nArr, 0.5),
      meanNodes: mean(nArr),
      maxNodes: nArr.length > 0 ? nArr[nArr.length - 1] : null,
      meanTimeMs: mean(tArr),
      totalTimeMs,
    };
  }

  const crossDepthComparisons: CrossDepthPairComparison[] = [];
  for (let i = 0; i < sortedDepths.length; i += 1) {
    for (let j = i + 1; j < sortedDepths.length; j += 1) {
      const lowD = sortedDepths[i];
      const highD = sortedDepths[j];

      const absDeltas: number[] = [];
      const nodeRatios: number[] = [];
      let shared = 0;
      let comparedCpPairs = 0;
      let comparedMatePairs = 0;
      let cpToMateTransitions = 0;
      let mateToCpTransitions = 0;
      let signFlipCount = 0;
      let largeDisagreementGe100CpCount = 0;
      let mateSignMismatchCount = 0;
      let mateDistanceChanges = 0;

      const disagreements: {
        canonicalPositionKey: string;
        fen: string;
        lowWhiteCp?: number;
        highWhiteCp?: number;
        absDeltaCp?: number;
        lowMateInMoves?: number;
        highMateInMoves?: number;
        sortKey: number;
        note: string;
      }[] = [];

      for (const [cKey, list] of recordsByCanonical.entries()) {
        const lowRec = list.find((rec) => rec.depth === lowD);
        const highRec = list.find((rec) => rec.depth === highD);
        if (!lowRec || !highRec || !lowRec.whiteScore || !highRec.whiteScore) continue;
        shared += 1;

        if (
          typeof lowRec.nodes === 'number' &&
          lowRec.nodes > 0 &&
          typeof highRec.nodes === 'number' &&
          highRec.nodes > 0
        ) {
          nodeRatios.push(highRec.nodes / lowRec.nodes);
        }

        const ls = lowRec.whiteScore;
        const hs = highRec.whiteScore;
        if (ls.type === 'centipawns' && hs.type === 'centipawns') {
          comparedCpPairs += 1;
          const lCp = ls.whiteRelativeCentipawns;
          const hCp = hs.whiteRelativeCentipawns;
          const absDelta = Math.abs(hCp - lCp);
          absDeltas.push(absDelta);
          if (absDelta >= 100) largeDisagreementGe100CpCount += 1;
          if ((lCp > 0 && hCp < 0) || (lCp < 0 && hCp > 0)) {
            signFlipCount += 1;
          }
          if (absDelta >= 100) {
            disagreements.push({
              canonicalPositionKey: cKey,
              fen: lowRec.canonicalFen,
              lowWhiteCp: lCp,
              highWhiteCp: hCp,
              absDeltaCp: absDelta,
              sortKey: absDelta,
              note: `cp_shift_${hCp - lCp >= 0 ? '+' : ''}${hCp - lCp}`,
            });
          }
        } else if (ls.type === 'mate' && hs.type === 'mate') {
          comparedMatePairs += 1;
          const lM = ls.whiteRelativeMateInMoves;
          const hM = hs.whiteRelativeMateInMoves;
          if ((lM > 0 && hM < 0) || (lM < 0 && hM > 0)) {
            mateSignMismatchCount += 1;
            disagreements.push({
              canonicalPositionKey: cKey,
              fen: lowRec.canonicalFen,
              lowMateInMoves: lM,
              highMateInMoves: hM,
              sortKey: 1_000_000,
              note: 'mate_sign_flip',
            });
          } else if (lM !== hM) {
            mateDistanceChanges += 1;
          }
        } else if (ls.type === 'centipawns' && hs.type === 'mate') {
          cpToMateTransitions += 1;
          disagreements.push({
            canonicalPositionKey: cKey,
            fen: lowRec.canonicalFen,
            lowWhiteCp: ls.whiteRelativeCentipawns,
            highMateInMoves: hs.whiteRelativeMateInMoves,
            sortKey: 500_000,
            note: 'cp_to_mate_transition',
          });
        } else if (ls.type === 'mate' && hs.type === 'centipawns') {
          mateToCpTransitions += 1;
          disagreements.push({
            canonicalPositionKey: cKey,
            fen: lowRec.canonicalFen,
            lowMateInMoves: ls.whiteRelativeMateInMoves,
            highWhiteCp: hs.whiteRelativeCentipawns,
            sortKey: 500_000,
            note: 'mate_to_cp_transition',
          });
        }
      }

      if (shared === 0) continue;
      absDeltas.sort((a, b) => a - b);
      disagreements.sort((a, b) => b.sortKey - a.sortKey);

      crossDepthComparisons.push({
        lowDepth: lowD,
        highDepth: highD,
        sharedCanonicalPositions: shared,
        comparedCpPairs,
        comparedMatePairs,
        cpToMateTransitions,
        mateToCpTransitions,
        meanAbsDeltaCp: mean(absDeltas),
        medianAbsDeltaCp: percentile(absDeltas, 0.5),
        p90AbsDeltaCp: percentile(absDeltas, 0.9),
        maxAbsDeltaCp: absDeltas.length > 0 ? absDeltas[absDeltas.length - 1] : null,
        signFlipCount,
        signFlipRate:
          comparedCpPairs > 0
            ? Math.round((signFlipCount / comparedCpPairs) * 10000) / 10000
            : null,
        largeDisagreementGe100CpCount,
        mateSignMismatchCount,
        mateDistanceChanges,
        meanNodeGrowthRatio: mean(nodeRatios),
        sampleDisagreements: disagreements.slice(0, 10).map(({sortKey: _s, ...rest}) => rest),
      });
    }
  }

  return {
    totalRecords: records.length,
    validRecords,
    failedRecords,
    uniqueCanonicalPositionsEvaluated: uniqueCanonical.size,
    uniqueDatasetPositionIdsEvaluated: uniquePosIds.size,
    repeatedCanonicalPositionKeys,
    depthHistogram,
    boundDistribution,
    scoreTypeDistribution,
    matePositiveWhiteCount,
    mateNegativeBlackCount,
    mateTerminalZeroCount,
    actualBelowRequestedDepthCount,
    invalidOrEmptyPvCount,
    incompleteEvaluationCount,
    nodeStatsByDepth,
    crossDepthComparisons,
    methodologyNote:
      'Centipawn statistics strictly compare centipawns-vs-centipawns pairs on identical 4-field canonical FEN keys; mate scores are never converted into centipawns. Deeper searches are reported descriptively and are not assumed universally error-free.',
  };
}
