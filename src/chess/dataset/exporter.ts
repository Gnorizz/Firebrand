/**
 * FIREBRAND — Licensing-Gated Multi-Format Dataset Exporter & Round-Trip Verifier (Phase I).
 *
 * Enforces `DatasetProvenanceRegistry.evaluateExportCompatibility` on every export:
 * - Blocks `internal_research_only` (CC-BY-NC-4.0 / TWIC) and `unclear_unverified`
 *   from distributable packages.
 * - Blocks `CC-BY-SA-4.0` broadcasts from `distributable_unrestricted` and enforces
 *   attribution + ShareAlike licence propagation when combined into
 *   `distributable_attribution_share_alike`.
 * - Supports PGN, JSONL, CSV, EPD, teacher evaluation JSONL + sidecar, and full
 *   packages with SHA256SUMS + honest format loss reporting + round-trip validation.
 */

import {DatasetProvenanceRegistry} from './provenance';
import {StreamingSha256} from './sha256';
import {buildDatasetManifest} from './storage';
import {
  DATASET_MANIFEST_SCHEMA_VERSION,
  DATASET_TEACHER_EVAL_SCHEMA_VERSION,
  type BalancingTargetConfig,
  type DatasetAnalyticsReport,
  type DatasetExportFormat,
  type DatasetManifest,
  type DatasetShardDescriptor,
  type DatasetSourceRecord,
  type ExportCompatibilityReport,
  type ExportLossReportEntry,
  type ExportScope,
  type ExportedDatasetPackage,
  type ExtractedPositionRecord,
  type PositionExtractionConfig,
  type QualityFilterConfig,
  type RoundTripVerificationReport,
  type SplitManifest,
  type TeacherEvaluationRecord,
  type ValidatedGameRecord,
} from './types';

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function escapePgnTagValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ');
}

function computeUtf8Descriptor(
  shardName: string,
  kind: DatasetShardDescriptor['kind'],
  format: DatasetShardDescriptor['format'],
  recordCount: number,
  content: string,
): DatasetShardDescriptor {
  const bytes = new TextEncoder().encode(content);
  return {
    shardName,
    kind,
    format,
    recordCount,
    byteLength: bytes.byteLength,
    sha256: new StreamingSha256().update(bytes).digestHex(),
  };
}

export function exportGamesToPgn(games: readonly ValidatedGameRecord[]): {
  readonly content: string;
  readonly lossReport: ExportLossReportEntry;
} {
  const blocks: string[] = [];

  for (const game of games) {
    const headers: [string, string][] = [
      ['Event', game.metadata.event ?? '?'],
      ['Site', game.metadata.site ?? '?'],
      ['Date', game.metadata.date ?? '????.??.??'],
      ['Round', game.metadata.round ?? '?'],
      ['White', game.metadata.white ?? '?'],
      ['Black', game.metadata.black ?? '?'],
      ['Result', game.metadata.result ?? '*'],
    ];

    if (game.metadata.whiteElo !== undefined) {
      headers.push(['WhiteElo', String(game.metadata.whiteElo)]);
    }
    if (game.metadata.blackElo !== undefined) {
      headers.push(['BlackElo', String(game.metadata.blackElo)]);
    }
    if (game.metadata.eco) {
      headers.push(['ECO', game.metadata.eco]);
    }
    if (game.metadata.opening) {
      headers.push(['Opening', game.metadata.opening]);
    }
    if (game.metadata.timeControl) {
      headers.push(['TimeControl', game.metadata.timeControl]);
    }
    if (game.startingFen !== 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1') {
      headers.push(['SetUp', '1'], ['FEN', game.startingFen]);
    }
    headers.push(['FirebrandGameId', game.gameId], ['FirebrandSourceId', game.sourceId]);

    const tagText = headers
      .map(([k, v]) => `[${k} "${escapePgnTagValue(v)}"]`)
      .join('\n');

    const moveTokens: string[] = [];
    for (const step of game.moves) {
      if (step.sideToMove === 'w') {
        moveTokens.push(`${step.fullmoveNumber}.`);
      } else if (step.ply === 1) {
        moveTokens.push(`${step.fullmoveNumber}...`);
      }
      moveTokens.push(step.canonicalSan);
      const commentParts: string[] = [];
      if (step.evalComment) commentParts.push(step.evalComment);
      if (step.clockComment) commentParts.push(step.clockComment);
      if (commentParts.length > 0) {
        moveTokens.push(`{ ${commentParts.join(' ')} }`);
      }
    }
    moveTokens.push(game.metadata.result ?? '*');

    blocks.push(`${tagText}\n\n${moveTokens.join(' ')}`);
  }

  return {
    content: blocks.join('\n\n') + (blocks.length > 0 ? '\n' : ''),
    lossReport: {
      format: 'pgn',
      lossless: false,
      lostFields: [
        'canonicalMoveLineSha256',
        'sourceRecordSha256',
        'validationDiagnostics',
        'teacherEvaluations',
        'splitAssignments',
      ],
      note: 'PGN preserves headers, canonical SAN moves, and original PGN comments, but omits internal validation digests, split assignments, and separate teacher evaluation payloads.',
    },
  };
}

export function exportGamesToJsonl(
  games: readonly ValidatedGameRecord[],
  options?: {readonly includeRawPgn?: boolean},
): {
  readonly content: string;
  readonly lossReport: ExportLossReportEntry;
} {
  const includeRawPgn = options?.includeRawPgn ?? false;
  const lines = games.map((g) => {
    if (includeRawPgn) return JSON.stringify(g);
    const {rawPgn: _omitted, ...withoutRaw} = g;
    return JSON.stringify(withoutRaw);
  });
  return {
    content: lines.join('\n') + (lines.length > 0 ? '\n' : ''),
    lossReport: {
      format: 'jsonl',
      lossless: true,
      lostFields: includeRawPgn ? [] : ['rawPgn'],
      note: includeRawPgn
        ? 'Lossless JSONL export of full validated game records and provenance metadata.'
        : 'Lossless JSONL export of structured game records (rawPgn omitted for compactness; rawPgnExcerpt preserved).',
    },
  };
}

export function exportPositionsToJsonl(positions: readonly ExtractedPositionRecord[]): {
  readonly content: string;
  readonly lossReport: ExportLossReportEntry;
} {
  const lines = positions.map((p) => JSON.stringify(p));
  return {
    content: lines.join('\n') + (lines.length > 0 ? '\n' : ''),
    lossReport: {
      format: 'jsonl',
      lossless: true,
      lostFields: [],
      note: 'Lossless JSONL export of extracted positions, phase evidence, Zobrist keys, and provenance.',
    },
  };
}

export function exportPositionsToCsv(
  positions: readonly ExtractedPositionRecord[],
  teacherEvals?: readonly TeacherEvaluationRecord[],
): {
  readonly content: string;
  readonly lossReport: ExportLossReportEntry;
} {
  const bestTeacherByPosId = new Map<string, TeacherEvaluationRecord>();
  for (const ev of teacherEvals ?? []) {
    if (ev.status !== 'valid' || !ev.whiteScore) continue;
    const prev = bestTeacherByPosId.get(ev.datasetPositionId);
    if (!prev || ev.depth > prev.depth) {
      bestTeacherByPosId.set(ev.datasetPositionId, ev);
    }
  }

  const header = [
    'positionId',
    'canonicalFen',
    'firebrandPositionKey',
    'gameId',
    'ply',
    'sideToMove',
    'phase',
    'tacticalPositionalCategory',
    'previousMoveUci',
    'nextMoveUci',
    'gameResult',
    'timeControlCategory',
    'eco',
    'sourceId',
    'spdxLicence',
    'teacherEngine',
    'teacherDepth',
    'teacherScoreType',
    'teacherWhiteCp',
    'teacherWhiteMate',
    'teacherPv1Uci',
  ]
    .map(escapeCsvCell)
    .join(',');

  const rows = [header];
  for (const pos of positions) {
    const ev = bestTeacherByPosId.get(pos.positionId);
    const ws = ev?.whiteScore;
    rows.push(
      [
        pos.positionId,
        pos.canonicalFen,
        pos.firebrandPositionKey,
        pos.gameId,
        pos.ply,
        pos.sideToMove,
        pos.phase,
        pos.tacticalPositionalCategory,
        pos.previousMoveUci ?? '',
        pos.nextMoveUci ?? '',
        pos.gameResult ?? '',
        pos.timeControlCategory,
        pos.eco ?? '',
        pos.sourceId,
        pos.spdxLicence,
        ev?.engine.engineName ?? '',
        ev?.depth ?? '',
        ws?.type ?? '',
        ws?.type === 'centipawns' ? ws.whiteRelativeCentipawns : '',
        ws?.type === 'mate' ? ws.whiteRelativeMateInMoves : '',
        ev?.pvUci[0] ?? '',
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  }

  return {
    content: rows.join('\n') + '\n',
    lossReport: {
      format: 'csv',
      lossless: false,
      lostFields: [
        'phaseEvidence',
        'attributionNotice',
        'teacherRawScore',
        'teacherScoreBound',
        'fullTeacherPvUci',
        'multipleTeacherEvaluationsPerPosition',
      ],
      note: 'Flat tabular CSV selects at most one deepest valid teacher evaluation per position and omits structured phaseEvidence and full PV arrays.',
    },
  };
}

export function exportPositionsToEpd(
  positions: readonly ExtractedPositionRecord[],
  teacherEvals?: readonly TeacherEvaluationRecord[],
): {
  readonly content: string;
  readonly lossReport: ExportLossReportEntry;
} {
  const bestTeacherByPosId = new Map<string, TeacherEvaluationRecord>();
  for (const ev of teacherEvals ?? []) {
    if (ev.status !== 'valid') continue;
    const prev = bestTeacherByPosId.get(ev.datasetPositionId);
    if (!prev || ev.depth > prev.depth) {
      bestTeacherByPosId.set(ev.datasetPositionId, ev);
    }
  }

  const lines: string[] = [];
  for (const pos of positions) {
    const fourField = pos.canonicalFen.split(/\s+/).slice(0, 4).join(' ');
    const ev = bestTeacherByPosId.get(pos.positionId);
    const ops: string[] = [];

    const bestSan = ev?.pvSan[0] ?? pos.nextMoveSan;
    if (bestSan) {
      ops.push(`bm ${bestSan}`);
    }
    if (ev?.whiteScore) {
      if (ev.whiteScore.type === 'centipawns') {
        const stmCp =
          pos.sideToMove === 'w'
            ? ev.whiteScore.whiteRelativeCentipawns
            : -ev.whiteScore.whiteRelativeCentipawns;
        ops.push(`ce ${stmCp}`);
      } else if (ev.whiteScore.type === 'mate') {
        const stmMate =
          pos.sideToMove === 'w'
            ? ev.whiteScore.whiteRelativeMateInMoves
            : -ev.whiteScore.whiteRelativeMateInMoves;
        ops.push(`dm ${stmMate}`);
      }
      ops.push(`acd ${ev.depth}`);
    }
    if (pos.eco) {
      ops.push(`eco "${escapePgnTagValue(pos.eco)}"`);
    }
    ops.push(`id "${escapePgnTagValue(pos.positionId)}"`);

    lines.push(`${fourField} ${ops.map((o) => `${o};`).join(' ')}`);
  }

  return {
    content: lines.join('\n') + (lines.length > 0 ? '\n' : ''),
    lossReport: {
      format: 'epd',
      lossless: false,
      lostFields: [
        'halfmoveClock',
        'fullmoveNumber',
        'gameProvenanceMetadata',
        'licenceMetadata',
        'phaseEvidence',
        'multiMovePvLines',
        'conflictingTeacherRecords',
      ],
      note: 'EPD 4-field FEN + opcodes omits move counters, full PGN/licence provenance, and multi-move PVs (retains side-to-move ce/dm, best move bm, depth acd, and position id).',
    },
  };
}

export function exportTeacherEvaluationsToJsonl(
  records: readonly TeacherEvaluationRecord[],
  metadata?: {readonly datasetId?: string; readonly datasetVersion?: string},
): {
  readonly jsonlContent: string;
  readonly sidecarJson: string;
} {
  const jsonlContent =
    records.map((r) => JSON.stringify(r)).join('\n') + (records.length > 0 ? '\n' : '');

  const enginesMap = new Map<string, TeacherEvaluationRecord['engine']>();
  let validCount = 0;
  let failedCount = 0;
  for (const r of records) {
    enginesMap.set(r.engine.engineId, r.engine);
    if (r.status === 'valid') validCount += 1;
    else failedCount += 1;
  }

  const sidecarJson =
    JSON.stringify(
      {
        schemaVersion: DATASET_TEACHER_EVAL_SCHEMA_VERSION,
        datasetId: metadata?.datasetId ?? 'unspecified',
        datasetVersion: metadata?.datasetVersion ?? 'unspecified',
        totalRecords: records.length,
        validCount,
        failedCount,
        scorePerspectiveNote:
          'rawScore preserves exact engine perspective (side_to_move or white) and bound; whiteScore is normalized to White-relative centipawns or exact mate-in-N without mate-to-cp conversion.',
        engines: Array.from(enginesMap.values()),
      },
      null,
      2,
    ) + '\n';

  return {jsonlContent, sidecarJson};
}

export interface ExportDatasetPackageParams {
  readonly datasetId: string;
  readonly version: string;
  readonly registry: DatasetProvenanceRegistry;
  readonly exportScope: ExportScope;
  readonly sourceIds?: readonly string[];
  readonly games: readonly ValidatedGameRecord[];
  readonly positions: readonly ExtractedPositionRecord[];
  readonly teacherEvaluations?: readonly TeacherEvaluationRecord[];
  readonly splitManifest?: SplitManifest;
  readonly analyticsReport?: DatasetAnalyticsReport;
  readonly filterConfig?: QualityFilterConfig;
  readonly extractionConfig?: PositionExtractionConfig;
  readonly balancingConfig?: BalancingTargetConfig;
  readonly formats?: readonly DatasetExportFormat[];
  readonly includeRawPgnInJsonl?: boolean;
  readonly duplicateGamesCollapsed?: number;
  readonly canonicalPositionsCount?: number;
  readonly rejectedGamesCount?: number;
  readonly filterRejectedGamesCount?: number;
  readonly illegalGamesCount?: number;
  readonly malformedRecordsCount?: number;
}

export function exportDatasetPackage(
  params: ExportDatasetPackageParams,
): ExportedDatasetPackage {
  const formats = params.formats ?? ['jsonl'];
  const teacherEvals = params.teacherEvaluations ?? [];

  const collectedSourceIds = new Set<string>(params.sourceIds ?? []);
  for (const g of params.games) collectedSourceIds.add(g.sourceId);
  for (const p of params.positions) collectedSourceIds.add(p.sourceId);
  for (const ev of teacherEvals) collectedSourceIds.add(ev.sourceId);

  if (collectedSourceIds.size === 0) {
    throw new Error('Cannot export an empty dataset package with no registered provenance sources.');
  }

  const sourceIdList = Array.from(collectedSourceIds).sort();
  const compatibility = params.registry.evaluateExportCompatibility(
    sourceIdList,
    params.exportScope,
  );

  if (!compatibility.allowed) {
    const blockedDetails = compatibility.blockedSources
      .map((b) => `${b.sourceId} (${b.spdxLicence}): ${b.reason ?? 'disallowed'}`)
      .join('; ');
    throw new Error(
      `EXPORT_LICENCE_BLOCKED for scope "${params.exportScope}": ${blockedDetails}`,
    );
  }

  const sources = sourceIdList.map((id) => params.registry.require(id));
  const files: Record<string, string> = {};
  const shards: DatasetShardDescriptor[] = [];
  const lossNotes: ExportLossReportEntry[] = [];

  if (formats.includes('jsonl')) {
    const gamesOut = exportGamesToJsonl(params.games, {
      includeRawPgn: params.includeRawPgnInJsonl,
    });
    files['games.jsonl'] = gamesOut.content;
    shards.push(
      computeUtf8Descriptor('games.jsonl', 'games', 'jsonl', params.games.length, gamesOut.content),
    );
    lossNotes.push(gamesOut.lossReport);

    const posOut = exportPositionsToJsonl(params.positions);
    files['positions.jsonl'] = posOut.content;
    shards.push(
      computeUtf8Descriptor(
        'positions.jsonl',
        'positions',
        'jsonl',
        params.positions.length,
        posOut.content,
      ),
    );

    if (teacherEvals.length > 0) {
      const teOut = exportTeacherEvaluationsToJsonl(teacherEvals, {
        datasetId: params.datasetId,
        datasetVersion: params.version,
      });
      files['teacher_evaluations.jsonl'] = teOut.jsonlContent;
      files['teacher_evaluations.meta.json'] = teOut.sidecarJson;
      shards.push(
        computeUtf8Descriptor(
          'teacher_evaluations.jsonl',
          'teacher_evals',
          'jsonl',
          teacherEvals.length,
          teOut.jsonlContent,
        ),
      );
    }
  }

  if (formats.includes('pgn')) {
    const pgnOut = exportGamesToPgn(params.games);
    files['games.pgn'] = pgnOut.content;
    shards.push(
      computeUtf8Descriptor('games.pgn', 'games', 'pgn', params.games.length, pgnOut.content),
    );
    lossNotes.push(pgnOut.lossReport);
  }

  if (formats.includes('csv')) {
    const csvOut = exportPositionsToCsv(params.positions, teacherEvals);
    files['positions.csv'] = csvOut.content;
    shards.push(
      computeUtf8Descriptor(
        'positions.csv',
        'positions',
        'csv',
        params.positions.length,
        csvOut.content,
      ),
    );
    lossNotes.push(csvOut.lossReport);
  }

  if (formats.includes('epd')) {
    const epdOut = exportPositionsToEpd(params.positions, teacherEvals);
    files['positions.epd'] = epdOut.content;
    shards.push(
      computeUtf8Descriptor(
        'positions.epd',
        'positions',
        'epd',
        params.positions.length,
        epdOut.content,
      ),
    );
    lossNotes.push(epdOut.lossReport);
  }

  let splitManifestSha256: string | undefined;
  if (params.splitManifest) {
    const splitJson = JSON.stringify(params.splitManifest, null, 2) + '\n';
    files['split_manifest.json'] = splitJson;
    splitManifestSha256 = new StreamingSha256().updateUtf8(splitJson).digestHex();
  }

  let analyticsReportSha256: string | undefined;
  if (params.analyticsReport) {
    const analyticsJson = JSON.stringify(params.analyticsReport, null, 2) + '\n';
    files['analytics_report.json'] = analyticsJson;
    analyticsReportSha256 = new StreamingSha256().updateUtf8(analyticsJson).digestHex();
  }

  if (compatibility.attributionRequired || compatibility.shareAlikeRequired) {
    const lines = [
      `Dataset: ${params.datasetId} (v${params.version})`,
      `Resulting Bundle Licence: ${compatibility.resultingBundleLicence}`,
      `ShareAlike Required: ${String(compatibility.shareAlikeRequired)}`,
      `Commercial Use Allowed: ${String(compatibility.commercialUseAllowed)}`,
      '',
      'Attribution Notices:',
      ...compatibility.attributionNotices.map((n) => `- ${n}`),
      '',
      'Source Provenance Summary:',
      ...sources.map(
        (s) =>
          `- ${s.sourceName} (${s.publisher}) | SPDX: ${s.spdxLicence} | SHA-256: ${s.sha256}`,
      ),
    ];
    files['LICENSE_ATTRIBUTION.txt'] = lines.join('\n') + '\n';
  }

  const validTeacherCount = teacherEvals.filter((e) => e.status === 'valid').length;
  const failedTeacherCount = teacherEvals.length - validTeacherCount;

  const manifest = buildDatasetManifest({
    datasetId: params.datasetId,
    version: params.version,
    sources,
    compatibilityReport: compatibility,
    counts: {
      importedGames: params.games.length,
      validGames: params.games.filter((g) => g.isValid).length,
      rejectedGames:
        params.rejectedGamesCount ?? params.games.filter((g) => !g.isValid).length,
      ...(params.filterRejectedGamesCount !== undefined
        ? {filterRejectedGames: params.filterRejectedGamesCount}
        : {}),
      ...(params.illegalGamesCount !== undefined
        ? {illegalGames: params.illegalGamesCount}
        : {}),
      ...(params.malformedRecordsCount !== undefined
        ? {malformedRecords: params.malformedRecordsCount}
        : {}),
      duplicateGamesCollapsed: params.duplicateGamesCollapsed ?? 0,
      extractedPositions: params.positions.length,
      canonicalPositions:
        params.canonicalPositionsCount ??
        new Set(params.positions.map((p) => p.canonicalFen.split(/\s+/).slice(0, 4).join(' ')))
          .size,
      teacherEvaluations: validTeacherCount,
      failedTeacherEvaluations: failedTeacherCount,
    },
    shards,
    splitManifestSha256,
    analyticsReportSha256,
    filterConfig: params.filterConfig,
    extractionConfig: params.extractionConfig,
    balancingConfig: params.balancingConfig,
  });

  files['manifest.json'] = JSON.stringify(manifest, null, 2) + '\n';

  const checksumLines = Object.keys(files)
    .sort()
    .map((filename) => {
      const sha = new StreamingSha256().updateUtf8(files[filename]).digestHex();
      return `${sha}  ${filename}`;
    });
  const checksumsTxt = checksumLines.join('\n') + '\n';
  files['SHA256SUMS.txt'] = checksumsTxt;

  return {
    manifest,
    compatibilityReport: compatibility,
    lossNotes,
    files,
    checksumsTxt,
  };
}

export function verifyExportImportRoundTrip(
  files: Readonly<Record<string, string>>,
  expectedLossReports: readonly ExportLossReportEntry[] = [],
): RoundTripVerificationReport {
  const errors: string[] = [];

  const manifestRaw = files['manifest.json'];
  if (!manifestRaw) {
    errors.push('Missing manifest.json in exported package.');
    return {
      ok: false,
      manifestValid: false,
      schemaValid: false,
      gamesCountMatched: false,
      positionsCountMatched: false,
      teacherEvalsCountMatched: false,
      hashesMatched: false,
      splitManifestMatched: false,
      licenceMetadataPreserved: false,
      observedCounts: {games: 0, positions: 0, teacherEvaluations: 0},
      formatLossReports: expectedLossReports,
      errors,
    };
  }

  let manifest: DatasetManifest;
  try {
    manifest = JSON.parse(manifestRaw) as DatasetManifest;
  } catch (err) {
    errors.push(`Invalid manifest.json JSON: ${err instanceof Error ? err.message : 'parse error'}`);
    return {
      ok: false,
      manifestValid: false,
      schemaValid: false,
      gamesCountMatched: false,
      positionsCountMatched: false,
      teacherEvalsCountMatched: false,
      hashesMatched: false,
      splitManifestMatched: false,
      licenceMetadataPreserved: false,
      observedCounts: {games: 0, positions: 0, teacherEvaluations: 0},
      formatLossReports: expectedLossReports,
      errors,
    };
  }

  const schemaValid = manifest.schemaVersion === DATASET_MANIFEST_SCHEMA_VERSION;
  const manifestValid = schemaValid && Boolean(manifest.datasetId) && Boolean(manifest.version);
  if (!schemaValid) {
    errors.push(`Unexpected manifest schemaVersion: ${String(manifest.schemaVersion)}`);
  }

  let hashesMatched = true;
  for (const shard of manifest.shards) {
    const content = files[shard.shardName];
    if (content === undefined) {
      hashesMatched = false;
      errors.push(`Missing shard "${shard.shardName}" declared in manifest.`);
      continue;
    }
    const bytes = new TextEncoder().encode(content);
    const sha = new StreamingSha256().update(bytes).digestHex();
    if (bytes.byteLength !== shard.byteLength || sha !== shard.sha256) {
      hashesMatched = false;
      errors.push(`Shard "${shard.shardName}" checksum/size mismatch.`);
    }
  }

  // Verify SHA256SUMS.txt if present
  if (files['SHA256SUMS.txt']) {
    for (const line of files['SHA256SUMS.txt'].split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const m = /^([a-f0-9]{64})\s+(.+)$/.exec(trimmed);
      if (!m) {
        hashesMatched = false;
        errors.push(`Malformed SHA256SUMS.txt line: "${trimmed}"`);
        continue;
      }
      const [, expectedSha, filename] = m;
      const content = files[filename];
      if (content === undefined) {
        hashesMatched = false;
        errors.push(`Missing file "${filename}" listed in SHA256SUMS.txt.`);
        continue;
      }
      const observed = new StreamingSha256().updateUtf8(content).digestHex();
      if (observed !== expectedSha) {
        hashesMatched = false;
        errors.push(`SHA256SUMS mismatch for "${filename}".`);
      }
    }
  }

  const parseJsonlLines = <T>(raw: string | undefined, label: string): T[] => {
    if (!raw) return [];
    const items: T[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        items.push(JSON.parse(trimmed) as T);
      } catch (err) {
        errors.push(
          `Corrupted JSONL line in "${label}": ${err instanceof Error ? err.message : 'parse error'}`,
        );
      }
    }
    return items;
  };

  const parsedGames = parseJsonlLines<ValidatedGameRecord>(files['games.jsonl'], 'games.jsonl');
  const parsedPositions = parseJsonlLines<ExtractedPositionRecord>(
    files['positions.jsonl'],
    'positions.jsonl',
  );
  const parsedTeacherEvals = parseJsonlLines<TeacherEvaluationRecord>(
    files['teacher_evaluations.jsonl'],
    'teacher_evaluations.jsonl',
  );

  const gamesCountMatched =
    files['games.jsonl'] === undefined || parsedGames.length === manifest.counts.importedGames;
  const positionsCountMatched =
    files['positions.jsonl'] === undefined ||
    parsedPositions.length === manifest.counts.extractedPositions;
  const expectedTeacherTotal =
    manifest.counts.teacherEvaluations + manifest.counts.failedTeacherEvaluations;
  const teacherEvalsCountMatched =
    files['teacher_evaluations.jsonl'] === undefined ||
    parsedTeacherEvals.length === expectedTeacherTotal;

  if (!gamesCountMatched) {
    errors.push(
      `games.jsonl count (${parsedGames.length}) != manifest.counts.importedGames (${manifest.counts.importedGames}).`,
    );
  }
  if (!positionsCountMatched) {
    errors.push(
      `positions.jsonl count (${parsedPositions.length}) != manifest.counts.extractedPositions (${manifest.counts.extractedPositions}).`,
    );
  }
  if (!teacherEvalsCountMatched) {
    errors.push(
      `teacher_evaluations.jsonl count (${parsedTeacherEvals.length}) != expected (${expectedTeacherTotal}).`,
    );
  }

  let splitManifestMatched = true;
  if (manifest.splitManifestSha256) {
    const splitRaw = files['split_manifest.json'];
    if (!splitRaw) {
      splitManifestMatched = false;
      errors.push('Manifest references splitManifestSha256 but split_manifest.json is missing.');
    } else {
      const splitSha = new StreamingSha256().updateUtf8(splitRaw).digestHex();
      if (splitSha !== manifest.splitManifestSha256) {
        splitManifestMatched = false;
        errors.push('split_manifest.json SHA-256 mismatch.');
      }
    }
  }

  const licenceMetadataPreserved =
    Array.isArray(manifest.sources) &&
    manifest.sources.length > 0 &&
    Boolean(manifest.sourceLicenceSummary?.resultingBundleLicence) &&
    (!manifest.sourceLicenceSummary.attributionRequired ||
      files['LICENSE_ATTRIBUTION.txt'] !== undefined);

  if (!licenceMetadataPreserved) {
    errors.push('Licence or attribution metadata was not preserved cleanly across export.');
  }

  return {
    ok:
      errors.length === 0 &&
      manifestValid &&
      schemaValid &&
      gamesCountMatched &&
      positionsCountMatched &&
      teacherEvalsCountMatched &&
      hashesMatched &&
      splitManifestMatched &&
      licenceMetadataPreserved,
    manifestValid,
    schemaValid,
    gamesCountMatched,
    positionsCountMatched,
    teacherEvalsCountMatched,
    hashesMatched,
    splitManifestMatched,
    licenceMetadataPreserved,
    observedCounts: {
      games: parsedGames.length,
      positions: parsedPositions.length,
      teacherEvaluations: parsedTeacherEvals.length,
    },
    formatLossReports: expectedLossReports,
    errors,
  };
}
