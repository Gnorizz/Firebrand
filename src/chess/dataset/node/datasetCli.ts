/**
 * FIREBRAND — Standalone Node.js Dataset Pipeline CLI & Streaming Runner (Phase J).
 *
 * Strictly isolated under `src/chess/dataset/node/` (zero browser/Worker leakage).
 * Covers end-to-end streaming workflows:
 *   inspect | validate-source | import | extract | deduplicate | split |
 *   analytics | import-evals | evaluate-stockfish | export | verify | resume
 *
 * Design invariants:
 * - Deterministic exit codes: 0 (success), 2 (completed with warnings/rejections/partial checkpoint), 1 (failure).
 * - Explicit `--dry-run` and `--overwrite` (`allowOverwrite: false` by default).
 * - Bounded-memory streaming decompression, PGN/JSONL parsing, NDJSONL shard writing, and SHA-256 hashing.
 * - Clean cancellation via `AbortSignal` / `SIGINT` / `SIGTERM` preserving atomic checkpoints.
 * - Strict checkpoint verification (source SHA-256 + canonical config digest) on resume.
 */

import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as readline from 'node:readline';
import {
  analyzeDatasetComposition,
  exportAnalyticsToCsv,
  exportAnalyticsToJson,
  exportAnalyticsToSummaryMarkdown,
  proposeSamplingPlan,
} from '../analytics';
import {openBoundedDecompressedStream, inferCompressionFromFilename, resolveResourceLimits} from '../decompression';
import {deduplicateDataset} from '../deduplication';
import {exportDatasetPackage, exportTeacherEvaluationsToJsonl, verifyExportImportRoundTrip} from '../exporter';
import {DatasetPositionExtractor} from '../extractor';
import {QualityFilterRunner} from '../filtering';
import {
  createSourceRecordFromTemplate,
  DatasetProvenanceRegistry,
  KNOWN_DATASET_SOURCES,
  hasPathTraversalSegment,
} from '../provenance';
import {StreamingSha256} from '../sha256';
import {splitDatasetLeakageProof} from '../splitting';
import {buildDatasetManifest, FIREBRAND_SOFTWARE_VERSION, makeDatasetKey} from '../storage';
import {streamJsonlRecords} from '../streamingJsonl';
import {streamPgnGames} from '../streamingPgn';
import {
  acquireTeacherEvaluations,
  evaluateTeacherQualityBatch,
  importExternalEvaluationAnnotations,
  parseLichessEvalJsonlRow,
  type ImportExternalEvalInput,
} from '../teacherEvaluation';
import {
  DATASET_MANIFEST_SCHEMA_VERSION,
  type DatasetAnalyticsReport,
  type DatasetCompressionFormat,
  type DatasetContentFormat,
  type DatasetExportFormat,
  type DatasetManifest,
  type DatasetShardDescriptor,
  type DatasetSourceRecord,
  type ExportScope,
  type ExtractedPositionRecord,
  type GamePhaseLabel,
  type HistoricalPeriodBucket,
  type IngestionCheckpoint,
  type LicenceClass,
  type MalformedRecordEntry,
  type PositionExtractionConfig,
  type PositionSamplingStrategy,
  type QualityFilterConfig,
  type RejectedFilteredGame,
  type SourceRecordReconciliation,
  type SplitManifest,
  type SplitStrategy,
  type TeacherEvaluationCheckpoint,
  type TeacherEvaluationRecord,
  type TeacherSearchLimits,
  type ValidatedGameRecord,
} from '../types';
import {validateStreamingPgnEvent} from '../validator';
import {
  computeProcessingConfigDigest,
  DATASET_PIPELINE_CHECKPOINT_SCHEMA_VERSION,
  validateCheckpointCompatibility,
  type DatasetPipelineCheckpoint,
  type DatasetWorkerProcessingConfig,
} from '../workerProtocol';
import {computeLocalFileDigest, inferContentFormatFromFilename} from './cliIngest';
import {NodeFileDatasetStore} from './fileDatasetStore';
import {createBundledStockfishNodeTransport, createNodeProcessUciTransport} from './uciProcessAdapter';
import {createNodeCliZstdAdapter, resolveSafeInputFilePath} from './zstdCliAdapter';
import {createManagedUciAdapter} from '../../engineManager/uciWorkerRuntime';

export type DatasetCliExitCode = 0 | 1 | 2;

export interface DatasetCliIo {
  stdout(line: string): void;
  stderr(line: string): void;
}

export interface DatasetCliReport {
  readonly ok: boolean;
  readonly exitCode: DatasetCliExitCode;
  readonly command: string;
  readonly dryRun: boolean;
  readonly timestamp: string;
  readonly elapsedMs: number;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface RunDatasetCliOptions {
  readonly io?: DatasetCliIo;
  readonly signal?: AbortSignal;
  readonly repoRoot?: string;
}

interface ParsedCliArgs {
  readonly command: string;
  readonly flags: ReadonlyMap<string, string | boolean>;
  readonly positionals: readonly string[];
}

class StreamingJsonlDiskWriter {
  private readonly tmpPath: string;
  private readonly targetPath: string;
  private readonly stream: fs.WriteStream;
  private readonly hasher = new StreamingSha256();
  private readonly encoder = new TextEncoder();
  private count = 0;
  private bytes = 0;
  private closed = false;

  public constructor(targetPath: string) {
    this.targetPath = path.resolve(targetPath);
    fs.mkdirSync(path.dirname(this.targetPath), {recursive: true});
    this.tmpPath = `${this.targetPath}.tmp-${process.pid}-${Date.now()}`;
    this.stream = fs.createWriteStream(this.tmpPath, {encoding: 'utf8'});
  }

  public async writeRecord(record: unknown): Promise<void> {
    if (this.closed) {
      throw new Error(`Writer already closed for ${this.targetPath}.`);
    }
    const line = `${JSON.stringify(record)}\n`;
    const u8 = this.encoder.encode(line);
    this.hasher.update(u8);
    this.bytes += u8.byteLength;
    this.count += 1;
    if (!this.stream.write(line)) {
      await new Promise<void>((resolve, reject) => {
        const onDrain = () => {
          this.stream.off('error', onError);
          resolve();
        };
        const onError = (err: Error) => {
          this.stream.off('drain', onDrain);
          reject(err);
        };
        this.stream.once('drain', onDrain);
        this.stream.once('error', onError);
      });
    }
  }

  public async commit(): Promise<{
    readonly recordCount: number;
    readonly byteLength: number;
    readonly sha256: string;
    readonly path: string;
  }> {
    if (this.closed) {
      throw new Error(`Writer already finalized for ${this.targetPath}.`);
    }
    this.closed = true;
    await new Promise<void>((resolve, reject) => {
      this.stream.on('error', reject);
      this.stream.end(() => resolve());
    });
    fs.renameSync(this.tmpPath, this.targetPath);
    return {
      recordCount: this.count,
      byteLength: this.bytes,
      sha256: this.hasher.digestHex(),
      path: this.targetPath,
    };
  }

  public abortCleanup(): void {
    if (this.closed) return;
    this.closed = true;
    this.stream.destroy();
    try {
      if (fs.existsSync(this.tmpPath)) {
        fs.unlinkSync(this.tmpPath);
      }
    } catch {
      // Ignore cleanup error
    }
  }
}

export function formatDatasetCliHelp(): string {
  return [
    'FIREBRAND Dataset Pipeline CLI (Phase J)',
    '',
    'Usage:',
    '  dataset-cli <command> [options]',
    '',
    'Commands:',
    '  inspect            Inspect a raw archive (.pgn/.pgn.gz/.pgn.zst/.jsonl*) or stored dataset directory',
    '  validate-source    Validate source metadata, SHA-256 digest, and licence export compatibility',
    '  import             Stream, decompress, validate with FirebrandCore, filter, and extract positions',
    '  extract            Extract positions from stored games.jsonl into positions.jsonl',
    '  deduplicate        Deduplicate stored games & positions into canonical cluster records',
    '  split              Generate leakage-proof train/validation/test SplitManifest',
    '  analytics          Compute dataset analytics, concentration HHI, and balancing proposals',
    '  import-evals       Import verified external JSONL evaluations (e.g. Lichess evals)',
    '  evaluate-stockfish Run bundled Stockfish 19 Lite WASM (or --uci-command) on stored/sampled positions',
    '  export             Verify licences and export package (jsonl, pgn, csv, epd) with SHA256SUMS',
    '  verify             Verify manifest, SHA256SUMS, and round-trip integrity of stored/exported dataset',
    '  resume             Resume an interrupted import or Stockfish checkpoint with strict hash checks',
    '',
    'Common Options:',
    '  --input <path>            Input PGN/JSONL archive or file',
    '  --store-dir <dir>         Root dataset store directory (default: ./datasets/store)',
    '  --export-dir <dir>        Export output directory',
    '  --dataset-id <id>         Dataset identifier',
    '  --dataset-version <ver>   Dataset version tag (default: 1.0.0)',
    '  --source-id <id>          Explicit sourceId',
    '  --template <id>           Known template (lichess_standard_games, lichess_broadcasts, ...)',
    '  --source-name <name>      Custom source display name (when not using --template)',
    '  --publisher <name>        Custom publisher name',
    '  --url <url>               Source URL',
    '  --licence-class <cls>     cc0_public_domain | open_with_attribution | open_with_attribution_share_alike | internal_research_only | unclear_unverified',
    '  --spdx <id>               SPDX identifier (e.g. CC0-1.0, CC-BY-SA-4.0, CC-BY-4.0)',
    '  --attribution <text>      Attribution notice text',
    '  --scope <scope>           distributable_unrestricted | distributable_attribution_share_alike | internal_research_only',
    '  --formats <list>          Comma-separated export formats: jsonl,pgn,csv,epd',
    '  --strategy <name>         Extraction (fixed_interval|full_game_strided|endgame_weighted|balanced_by_phase) or split strategy',
    '  --strict-isolation        Enforce strict canonical position isolation across splits (writes excluded_positions.jsonl & positions_isolated.jsonl)',
    '  --seed <int>              Deterministic PRNG seed (default: 42)',
    '  --max-games <n>           Maximum game records to read',
    '  --max-positions <n>       Maximum teacher sample positions',
    '  --ply-interval <n>        Ply interval for fixed_interval extraction (default: 2)',
    '  --max-per-game <n>        Max extracted positions per game (default: 24)',
    '  --min-elo <n>             Minimum rating filter',
    '  --depth <n>               Stockfish fixed search depth',
    '  --nodes <n>               Stockfish fixed node budget',
    '  --time-ms <n>             Stockfish fixed time budget in ms',
    '  --uci-command <cmd>       Optional external UCI binary instead of bundled Stockfish 19 WASM',
    '  --checkpoint <path>       Atomic checkpoint JSON path',
    '  --append                  Append another registered source into existing dataset store',
    '  --allow-reprocess         Allow resume when processing rules changed (restarts from record 1)',
    '  --overwrite               Permit overwriting existing artifacts (default: false)',
    '  --dry-run                 Validate args, licences, and overwrite safety without writing files',
    '  --json                    Emit single machine-readable JSON result object to stdout',
    '  --quiet                   Suppress incremental progress lines',
    '  --help, -h                Show this help text',
  ].join('\n');
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      flags.set('help', true);
      continue;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx > 2) {
        const key = token.slice(2, eqIdx);
        const val = token.slice(eqIdx + 1);
        flags.set(key, val);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          flags.set(key, next);
          i += 1;
        } else {
          flags.set(key, true);
        }
      }
      continue;
    }
    positionals.push(token);
  }

  const command = positionals[0] ?? (flags.has('help') ? 'help' : '');
  return {
    command,
    flags,
    positionals: positionals.slice(1),
  };
}

function strFlag(flags: ReadonlyMap<string, string | boolean>, name: string): string | undefined {
  const val = flags.get(name);
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function boolFlag(flags: ReadonlyMap<string, string | boolean>, name: string): boolean {
  const val = flags.get(name);
  if (val === true) return true;
  if (typeof val === 'string') {
    return val.toLowerCase() === 'true' || val === '1' || val.toLowerCase() === 'yes';
  }
  return false;
}

function intFlag(flags: ReadonlyMap<string, string | boolean>, name: string): number | undefined {
  const raw = strFlag(flags, name);
  if (raw === undefined) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Flag "--${name}" expects an integer, received "${raw}".`);
  }
  return parsed;
}

function assertSafeDirPath(rawPath: string, label: string): string {
  if (hasPathTraversalSegment(rawPath)) {
    throw new Error(`Unsafe ${label} path "${rawPath}" containing ".." segment.`);
  }
  return path.resolve(rawPath);
}

function buildSourceRecordFromCli(params: {
  readonly flags: ReadonlyMap<string, string | boolean>;
  readonly filePath?: string;
  readonly compressedBytes: number;
  readonly sha256: string;
}): DatasetSourceRecord {
  const registry = new DatasetProvenanceRegistry();
  const templateId = strFlag(params.flags, 'template');
  const filename = params.filePath
    ? path.basename(params.filePath)
    : strFlag(params.flags, 'filename') ?? 'dataset.pgn';
  const compression: DatasetCompressionFormat = params.filePath
    ? inferCompressionFromFilename(params.filePath)
    : (strFlag(params.flags, 'compression') as DatasetCompressionFormat | undefined) ?? 'none';
  const contentFormat: DatasetContentFormat = params.filePath
    ? inferContentFormatFromFilename(params.filePath)
    : (strFlag(params.flags, 'format') as DatasetContentFormat | undefined) ?? 'pgn';

  if (templateId) {
    if (!KNOWN_DATASET_SOURCES[templateId]) {
      throw new Error(
        `Unknown --template "${templateId}". Known templates: ${Object.keys(KNOWN_DATASET_SOURCES).join(', ')}.`,
      );
    }
    const created = createSourceRecordFromTemplate(templateId, {
      sourceId: strFlag(params.flags, 'source-id'),
      url: strFlag(params.flags, 'url'),
      retrievedAt: strFlag(params.flags, 'retrieved-at') ?? new Date().toISOString(),
      originalFilename: filename,
      compression,
      contentFormat,
      compressedBytes: params.compressedBytes,
      sha256: params.sha256,
      notes: strFlag(params.flags, 'notes'),
    });
    return registry.register(created);
  }

  const licenceClass = (strFlag(params.flags, 'licence-class') ??
    'unclear_unverified') as LicenceClass;
  const spdxLicence = strFlag(params.flags, 'spdx') ?? 'UNSPECIFIED';
  const sourceName =
    strFlag(params.flags, 'source-name') ?? `Custom Source (${filename})`;
  const publisher = strFlag(params.flags, 'publisher') ?? 'Unspecified';
  const url = strFlag(params.flags, 'url') ?? 'file://local-import';
  const attributionNotice = strFlag(params.flags, 'attribution');
  const attributionRequired =
    licenceClass === 'open_with_attribution' ||
    licenceClass === 'open_with_attribution_share_alike' ||
    Boolean(attributionNotice);
  const shareAlikeRequired = licenceClass === 'open_with_attribution_share_alike';
  const commercialUseAllowed =
    licenceClass === 'cc0_public_domain' ||
    licenceClass === 'open_with_attribution' ||
    licenceClass === 'open_with_attribution_share_alike';

  return registry.register({
    sourceId: strFlag(params.flags, 'source-id'),
    sourceName,
    publisher,
    url,
    retrievedAt: strFlag(params.flags, 'retrieved-at') ?? new Date().toISOString(),
    originalFilename: filename,
    compression,
    contentFormat,
    compressedBytes: params.compressedBytes,
    sha256: params.sha256,
    licenceClass,
    spdxLicence,
    attributionRequired,
    attributionNotice,
    shareAlikeRequired,
    commercialUseAllowed,
    notes: strFlag(params.flags, 'notes'),
  });
}

function createNodeFileByteStream(filePath: string): ReadableStream<Uint8Array> {
  const nodeRead = fs.createReadStream(filePath, {highWaterMark: 64 * 1024});
  return new ReadableStream<Uint8Array>({
    start(controller) {
      nodeRead.on('data', (buf: Buffer | string) => {
        const u8 =
          typeof buf === 'string'
            ? new TextEncoder().encode(buf)
            : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        controller.enqueue(u8);
      });
      nodeRead.on('end', () => controller.close());
      nodeRead.on('error', (err) => controller.error(err));
    },
    cancel() {
      nodeRead.destroy();
    },
  });
}

function writeJsonAtomically(filePath: string, data: unknown): void {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), {recursive: true});
  const tmpPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, resolved);
}

function writeTextAtomically(filePath: string, text: string): void {
  const resolved = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolved), {recursive: true});
  const tmpPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, text, 'utf8');
  fs.renameSync(tmpPath, resolved);
}

async function readJsonlFileStreaming<T>(filePath: string): Promise<T[]> {
  if (!fs.existsSync(filePath)) return [];
  const items: T[] = [];
  const input = fs.createReadStream(filePath, {encoding: 'utf8'});
  const rl = readline.createInterface({input, crlfDelay: Infinity});
  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      items.push(JSON.parse(trimmed) as T);
    }
  } finally {
    rl.close();
    input.destroy();
  }
  return items;
}

function resolveDatasetDir(storeDir: string, datasetId: string, version: string): string {
  makeDatasetKey(datasetId, version);
  const safeStore = assertSafeDirPath(storeDir, 'store-dir');
  return path.join(safeStore, datasetId, version);
}

function readSourcesJson(datasetDir: string): DatasetSourceRecord[] {
  const sourcesPath = path.join(datasetDir, 'sources.json');
  if (fs.existsSync(sourcesPath)) {
    return JSON.parse(fs.readFileSync(sourcesPath, 'utf8')) as DatasetSourceRecord[];
  }
  const manifestPath = path.join(datasetDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as DatasetManifest;
    return [...manifest.sources];
  }
  return [];
}

function computeFileSha256Sync(filePath: string): {readonly sha256: string; readonly bytes: number} {
  const buf = fs.readFileSync(filePath);
  return {
    sha256: createHash('sha256').update(buf).digest('hex'),
    bytes: buf.byteLength,
  };
}

async function computeJsonlShardDescriptor(
  shardName: string,
  kind: DatasetShardDescriptor['kind'],
  filePath: string,
): Promise<DatasetShardDescriptor> {
  const hasher = new StreamingSha256();
  const input = fs.createReadStream(filePath);
  let byteLength = 0;
  let recordCount = 0;
  let trailingByte = 10;
  let leftoverHasContent = false;
  for await (const chunk of input as AsyncIterable<Buffer>) {
    const u8 = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    hasher.update(u8);
    byteLength += u8.byteLength;
    for (let i = 0; i < u8.byteLength; i += 1) {
      const b = u8[i];
      if (b === 10) {
        if (leftoverHasContent) {
          recordCount += 1;
          leftoverHasContent = false;
        }
      } else if (b !== 13 && b !== 32 && b !== 9) {
        leftoverHasContent = true;
      }
      trailingByte = b;
    }
  }
  if (byteLength > 0 && trailingByte !== 10 && leftoverHasContent) {
    recordCount += 1;
  }
  return {
    shardName,
    kind,
    format: 'jsonl',
    recordCount,
    byteLength,
    sha256: hasher.digestHex(),
  };
}

async function refreshStoreManifest(
  datasetDir: string,
  patch: {
    readonly counts?: Partial<DatasetManifest['counts']>;
    readonly splitManifestSha256?: string;
    readonly analyticsReportSha256?: string;
    readonly extractionConfig?: PositionExtractionConfig;
  } = {},
): Promise<DatasetManifest | null> {
  const manifestPath = path.join(datasetDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as DatasetManifest;
  const sources = readSourcesJson(datasetDir);
  if (sources.length === 0) return existing;

  const shards: DatasetShardDescriptor[] = [];
  const gamesPath = path.join(datasetDir, 'games.jsonl');
  const positionsPath = path.join(datasetDir, 'positions.jsonl');
  const tePath = path.join(datasetDir, 'teacher_evaluations.jsonl');

  let gamesDesc: DatasetShardDescriptor | undefined;
  let posDesc: DatasetShardDescriptor | undefined;
  let teDesc: DatasetShardDescriptor | undefined;

  if (fs.existsSync(gamesPath)) {
    gamesDesc = await computeJsonlShardDescriptor('games.jsonl', 'games', gamesPath);
    shards.push(gamesDesc);
  }
  if (fs.existsSync(positionsPath)) {
    posDesc = await computeJsonlShardDescriptor('positions.jsonl', 'positions', positionsPath);
    shards.push(posDesc);
  }
  if (fs.existsSync(tePath)) {
    teDesc = await computeJsonlShardDescriptor('teacher_evaluations.jsonl', 'teacher_evals', tePath);
    if (teDesc.recordCount > 0) {
      shards.push(teDesc);
    }
  }

  const registry = new DatasetProvenanceRegistry();
  for (const s of sources) registry.register(s);
  const compat = registry.evaluateExportCompatibility(
    sources.map((s) => s.sourceId),
    existing.sourceLicenceSummary.exportScope,
  );
  const finalCompat = compat.allowed
    ? compat
    : registry.evaluateExportCompatibility(
        sources.map((s) => s.sourceId),
        'internal_research_only',
      );

  const mergedCounts: DatasetManifest['counts'] = {
    importedGames: patch.counts?.importedGames ?? gamesDesc?.recordCount ?? existing.counts.importedGames,
    validGames: patch.counts?.validGames ?? gamesDesc?.recordCount ?? existing.counts.validGames,
    rejectedGames: patch.counts?.rejectedGames ?? existing.counts.rejectedGames,
    ...(patch.counts?.filterRejectedGames !== undefined || existing.counts.filterRejectedGames !== undefined
      ? {filterRejectedGames: patch.counts?.filterRejectedGames ?? existing.counts.filterRejectedGames}
      : {}),
    ...(patch.counts?.illegalGames !== undefined || existing.counts.illegalGames !== undefined
      ? {illegalGames: patch.counts?.illegalGames ?? existing.counts.illegalGames}
      : {}),
    ...(patch.counts?.malformedRecords !== undefined || existing.counts.malformedRecords !== undefined
      ? {malformedRecords: patch.counts?.malformedRecords ?? existing.counts.malformedRecords}
      : {}),
    duplicateGamesCollapsed:
      patch.counts?.duplicateGamesCollapsed ?? existing.counts.duplicateGamesCollapsed,
    extractedPositions:
      patch.counts?.extractedPositions ?? posDesc?.recordCount ?? existing.counts.extractedPositions,
    canonicalPositions:
      patch.counts?.canonicalPositions ?? existing.counts.canonicalPositions,
    teacherEvaluations:
      patch.counts?.teacherEvaluations ?? existing.counts.teacherEvaluations,
    failedTeacherEvaluations:
      patch.counts?.failedTeacherEvaluations ?? existing.counts.failedTeacherEvaluations,
  };

  const splitSha =
    patch.splitManifestSha256 ??
    (fs.existsSync(path.join(datasetDir, 'split_manifest.json'))
      ? computeFileSha256Sync(path.join(datasetDir, 'split_manifest.json')).sha256
      : existing.splitManifestSha256);
  const analyticsSha =
    patch.analyticsReportSha256 ??
    (fs.existsSync(path.join(datasetDir, 'analytics_report.json'))
      ? computeFileSha256Sync(path.join(datasetDir, 'analytics_report.json')).sha256
      : existing.analyticsReportSha256);

  const updated = buildDatasetManifest({
    datasetId: existing.datasetId,
    version: existing.version,
    createdAt: existing.createdAt,
    sources,
    compatibilityReport: finalCompat,
    counts: mergedCounts,
    shards,
    splitManifestSha256: splitSha,
    analyticsReportSha256: analyticsSha,
    filterConfig: existing.filterConfig,
    extractionConfig: patch.extractionConfig ?? existing.extractionConfig,
    balancingConfig: existing.balancingConfig,
  });
  writeJsonAtomically(manifestPath, updated);
  return updated;
}

/**
 * Deterministic stratified sampling across sourceId, historical era, phase,
 * sideToMove, and gameResult so Stockfish teacher budgets sample cleanly across
 * all represented strata.
 */
export function selectStratifiedPositions(
  positions: readonly ExtractedPositionRecord[],
  games: readonly ValidatedGameRecord[],
  maxCount: number,
  seed: number,
): ExtractedPositionRecord[] {
  if (positions.length <= maxCount) {
    return [...positions];
  }

  const gameById = new Map<string, ValidatedGameRecord>();
  for (const g of games) gameById.set(g.gameId, g);

  const buckets = new Map<string, ExtractedPositionRecord[]>();
  for (const pos of positions) {
    const game = gameById.get(pos.gameId);
    const era: HistoricalPeriodBucket = game?.metadata.historicalPeriod ?? 'unknown';
    const key = `${pos.sourceId}|${era}|${pos.phase}|${pos.sideToMove}|${pos.gameResult ?? '*'}`;
    const list = buckets.get(key);
    if (list) list.push(pos);
    else buckets.set(key, [pos]);
  }

  let prng = (seed >>> 0) || 1;
  const nextRand = () => {
    prng = (prng * 1664525 + 1013904223) >>> 0;
    return prng / 0x100000000;
  };

  const bucketKeys = Array.from(buckets.keys()).sort();
  for (const k of bucketKeys) {
    const arr = buckets.get(k)!;
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(nextRand() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  }

  const selected: ExtractedPositionRecord[] = [];
  const cursors = new Map<string, number>();
  for (const k of bucketKeys) cursors.set(k, 0);

  while (selected.length < maxCount) {
    let addedInRound = false;
    for (const k of bucketKeys) {
      const idx = cursors.get(k)!;
      const arr = buckets.get(k)!;
      if (idx < arr.length) {
        selected.push(arr[idx]);
        cursors.set(k, idx + 1);
        addedInRound = true;
        if (selected.length >= maxCount) break;
      }
    }
    if (!addedInRound) break;
  }

  return selected;
}

export async function runDatasetCli(
  argv: readonly string[],
  options: RunDatasetCliOptions = {},
): Promise<{readonly exitCode: DatasetCliExitCode; readonly report: DatasetCliReport}> {
  const startedAt = Date.now();
  const io: DatasetCliIo = options.io ?? {
    stdout: (line) => console.log(line),
    stderr: (line) => console.error(line),
  };

  const warnings: string[] = [];
  const errors: string[] = [];
  let command = '';
  let dryRun = false;
  let jsonMode = false;

  const finalize = (
    exitCode: DatasetCliExitCode,
    data?: Readonly<Record<string, unknown>>,
  ): {readonly exitCode: DatasetCliExitCode; readonly report: DatasetCliReport} => {
    const report: DatasetCliReport = {
      ok: exitCode !== 1,
      exitCode,
      command: command || 'unknown',
      dryRun,
      timestamp: new Date().toISOString(),
      elapsedMs: Date.now() - startedAt,
      warnings,
      errors,
      data,
    };
    if (jsonMode) {
      io.stdout(JSON.stringify(report, null, 2));
    } else if (command !== 'help' && command !== '') {
      const statusLabel = exitCode === 0 ? 'OK' : exitCode === 2 ? 'PARTIAL/WARNINGS' : 'FAILED';
      io.stdout(
        `[dataset-cli] ${command}: ${statusLabel} (${report.elapsedMs}ms)` +
          (warnings.length ? ` | warnings=${warnings.length}` : '') +
          (errors.length ? ` | errors=${errors.length}` : ''),
      );
      if (data) {
        io.stdout(JSON.stringify(data, null, 2));
      }
      for (const err of errors) {
        io.stderr(`[dataset-cli] ERROR: ${err}`);
      }
    }
    return {exitCode, report};
  };

  try {
    const parsed = parseCliArgs(argv);
    command = parsed.command;
    const {flags} = parsed;
    dryRun = boolFlag(flags, 'dry-run');
    jsonMode = boolFlag(flags, 'json');
    const quiet = boolFlag(flags, 'quiet');
    const allowOverwrite = boolFlag(flags, 'overwrite');

    if (boolFlag(flags, 'help') || command === 'help' || command === '') {
      if (!jsonMode) {
        io.stdout(formatDatasetCliHelp());
      }
      if (command === '' && !boolFlag(flags, 'help')) {
        errors.push('Missing CLI command. Run with --help to view usage.');
        return finalize(1);
      }
      return finalize(0, {help: true});
    }

    const storeDir = strFlag(flags, 'store-dir') ?? './datasets/store';
    const datasetId = strFlag(flags, 'dataset-id') ?? 'firebrand-dataset';
    const datasetVersion = strFlag(flags, 'dataset-version') ?? '1.0.0';
    const store = new NodeFileDatasetStore(assertSafeDirPath(storeDir, 'store-dir'));

    if (command === 'inspect') {
      const inputFile = strFlag(flags, 'input');
      if (inputFile) {
        const safePath = resolveSafeInputFilePath(inputFile);
        const stat = fs.statSync(safePath);
        const digest = await computeLocalFileDigest(safePath);
        const compression = inferCompressionFromFilename(safePath);
        const contentFormat = inferContentFormatFromFilename(safePath);
        return finalize(0, {
          target: 'raw_file',
          filePath: safePath,
          bytes: stat.size,
          sha256: digest.sha256,
          compression,
          contentFormat,
        });
      }

      const datasetDir = resolveDatasetDir(storeDir, datasetId, datasetVersion);
      if (!fs.existsSync(datasetDir)) {
        errors.push(`Stored dataset "${datasetId}@${datasetVersion}" not found at "${datasetDir}".`);
        return finalize(1);
      }
      const files = fs.readdirSync(datasetDir).sort();
      const manifestPath = path.join(datasetDir, 'manifest.json');
      const manifest = fs.existsSync(manifestPath)
        ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as DatasetManifest)
        : null;
      return finalize(0, {
        target: 'stored_dataset',
        datasetId,
        datasetVersion,
        datasetDir,
        files,
        manifest,
      });
    }

    if (command === 'validate-source') {
      const inputFile = strFlag(flags, 'input');
      let compressedBytes = intFlag(flags, 'bytes') ?? 0;
      let sha256 = strFlag(flags, 'sha256') ?? '';
      let safePath: string | undefined;

      if (inputFile) {
        safePath = resolveSafeInputFilePath(inputFile);
        const digest = await computeLocalFileDigest(safePath);
        compressedBytes = digest.bytes;
        sha256 = digest.sha256;
      } else if (!sha256) {
        errors.push('validate-source requires either --input <file> or --sha256 <64-hex>.');
        return finalize(1);
      }

      const source = buildSourceRecordFromCli({
        flags,
        filePath: safePath,
        compressedBytes,
        sha256,
      });
      const registry = new DatasetProvenanceRegistry();
      registry.register(source);
      const scope = (strFlag(flags, 'scope') ?? 'internal_research_only') as ExportScope;
      const compatibility = registry.evaluateExportCompatibility([source.sourceId], scope);

      if (!compatibility.allowed) {
        errors.push(
          `Source "${source.sourceId}" (${source.spdxLicence}) is blocked for scope "${scope}": ` +
            compatibility.blockedSources.map((b) => b.reason ?? 'disallowed').join('; '),
        );
        return finalize(1, {source, compatibility});
      }
      return finalize(0, {source, compatibility});
    }

    if (command === 'import' || command === 'resume') {
      const checkpointPath = strFlag(flags, 'checkpoint');
      const isResume = command === 'resume' || boolFlag(flags, 'resume');
      const appendMode = boolFlag(flags, 'append');
      const inputFile = strFlag(flags, 'input');

      let resumeCheckpoint: DatasetPipelineCheckpoint | undefined;
      if (isResume) {
        if (!checkpointPath) {
          errors.push(`${command} requires --checkpoint <path>.`);
          return finalize(1);
        }
        const safeCp = resolveSafeInputFilePath(checkpointPath);
        resumeCheckpoint = JSON.parse(fs.readFileSync(safeCp, 'utf8')) as DatasetPipelineCheckpoint;
      }

      if (!inputFile) {
        errors.push(`${command} requires --input <file>.`);
        return finalize(1);
      }
      const safeInput = resolveSafeInputFilePath(inputFile);
      const digest = await computeLocalFileDigest(safeInput);
      const source = buildSourceRecordFromCli({
        flags,
        filePath: safeInput,
        compressedBytes: digest.bytes,
        sha256: digest.sha256,
      });

      if (source.contentFormat !== 'pgn') {
        errors.push(`Dataset game import expects PGN input (.pgn, .pgn.gz, .pgn.zst); use "import-evals" for JSONL evaluation records.`);
        return finalize(1);
      }

      const datasetDir = resolveDatasetDir(storeDir, datasetId, datasetVersion);
      const gamesOutPath = path.join(datasetDir, 'games.jsonl');
      const positionsOutPath = path.join(datasetDir, 'positions.jsonl');
      const rejectedOutPath = path.join(datasetDir, 'rejected_games.jsonl');
      const malformedOutPath = path.join(datasetDir, 'malformed_records.jsonl');

      if (!dryRun && !appendMode && !isResume && !allowOverwrite && fs.existsSync(gamesOutPath)) {
        errors.push(
          `DATASET_OVERWRITE_BLOCKED: "${gamesOutPath}" already exists. Pass --overwrite or --append.`,
        );
        return finalize(1);
      }

      const minElo = intFlag(flags, 'min-elo');
      const minPly = intFlag(flags, 'min-ply');
      const maxRecords = intFlag(flags, 'max-games');
      const plyInterval = intFlag(flags, 'ply-interval') ?? 2;
      const maxPerGame = intFlag(flags, 'max-per-game') ?? 24;
      const strategy = (strFlag(flags, 'strategy') ?? 'fixed_interval') as PositionSamplingStrategy;
      const seed = intFlag(flags, 'seed') ?? 42;
      const allowIncompleteGames = boolFlag(flags, 'allow-incomplete');

      const filterConfig: QualityFilterConfig = {
        minWhiteElo: minElo,
        minBlackElo: minElo,
        ratingMissingPolicy: minElo !== undefined ? 'exclude' : 'include',
        minPlyCount: minPly,
        allowIncompleteGames,
        duplicateMode: 'keep_all',
      };

      const extractionConfig: PositionExtractionConfig = {
        strategy,
        plyInterval,
        minPly: 1,
        maxPositionsPerGame: maxPerGame,
        maxRepeatsPerPositionInGame: 1,
        seed,
        sourceDatasetVersion: datasetVersion,
      };

      const processingConfig: DatasetWorkerProcessingConfig = {
        filterConfig,
        extractionConfig,
        limits: resolveResourceLimits({
          maxRecords,
          maxCompressedBytes: intFlag(flags, 'max-compressed-bytes'),
          maxDecompressedBytes: intFlag(flags, 'max-decompressed-bytes'),
        }),
      };

      const configDigest = computeProcessingConfigDigest(processingConfig);

      let skipCountRecords = 0;
      let resumeIngestCp: IngestionCheckpoint | undefined;
      if (resumeCheckpoint) {
        const compat = validateCheckpointCompatibility({
          checkpoint: resumeCheckpoint,
          datasetId,
          source,
          config: processingConfig,
        });
        if (!compat.compatible) {
          const allowReprocess = boolFlag(flags, 'allow-reprocess');
          const nonConfigIssues = compat.issues.filter((i) => i.code !== 'CONFIG_DIGEST_MISMATCH');
          if (nonConfigIssues.length > 0 || !allowReprocess) {
            errors.push(
              `CHECKPOINT_INCOMPATIBLE: ${compat.issues.map((i) => `${i.code}: ${i.message}`).join(' | ')}`,
            );
            return finalize(1, {compatibility: compat});
          }
          warnings.push(
            `Checkpoint config mismatch acknowledged (--allow-reprocess): reprocessing ${compat.requiresReprocessingCount} prior record(s) from record 1.`,
          );
        } else {
          resumeIngestCp = resumeCheckpoint.ingestionCheckpoint;
          skipCountRecords = Math.max(0, resumeIngestCp.nextRecordIndex - 1);
        }
      }

      if (dryRun) {
        return finalize(0, {
          plannedAction: isResume ? 'resume_import' : appendMode ? 'append_import' : 'import',
          datasetId,
          datasetVersion,
          datasetDir,
          inputFile: safeInput,
          source,
          configDigest,
          resumeFromRecordIndex: skipCountRecords + 1,
        });
      }

      const priorSources = appendMode || isResume ? readSourcesJson(datasetDir) : [];
      const mergedSourcesMap = new Map<string, DatasetSourceRecord>();
      for (const s of priorSources) mergedSourcesMap.set(s.sourceId, s);
      mergedSourcesMap.set(source.sourceId, source);

      const limits = resolveResourceLimits(processingConfig.limits);
      const zstdAdapter =
        source.compression === 'zstd'
          ? createNodeCliZstdAdapter({binaryPath: strFlag(flags, 'zstd-bin')})
          : undefined;
      const byteStream =
        source.compression !== 'zstd' ? createNodeFileByteStream(safeInput) : undefined;

      const gamesWriter = new StreamingJsonlDiskWriter(gamesOutPath);
      const positionsWriter = new StreamingJsonlDiskWriter(positionsOutPath);
      const rejectedWriter = new StreamingJsonlDiskWriter(rejectedOutPath);
      const malformedWriter = new StreamingJsonlDiskWriter(malformedOutPath);

      const existingGameIds = new Set<string>();
      const existingPositionIds = new Set<string>();

      try {
        // Carry forward existing shards atomically if appending or resuming
        if ((appendMode || isResume) && fs.existsSync(gamesOutPath)) {
          const inputG = fs.createReadStream(gamesOutPath, {encoding: 'utf8'});
          const rlG = readline.createInterface({input: inputG, crlfDelay: Infinity});
          for await (const line of rlG) {
            const t = line.trim();
            if (!t) continue;
            const rec = JSON.parse(t) as ValidatedGameRecord;
            existingGameIds.add(rec.gameId);
            await gamesWriter.writeRecord(rec);
          }
          rlG.close();
          inputG.destroy();
        }
        if ((appendMode || isResume) && fs.existsSync(positionsOutPath)) {
          const inputP = fs.createReadStream(positionsOutPath, {encoding: 'utf8'});
          const rlP = readline.createInterface({input: inputP, crlfDelay: Infinity});
          for await (const line of rlP) {
            const t = line.trim();
            if (!t) continue;
            const rec = JSON.parse(t) as ExtractedPositionRecord;
            existingPositionIds.add(rec.positionId);
            await positionsWriter.writeRecord(rec);
          }
          rlP.close();
          inputP.destroy();
        }
        if ((appendMode || isResume) && fs.existsSync(rejectedOutPath)) {
          const inputR = fs.createReadStream(rejectedOutPath, {encoding: 'utf8'});
          const rlR = readline.createInterface({input: inputR, crlfDelay: Infinity});
          for await (const line of rlR) {
            const t = line.trim();
            if (!t) continue;
            await rejectedWriter.writeRecord(JSON.parse(t) as RejectedFilteredGame);
          }
          rlR.close();
          inputR.destroy();
        }
        if ((appendMode || isResume) && fs.existsSync(malformedOutPath)) {
          const inputM = fs.createReadStream(malformedOutPath, {encoding: 'utf8'});
          const rlM = readline.createInterface({input: inputM, crlfDelay: Infinity});
          for await (const line of rlM) {
            const t = line.trim();
            if (!t) continue;
            await malformedWriter.writeRecord(JSON.parse(t) as MalformedRecordEntry);
          }
          rlM.close();
          inputM.destroy();
        }

        const handle = await openBoundedDecompressedStream({
          compression: source.compression,
          byteStream,
          inputPath: source.compression === 'zstd' ? safeInput : undefined,
          limits,
          expectedSha256: source.sha256,
          signal: options.signal,
          zstdAdapter,
        });

        const filterRunner = new QualityFilterRunner(filterConfig, {
          sourceDatasetVersion: datasetVersion,
        });
        const extractor = new DatasetPositionExtractor(extractionConfig);

        let sessionSeen = 0;
        let sessionValid = 0;
        let sessionInvalid = 0;
        let sessionMalformed = 0;
        let sessionIllegal = 0;
        let sessionFilterRejected = 0;
        let sessionAccepted = 0;
        let sessionDuplicateIdSkipped = 0;
        let sessionRejected = 0;
        let sessionPositions = 0;
        let lastByteOffset = resumeIngestCp?.decompressedByteOffset ?? 0;
        let lastDigest = resumeIngestCp?.lastRecordDigest;
        let highestRecordIndex = resumeIngestCp ? resumeIngestCp.nextRecordIndex - 1 : 0;
        const startAtRecordIndex = resumeIngestCp?.nextRecordIndex ?? 1;

        const saveCp = async (nextIdx: number) => {
          if (!checkpointPath) return;
          const cp: DatasetPipelineCheckpoint = {
            schemaVersion: DATASET_PIPELINE_CHECKPOINT_SCHEMA_VERSION,
            manifestSchemaVersion: DATASET_MANIFEST_SCHEMA_VERSION,
            runId: strFlag(flags, 'run-id') ?? `cli-${datasetId}-${datasetVersion}`,
            datasetId,
            version: datasetVersion,
            sourceId: source.sourceId,
            sourceSha256: source.sha256,
            contentFormat: source.contentFormat,
            compression: source.compression,
            configDigestSha256: configDigest,
            ingestionCheckpoint: {
              schemaVersion: 1,
              sourceId: source.sourceId,
              sourceSha256: source.sha256,
              contentFormat: source.contentFormat,
              compression: source.compression,
              decompressedByteOffset: lastByteOffset,
              nextRecordIndex: nextIdx,
              totalDetectedBeforeResume: Math.max(0, nextIdx - 1),
              validCount: (resumeIngestCp?.validCount ?? 0) + sessionValid,
              errorCount: (resumeIngestCp?.errorCount ?? 0) + sessionInvalid,
              lastRecordDigest: lastDigest,
              updatedAt: new Date().toISOString(),
            },
            persistedGameIds: [],
            persistedPositionIds: [],
            persistedTeacherPositionIds: [],
            updatedAt: new Date().toISOString(),
          };
          writeJsonAtomically(checkpointPath, cp);
        };

        let cancelled = false;
        try {
          for await (const rawEvent of streamPgnGames(handle.stream, {
            sourceId: source.sourceId,
            maxRecordBytes: limits.maxRecordBytes,
            maxHeaderBytes: limits.maxHeaderBytes,
            maxRecords: limits.maxRecords,
            startAtRecordIndex,
            signal: options.signal,
            includeRawPgn: false,
          })) {
            sessionSeen += 1;
            highestRecordIndex = rawEvent.recordIndex;
            lastByteOffset = rawEvent.ok ? rawEvent.endByteOffset : rawEvent.error.endByteOffset;
            if (rawEvent.ok) lastDigest = rawEvent.rawSha256;

            if (!rawEvent.ok) {
              // Malformed records go exclusively to malformed_records.jsonl (never double-counted into rejected_games.jsonl)
              sessionInvalid += 1;
              sessionMalformed += 1;
              await malformedWriter.writeRecord(rawEvent.error satisfies MalformedRecordEntry);
              if (!quiet && sessionSeen % 250 === 0) {
                io.stderr(
                  `[dataset-cli] import progress: seen=${sessionSeen} accepted=${sessionAccepted} positions=${sessionPositions}`,
                );
              }
              if (checkpointPath && sessionSeen % 250 === 0) {
                await saveCp(highestRecordIndex + 1);
              }
              continue;
            }

            const validated = validateStreamingPgnEvent(rawEvent, source, {retainRawPgn: false});
            if (validated.isValid) {
              sessionValid += 1;
            } else {
              sessionInvalid += 1;
              sessionIllegal += 1;
            }

            const {rejected} = filterRunner.evaluate(validated);
            if (rejected) {
              sessionRejected += 1;
              if (validated.isValid) {
                sessionFilterRejected += 1;
              }
              const compactRejected: RejectedFilteredGame = {
                ...rejected,
                game: {...rejected.game, moves: [], rawPgn: undefined},
              };
              await rejectedWriter.writeRecord(compactRejected);
            } else {
              if (!existingGameIds.has(validated.gameId)) {
                existingGameIds.add(validated.gameId);
                await gamesWriter.writeRecord(validated);
                sessionAccepted += 1;
              } else {
                sessionDuplicateIdSkipped += 1;
              }
              for (const pos of extractor.extractFromGame(validated)) {
                if (options.signal?.aborted) {
                  throw new Error('ABORTED');
                }
                if (!existingPositionIds.has(pos.positionId)) {
                  existingPositionIds.add(pos.positionId);
                  await positionsWriter.writeRecord(pos);
                  sessionPositions += 1;
                }
              }
            }

            if (!quiet && sessionSeen % 250 === 0) {
              io.stderr(
                `[dataset-cli] import progress: seen=${sessionSeen} accepted=${sessionAccepted} positions=${sessionPositions}`,
              );
            }
            if (checkpointPath && sessionSeen % 250 === 0) {
              await saveCp(highestRecordIndex + 1);
            }
          }
        } catch (err) {
          if (options.signal?.aborted || (err instanceof Error && err.message === 'ABORTED')) {
            cancelled = true;
            warnings.push(`Import cancelled cleanly at record ${highestRecordIndex}; atomic checkpoint saved.`);
          } else {
            throw err;
          }
        }

        await saveCp(highestRecordIndex + 1);

        const gamesShardDesc = await gamesWriter.commit();
        const posShardDesc = await positionsWriter.commit();
        const rejShardDesc = await rejectedWriter.commit();
        const malShardDesc = await malformedWriter.commit();

        const allSources = Array.from(mergedSourcesMap.values());
        writeJsonAtomically(path.join(datasetDir, 'sources.json'), allSources);

        // Compute exact cumulative reconciliation ledger across append runs
        const importAuditPath = path.join(datasetDir, 'import_audit.json');
        const priorAudit =
          (appendMode || isResume) && fs.existsSync(importAuditPath)
            ? (JSON.parse(fs.readFileSync(importAuditPath, 'utf8')) as {
                cumulative?: {
                  totalParsedEvents: number;
                  acceptedValidGames: number;
                  filterRejectedValidGames: number;
                  illegalMoveGames: number;
                  malformedRecords: number;
                  duplicateGameIdsSkipped: number;
                };
                sessions?: unknown[];
              })
            : undefined;

        const cumParsed = (priorAudit?.cumulative?.totalParsedEvents ?? 0) + sessionSeen;
        const cumAccepted = (priorAudit?.cumulative?.acceptedValidGames ?? 0) + sessionAccepted;
        const cumFilterRejected =
          (priorAudit?.cumulative?.filterRejectedValidGames ?? 0) + sessionFilterRejected;
        const cumIllegal = (priorAudit?.cumulative?.illegalMoveGames ?? 0) + sessionIllegal;
        const cumMalformed = (priorAudit?.cumulative?.malformedRecords ?? 0) + sessionMalformed;
        const cumDupIdSkipped =
          (priorAudit?.cumulative?.duplicateGameIdsSkipped ?? 0) + sessionDuplicateIdSkipped;
        const sessionBalanced =
          sessionSeen ===
          sessionAccepted +
            sessionFilterRejected +
            sessionIllegal +
            sessionMalformed +
            sessionDuplicateIdSkipped;
        const cumulativeBalanced =
          cumParsed ===
          cumAccepted + cumFilterRejected + cumIllegal + cumMalformed + cumDupIdSkipped;

        const importAudit = {
          datasetId,
          datasetVersion,
          updatedAt: new Date().toISOString(),
          cumulative: {
            totalParsedEvents: cumParsed,
            acceptedValidGames: cumAccepted,
            filterRejectedValidGames: cumFilterRejected,
            illegalMoveGames: cumIllegal,
            malformedRecords: cumMalformed,
            duplicateGameIdsSkipped: cumDupIdSkipped,
            balanced: cumulativeBalanced,
          },
          sessions: [
            ...(priorAudit?.sessions ?? []),
            {
              sourceId: source.sourceId,
              filename: source.originalFilename,
              sha256: source.sha256,
              sessionSeen,
              sessionValid,
              sessionAccepted,
              sessionFilterRejected,
              sessionIllegal,
              sessionMalformed,
              sessionDuplicateIdSkipped,
              sessionPositions,
              balanced: sessionBalanced,
              timestamp: new Date().toISOString(),
            },
          ],
        };
        writeJsonAtomically(importAuditPath, importAudit);

        const shards: DatasetShardDescriptor[] = [
          {
            shardName: 'games.jsonl',
            kind: 'games',
            format: 'jsonl',
            recordCount: gamesShardDesc.recordCount,
            byteLength: gamesShardDesc.byteLength,
            sha256: gamesShardDesc.sha256,
          },
          {
            shardName: 'positions.jsonl',
            kind: 'positions',
            format: 'jsonl',
            recordCount: posShardDesc.recordCount,
            byteLength: posShardDesc.byteLength,
            sha256: posShardDesc.sha256,
          },
        ];

        const registry = new DatasetProvenanceRegistry();
        for (const s of allSources) registry.register(s);
        const requestedScope = (strFlag(flags, 'scope') ??
          (allSources.some((s) => s.shareAlikeRequired)
            ? 'distributable_attribution_share_alike'
            : 'distributable_unrestricted')) as ExportScope;
        const compatibility = registry.evaluateExportCompatibility(
          allSources.map((s) => s.sourceId),
          requestedScope,
        );

        const manifest = buildDatasetManifest({
          datasetId,
          version: datasetVersion,
          sources: allSources,
          compatibilityReport: compatibility.allowed
            ? compatibility
            : registry.evaluateExportCompatibility(
                allSources.map((s) => s.sourceId),
                'internal_research_only',
              ),
          counts: {
            importedGames: gamesShardDesc.recordCount,
            validGames: gamesShardDesc.recordCount,
            rejectedGames: rejShardDesc.recordCount,
            filterRejectedGames: cumFilterRejected,
            illegalGames: cumIllegal,
            malformedRecords: malShardDesc.recordCount,
            duplicateGamesCollapsed: 0,
            extractedPositions: posShardDesc.recordCount,
            canonicalPositions: posShardDesc.recordCount,
            teacherEvaluations: 0,
            failedTeacherEvaluations: 0,
          },
          shards,
          filterConfig,
          extractionConfig,
        });

        writeJsonAtomically(path.join(datasetDir, 'manifest.json'), manifest);
        writeJsonAtomically(path.join(datasetDir, 'filter_audit.json'), filterRunner.buildAudit());
        writeJsonAtomically(path.join(datasetDir, 'extraction_audit.json'), extractor.buildAudit());

        if (!sessionBalanced || !cumulativeBalanced) {
          warnings.push(
            `RECONCILIATION_MISMATCH: sessionBalanced=${String(sessionBalanced)} cumulativeBalanced=${String(cumulativeBalanced)}.`,
          );
        }
        if (sessionRejected > 0 || sessionMalformed > 0) {
          warnings.push(
            `Excluded ${sessionFilterRejected} valid filtered game(s), ${sessionIllegal} illegal/invalid game(s), and ${sessionMalformed} malformed record(s); full ledgers written to rejected_games.jsonl & malformed_records.jsonl (no double-counting).`,
          );
        }

        const exitCode: DatasetCliExitCode =
          cancelled || warnings.length > 0 ? 2 : 0;

        return finalize(exitCode, {
          datasetId,
          datasetVersion,
          datasetDir,
          sourceId: source.sourceId,
          compressedBytesRead: handle.getMetrics().compressedBytesRead,
          decompressedBytesRead: handle.getMetrics().decompressedBytesRead,
          sessionSeen,
          sessionValid,
          sessionAccepted,
          sessionFilterRejected,
          sessionIllegal,
          sessionMalformed,
          sessionDuplicateIdSkipped,
          sessionRejected,
          sessionPositions,
          reconciliationBalanced: sessionBalanced && cumulativeBalanced,
          totalStoredGames: gamesShardDesc.recordCount,
          totalStoredPositions: posShardDesc.recordCount,
          malformedCount: malShardDesc.recordCount,
          checkpointPath: checkpointPath ?? null,
        });
      } catch (err) {
        gamesWriter.abortCleanup();
        positionsWriter.abortCleanup();
        rejectedWriter.abortCleanup();
        malformedWriter.abortCleanup();
        throw err;
      }
    }

    if (command === 'extract') {
      const datasetDir = resolveDatasetDir(storeDir, datasetId, datasetVersion);
      const gamesPath = path.join(datasetDir, 'games.jsonl');
      const positionsPath = path.join(datasetDir, 'positions.jsonl');
      if (!fs.existsSync(gamesPath)) {
        errors.push(`Missing games.jsonl at "${gamesPath}". Run import first.`);
        return finalize(1);
      }
      if (!dryRun && fs.existsSync(positionsPath) && !allowOverwrite) {
        errors.push(`DATASET_OVERWRITE_BLOCKED: "${positionsPath}" exists. Pass --overwrite.`);
        return finalize(1);
      }

      const strategy = (strFlag(flags, 'strategy') ?? 'fixed_interval') as PositionSamplingStrategy;
      const extractionConfig: PositionExtractionConfig = {
        strategy,
        plyInterval: intFlag(flags, 'ply-interval') ?? 2,
        minPly: intFlag(flags, 'min-ply') ?? 1,
        maxPly: intFlag(flags, 'max-ply'),
        maxPositionsPerGame: intFlag(flags, 'max-per-game') ?? 24,
        maxRepeatsPerPositionInGame: 1,
        seed: intFlag(flags, 'seed') ?? 42,
        sourceDatasetVersion: datasetVersion,
      };

      if (dryRun) {
        return finalize(0, {plannedAction: 'extract', datasetDir, extractionConfig});
      }

      const games = await readJsonlFileStreaming<ValidatedGameRecord>(gamesPath);
      const extractor = new DatasetPositionExtractor(extractionConfig);
      const writer = new StreamingJsonlDiskWriter(positionsPath);
      try {
        for (const g of games) {
          for (const pos of extractor.extractFromGame(g)) {
            await writer.writeRecord(pos);
          }
        }
        const desc = await writer.commit();
        writeJsonAtomically(path.join(datasetDir, 'extraction_audit.json'), extractor.buildAudit());
        await refreshStoreManifest(datasetDir, {
          counts: {extractedPositions: desc.recordCount},
          extractionConfig,
        });
        return finalize(0, {
          datasetId,
          datasetVersion,
          extractedPositions: desc.recordCount,
          sha256: desc.sha256,
        });
      } catch (err) {
        writer.abortCleanup();
        throw err;
      }
    }

    if (command === 'deduplicate' || command === 'split' || command === 'analytics') {
      const datasetDir = resolveDatasetDir(storeDir, datasetId, datasetVersion);
      const games = await readJsonlFileStreaming<ValidatedGameRecord>(path.join(datasetDir, 'games.jsonl'));
      const positions = await readJsonlFileStreaming<ExtractedPositionRecord>(
        path.join(datasetDir, 'positions.jsonl'),
      );
      if (games.length === 0) {
        errors.push(`No games found at "${datasetDir}/games.jsonl".`);
        return finalize(1);
      }

      const dedup = deduplicateDataset(games, positions);
      if (dryRun) {
        return finalize(0, {
          plannedAction: command,
          games: games.length,
          positions: positions.length,
          deduplicationSummary: dedup.summary,
        });
      }

      writeJsonAtomically(path.join(datasetDir, 'deduplication_summary.json'), dedup.summary);

      if (command === 'deduplicate') {
        const groupsWriter = new StreamingJsonlDiskWriter(
          path.join(datasetDir, 'canonical_game_groups.jsonl'),
        );
        try {
          for (const g of dedup.gameGroups) {
            await groupsWriter.writeRecord(g);
          }
          await groupsWriter.commit();
        } catch (err) {
          groupsWriter.abortCleanup();
          throw err;
        }
        await refreshStoreManifest(datasetDir, {
          counts: {
            duplicateGamesCollapsed: dedup.summary.duplicateGamesCollapsed,
            canonicalPositions: dedup.summary.canonicalPositions,
          },
        });
        return finalize(0, {deduplicationSummary: dedup.summary});
      }

      if (command === 'split') {
        const splitPath = path.join(datasetDir, 'split_manifest.json');
        if (fs.existsSync(splitPath) && !allowOverwrite) {
          warnings.push('Overwriting existing split_manifest.json was skipped because --overwrite was not set.');
          return finalize(2, {existingSplitManifest: splitPath});
        }
        const strategy = (strFlag(flags, 'strategy') ?? 'historical_era_aware') as SplitStrategy;
        const seed = intFlag(flags, 'seed') ?? 42;
        const strictIso = boolFlag(flags, 'strict-isolation');
        const splitResult = splitDatasetLeakageProof({
          config: {
            datasetId,
            strategy,
            seed,
            strictCanonicalPositionIsolation: strictIso,
          },
          games,
          positions,
          deduplication: dedup,
        });
        const splitManifest: SplitManifest = splitResult.manifest;
        writeJsonAtomically(splitPath, splitManifest);

        // Persist isolated/excluded position shards when strict isolation is enabled
        const isolatedPath = path.join(datasetDir, 'positions_isolated.jsonl');
        const excludedPath = path.join(datasetDir, 'excluded_positions.jsonl');
        if (strictIso) {
          const isoWriter = new StreamingJsonlDiskWriter(isolatedPath);
          const exclWriter = new StreamingJsonlDiskWriter(excludedPath);
          const trainWriter = new StreamingJsonlDiskWriter(path.join(datasetDir, 'positions_train.jsonl'));
          const valWriter = new StreamingJsonlDiskWriter(path.join(datasetDir, 'positions_validation.jsonl'));
          const testWriter = new StreamingJsonlDiskWriter(path.join(datasetDir, 'positions_test.jsonl'));
          try {
            for (const p of splitResult.positionsBySplit.train) {
              await trainWriter.writeRecord(p);
              await isoWriter.writeRecord(p);
            }
            for (const p of splitResult.positionsBySplit.validation) {
              await valWriter.writeRecord(p);
              await isoWriter.writeRecord(p);
            }
            for (const p of splitResult.positionsBySplit.test) {
              await testWriter.writeRecord(p);
              await isoWriter.writeRecord(p);
            }
            for (const p of splitResult.excludedPositions) {
              await exclWriter.writeRecord(p);
            }
            await trainWriter.commit();
            await valWriter.commit();
            await testWriter.commit();
            await isoWriter.commit();
            await exclWriter.commit();
          } catch (err) {
            trainWriter.abortCleanup();
            valWriter.abortCleanup();
            testWriter.abortCleanup();
            isoWriter.abortCleanup();
            exclWriter.abortCleanup();
            throw err;
          }
        } else {
          // Clean up stale strict shard files if re-running non-strict split with --overwrite
          for (const f of [
            isolatedPath,
            excludedPath,
            path.join(datasetDir, 'positions_train.jsonl'),
            path.join(datasetDir, 'positions_validation.jsonl'),
            path.join(datasetDir, 'positions_test.jsonl'),
          ]) {
            if (fs.existsSync(f)) fs.unlinkSync(f);
          }
        }

        await refreshStoreManifest(datasetDir, {
          counts: {
            duplicateGamesCollapsed: dedup.summary.duplicateGamesCollapsed,
            canonicalPositions: dedup.summary.canonicalPositions,
          },
          splitManifestSha256: computeFileSha256Sync(splitPath).sha256,
        });

        if (!splitManifest.leakageCheck.passed) {
          warnings.push(...splitManifest.leakageCheck.warnings);
        }
        return finalize(splitManifest.leakageCheck.passed ? 0 : 2, {
          splitManifest,
          strictIsolationArtifactsWritten: strictIso,
          excludedPositionsCount: splitResult.excludedPositions.length,
        });
      }

      // analytics
      const teacherEvals = await readJsonlFileStreaming<TeacherEvaluationRecord>(
        path.join(datasetDir, 'teacher_evaluations.jsonl'),
      );
      const manifestPath = path.join(datasetDir, 'manifest.json');
      const manifest = fs.existsSync(manifestPath)
        ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as DatasetManifest)
        : undefined;
      const splitManifestPath = path.join(datasetDir, 'split_manifest.json');
      const splitManifest = fs.existsSync(splitManifestPath)
        ? (JSON.parse(fs.readFileSync(splitManifestPath, 'utf8')) as SplitManifest)
        : undefined;
      const importAuditPath = path.join(datasetDir, 'import_audit.json');
      let sourceReconciliation: SourceRecordReconciliation | undefined;
      if (fs.existsSync(importAuditPath)) {
        const audit = JSON.parse(fs.readFileSync(importAuditPath, 'utf8')) as {
          cumulative?: {
            totalParsedEvents: number;
            acceptedValidGames: number;
            filterRejectedValidGames: number;
            illegalMoveGames: number;
            malformedRecords: number;
            balanced: boolean;
          };
        };
        if (audit.cumulative) {
          sourceReconciliation = {
            totalParsedEvents: audit.cumulative.totalParsedEvents,
            acceptedValidGames: audit.cumulative.acceptedValidGames,
            filterRejectedValidGames: audit.cumulative.filterRejectedValidGames,
            illegalMoveGames: audit.cumulative.illegalMoveGames,
            malformedRecords: audit.cumulative.malformedRecords,
            duplicateGamesCollapsed: dedup.summary.duplicateGamesCollapsed,
            balanced: audit.cumulative.balanced,
          };
        }
      }
      const report: DatasetAnalyticsReport = analyzeDatasetComposition({
        games,
        positions,
        teacherEvaluations: teacherEvals,
        canonicalPositionCount: dedup.summary.canonicalPositions,
        sourceReconciliation,
        splitManifest,
        config: {
          datasetId,
          datasetVersion,
          sourceManifestSha256: manifest?.reproducibilityDigestSha256,
        },
      });
      const proposal = proposeSamplingPlan(report, {
        targetPeriodShares: {
          pre_1950: 0.25,
          era_1950_1989: 0.25,
          era_1990_2009: 0.25,
          era_2010_plus: 0.25,
        },
        targetPhaseShares: {
          opening: 0.3,
          middlegame: 0.4,
          endgame: 0.25,
          transitional_uncertain: 0.05,
        },
        maxGamesPerPlayer: 200,
      });

      const analyticsOutPath = path.join(datasetDir, 'analytics_report.json');
      writeTextAtomically(analyticsOutPath, `${exportAnalyticsToJson(report)}\n`);
      writeTextAtomically(
        path.join(datasetDir, 'analytics_metrics.csv'),
        exportAnalyticsToCsv(report),
      );
      writeTextAtomically(
        path.join(datasetDir, 'analytics_summary.md'),
        exportAnalyticsToSummaryMarkdown(report, proposal),
      );
      writeJsonAtomically(path.join(datasetDir, 'proposed_sampling_config.json'), proposal);
      await refreshStoreManifest(datasetDir, {
        counts: {
          duplicateGamesCollapsed: dedup.summary.duplicateGamesCollapsed,
          canonicalPositions: dedup.summary.canonicalPositions,
        },
        analyticsReportSha256: computeFileSha256Sync(analyticsOutPath).sha256,
      });

      return finalize(0, {analyticsReport: report, balancingProposal: proposal});
    }

    if (command === 'import-evals') {
      const inputFile = strFlag(flags, 'input');
      if (!inputFile) {
        errors.push('import-evals requires --input <jsonl[.gz|.zst]>.');
        return finalize(1);
      }
      const safeInput = resolveSafeInputFilePath(inputFile);
      const digest = await computeLocalFileDigest(safeInput);
      const source = buildSourceRecordFromCli({
        flags,
        filePath: safeInput,
        compressedBytes: digest.bytes,
        sha256: digest.sha256,
      });
      if (source.contentFormat !== 'jsonl') {
        errors.push(`import-evals requires JSONL input, got "${source.contentFormat}".`);
        return finalize(1);
      }
      const datasetDir = resolveDatasetDir(storeDir, datasetId, datasetVersion);
      const teOutPath = path.join(datasetDir, 'teacher_evaluations.jsonl');
      if (!dryRun && fs.existsSync(teOutPath) && !allowOverwrite) {
        errors.push(`DATASET_OVERWRITE_BLOCKED: "${teOutPath}" exists. Pass --overwrite.`);
        return finalize(1);
      }
      if (dryRun) {
        return finalize(0, {plannedAction: 'import-evals', source, datasetDir});
      }

      const positions = await readJsonlFileStreaming<ExtractedPositionRecord>(
        path.join(datasetDir, 'positions.jsonl'),
      );
      const posIndex = new Map<string, ExtractedPositionRecord>();
      for (const p of positions) {
        const key = p.canonicalFen.split(/\s+/).slice(0, 4).join(' ');
        if (!posIndex.has(key)) posIndex.set(key, p);
      }

      const zstdAdapter =
        source.compression === 'zstd'
          ? createNodeCliZstdAdapter({binaryPath: strFlag(flags, 'zstd-bin')})
          : undefined;
      const byteStream =
        source.compression !== 'zstd' ? createNodeFileByteStream(safeInput) : undefined;
      const limits = resolveResourceLimits({maxRecords: intFlag(flags, 'max-evals')});

      const handle = await openBoundedDecompressedStream({
        compression: source.compression,
        byteStream,
        inputPath: source.compression === 'zstd' ? safeInput : undefined,
        limits,
        expectedSha256: source.sha256,
        signal: options.signal,
        zstdAdapter,
      });

      const items: ImportExternalEvalInput[] = [];
      for await (const rec of streamJsonlRecords(handle.stream, {
        sourceId: source.sourceId,
        maxRecordBytes: limits.maxRecordBytes,
        maxRecords: limits.maxRecords,
        signal: options.signal,
      })) {
        if (!rec.ok) continue;
        const parsedRow = rec.value;
        if (Array.isArray(parsedRow.evals)) {
          items.push(...parseLichessEvalJsonlRow(parsedRow));
        } else if (typeof parsedRow.fen === 'string' && typeof parsedRow.depth === 'number') {
          items.push({
            fen: parsedRow.fen,
            engineName:
              typeof parsedRow.engineName === 'string' ? parsedRow.engineName : 'External Engine',
            engineVersion:
              typeof parsedRow.engineVersion === 'string' ? parsedRow.engineVersion : undefined,
            depth: parsedRow.depth,
            nodes: typeof parsedRow.nodes === 'number' ? parsedRow.nodes : undefined,
            cp: typeof parsedRow.cp === 'number' ? parsedRow.cp : undefined,
            mate: typeof parsedRow.mate === 'number' ? parsedRow.mate : undefined,
            perspective: parsedRow.perspective === 'side_to_move' ? 'side_to_move' : 'white',
            pvUci: Array.isArray(parsedRow.pvUci) ? parsedRow.pvUci.map(String) : [],
          });
        }
      }

      const imported = importExternalEvaluationAnnotations({
        items,
        source,
        expectedPositionIndex: posIndex.size > 0 ? posIndex : undefined,
      });
      const teExport = exportTeacherEvaluationsToJsonl(imported.records, {
        datasetId,
        datasetVersion,
      });
      writeTextAtomically(teOutPath, teExport.jsonlContent);
      writeTextAtomically(path.join(datasetDir, 'teacher_evaluations.meta.json'), teExport.sidecarJson);

      return finalize(imported.invalidCount > 0 ? 2 : 0, {
        totalItems: items.length,
        validCount: imported.validCount,
        invalidCount: imported.invalidCount,
        duplicateCount: imported.duplicateCount,
      });
    }

    if (command === 'evaluate-stockfish') {
      const datasetDir = resolveDatasetDir(storeDir, datasetId, datasetVersion);
      const positionsPath = path.join(datasetDir, 'positions.jsonl');
      if (!fs.existsSync(positionsPath)) {
        errors.push(`Missing positions.jsonl at "${positionsPath}". Run import or extract first.`);
        return finalize(1);
      }

      const teOutPath = path.join(datasetDir, 'teacher_evaluations.jsonl');
      const appendEvals = boolFlag(flags, 'append');
      const checkpointPath = strFlag(flags, 'checkpoint');
      const isResume = boolFlag(flags, 'resume');
      if (!dryRun && !appendEvals && !isResume && !allowOverwrite && fs.existsSync(teOutPath)) {
        errors.push(`DATASET_OVERWRITE_BLOCKED: "${teOutPath}" exists. Pass --overwrite, --append, or --resume.`);
        return finalize(1);
      }

      const depth = intFlag(flags, 'depth');
      const nodes = intFlag(flags, 'nodes');
      const timeMs = intFlag(flags, 'time-ms');
      let searchLimits: TeacherSearchLimits;
      if (nodes !== undefined) {
        searchLimits = {mode: 'fixed_nodes', nodes};
      } else if (timeMs !== undefined) {
        searchLimits = {mode: 'fixed_time', timeMs};
      } else {
        searchLimits = {mode: 'fixed_depth', depth: depth ?? 10};
      }

      const sampleCount = intFlag(flags, 'max-positions');
      const seed = intFlag(flags, 'seed') ?? 42;
      const hashMb = intFlag(flags, 'hash-mb') ?? 16;
      const uciCmd = strFlag(flags, 'uci-command');

      const positions = await readJsonlFileStreaming<ExtractedPositionRecord>(positionsPath);
      const games = await readJsonlFileStreaming<ValidatedGameRecord>(path.join(datasetDir, 'games.jsonl'));
      const targetPositions =
        sampleCount !== undefined && sampleCount > 0
          ? selectStratifiedPositions(positions, games, sampleCount, seed)
          : positions;

      let resumeTeacherCp: TeacherEvaluationCheckpoint | undefined;
      if (isResume && checkpointPath && fs.existsSync(checkpointPath)) {
        resumeTeacherCp = JSON.parse(
          fs.readFileSync(checkpointPath, 'utf8'),
        ) as TeacherEvaluationCheckpoint;
      }

      if (dryRun) {
        return finalize(0, {
          plannedAction: 'evaluate-stockfish',
          datasetId,
          datasetVersion,
          totalStoredPositions: positions.length,
          selectedSamplePositions: targetPositions.length,
          searchLimits,
          uciEngine: uciCmd ?? 'bundled_stockfish_19_0_2_lite_wasm',
          resumeCheckpoint: resumeTeacherCp ?? null,
        });
      }

      const bundled = uciCmd
        ? null
        : createBundledStockfishNodeTransport({repoRoot: options.repoRoot});
      const transport = bundled
        ? bundled.transport
        : createNodeProcessUciTransport({command: uciCmd!, args: []});

      const adapter = createManagedUciAdapter({
        id: uciCmd ? `uci-cli-${path.basename(uciCmd)}` : 'stockfish-19-lite-wasm',
        fallbackName: uciCmd ? path.basename(uciCmd) : 'Stockfish 19 Lite WASM',
        fallbackVersion: uciCmd ? 'custom' : '19.0.2',
        capabilities: {
          maxDepth: true,
          maxNodes: true,
          maxTimeMs: true,
          timeControls: true,
          transpositionTableToggle: true,
          clearTableOption: true,
          multiThreadControl: false,
          uciOptions: true,
          concurrentInstances: true,
          maxSafeDepth: 20,
        },
        transport,
        initTimeoutMs: 15_000,
        readyTimeoutMs: 15_000,
      });

      const existingRecords =
        (appendEvals || isResume) && fs.existsSync(teOutPath)
          ? await readJsonlFileStreaming<TeacherEvaluationRecord>(teOutPath)
          : [];

      const checkpointInterval = intFlag(flags, 'checkpoint-interval') ?? 15;
      try {
        const res = await acquireTeacherEvaluations({
          positions: targetPositions,
          adapter,
          engineFamily: 'stockfish',
          binaryOrAssetSha256: bundled?.combinedSha256,
          requestedOptions: {Hash: hashMb},
          strictOptionValidation: false,
          searchLimits,
          maxAttempts: 1,
          clearHashBetweenPositions: true,
          runId: strFlag(flags, 'run-id') ?? `sf-${datasetId}-${datasetVersion}`,
          resumeFromCheckpoint: resumeTeacherCp,
          checkpointInterval,
          signal: options.signal,
          onProgress(tp) {
            if (!quiet && (tp.completedPositions % 25 === 0 || tp.phase === 'completed')) {
              io.stderr(
                `[dataset-cli] stockfish progress: ${tp.completedPositions}/${tp.totalPositions} valid=${tp.validEvaluations} failed=${tp.failedEvaluations} elapsed=${tp.elapsedMs}ms`,
              );
            }
          },
          onCheckpoint(cp) {
            if (checkpointPath) {
              writeJsonAtomically(checkpointPath, cp);
            }
          },
        });

        const merged = [...existingRecords, ...res.records];
        const teExport = exportTeacherEvaluationsToJsonl(merged, {
          datasetId,
          datasetVersion,
        });
        writeTextAtomically(teOutPath, teExport.jsonlContent);
        writeTextAtomically(path.join(datasetDir, 'teacher_evaluations.meta.json'), teExport.sidecarJson);

        const quality = evaluateTeacherQualityBatch(merged, {deduplicateMode: 'flag_duplicates'});
        const depthHistogram: Record<string, number> = {};
        let mateCount = 0;
        let validTotal = 0;
        let failedTotal = 0;
        const uniquePosIds = new Set<string>();
        for (const r of merged) {
          if (r.status === 'valid' && r.whiteScore) {
            validTotal += 1;
            uniquePosIds.add(r.datasetPositionId);
            const d = String(r.depth);
            depthHistogram[d] = (depthHistogram[d] ?? 0) + 1;
            if (r.whiteScore.type === 'mate') mateCount += 1;
          } else {
            failedTotal += 1;
          }
        }
        writeJsonAtomically(path.join(datasetDir, 'teacher_quality_report.json'), {
          statusCounts: quality.statusCounts,
          totalRecords: merged.length,
          validTotal,
          failedTotal,
          uniquePositionsWithValidEval: uniquePosIds.size,
          depthHistogram,
          mateEvaluations: mateCount,
        });
        await refreshStoreManifest(datasetDir, {
          counts: {
            teacherEvaluations: validTotal,
            failedTeacherEvaluations: failedTotal,
          },
        });

        const exitCode: DatasetCliExitCode =
          res.status === 'cancelled' || res.failedCount > 0 ? 2 : 0;

        return finalize(exitCode, {
          status: res.status,
          engineMetadata: res.engineMetadata,
          assetHashes: bundled?.assetHashes ?? null,
          combinedBinarySha256: bundled?.combinedSha256 ?? null,
          evaluatedInSession: res.records.length,
          validCount: res.validCount,
          failedCount: res.failedCount,
          skippedFromCheckpoint: res.skippedFromCheckpoint,
          totalStoredTeacherEvaluations: merged.length,
          uniquePositionsWithValidEval: uniquePosIds.size,
          depthHistogram,
          mateEvaluations: mateCount,
          qualityStatusCounts: quality.statusCounts,
          elapsedMs: res.elapsedMs,
        });
      } finally {
        adapter.dispose();
        transport.close();
      }
    }

    if (command === 'export') {
      const datasetDir = resolveDatasetDir(storeDir, datasetId, datasetVersion);
      const exportDirRaw = strFlag(flags, 'export-dir');
      const targetDir = exportDirRaw
        ? assertSafeDirPath(exportDirRaw, 'export-dir')
        : datasetDir;
      const scope = (strFlag(flags, 'scope') ?? 'distributable_attribution_share_alike') as ExportScope;
      const formatsRaw = strFlag(flags, 'formats') ?? 'jsonl,pgn,csv,epd';
      const formats = formatsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean) as DatasetExportFormat[];

      const sources = readSourcesJson(datasetDir);
      if (sources.length === 0) {
        errors.push(`No provenance sources found in "${datasetDir}".`);
        return finalize(1);
      }

      if (!dryRun && exportDirRaw && fs.existsSync(path.join(targetDir, 'manifest.json')) && !allowOverwrite) {
        errors.push(`DATASET_OVERWRITE_BLOCKED: "${targetDir}/manifest.json" already exists. Pass --overwrite.`);
        return finalize(1);
      }

      const registry = new DatasetProvenanceRegistry();
      for (const s of sources) registry.register(s);
      const compat = registry.evaluateExportCompatibility(
        sources.map((s) => s.sourceId),
        scope,
      );
      if (!compat.allowed) {
        errors.push(
          `EXPORT_LICENCE_BLOCKED for scope "${scope}": ` +
            compat.blockedSources.map((b) => `${b.sourceId} (${b.spdxLicence})`).join(', '),
        );
        return finalize(1, {compatibility: compat});
      }

      if (dryRun) {
        return finalize(0, {
          plannedAction: 'export',
          targetDir,
          scope,
          formats,
          compatibility: compat,
        });
      }

      const games = await readJsonlFileStreaming<ValidatedGameRecord>(path.join(datasetDir, 'games.jsonl'));
      const splitPath = path.join(datasetDir, 'split_manifest.json');
      const splitManifest = fs.existsSync(splitPath)
        ? (JSON.parse(fs.readFileSync(splitPath, 'utf8')) as SplitManifest)
        : undefined;
      const isolatedPosPath = path.join(datasetDir, 'positions_isolated.jsonl');
      const usingStrictIsolatedPositions =
        Boolean(splitManifest?.leakageCheck.strictIsolationApplied) &&
        fs.existsSync(isolatedPosPath) &&
        !boolFlag(flags, 'include-excluded');
      const positions = await readJsonlFileStreaming<ExtractedPositionRecord>(
        usingStrictIsolatedPositions ? isolatedPosPath : path.join(datasetDir, 'positions.jsonl'),
      );
      const exportPositionIds = new Set(positions.map((p) => p.positionId));
      const allTeacherEvals = await readJsonlFileStreaming<TeacherEvaluationRecord>(
        path.join(datasetDir, 'teacher_evaluations.jsonl'),
      );
      const teacherEvals = usingStrictIsolatedPositions
        ? allTeacherEvals.filter((ev) => exportPositionIds.has(ev.datasetPositionId))
        : allTeacherEvals;
      const analyticsPath = path.join(datasetDir, 'analytics_report.json');
      const analyticsReport = fs.existsSync(analyticsPath)
        ? (JSON.parse(fs.readFileSync(analyticsPath, 'utf8')) as DatasetAnalyticsReport)
        : undefined;
      const dedupPath = path.join(datasetDir, 'deduplication_summary.json');
      const dedupSummary = fs.existsSync(dedupPath)
        ? (JSON.parse(fs.readFileSync(dedupPath, 'utf8')) as {
            readonly duplicateGamesCollapsed?: number;
            readonly canonicalPositions?: number;
          })
        : undefined;
      const storeManifestPath = path.join(datasetDir, 'manifest.json');
      const storeManifest = fs.existsSync(storeManifestPath)
        ? (JSON.parse(fs.readFileSync(storeManifestPath, 'utf8')) as DatasetManifest)
        : undefined;

      const pkg = exportDatasetPackage({
        datasetId,
        version: datasetVersion,
        registry,
        exportScope: scope,
        sourceIds: sources.map((s) => s.sourceId),
        games,
        positions,
        teacherEvaluations: teacherEvals,
        splitManifest,
        analyticsReport,
        formats,
        includeRawPgnInJsonl: false,
        duplicateGamesCollapsed: dedupSummary?.duplicateGamesCollapsed,
        canonicalPositionsCount: usingStrictIsolatedPositions
          ? new Set(positions.map((p) => p.canonicalFen.split(/\s+/).slice(0, 4).join(' '))).size
          : dedupSummary?.canonicalPositions,
        rejectedGamesCount: storeManifest?.counts.rejectedGames,
        filterRejectedGamesCount: storeManifest?.counts.filterRejectedGames,
        illegalGamesCount: storeManifest?.counts.illegalGames,
        malformedRecordsCount: storeManifest?.counts.malformedRecords,
      });

      const roundTrip = verifyExportImportRoundTrip(pkg.files, pkg.lossNotes);
      if (!roundTrip.ok) {
        errors.push(...roundTrip.errors);
        return finalize(1, {roundTrip});
      }

      fs.mkdirSync(targetDir, {recursive: true});
      const writtenFiles: string[] = [];
      for (const [name, content] of Object.entries(pkg.files)) {
        writeTextAtomically(path.join(targetDir, name), content);
        writtenFiles.push(name);
      }
      if (usingStrictIsolatedPositions && fs.existsSync(path.join(datasetDir, 'excluded_positions.jsonl'))) {
        fs.copyFileSync(
          path.join(datasetDir, 'excluded_positions.jsonl'),
          path.join(targetDir, 'excluded_positions.jsonl'),
        );
        writtenFiles.push('excluded_positions.jsonl');
      }
      writeJsonAtomically(path.join(targetDir, 'export_loss_report.json'), pkg.lossNotes);
      writeJsonAtomically(path.join(targetDir, 'sources.json'), sources);

      // Emit README.md describing exact dataset package contents, provenance, and limits
      const readme = [
        `# FIREBRAND Historical Chess Dataset Package — ${datasetId} (v${datasetVersion})`,
        '',
        `- **Software**: FIREBRAND ${FIREBRAND_SOFTWARE_VERSION} (Apache-2.0, M. Gnorizz)`,
        `- **Export Scope**: ${scope}`,
        `- **Resulting Bundle Licence**: ${pkg.manifest.sourceLicenceSummary.resultingBundleLicence}`,
        `- **Games**: ${pkg.manifest.counts.importedGames} | **Rejected**: ${pkg.manifest.counts.rejectedGames} | **Malformed**: ${pkg.manifest.counts.malformedRecords ?? 0}`,
        `- **Positions Exported**: ${pkg.manifest.counts.extractedPositions} | **Strict Isolation Applied**: ${String(usingStrictIsolatedPositions)}`,
        `- **Teacher Evals (valid/failed)**: ${pkg.manifest.counts.teacherEvaluations}/${pkg.manifest.counts.failedTeacherEvaluations}`,
        `- **Reproducibility Digest SHA-256**: \`${pkg.manifest.reproducibilityDigestSha256}\``,
        '',
        '## Included Files',
        ...writtenFiles.sort().map((f) => `- \`${f}\``),
        '',
        '## Provenance Sources',
        ...sources.map(
          (s) =>
            `- \`${s.sourceId}\`: ${s.sourceName} (${s.publisher}) | SPDX: \`${s.spdxLicence}\` | SHA-256: \`${s.sha256}\``,
        ),
        '',
      ].join('\n');
      writeTextAtomically(path.join(targetDir, 'README.md'), readme);

      return finalize(0, {
        targetDir,
        manifest: pkg.manifest,
        compatibilityReport: pkg.compatibilityReport,
        roundTripReport: roundTrip,
        strictIsolationExported: usingStrictIsolatedPositions,
        writtenFiles: [...writtenFiles, 'export_loss_report.json', 'sources.json', 'README.md'].sort(),
      });
    }

    if (command === 'verify') {
      const explicitDir = strFlag(flags, 'export-dir');
      if (explicitDir) {
        const targetDir = assertSafeDirPath(explicitDir, 'export-dir');
        const sumsPath = path.join(targetDir, 'SHA256SUMS.txt');
        const manifestPath = path.join(targetDir, 'manifest.json');
        if (!fs.existsSync(manifestPath) || !fs.existsSync(sumsPath)) {
          errors.push(`Missing manifest.json or SHA256SUMS.txt in "${targetDir}".`);
          return finalize(1);
        }
        const sumLines = fs
          .readFileSync(sumsPath, 'utf8')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        let checked = 0;
        for (const line of sumLines) {
          const m = /^([a-f0-9]{64})\s+(.+)$/.exec(line);
          if (!m) {
            errors.push(`Malformed SHA256SUMS line: "${line}"`);
            continue;
          }
          const [, expectedSha, fileName] = m;
          const filePath = path.join(targetDir, fileName);
          if (!fs.existsSync(filePath)) {
            errors.push(`Missing file listed in SHA256SUMS.txt: "${fileName}"`);
            continue;
          }
          const observed = computeFileSha256Sync(filePath);
          if (observed.sha256 !== expectedSha) {
            errors.push(`Checksum mismatch for "${fileName}": expected ${expectedSha}, got ${observed.sha256}`);
          } else {
            checked += 1;
          }
        }
        return finalize(errors.length === 0 ? 0 : 1, {
          targetDir,
          verifiedFilesCount: checked,
        });
      }

      const integrity = await store.verifyDirectoryIntegrityStreaming(datasetId, datasetVersion);
      if (!integrity.ok) {
        errors.push(...integrity.errors);
      }
      return finalize(integrity.ok ? 0 : 1, {integrity});
    }

    errors.push(`Unknown command "${command}". Run with --help for supported commands.`);
    return finalize(1);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return finalize(1);
  }
}
