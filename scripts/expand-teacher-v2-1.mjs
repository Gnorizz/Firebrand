/**
 * FIREBRAND — Versioned v2.1.0 Teacher Expansion, Consistency, Metadata Enrichment
 * & Training-Readiness Builder.
 *
 * Uses immutable `datasets/raw/` + preserved baseline 1,800 d10 evaluations from
 * `datasets/store/firebrand-historical-v2/2.0.0/teacher_evaluations.jsonl`.
 * Writes all expanded outputs cleanly to `datasets/store/firebrand-historical-v2/2.1.0/`
 * and `datasets/exported/firebrand-historical-v2.1.0/`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {Worker} from 'node:worker_threads';
import {
  analyzeDatasetComposition,
  analyzeTeacherConsistency,
  buildNonDestructiveMetadataEnrichment,
  buildTrainingExamples,
  evaluateTeacherQualityBatch,
  evaluateTrainingReadiness,
  exportAnalyticsToCsv,
  exportAnalyticsToJson,
  exportAnalyticsToSummaryMarkdown,
  exportTeacherEvaluationsToJsonl,
  extractCanonicalFourFieldKey,
  proposeSamplingPlan,
  selectMultiStratifiedPositions,
  selectStabilityOverlapSubset,
  StreamingSha256,
  TEACHER_EVALUATION_PROFILES,
} from '../src/chess/dataset/index.ts';

async function readJsonlFileStreaming(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const items = [];
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, {encoding: 'utf8'}),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    items.push(JSON.parse(trimmed));
  }
  return items;
}

function computeFileSha256Sync(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    bytes: buf.byteLength,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

const REPO_ROOT = process.cwd();
const V2_DIR = path.join(REPO_ROOT, 'datasets/store/firebrand-historical-v2/2.0.0');
const V21_DIR = path.join(REPO_ROOT, 'datasets/store/firebrand-historical-v2/2.1.0');
const SHARD_DIR = path.join(V21_DIR, 'expansion_shards');
const EXPORT_V21_DIR = path.join(REPO_ROOT, 'datasets/exported/firebrand-historical-v2.1.0');
const WORKERS = 4;

const EXPANSION_SEED_D10 = 20261229;
const EXPANSION_TARGET_D10_NEW = 10_200;
const STABILITY_D14_OVERLAP = 200;
const FRESH_D14_NEW = 800;
const STABILITY_D18_OVERLAP = 120;

function parsePhaseArg() {
  const idx = process.argv.indexOf('--phase');
  return idx >= 0 ? process.argv[idx + 1] : '';
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function writeTextAtomic(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, filePath);
}

function writeShardJsonl(filePath, records) {
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : ''), 'utf8');
  fs.renameSync(tmp, filePath);
}

async function runWorkerBatch({tag, shardPrefix, shardCount, depth, hashMb, runPrefix}) {
  const t0 = Date.now();
  const tasks = [];
  for (let i = 0; i < shardCount; i += 1) {
    const inputShardPath = path.join(SHARD_DIR, `${shardPrefix}_${i}.jsonl`);
    if (!fs.existsSync(inputShardPath)) {
      throw new Error(`Missing prepared shard: ${inputShardPath}`);
    }
    const lineCount = fs.readFileSync(inputShardPath, 'utf8').trim().split('\n').filter(Boolean).length;
    if (lineCount === 0) continue;
    const outputJsonlPath = path.join(SHARD_DIR, `${shardPrefix}_${i}.evals.jsonl`);
    const checkpointPath = path.join(SHARD_DIR, `${shardPrefix}_${i}.cp.json`);
    tasks.push(
      new Promise((resolve, reject) => {
        const w = new Worker(path.join(REPO_ROOT, 'scripts/stockfish-shard-worker.mjs'), {
          execArgv: ['--import', 'tsx'],
          workerData: {
            workerId: `${tag}-w${i}`,
            inputShardPath,
            outputJsonlPath,
            checkpointPath,
            depth,
            hashMb,
            runId: `${runPrefix}-w${i}`,
            checkpointInterval: 100,
            repoRoot: REPO_ROOT,
          },
        });
        w.on('message', (msg) => {
          if (msg.type === 'progress') {
            console.log(
              `[${msg.workerId}] d${msg.depth} ${msg.completed}/${msg.total} valid=${msg.valid} failed=${msg.failed} elapsed=${msg.elapsedMs}ms`,
            );
          } else if (msg.type === 'done') {
            resolve(msg);
          } else if (msg.type === 'error') {
            reject(new Error(`Worker ${msg.workerId} failed: ${msg.error}`));
          }
        });
        w.on('error', reject);
        w.on('exit', (code) => {
          if (code !== 0) reject(new Error(`Worker ${tag}-w${i} exited with code ${code}`));
        });
      }),
    );
  }
  const results = await Promise.all(tasks);
  const wallMs = Date.now() - t0;
  const summary = {
    tag,
    depth,
    hashMb,
    workers: results.length,
    wallElapsedMs: wallMs,
    totalEvaluated: results.reduce((s, r) => s + r.evaluated, 0),
    totalValid: results.reduce((s, r) => s + r.validCount, 0),
    totalFailed: results.reduce((s, r) => s + r.failedCount, 0),
    totalSkippedFromCheckpoint: results.reduce((s, r) => s + r.skippedFromCheckpoint, 0),
    maxWorkerRssMb: Math.max(...results.map((r) => r.rssMb ?? 0)),
    combinedSha256: results[0]?.combinedSha256 ?? null,
    perWorker: results,
  };
  writeJsonAtomic(path.join(SHARD_DIR, `batch_${tag}_summary.json`), summary);
  console.log(`=== BATCH ${tag} DONE ===`, JSON.stringify(summary, null, 2));
}

function splitIntoShards(items, count) {
  const shards = Array.from({length: count}, () => []);
  for (let i = 0; i < items.length; i += 1) {
    shards[i % count].push(items[i]);
  }
  return shards;
}

async function phasePrepare() {
  fs.mkdirSync(SHARD_DIR, {recursive: true});
  fs.copyFileSync(
    path.join(V2_DIR, 'teacher_evaluations.jsonl'),
    path.join(V21_DIR, 'teacher_evaluations_baseline_d10.jsonl'),
  );

  console.log('[prepare] Loading rebuilt v2.1.0 games, isolated positions, and preserved baseline d10 evaluations...');
  const games = await readJsonlFileStreaming(path.join(V21_DIR, 'games.jsonl'));
  const isolatedPos = await readJsonlFileStreaming(path.join(V21_DIR, 'positions_isolated.jsonl'));
  const baselineEvals = await readJsonlFileStreaming(path.join(V21_DIR, 'teacher_evaluations_baseline_d10.jsonl'));

  const baselineCanonicalKeys = new Set();
  const baselinePosIds = new Set();
  const posByCanonical = new Map();
  for (const p of isolatedPos) {
    const ck = extractCanonicalFourFieldKey(p.canonicalFen);
    if (!posByCanonical.has(ck)) posByCanonical.set(ck, p);
  }
  const baselineIsolatedPositions = [];
  const seenBaseCk = new Set();
  for (const ev of baselineEvals) {
    const ck = extractCanonicalFourFieldKey(ev.canonicalFen);
    baselineCanonicalKeys.add(ck);
    baselinePosIds.add(ev.datasetPositionId);
    const pos = posByCanonical.get(ck);
    if (pos && !seenBaseCk.has(ck)) {
      seenBaseCk.add(ck);
      baselineIsolatedPositions.push(pos);
    }
  }

  const d10Plan = selectMultiStratifiedPositions(isolatedPos, games, {
    maxPositions: EXPANSION_TARGET_D10_NEW,
    seed: EXPANSION_SEED_D10,
    maxPerGame: 6,
    maxPerPlayer: 650,
    excludeCanonicalKeys: baselineCanonicalKeys,
    excludePositionIds: baselinePosIds,
    deduplicateCanonicalKeys: true,
    phaseWeights: {opening: 1, middlegame: 2, endgame: 2, transitional_uncertain: 1},
  });

  const d10BatchA = d10Plan.selected.slice(0, 6_000);
  const d10BatchB = d10Plan.selected.slice(6_000);
  splitIntoShards(d10BatchA, WORKERS).forEach((s, i) =>
    writeShardJsonl(path.join(SHARD_DIR, `d10a_${i}.jsonl`), s),
  );
  splitIntoShards(d10BatchB, WORKERS).forEach((s, i) =>
    writeShardJsonl(path.join(SHARD_DIR, `d10b_${i}.jsonl`), s),
  );

  const d14Overlap = selectStabilityOverlapSubset(
    baselineIsolatedPositions,
    STABILITY_D14_OVERLAP,
    EXPANSION_SEED_D10 + 14,
  );
  const excludedForFreshD14 = new Set(baselineCanonicalKeys);
  for (const p of d10Plan.selected) excludedForFreshD14.add(extractCanonicalFourFieldKey(p.canonicalFen));
  const d14Fresh = selectMultiStratifiedPositions(isolatedPos, games, {
    maxPositions: FRESH_D14_NEW,
    seed: EXPANSION_SEED_D10 + 140,
    maxPerGame: 3,
    maxPerPlayer: 200,
    excludeCanonicalKeys: excludedForFreshD14,
    deduplicateCanonicalKeys: true,
    phaseWeights: {opening: 1, middlegame: 2, endgame: 2, transitional_uncertain: 1},
  });
  const d14Combined = [...d14Overlap, ...d14Fresh.selected];
  splitIntoShards(d14Combined, WORKERS).forEach((s, i) =>
    writeShardJsonl(path.join(SHARD_DIR, `d14_${i}.jsonl`), s),
  );

  const d18Subset = selectStabilityOverlapSubset(
    d14Overlap,
    STABILITY_D18_OVERLAP,
    EXPANSION_SEED_D10 + 18,
  );
  splitIntoShards(d18Subset, WORKERS).forEach((s, i) =>
    writeShardJsonl(path.join(SHARD_DIR, `d18_${i}.jsonl`), s),
  );

  const enrichment = buildNonDestructiveMetadataEnrichment({
    games,
    retrievedAt: new Date().toISOString(),
    rejectedStaticRatingsSourceCount: 14,
  });
  writeShardJsonl(path.join(V21_DIR, 'metadata_enrichment.jsonl'), enrichment.records);
  writeJsonAtomic(path.join(V21_DIR, 'metadata_enrichment_summary.json'), enrichment.summary);

  const planManifest = {
    createdAt: new Date().toISOString(),
    baselineDatasetVersion: '2.0.0',
    targetDatasetVersion: '2.1.0',
    seed: EXPANSION_SEED_D10,
    profiles: TEACHER_EVALUATION_PROFILES,
    d10NewCount: d10Plan.selected.length,
    d10BatchACount: d10BatchA.length,
    d10BatchBCount: d10BatchB.length,
    d10PlanStats: {
      uniqueCanonicalKeysSelected: d10Plan.uniqueCanonicalKeysSelected,
      uniqueGamesRepresented: d10Plan.uniqueGamesRepresented,
      uniquePlayersRepresented: d10Plan.uniquePlayersRepresented,
      stratumCount: d10Plan.stratumCount,
      maxPositionsFromSingleGame: d10Plan.maxPositionsFromSingleGame,
      maxPositionsFromSinglePlayer: d10Plan.maxPositionsFromSinglePlayer,
      distributionByEra: d10Plan.distributionByEra,
      distributionByPhase: d10Plan.distributionByPhase,
      distributionBySideToMove: d10Plan.distributionBySideToMove,
      distributionByFeatureBucket: d10Plan.distributionByFeatureBucket,
      distributionByMaterialBucket: d10Plan.distributionByMaterialBucket,
      distributionByEventTier: d10Plan.distributionByEventTier,
      distributionByEcoGroup: d10Plan.distributionByEcoGroup,
    },
    d14OverlapCount: d14Overlap.length,
    d14FreshCount: d14Fresh.selected.length,
    d18OverlapCount: d18Subset.length,
    metadataEnrichmentSummary: enrichment.summary,
  };
  writeJsonAtomic(path.join(V21_DIR, 'expansion_sampling_plan.json'), planManifest);
  console.log('=== PREPARE COMPLETE ===', JSON.stringify(planManifest, null, 2));
}

async function phaseFinalize() {
  console.log('[finalize] Merging baseline d10 + expanded d10/d14/d18 teacher evaluations...');
  const baseline = await readJsonlFileStreaming(
    path.join(V21_DIR, 'teacher_evaluations_baseline_d10.jsonl'),
  );
  const allMerged = [...baseline];
  for (const prefix of ['d10a', 'd10b', 'd14', 'd18']) {
    for (let i = 0; i < WORKERS; i += 1) {
      const p = path.join(SHARD_DIR, `${prefix}_${i}.evals.jsonl`);
      if (fs.existsSync(p)) allMerged.push(...(await readJsonlFileStreaming(p)));
    }
  }

  const deduped = [];
  const seenEvalIds = new Set();
  for (const r of allMerged) {
    if (seenEvalIds.has(r.evaluationId)) continue;
    seenEvalIds.add(r.evaluationId);
    deduped.push(r);
  }

  const teExport = exportTeacherEvaluationsToJsonl(deduped, {
    datasetId: 'firebrand-historical-v2',
    datasetVersion: '2.1.0',
  });
  writeTextAtomic(path.join(V21_DIR, 'teacher_evaluations.jsonl'), teExport.jsonlContent);
  writeTextAtomic(path.join(V21_DIR, 'teacher_evaluations.meta.json'), teExport.sidecarJson);

  const quality = evaluateTeacherQualityBatch(deduped, {deduplicateMode: 'flag_duplicates'});
  const consistency = analyzeTeacherConsistency(deduped);
  writeJsonAtomic(path.join(V21_DIR, 'teacher_quality_report.json'), {
    statusCounts: quality.statusCounts,
    totalRecords: consistency.totalRecords,
    validTotal: consistency.validRecords,
    failedTotal: consistency.failedRecords,
    uniquePositionsWithValidEval: consistency.uniqueDatasetPositionIdsEvaluated,
    uniqueCanonicalPositionsEvaluated: consistency.uniqueCanonicalPositionsEvaluated,
    depthHistogram: consistency.depthHistogram,
    mateEvaluations: consistency.scoreTypeDistribution.mate,
  });
  writeJsonAtomic(path.join(V21_DIR, 'teacher_consistency_report.json'), consistency);

  const games = await readJsonlFileStreaming(path.join(V21_DIR, 'games.jsonl'));
  const allPositions = await readJsonlFileStreaming(path.join(V21_DIR, 'positions.jsonl'));
  const isolatedPositions = await readJsonlFileStreaming(path.join(V21_DIR, 'positions_isolated.jsonl'));
  const splitManifest = JSON.parse(fs.readFileSync(path.join(V21_DIR, 'split_manifest.json'), 'utf8'));
  const sources = JSON.parse(fs.readFileSync(path.join(V21_DIR, 'sources.json'), 'utf8'));
  const dedupSummary = JSON.parse(fs.readFileSync(path.join(V21_DIR, 'deduplication_summary.json'), 'utf8'));
  const groups = await readJsonlFileStreaming(path.join(V21_DIR, 'canonical_game_groups.jsonl'));
  const importAudit = JSON.parse(fs.readFileSync(path.join(V21_DIR, 'import_audit.json'), 'utf8'));
  const v2Manifest = JSON.parse(fs.readFileSync(path.join(V2_DIR, 'manifest.json'), 'utf8'));
  const enrichSummary = JSON.parse(fs.readFileSync(path.join(V21_DIR, 'metadata_enrichment_summary.json'), 'utf8'));

  const groupIdByGameId = new Map();
  for (const grp of groups) {
    for (const gid of grp.memberGameIds) groupIdByGameId.set(gid, grp.canonicalGroupId);
  }

  const analytics = analyzeDatasetComposition({
    games,
    positions: allPositions,
    teacherEvaluations: deduped,
    canonicalPositionCount: dedupSummary.canonicalPositions,
    sourceReconciliation: {
      totalParsedEvents: importAudit.cumulative.totalParsedEvents,
      acceptedValidGames: importAudit.cumulative.acceptedValidGames,
      filterRejectedValidGames: importAudit.cumulative.filterRejectedValidGames,
      illegalMoveGames: importAudit.cumulative.illegalMoveGames,
      malformedRecords: importAudit.cumulative.malformedRecords,
      duplicateGamesCollapsed: dedupSummary.duplicateGamesCollapsed,
      balanced: importAudit.cumulative.balanced,
    },
    splitManifest,
    config: {
      datasetId: 'firebrand-historical-v2',
      datasetVersion: '2.1.0',
      sourceManifestSha256: v2Manifest.reproducibilityDigestSha256,
    },
  });
  const proposal = proposeSamplingPlan(analytics, {
    targetPeriodShares: {pre_1950: 0.25, era_1950_1989: 0.25, era_1990_2009: 0.25, era_2010_plus: 0.25},
    targetPhaseShares: {opening: 0.3, middlegame: 0.4, endgame: 0.25, transitional_uncertain: 0.05},
    maxGamesPerPlayer: 200,
  });
  writeTextAtomic(path.join(V21_DIR, 'analytics_report.json'), `${exportAnalyticsToJson(analytics)}\n`);
  writeTextAtomic(path.join(V21_DIR, 'analytics_metrics.csv'), exportAnalyticsToCsv(analytics));
  writeTextAtomic(
    path.join(V21_DIR, 'analytics_summary.md'),
    exportAnalyticsToSummaryMarkdown(analytics, proposal),
  );

  const gameById = new Map(games.map((g) => [g.gameId, g]));
  const evalKeys = new Set(
    deduped
      .filter((r) => r.status === 'valid' && r.whiteScore)
      .map((r) => extractCanonicalFourFieldKey(r.canonicalFen)),
  );
  const coverage = {
    overallIsolatedPositions: isolatedPositions.length,
    overallAllPositions: allPositions.length,
    uniqueCanonicalEvaluated: evalKeys.size,
    byEra: {},
    byPhase: {},
    bySideToMove: {},
    byEcoGroup: {},
    byEventTier: {},
  };
  const incCov = (obj, k, evaluated) => {
    if (!obj[k]) obj[k] = {total: 0, evaluated: 0};
    obj[k].total += 1;
    if (evaluated) obj[k].evaluated += 1;
  };
  for (const p of isolatedPositions) {
    const isEval = evalKeys.has(extractCanonicalFourFieldKey(p.canonicalFen));
    const g = gameById.get(p.gameId);
    const era = g?.metadata.historicalPeriod ?? 'unknown';
    const ecoGrp =
      p.eco && ['A', 'B', 'C', 'D', 'E'].includes(p.eco[0]?.toUpperCase())
        ? p.eco[0].toUpperCase()
        : 'other';
    incCov(coverage.byEra, era, isEval);
    incCov(coverage.byPhase, p.phase, isEval);
    incCov(coverage.bySideToMove, p.sideToMove, isEval);
    incCov(coverage.byEcoGroup, ecoGrp, isEval);
    incCov(coverage.byEventTier, g?.metadata.eventTier ?? 'unknown', isEval);
  }
  writeJsonAtomic(path.join(V21_DIR, 'teacher_coverage_report.json'), coverage);

  const training = buildTrainingExamples({
    games,
    isolatedPositions,
    teacherEvaluations: deduped,
    splitManifest,
    groupIdByGameId,
    preferHighestDepth: true,
  });
  writeShardJsonl(path.join(V21_DIR, 'training_examples.jsonl'), training.examples);
  writeJsonAtomic(path.join(V21_DIR, 'training_examples_summary.json'), training.counts);

  // Also persist compact eligible-only training shard (snapshot-friendly < 30 MB!)
  const eligibleOnly = training.examples.filter((e) => e.eligibility === 'eligible_cp');
  writeShardJsonl(path.join(V21_DIR, 'training_examples_eligible_cp.jsonl'), eligibleOnly);

  const readiness = evaluateTrainingReadiness({
    sources,
    splitManifest,
    analytics,
    trainingCounts: training.counts,
    teacherInvalidPvCount: consistency.invalidOrEmptyPvCount,
    teacherConflictingCount: quality.statusCounts.flagged_conflicting_teacher ?? 0,
    teacherDuplicateCount: quality.statusCounts.flagged_duplicate_evaluation ?? 0,
    teacherDepthHistogram: consistency.depthHistogram,
  });
  writeJsonAtomic(path.join(V21_DIR, 'training_readiness_report.json'), readiness);

  const bySplitCanonical = {train: new Set(), validation: new Set(), test: new Set()};
  for (const ex of eligibleOnly) {
    bySplitCanonical[ex.split].add(ex.positionRef.canonicalPositionKey);
  }
  const overlapTrainVal = [...bySplitCanonical.train].filter((k) => bySplitCanonical.validation.has(k)).length;
  const overlapTrainTest = [...bySplitCanonical.train].filter((k) => bySplitCanonical.test.has(k)).length;
  const overlapValTest = [...bySplitCanonical.validation].filter((k) => bySplitCanonical.test.has(k)).length;

  const shardSpecs = [
    'teacher_evaluations.jsonl',
    'training_examples_eligible_cp.jsonl',
    'metadata_enrichment.jsonl',
  ].map((name) => {
    const f = path.join(V21_DIR, name);
    const info = computeFileSha256Sync(f);
    const lineCount = fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).length;
    return {
      shardName: name,
      kind: name.replace('.jsonl', ''),
      format: 'jsonl',
      recordCount: lineCount,
      byteLength: info.bytes,
      sha256: info.sha256,
    };
  });
  const digest = new StreamingSha256()
    .updateUtf8(shardSpecs.map((s) => `${s.shardName}:${s.sha256}`).join('|'))
    .digestHex();
  const v21Manifest = {
    ...v2Manifest,
    version: '2.1.0',
    updatedAt: new Date().toISOString(),
    baselineParentVersion: '2.0.0',
    counts: {
      ...v2Manifest.counts,
      teacherEvaluations: consistency.validRecords,
      failedTeacherEvaluations: consistency.failedRecords,
      uniqueCanonicalPositionsEvaluated: consistency.uniqueCanonicalPositionsEvaluated,
      eligibleCpTrainingExampleRows: training.counts.eligibleCp,
      eligibleCpUniqueCanonicalTotal:
        bySplitCanonical.train.size + bySplitCanonical.validation.size + bySplitCanonical.test.size,
      eligibleMateExcludedFromCp: training.counts.eligibleMateExcludedFromCp,
      metadataRecoveredTimeControls: enrichSummary.recoveredTimeControls,
    },
    shards: shardSpecs,
    reproducibilityDigestSha256: digest,
  };
  writeJsonAtomic(path.join(V21_DIR, 'manifest.json'), v21Manifest);

  fs.mkdirSync(EXPORT_V21_DIR, {recursive: true});
  const exportFiles = [
    'manifest.json',
    'sources.json',
    'split_manifest.json',
    'teacher_evaluations.jsonl',
    'teacher_evaluations.meta.json',
    'teacher_quality_report.json',
    'teacher_consistency_report.json',
    'teacher_coverage_report.json',
    'metadata_enrichment.jsonl',
    'metadata_enrichment_summary.json',
    'training_examples_eligible_cp.jsonl',
    'training_examples_summary.json',
    'training_readiness_report.json',
    'analytics_report.json',
    'excluded_positions.jsonl',
  ];
  for (const name of exportFiles) {
    fs.copyFileSync(path.join(V21_DIR, name), path.join(EXPORT_V21_DIR, name));
  }
  fs.copyFileSync(
    path.join(REPO_ROOT, 'datasets/exported/firebrand-historical-v2/LICENSE_ATTRIBUTION.txt'),
    path.join(EXPORT_V21_DIR, 'LICENSE_ATTRIBUTION.txt'),
  );
  const sumLines = [...exportFiles, 'LICENSE_ATTRIBUTION.txt'].sort().map((name) => {
    const info = computeFileSha256Sync(path.join(EXPORT_V21_DIR, name));
    return `${info.sha256}  ${name}`;
  });
  writeTextAtomic(path.join(EXPORT_V21_DIR, 'SHA256SUMS.txt'), `${sumLines.join('\n')}\n`);

  console.log(
    '=== FINALIZE v2.1.0 COMPLETE ===',
    JSON.stringify(
      {
        trainingCounts: training.counts,
        uniqueCanonicalEligibleCp: {
          train: bySplitCanonical.train.size,
          validation: bySplitCanonical.validation.size,
          test: bySplitCanonical.test.size,
          overlapTrainVal,
          overlapTrainTest,
          overlapValTest,
        },
        readinessVerdict: readiness.verdict,
        blockers: readiness.blockers.map((b) => b.id),
        warnings: readiness.warnings.map((w) => w.id),
        passedCount: readiness.passedChecks.length,
        consistencySummary: {
          totalRecords: consistency.totalRecords,
          validRecords: consistency.validRecords,
          failedRecords: consistency.failedRecords,
          uniqueCanonicalEvaluated: consistency.uniqueCanonicalPositionsEvaluated,
          depthHistogram: consistency.depthHistogram,
          boundDistribution: consistency.boundDistribution,
          matePositiveWhiteCount: consistency.matePositiveWhiteCount,
          mateNegativeBlackCount: consistency.mateNegativeBlackCount,
          actualBelowRequestedDepthCount: consistency.actualBelowRequestedDepthCount,
          invalidOrEmptyPvCount: consistency.invalidOrEmptyPvCount,
          nodeStatsByDepth: consistency.nodeStatsByDepth,
          crossDepthComparisons: consistency.crossDepthComparisons.map((c) => ({
            pair: `d${c.lowDepth}->d${c.highDepth}`,
            shared: c.sharedCanonicalPositions,
            cpPairs: c.comparedCpPairs,
            matePairs: c.comparedMatePairs,
            meanAbsDeltaCp: c.meanAbsDeltaCp,
            medianAbsDeltaCp: c.medianAbsDeltaCp,
            p90AbsDeltaCp: c.p90AbsDeltaCp,
            maxAbsDeltaCp: c.maxAbsDeltaCp,
            signFlips: c.signFlipCount,
            signFlipRate: c.signFlipRate,
            ge100Cp: c.largeDisagreementGe100CpCount,
            mateSignMismatch: c.mateSignMismatchCount,
            cpToMate: c.cpToMateTransitions,
            mateToCp: c.mateToCpTransitions,
            meanNodeGrowthRatio: c.meanNodeGrowthRatio,
          })),
        },
        metadataEnrichmentSummary: enrichSummary,
      },
      null,
      2,
    ),
  );
}

async function main() {
  const phase = parsePhaseArg();
  if (phase === 'prepare') await phasePrepare();
  else if (phase === 'run-d10-a') {
    await runWorkerBatch({tag: 'd10a', shardPrefix: 'd10a', shardCount: WORKERS, depth: 10, hashMb: 16, runPrefix: 'sf-v21-d10a'});
  } else if (phase === 'run-d10-b') {
    await runWorkerBatch({tag: 'd10b', shardPrefix: 'd10b', shardCount: WORKERS, depth: 10, hashMb: 16, runPrefix: 'sf-v21-d10b'});
  } else if (phase === 'run-d14') {
    await runWorkerBatch({tag: 'd14', shardPrefix: 'd14', shardCount: WORKERS, depth: 14, hashMb: 16, runPrefix: 'sf-v21-d14'});
  } else if (phase === 'run-d18') {
    await runWorkerBatch({tag: 'd18', shardPrefix: 'd18', shardCount: WORKERS, depth: 18, hashMb: 32, runPrefix: 'sf-v21-d18'});
  } else if (phase === 'finalize') {
    await phaseFinalize();
  } else {
    throw new Error('Pass --phase prepare|run-d10-a|run-d10-b|run-d14|run-d18|finalize');
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
