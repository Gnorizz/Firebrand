/**
 * FIREBRAND — Versioned Training-Export Schema & Automated Training Readiness Checks.
 *
 * Pure TypeScript, browser/Worker-safe (zero `node:*` imports).
 * Clearly separates all 6 data layers:
 *   1. Raw historical game records (`games.jsonl`)
 *   2. Extracted positions (`positions_isolated.jsonl`)
 *   3. Observable board-state features (`observableFeaturesRef`)
 *   4. External teacher labels (`teacher_evaluations.jsonl`, GPL-3.0 external teacher)
 *   5. Human/PGN annotations (`humanPgnAnnotationStatus`: stored separately)
 *   6. Training-ready examples (`training_examples.jsonl`, schema v1)
 *
 * Does NOT implement Texel tuning or NNUE training.
 */

import {extractCanonicalFourFieldKey} from './stratifiedSampling';
import type {
  DatasetAnalyticsReport,
  DatasetSourceRecord,
  DatasetSplitName,
  ExtractedPositionRecord,
  GamePhaseLabel,
  HistoricalPeriodBucket,
  ObservableBoardFeatures,
  SplitManifest,
  TeacherEvaluationRecord,
  ValidatedGameRecord,
} from './types';

export const TRAINING_EXAMPLE_SCHEMA_VERSION = 1 as const;

export type TrainingEligibilityStatus =
  | 'eligible_cp'
  | 'eligible_mate_excluded_from_cp'
  | 'excluded_missing_teacher_label'
  | 'excluded_invalid_teacher_eval'
  | 'excluded_conflicting_teacher'
  | 'excluded_non_exact_bound';

export interface TrainingExampleRecord {
  readonly schemaVersion: typeof TRAINING_EXAMPLE_SCHEMA_VERSION;
  readonly exampleId: string;
  readonly split: DatasetSplitName;
  readonly positionRef: {
    readonly positionId: string;
    readonly canonicalPositionKey: string;
    readonly firebrandPositionKey: string;
    readonly fen: string;
    readonly ply: number;
    readonly sideToMove: 'w' | 'b';
    readonly phase: GamePhaseLabel;
  };
  readonly gameRef: {
    readonly gameId: string;
    readonly sourceId: string;
    readonly spdxLicence: string;
    readonly historicalPeriod: HistoricalPeriodBucket;
    readonly eventTier: string;
    readonly gameResultWhiteScore: 1 | 0.5 | 0 | null;
  };
  readonly observableFeaturesRef: ObservableBoardFeatures | null;
  readonly humanPgnAnnotationStatus: 'stored_separately_in_game_record';
  readonly teacherLabelRef: {
    readonly evaluationId: string;
    readonly engineId: string;
    readonly engineVersion: string;
    readonly teacherLicenceNote: 'GPL-3.0 external teacher output (kept separate from FIREBRAND engine)';
    readonly depth: number;
    readonly nodes: number | null;
    readonly whiteScoreType: 'centipawns' | 'mate';
    readonly whiteRelativeCentipawns?: number;
    readonly whiteRelativeMateInMoves?: number;
    readonly bound: 'exact' | 'lowerbound' | 'upperbound';
    readonly pvMoveCount: number;
    readonly duplicateCountForCanonicalKey: number;
  } | null;
  readonly eligibility: TrainingEligibilityStatus;
  readonly mateScorePolicy: 'never_convert_mate_to_cp';
  readonly recommendedWeightPolicy: {
    readonly baseWeight: number;
    readonly eraAdjustmentNote: string;
  };
}

export interface BuildTrainingExamplesOptions {
  readonly games: readonly ValidatedGameRecord[];
  readonly isolatedPositions: readonly ExtractedPositionRecord[];
  readonly teacherEvaluations: readonly TeacherEvaluationRecord[];
  readonly splitManifest: SplitManifest;
  readonly groupIdByGameId: ReadonlyMap<string, string>;
  readonly preferHighestDepth?: boolean;
}

export interface BuildTrainingExamplesResult {
  readonly examples: readonly TrainingExampleRecord[];
  readonly counts: Readonly<{
    totalIsolatedPositions: number;
    eligibleCp: number;
    eligibleMateExcludedFromCp: number;
    excludedMissingTeacher: number;
    excludedInvalidTeacher: number;
    excludedConflictingTeacher: number;
    excludedNonExactBound: number;
    bySplitEligibleCp: Readonly<Record<DatasetSplitName, number>>;
    byPhaseEligibleCp: Readonly<Record<string, number>>;
    byEraEligibleCp: Readonly<Record<string, number>>;
    byDepthEligibleCp: Readonly<Record<string, number>>;
  }>;
}

function resultToWhiteScore(res: string | undefined): 1 | 0.5 | 0 | null {
  if (res === '1-0') return 1;
  if (res === '0-1') return 0;
  if (res === '1/2-1/2') return 0.5;
  return null;
}

function hasPvInvalidDiagnostic(rec: TeacherEvaluationRecord): boolean {
  return (rec.diagnostics ?? []).some((d) => /pv|illegal/i.test(d));
}

export function buildTrainingExamples(
  options: BuildTrainingExamplesOptions,
): BuildTrainingExamplesResult {
  const gameById = new Map<string, ValidatedGameRecord>();
  for (const g of options.games) gameById.set(g.gameId, g);

  const evalsByCanonical = new Map<string, TeacherEvaluationRecord[]>();
  for (const ev of options.teacherEvaluations) {
    if (ev.status !== 'valid' || !ev.whiteScore) continue;
    const cKey = extractCanonicalFourFieldKey(ev.canonicalFen);
    const list = evalsByCanonical.get(cKey);
    if (list) list.push(ev);
    else evalsByCanonical.set(cKey, [ev]);
  }

  const preferHighest = options.preferHighestDepth ?? true;
  const examples: TrainingExampleRecord[] = [];
  let eligibleCp = 0;
  let eligibleMateExcludedFromCp = 0;
  let excludedMissingTeacher = 0;
  let excludedInvalidTeacher = 0;
  let excludedConflictingTeacher = 0;
  let excludedNonExactBound = 0;

  const bySplitEligibleCp: Record<DatasetSplitName, number> = {train: 0, validation: 0, test: 0};
  const byPhaseEligibleCp: Record<string, number> = {};
  const byEraEligibleCp: Record<string, number> = {};
  const byDepthEligibleCp: Record<string, number> = {};

  for (const pos of options.isolatedPositions) {
    const game = gameById.get(pos.gameId);
    const groupId = options.groupIdByGameId.get(pos.gameId);
    const split: DatasetSplitName =
      (groupId ? options.splitManifest.assignmentsByGroupId[groupId] : undefined) ?? 'train';
    const cKey = extractCanonicalFourFieldKey(pos.canonicalFen);
    const candidates = evalsByCanonical.get(cKey) ?? [];

    const ordered = [...candidates].sort((a, b) =>
      preferHighest
        ? b.depth - a.depth || b.evaluationId.localeCompare(a.evaluationId)
        : a.depth - b.depth,
    );
    const best = ordered[0];

    let eligibility: TrainingEligibilityStatus;
    let teacherLabelRef: TrainingExampleRecord['teacherLabelRef'] = null;

    if (!best || !best.whiteScore) {
      eligibility = 'excluded_missing_teacher_label';
      excludedMissingTeacher += 1;
    } else if (!best.pvUci || best.pvUci.length === 0 || hasPvInvalidDiagnostic(best)) {
      eligibility = 'excluded_invalid_teacher_eval';
      excludedInvalidTeacher += 1;
    } else {
      const bound = best.whiteScore.bound ?? 'exact';
      const sameDepth = ordered.filter((r) => r.depth === best.depth && r.whiteScore);
      const hasConflict = sameDepth.some((r) => {
        if (!r.whiteScore || !best.whiteScore) return false;
        if (r.whiteScore.type !== best.whiteScore.type) return true;
        if (r.whiteScore.type === 'centipawns' && best.whiteScore.type === 'centipawns') {
          return (
            Math.abs(
              r.whiteScore.whiteRelativeCentipawns - best.whiteScore.whiteRelativeCentipawns,
            ) > 250
          );
        }
        if (r.whiteScore.type === 'mate' && best.whiteScore.type === 'mate') {
          return (
            Math.sign(r.whiteScore.whiteRelativeMateInMoves) !==
            Math.sign(best.whiteScore.whiteRelativeMateInMoves)
          );
        }
        return false;
      });

      teacherLabelRef = {
        evaluationId: best.evaluationId,
        engineId: best.engine.engineId,
        engineVersion: best.engine.engineVersion,
        teacherLicenceNote: 'GPL-3.0 external teacher output (kept separate from FIREBRAND engine)',
        depth: best.depth,
        nodes: typeof best.nodes === 'number' ? best.nodes : null,
        whiteScoreType: best.whiteScore.type,
        ...(best.whiteScore.type === 'centipawns'
          ? {whiteRelativeCentipawns: best.whiteScore.whiteRelativeCentipawns}
          : {whiteRelativeMateInMoves: best.whiteScore.whiteRelativeMateInMoves}),
        bound,
        pvMoveCount: best.pvUci.length,
        duplicateCountForCanonicalKey: candidates.length,
      };

      if (hasConflict) {
        eligibility = 'excluded_conflicting_teacher';
        excludedConflictingTeacher += 1;
      } else if (bound !== 'exact') {
        eligibility = 'excluded_non_exact_bound';
        excludedNonExactBound += 1;
      } else if (best.whiteScore.type === 'mate') {
        eligibility = 'eligible_mate_excluded_from_cp';
        eligibleMateExcludedFromCp += 1;
      } else {
        eligibility = 'eligible_cp';
        eligibleCp += 1;
        bySplitEligibleCp[split] += 1;
        byPhaseEligibleCp[pos.phase] = (byPhaseEligibleCp[pos.phase] ?? 0) + 1;
        const era = game?.metadata.historicalPeriod ?? 'unknown';
        byEraEligibleCp[era] = (byEraEligibleCp[era] ?? 0) + 1;
        const dk = String(best.depth);
        byDepthEligibleCp[dk] = (byDepthEligibleCp[dk] ?? 0) + 1;
      }
    }

    const era: HistoricalPeriodBucket = game?.metadata.historicalPeriod ?? 'unknown';
    examples.push({
      schemaVersion: TRAINING_EXAMPLE_SCHEMA_VERSION,
      exampleId: `tx_${pos.positionId}`,
      split,
      positionRef: {
        positionId: pos.positionId,
        canonicalPositionKey: cKey,
        firebrandPositionKey: pos.firebrandPositionKey,
        fen: pos.canonicalFen,
        ply: pos.ply,
        sideToMove: pos.sideToMove,
        phase: pos.phase,
      },
      gameRef: {
        gameId: pos.gameId,
        sourceId: pos.sourceId,
        spdxLicence: pos.spdxLicence,
        historicalPeriod: era,
        eventTier: game?.metadata.eventTier ?? 'unknown',
        gameResultWhiteScore: resultToWhiteScore(pos.gameResult),
      },
      observableFeaturesRef: pos.observableFeatures ?? null,
      humanPgnAnnotationStatus: 'stored_separately_in_game_record',
      teacherLabelRef,
      eligibility,
      mateScorePolicy: 'never_convert_mate_to_cp',
      recommendedWeightPolicy: {
        baseWeight: 1.0,
        eraAdjustmentNote:
          'Unweighted baseline; callers may apply inverse-frequency era/phase weights during tuning.',
      },
    });
  }

  return {
    examples,
    counts: {
      totalIsolatedPositions: options.isolatedPositions.length,
      eligibleCp,
      eligibleMateExcludedFromCp,
      excludedMissingTeacher,
      excludedInvalidTeacher,
      excludedConflictingTeacher,
      excludedNonExactBound,
      bySplitEligibleCp,
      byPhaseEligibleCp,
      byEraEligibleCp,
      byDepthEligibleCp,
    },
  };
}

export interface ReadinessCheckItem {
  readonly id: string;
  readonly category:
    | 'teacher_labels'
    | 'integrity_and_leakage'
    | 'licensing_and_provenance'
    | 'coverage_and_balance'
    | 'metadata';
  readonly status: 'pass' | 'warning' | 'blocker';
  readonly observed: string;
  readonly threshold: string;
  readonly detail: string;
}

export interface TrainingReadinessReport {
  readonly verdict: 'ready_for_preliminary_texel' | 'ready_with_caveats' | 'not_ready_blocked';
  readonly blockers: readonly ReadinessCheckItem[];
  readonly warnings: readonly ReadinessCheckItem[];
  readonly passedChecks: readonly ReadinessCheckItem[];
  readonly methodologyNote: string;
}

export interface EvaluateTrainingReadinessInput {
  readonly sources: readonly DatasetSourceRecord[];
  readonly splitManifest: SplitManifest;
  readonly analytics: DatasetAnalyticsReport;
  readonly trainingCounts: BuildTrainingExamplesResult['counts'];
  readonly teacherInvalidPvCount: number;
  readonly teacherConflictingCount: number;
  readonly teacherDuplicateCount: number;
  readonly teacherDepthHistogram: Readonly<Record<string, number>>;
  readonly minEligibleCpForPreliminaryTexel?: number;
  readonly minCoverageRatioForPreliminaryTexel?: number;
}

export function evaluateTrainingReadiness(
  input: EvaluateTrainingReadinessInput,
): TrainingReadinessReport {
  const minEligible = input.minEligibleCpForPreliminaryTexel ?? 5_000;
  const minCoverage = input.minCoverageRatioForPreliminaryTexel ?? 0.1;

  const checks: ReadinessCheckItem[] = [];

  const posCross = input.splitManifest.leakageCheck.canonicalPositionsCrossingSplits;
  checks.push({
    id: 'canonical_position_leakage',
    category: 'integrity_and_leakage',
    status:
      posCross === 0 && input.splitManifest.leakageCheck.strictIsolationApplied ? 'pass' : 'blocker',
    observed: `crossing=${posCross}, strictIsolation=${String(input.splitManifest.leakageCheck.strictIsolationApplied)}`,
    threshold: 'crossing=0 and strictIsolation=true',
    detail: 'Canonical 4-field FEN positions must not cross train/validation/test splits.',
  });

  const gameCross = input.splitManifest.leakageCheck.sharedGameLineageAcrossSplits;
  checks.push({
    id: 'game_lineage_leakage',
    category: 'integrity_and_leakage',
    status: gameCross === 0 ? 'pass' : 'blocker',
    observed: `sharedGameLineage=${gameCross}`,
    threshold: '0',
    detail: 'Canonical game groups must stay strictly within one split.',
  });

  const sharedPlayers = input.splitManifest.leakageCheck.sharedPlayersAcrossSplits?.length ?? 0;
  const sharedTourneys = input.splitManifest.leakageCheck.sharedTournamentsAcrossSplits?.length ?? 0;
  checks.push({
    id: 'player_tournament_overlap',
    category: 'integrity_and_leakage',
    status: sharedPlayers > 0 || sharedTourneys > 0 ? 'warning' : 'pass',
    observed: `sharedPlayers=${sharedPlayers}, sharedTournaments=${sharedTourneys}`,
    threshold: '0 for strict entity-level independence',
    detail:
      'Position-level isolation does not eliminate player or tournament style overlap across splits.',
  });

  const unverifiedSources = input.sources.filter(
    (s) => s.licenceClass === 'unclear_unverified' || !s.spdxLicence,
  );
  checks.push({
    id: 'licence_verification',
    category: 'licensing_and_provenance',
    status: unverifiedSources.length === 0 ? 'pass' : 'blocker',
    observed: `unverified=${unverifiedSources.length}/${input.sources.length}`,
    threshold: '0 unverified sources',
    detail: 'All corpus sources must carry verified SPDX licensing metadata.',
  });

  const missingSha = input.sources.filter((s) => !s.sha256 || !/^[a-f0-9]{64}$/i.test(s.sha256));
  checks.push({
    id: 'provenance_checksums',
    category: 'licensing_and_provenance',
    status: missingSha.length === 0 ? 'pass' : 'blocker',
    observed: `missingSha256=${missingSha.length}/${input.sources.length}`,
    threshold: '0 missing SHA-256 hashes',
    detail: 'Every raw source file must record an immutable SHA-256 digest.',
  });

  const covRatio =
    input.trainingCounts.totalIsolatedPositions > 0
      ? input.trainingCounts.eligibleCp / input.trainingCounts.totalIsolatedPositions
      : 0;
  checks.push({
    id: 'teacher_label_coverage',
    category: 'teacher_labels',
    status:
      input.trainingCounts.eligibleCp >= minEligible && covRatio >= minCoverage
        ? 'pass'
        : input.trainingCounts.eligibleCp >= 1_000
          ? 'warning'
          : 'blocker',
    observed: `eligibleCp=${input.trainingCounts.eligibleCp} (${(covRatio * 100).toFixed(2)}% of isolated positions)`,
    threshold: `>=${minEligible} eligible cp examples and >=${(minCoverage * 100).toFixed(1)}% coverage`,
    detail:
      'Minimum teacher-labelled centipawn coverage required before beginning preliminary handcrafted Texel tuning.',
  });

  checks.push({
    id: 'teacher_invalid_pvs',
    category: 'teacher_labels',
    status: input.teacherInvalidPvCount === 0 ? 'pass' : 'warning',
    observed: `invalidOrEmptyPv=${input.teacherInvalidPvCount}`,
    threshold: '0 invalid PVs',
    detail: 'All accepted teacher evaluations must pass FirebrandCore PV legality verification.',
  });

  checks.push({
    id: 'teacher_conflicts',
    category: 'teacher_labels',
    status: input.teacherConflictingCount === 0 ? 'pass' : 'warning',
    observed: `conflicting=${input.teacherConflictingCount}`,
    threshold: '0 unresolved conflicts',
    detail: 'Cross-depth/conflicting evaluations are preserved for audit.',
  });

  checks.push({
    id: 'teacher_duplicates',
    category: 'teacher_labels',
    status: input.teacherDuplicateCount > 0 ? 'warning' : 'pass',
    observed: `duplicateCanonicalRecords=${input.teacherDuplicateCount}`,
    threshold: 'tracked & deduplicated at training export time',
    detail:
      'Repeated/cross-depth evaluations on identical canonical FEN keys are preserved as raw evidence and collapsed to one training label per canonical position.',
  });

  const depthKeys = Object.keys(input.teacherDepthHistogram).sort((a, b) => Number(a) - Number(b));
  const hasDeeperThan10 = depthKeys.some((d) => Number(d) >= 14);
  checks.push({
    id: 'evaluation_depth_distribution',
    category: 'teacher_labels',
    status: hasDeeperThan10 ? 'pass' : 'warning',
    observed: JSON.stringify(input.teacherDepthHistogram),
    threshold: 'includes depth >=14 sample for cross-depth stability validation',
    detail: 'Preliminary d10 labels should be paired with deeper d14+/d18 stability checks.',
  });

  const eraTotals = input.analytics.historicalCoverage;
  const maxEra = Math.max(
    eraTotals.pre_1950,
    eraTotals.era_1950_1989,
    eraTotals.era_1990_2009,
    eraTotals.era_2010_plus,
  );
  const maxEraShare = input.analytics.totalGames > 0 ? maxEra / input.analytics.totalGames : 1;
  checks.push({
    id: 'historical_era_balance',
    category: 'coverage_and_balance',
    status: maxEraShare <= 0.7 ? 'pass' : 'warning',
    observed: `maxEraShare=${(maxEraShare * 100).toFixed(1)}% (pre_1950=${eraTotals.pre_1950}, 1950-89=${eraTotals.era_1950_1989}, 1990-09=${eraTotals.era_1990_2009}, 2010+=${eraTotals.era_2010_plus})`,
    threshold: 'no single era >70%',
    detail: 'Consider era-stratified sampling or weighting when pre_1950 or 2010+ exceeds 70%.',
  });

  const phase = input.analytics.phaseCoverage;
  const endgameShare =
    input.analytics.totalPositions > 0 ? phase.endgame / input.analytics.totalPositions : 0;
  checks.push({
    id: 'phase_balance',
    category: 'coverage_and_balance',
    status: endgameShare >= 0.1 ? 'pass' : 'warning',
    observed: `endgameShare=${(endgameShare * 100).toFixed(2)}% (open=${phase.opening}, mid=${phase.middlegame}, end=${phase.endgame}, trans=${phase.transitional_uncertain})`,
    threshold: 'endgame >=10%',
    detail: 'Endgame representation is crucial for balanced Texel evaluation tuning.',
  });

  const topPlayerShare = input.analytics.concentration.topPlayerShare;
  checks.push({
    id: 'player_concentration',
    category: 'coverage_and_balance',
    status: topPlayerShare <= 0.2 ? 'pass' : 'warning',
    observed: `topPlayerShare=${(topPlayerShare * 100).toFixed(2)}%, HHI=${input.analytics.concentration.playerHerfindahlIndex.toFixed(4)}`,
    threshold: 'topPlayerShare <=20%',
    detail: 'Over-representation of a single player biases style and opening coverage.',
  });

  const missingEloShare =
    input.analytics.totalGames > 0
      ? input.analytics.missingMetadataSummary.missingWhiteElo / input.analytics.totalGames
      : 1;
  checks.push({
    id: 'metadata_completeness',
    category: 'metadata',
    status: missingEloShare > 0.2 ? 'warning' : 'pass',
    observed: `missingWhiteElo=${(missingEloShare * 100).toFixed(1)}%, missingTimeControl=${((input.analytics.missingMetadataSummary.missingTimeControl / Math.max(1, input.analytics.totalGames)) * 100).toFixed(1)}%`,
    threshold: '<=20% missing Elo',
    detail:
      'Expected for pre-1970 historical games before FIDE Elo existed; preserved honestly without fabrication.',
  });

  const blockers = checks.filter((c) => c.status === 'blocker');
  const warnings = checks.filter((c) => c.status === 'warning');
  const passedChecks = checks.filter((c) => c.status === 'pass');

  const verdict: TrainingReadinessReport['verdict'] =
    blockers.length > 0
      ? 'not_ready_blocked'
      : warnings.length > 0
        ? 'ready_with_caveats'
        : 'ready_for_preliminary_texel';

  return {
    verdict,
    blockers,
    warnings,
    passedChecks,
    methodologyNote:
      'Explicit rule-based readiness checklist with zero arbitrary composite score. Any blocker prevents proceeding; warnings document real dataset trade-offs that must be managed during future Texel tuning.',
  };
}
