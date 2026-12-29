/**
 * FIREBRAND — Browser Web Worker & Portable Dataset Worker Runtime (Phase J).
 *
 * Strictly zero `node:*` built-in imports so Vite bundles cleanly for browser
 * Web Workers and UI modules.
 *
 * Both real `new Worker(new URL('./datasetWorker.ts', import.meta.url), { type: 'module' })`
 * instances and in-process `MessagePort`/Worker-bridge unit tests run through the
 * exact same `attachDatasetWorkerRuntime` handler without code duplication.
 */

import type {UciEngineAdapter} from '../arena/uci/uciAdapter';
import {
  BUNDLED_STOCKFISH_DISTRIBUTION,
  fetchBundledStockfishAssets,
} from '../engineManager/bundledStockfish';
import {
  createBrowserBlobUciTransport,
  createManagedUciAdapter,
} from '../engineManager/uciWorkerRuntime';
import {StreamingSha256} from './sha256';
import {analyzeDatasetComposition} from './analytics';
import {deduplicateDataset} from './deduplication';
import {exportDatasetPackage, verifyExportImportRoundTrip} from './exporter';
import {runValidatedDatasetPipeline} from './pipeline';
import {DatasetProvenanceRegistry} from './provenance';
import {splitDatasetLeakageProof} from './splitting';
import {
  createDefaultDatasetStore,
  makeDatasetKey,
  saveDatasetPackageToStore,
  savePipelineCheckpoint,
  type DatasetStorageBackend,
} from './storage';
import {acquireTeacherEvaluations} from './teacherEvaluation';
import {
  DATASET_MANIFEST_SCHEMA_VERSION,
  type ExtractedPositionRecord,
  type IngestionCheckpoint,
  type TeacherEvaluationCheckpoint,
  type TeacherEvaluationRecord,
  type ValidatedGameRecord,
  type ZstdStreamDecoderAdapter,
} from './types';
import {
  buildHonestProgressPayload,
  computeProcessingConfigDigest,
  DATASET_PIPELINE_CHECKPOINT_SCHEMA_VERSION,
  DATASET_WORKER_PROTOCOL_VERSION,
  validateCheckpointCompatibility,
  validateDatasetWorkerCommand,
  type DatasetPipelineCheckpoint,
  type DatasetWorkerCommand,
  type DatasetWorkerEvent,
  type DatasetWorkerStage,
  type DatasetWorkerWarningPayload,
} from './workerProtocol';

export interface DatasetWorkerPortLike {
  postMessage(message: DatasetWorkerEvent): void;
  addEventListener(
    type: 'message',
    listener: (event: {readonly data: unknown}) => void,
  ): void;
  removeEventListener?(
    type: 'message',
    listener: (event: {readonly data: unknown}) => void,
  ): void;
}

export interface DatasetTeacherAdapterHandle {
  readonly adapter: UciEngineAdapter;
  readonly binaryOrAssetSha256?: string;
  dispose(): void | Promise<void>;
}

export interface DatasetWorkerRuntimeDependencies {
  readonly store?: DatasetStorageBackend;
  readonly zstdAdapter?: ZstdStreamDecoderAdapter;
  readonly createTeacherAdapter?: (params: {
    readonly operationId: string;
    readonly engineFamily?: 'stockfish' | 'lc0' | 'custom_uci' | 'external_imported';
  }) => Promise<DatasetTeacherAdapterHandle>;
  readonly getNowMs?: () => number;
}

function bytesToReadableStream(bytes: Uint8Array | ArrayBuffer): ReadableStream<Uint8Array> {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const chunkSize = 64 * 1024;
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= u8.byteLength) {
        controller.close();
        return;
      }
      const nextEnd = Math.min(u8.byteLength, offset + chunkSize);
      controller.enqueue(u8.subarray(offset, nextEnd));
      offset = nextEnd;
    },
  });
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!err || typeof err !== 'object') return false;
  const record = err as {readonly code?: unknown; readonly message?: unknown; readonly name?: unknown};
  return (
    record.code === 'ABORTED' ||
    record.name === 'AbortError' ||
    (typeof record.message === 'string' && /aborted|cancelled/i.test(record.message))
  );
}

/**
 * Creates a dedicated isolated Stockfish 19.0.2 Lite WASM Web Worker instance
 * per teacher job in browser/Worker environments after verifying SHA-256 asset hashes.
 */
export async function createBrowserStockfishTeacherHandle(params: {
  readonly operationId: string;
}): Promise<DatasetTeacherAdapterHandle> {
  if (typeof globalThis.Worker === 'undefined' || typeof globalThis.Blob === 'undefined') {
    throw new Error(
      'Browser Web Worker / Blob APIs are unavailable to launch Stockfish WASM teacher engine.',
    );
  }

  const assets = await fetchBundledStockfishAssets();
  const recordsByRole = new Map<
    'js_loader' | 'wasm_binary',
    {
      readonly role: 'js_loader' | 'wasm_binary';
      readonly fileName: string;
      readonly mimeType: string;
      readonly byteLength: number;
      readonly sha256Hex: string;
      readonly bytes: Uint8Array;
    }
  >();

  for (const item of assets) {
    const actualSha256 = new StreamingSha256().update(item.bytes).digestHex();
    const expectedSha256 = item.referenceSha256?.toLowerCase() ?? '';
    if (expectedSha256 && actualSha256 !== expectedSha256) {
      throw new Error(
        `Bundled Stockfish SHA-256 mismatch for ${item.fileName}: expected ${expectedSha256}, observed ${actualSha256}.`,
      );
    }
    if (item.role === 'js_loader' || item.role === 'wasm_binary') {
      recordsByRole.set(item.role, {
        role: item.role,
        fileName: item.fileName,
        mimeType: item.mimeType,
        byteLength: item.bytes.byteLength,
        sha256Hex: actualSha256,
        bytes: item.bytes,
      });
    }
  }

  const jsLoader = recordsByRole.get('js_loader');
  const wasmBinary = recordsByRole.get('wasm_binary');
  if (!jsLoader || !wasmBinary) {
    throw new Error('Bundled Stockfish JS loader or WASM binary is missing.');
  }

  const capabilities = {
    maxDepth: true,
    maxTimeMs: true,
    maxNodes: true,
    timeControls: true,
    transpositionTableToggle: true,
    clearTableOption: true,
    multiThreadControl: false,
    uciOptions: true,
    concurrentInstances: true,
    maxSafeDepth: 20,
  };

  const assetsByRole = new Map<
    'js_loader' | 'wasm_binary',
    {readonly fileName: string; readonly bytes: Uint8Array; readonly mimeType: string}
  >([
    ['js_loader', {fileName: jsLoader.fileName, bytes: jsLoader.bytes, mimeType: jsLoader.mimeType}],
    ['wasm_binary', {fileName: wasmBinary.fileName, bytes: wasmBinary.bytes, mimeType: wasmBinary.mimeType}],
  ]);

  const transport = await createBrowserBlobUciTransport({
    engineId: `${BUNDLED_STOCKFISH_DISTRIBUTION.engineId}-op-${params.operationId}`,
    engineName: BUNDLED_STOCKFISH_DISTRIBUTION.displayName,
    assetsByRole,
    capabilities,
  });

  const adapter = createManagedUciAdapter({
    id: BUNDLED_STOCKFISH_DISTRIBUTION.engineId,
    fallbackName: BUNDLED_STOCKFISH_DISTRIBUTION.displayName,
    fallbackVersion: BUNDLED_STOCKFISH_DISTRIBUTION.packageVersion,
    capabilities,
    transport,
  });

  return {
    adapter,
    binaryOrAssetSha256: wasmBinary.sha256Hex,
    dispose() {
      adapter.dispose();
      transport.close();
    },
  };
}

export function attachDatasetWorkerRuntime(
  port: DatasetWorkerPortLike,
  deps: DatasetWorkerRuntimeDependencies = {},
): {dispose(): void} {
  const activeRuns = new Map<
    string,
    {
      readonly abortController: AbortController;
      cancelReason?: string;
    }
  >();

  const store = deps.store ?? createDefaultDatasetStore();
  const getNowMs = deps.getNowMs ?? (() => Date.now());

  const postEvent = (event: DatasetWorkerEvent) => {
    port.postMessage(event);
  };

  const executeRun = async (
    cmd: Extract<DatasetWorkerCommand, {readonly type: 'start' | 'resume'}>,
  ) => {
    const startedAt = getNowMs();
    const {operationId, datasetId, version, source, config} = cmd;
    const abortController = new AbortController();
    const runState = {abortController, cancelReason: undefined as string | undefined};
    activeRuns.set(operationId, runState);

    let currentStage: DatasetWorkerStage = 'initializing';
    let lastCheckpoint: DatasetPipelineCheckpoint | null = null;
    const warnings: DatasetWorkerWarningPayload[] = [];
    const batchSize = Math.max(1, config.batchEmitSize ?? 100);
    let currentBatch = 0;

    const counters = {
      compressedBytesRead: 0,
      decompressedBytesRead: 0,
      totalInputBytes:
        cmd.payload.kind === 'bytes'
          ? cmd.payload.bytes.byteLength
          : source.compressedBytes > 0
            ? source.compressedBytes
            : null,
      parsedGames: 0,
      validatedGames: 0,
      rejectedGames: 0,
      filteredGames: 0,
      duplicateGames: 0,
      extractedPositions: 0,
      teacherTotalPositions: 0,
      teacherCompletedPositions: 0,
      teacherValidEvaluations: 0,
      teacherFailedEvaluations: 0,
    };

    const emitStage = (stage: DatasetWorkerStage) => {
      currentStage = stage;
      postEvent({
        protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
        operationId,
        type: 'stage',
        timestamp: new Date().toISOString(),
        stage,
      });
    };

    const emitProgress = () => {
      postEvent({
        protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
        operationId,
        type: 'progress',
        timestamp: new Date().toISOString(),
        progress: buildHonestProgressPayload({
          stage: currentStage,
          compressedBytesRead: counters.compressedBytesRead,
          decompressedBytesRead: counters.decompressedBytesRead,
          totalInputBytes: counters.totalInputBytes,
          parsedGames: counters.parsedGames,
          validatedGames: counters.validatedGames,
          rejectedGames: counters.rejectedGames,
          filteredGames: counters.filteredGames,
          duplicateGames: counters.duplicateGames,
          extractedPositions: counters.extractedPositions,
          teacherTotalPositions: counters.teacherTotalPositions,
          teacherCompletedPositions: counters.teacherCompletedPositions,
          teacherValidEvaluations: counters.teacherValidEvaluations,
          teacherFailedEvaluations: counters.teacherFailedEvaluations,
          currentBatch,
          elapsedMs: getNowMs() - startedAt,
        }),
      });
    };

    const emitWarning = (w: DatasetWorkerWarningPayload) => {
      warnings.push(w);
      postEvent({
        protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
        operationId,
        type: 'warning',
        timestamp: new Date().toISOString(),
        warning: w,
      });
    };

    const emitBatch = (gamesInBatch: number, positionsInBatch: number, teacherEvaluationsInBatch: number) => {
      currentBatch += 1;
      postEvent({
        protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
        operationId,
        type: 'batch_completed',
        timestamp: new Date().toISOString(),
        batch: {
          batchIndex: currentBatch,
          stage: currentStage,
          gamesInBatch,
          positionsInBatch,
          teacherEvaluationsInBatch,
        },
      });
    };

    const persistedGameIds = new Set<string>();
    const persistedPositionIds = new Set<string>();
    const persistedTeacherPositionIds = new Set<string>();
    let skippedDuplicateWrites = 0;

    let latestIngestionCheckpoint: IngestionCheckpoint = {
      schemaVersion: 1,
      sourceId: source.sourceId,
      sourceSha256: source.sha256,
      contentFormat: source.contentFormat,
      compression: source.compression,
      decompressedByteOffset: 0,
      nextRecordIndex: 1,
      totalDetectedBeforeResume: 0,
      validCount: 0,
      errorCount: 0,
      updatedAt: new Date().toISOString(),
    };
    let latestTeacherCheckpoint: TeacherEvaluationCheckpoint | undefined;
    const activeConfigDigest = computeProcessingConfigDigest(config);

    const buildPipelineCheckpoint = (): DatasetPipelineCheckpoint => ({
      schemaVersion: DATASET_PIPELINE_CHECKPOINT_SCHEMA_VERSION,
      manifestSchemaVersion: DATASET_MANIFEST_SCHEMA_VERSION,
      runId: operationId,
      datasetId,
      version,
      sourceId: source.sourceId,
      sourceSha256: source.sha256,
      contentFormat: source.contentFormat,
      compression: source.compression,
      configDigestSha256: activeConfigDigest,
      ingestionCheckpoint: latestIngestionCheckpoint,
      teacherCheckpoint: latestTeacherCheckpoint,
      persistedGameIds: Array.from(persistedGameIds),
      persistedPositionIds: Array.from(persistedPositionIds),
      persistedTeacherPositionIds: Array.from(persistedTeacherPositionIds),
      updatedAt: new Date().toISOString(),
    });

    const emitAndPersistCheckpoint = async () => {
      const cp = buildPipelineCheckpoint();
      lastCheckpoint = cp;
      if (config.persistToStore && store.backend !== 'unavailable') {
        try {
          await savePipelineCheckpoint(store, makeDatasetKey(datasetId, version), operationId, cp);
        } catch (err) {
          emitWarning({
            code: 'CHECKPOINT_PERSIST_WARNING',
            message: err instanceof Error ? err.message : 'Failed to persist checkpoint to store.',
          });
        }
      }
      postEvent({
        protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
        operationId,
        type: 'checkpoint',
        timestamp: new Date().toISOString(),
        checkpoint: cp,
      });
    };

    try {
      emitStage('initializing');
      if (cmd.type === 'start' && cmd.expectedConfigDigestSha256 && cmd.expectedConfigDigestSha256 !== activeConfigDigest) {
        throw new Error(
          `CONFIG_DIGEST_MISMATCH: expected "${cmd.expectedConfigDigestSha256}", computed "${activeConfigDigest}".`,
        );
      }

      let resumeIngestionCheckpoint: IngestionCheckpoint | undefined;
      let resumeTeacherCheckpoint: TeacherEvaluationCheckpoint | undefined;
      let skipGameIds: ReadonlySet<string> = new Set();
      let skipPositionIds: ReadonlySet<string> = new Set();
      let skipTeacherPositionIds: ReadonlySet<string> = new Set();

      if (cmd.type === 'resume') {
        emitStage('checking_resume');
        const compat = validateCheckpointCompatibility({
          checkpoint: cmd.checkpoint,
          datasetId,
          source,
          config,
        });
        if (!compat.compatible) {
          const fatalReasons = compat.issues
            .filter(
              (issue) =>
                issue.code !== 'CONFIG_DIGEST_MISMATCH' || !cmd.allowConfigMismatchReprocess,
            )
            .map((issue) => `${issue.code}: ${issue.message}`);
          if (fatalReasons.length > 0) {
            throw new Error(`CHECKPOINT_INCOMPATIBLE: ${fatalReasons.join(' | ')}`);
          }
          emitWarning({
            code: 'CHECKPOINT_REPROCESSING_REQUIRED',
            message: `Configuration changed since checkpoint; ${compat.requiresReprocessingCount} previously processed record(s) will be reprocessed from record 1.`,
          });
        } else {
          resumeIngestionCheckpoint = cmd.checkpoint.ingestionCheckpoint;
          resumeTeacherCheckpoint = cmd.checkpoint.teacherCheckpoint;
          latestIngestionCheckpoint = cmd.checkpoint.ingestionCheckpoint;
          latestTeacherCheckpoint = cmd.checkpoint.teacherCheckpoint;
          skipGameIds = compat.skipGameIds;
          skipPositionIds = compat.skipPositionIds;
          skipTeacherPositionIds = compat.skipTeacherPositionIds;
          for (const gId of skipGameIds) persistedGameIds.add(gId);
          for (const pId of skipPositionIds) persistedPositionIds.add(pId);
          for (const tId of skipTeacherPositionIds) persistedTeacherPositionIds.add(tId);
        }
      }

      if (abortController.signal.aborted) {
        throw new Error(runState.cancelReason ?? 'Operation cancelled before ingestion.');
      }

      emitStage('parsing_validating');

      const acceptedGames: ValidatedGameRecord[] = [];
      const extractedPositions: ExtractedPositionRecord[] = [];
      let batchGames = 0;
      let batchPositions = 0;
      let invalidGames = 0;
      let filteredRejectedGames = 0;

      const byteStream =
        cmd.payload.kind === 'bytes'
          ? bytesToReadableStream(cmd.payload.bytes)
          : cmd.payload.stream;

      const extractionConfig = config.extractionConfig ?? {
        strategy: 'fixed_interval',
        plyInterval: 2,
        minPly: 1,
        maxPositionsPerGame: 32,
        maxRepeatsPerPositionInGame: 1,
        sourceDatasetVersion: version,
      };

      const pipelineSummary = await runValidatedDatasetPipeline({
        source,
        byteStream,
        zstdAdapter: deps.zstdAdapter,
        limits: config.limits,
        verifyArchiveSha256: config.verifyArchiveSha256 ?? true,
        validationOptions: config.validationOptions,
        filterConfig: config.filterConfig ?? {
          allowIncompleteGames: false,
          duplicateMode: 'keep_all',
        },
        extractionConfig,
        sourceDatasetVersion: version,
        resumeFromCheckpoint: resumeIngestionCheckpoint,
        progressIntervalRecords: config.progressIntervalRecords ?? 50,
        checkpointIntervalRecords: config.checkpointIntervalRecords ?? 100,
        signal: abortController.signal,
        onValidatedGame(game) {
          counters.parsedGames += 1;
          if (game.isValid) {
            counters.validatedGames += 1;
          } else {
            invalidGames += 1;
            counters.rejectedGames += 1;
            postEvent({
              protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
              operationId,
              type: 'recoverable_error',
              timestamp: new Date().toISOString(),
              error: {
                code: game.validationStatus,
                message: game.diagnostics[0]?.message ?? `Game #${game.sourceRecordIndex} invalid.`,
                recordIndex: game.sourceRecordIndex,
              },
            });
          }
        },
        onAcceptedGame(game, duplicateClass) {
          counters.filteredGames += 1;
          if (duplicateClass !== 'unique') {
            counters.duplicateGames += 1;
          }
          if (skipGameIds.has(game.gameId)) {
            skippedDuplicateWrites += 1;
            return;
          }
          persistedGameIds.add(game.gameId);
          acceptedGames.push(game);
          batchGames += 1;
          if (batchGames + batchPositions >= batchSize) {
            emitBatch(batchGames, batchPositions, 0);
            batchGames = 0;
            batchPositions = 0;
          }
        },
        onRejectedGame(rejected) {
          filteredRejectedGames += 1;
          counters.rejectedGames += 1;
          if (rejected.exclusionReasons.length > 0 && !rejected.game.isValid) {
            return;
          }
          if (filteredRejectedGames <= 25) {
            emitWarning({
              code: 'GAME_FILTERED_OUT',
              message: `Game #${rejected.sourceRecordIndex} excluded: ${rejected.exclusionReasons.join(', ')}`,
            });
          }
        },
        onExtractedPosition(pos) {
          counters.extractedPositions += 1;
          if (skipPositionIds.has(pos.positionId)) {
            skippedDuplicateWrites += 1;
            return;
          }
          persistedPositionIds.add(pos.positionId);
          extractedPositions.push(pos);
          batchPositions += 1;
          if (batchGames + batchPositions >= batchSize) {
            emitBatch(batchGames, batchPositions, 0);
            batchGames = 0;
            batchPositions = 0;
          }
        },
        onProgress(p) {
          counters.compressedBytesRead = p.compressedBytesRead;
          counters.decompressedBytesRead = p.decompressedBytesRead;
          emitProgress();
        },
        async onCheckpoint(cp) {
          latestIngestionCheckpoint = cp;
          await emitAndPersistCheckpoint();
        },
      });

      latestIngestionCheckpoint = pipelineSummary.checkpoint;
      if (batchGames > 0 || batchPositions > 0) {
        emitBatch(batchGames, batchPositions, 0);
      }

      if (pipelineSummary.status === 'cancelled' || abortController.signal.aborted) {
        const reason = runState.cancelReason ?? pipelineSummary.failureReason ?? 'Cancelled.';
        await emitAndPersistCheckpoint();
        emitStage('cancelled');
        postEvent({
          protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
          operationId,
          type: 'cancelled',
          timestamp: new Date().toISOString(),
          reason,
          elapsedMs: getNowMs() - startedAt,
          checkpoint: lastCheckpoint,
        });
        return;
      }

      if (pipelineSummary.status === 'failed') {
        throw new Error(
          `${pipelineSummary.failureCode ?? 'PIPELINE_FAILED'}: ${pipelineSummary.failureReason ?? 'Unknown ingestion error.'}`,
        );
      }

      if (pipelineSummary.status === 'stopped_at_record_limit') {
        emitWarning({
          code: 'STOPPED_AT_RECORD_LIMIT',
          message: `Ingestion stopped after reaching maxRecords cap (${String(config.limits?.maxRecords)}).`,
        });
      }

      // Deduplication
      emitStage('deduplicating');
      const deduped = deduplicateDataset(acceptedGames, extractedPositions);
      emitProgress();

      // Leakage-proof splitting
      emitStage('splitting');
      let splitManifest = null;
      if (deduped.gameGroups.length > 0) {
        const splitCfg = config.splittingConfig ?? {
          strategy: 'historical_era_aware',
          seed: 42,
        };
        const splitResult = splitDatasetLeakageProof({
          config: {
            ...splitCfg,
            datasetId,
          },
          games: acceptedGames,
          positions: extractedPositions,
          deduplication: deduped,
        });
        splitManifest = splitResult.manifest;
        if (!splitManifest.leakageCheck.passed) {
          emitWarning({
            code: 'SPLIT_LEAKAGE_WARNING',
            message: splitManifest.leakageCheck.warnings.join('; ') || 'Split leakage check flagged warnings.',
          });
        }
      }

      // Optional isolated Teacher Evaluation acquisition
      const teacherEvaluations: TeacherEvaluationRecord[] = [];
      if (config.teacherConfig?.enabled && extractedPositions.length > 0) {
        emitStage('teacher_evaluation');
        const teacherFactory =
          deps.createTeacherAdapter ??
          (() => createBrowserStockfishTeacherHandle({operationId}));

        const maxTeacherPos = config.teacherConfig.maxPositions ?? extractedPositions.length;
        const targetPositions = extractedPositions
          .slice(0, maxTeacherPos)
          .filter((p) => !skipTeacherPositionIds.has(p.positionId));

        counters.teacherTotalPositions = targetPositions.length;
        emitProgress();

        if (targetPositions.length > 0) {
          const teacherHandle = await teacherFactory({
            operationId,
            engineFamily: config.teacherConfig.engineFamily,
          });
          let teacherBatchCount = 0;

          try {
            const teacherResult = await acquireTeacherEvaluations({
              positions: targetPositions,
              adapter: teacherHandle.adapter,
              engineFamily: config.teacherConfig.engineFamily,
              binaryOrAssetSha256:
                config.teacherConfig.binaryOrAssetSha256 ?? teacherHandle.binaryOrAssetSha256,
              requestedOptions: config.teacherConfig.requestedOptions,
              strictOptionValidation: config.teacherConfig.strictOptionValidation ?? true,
              searchLimits: config.teacherConfig.searchLimits,
              maxAttempts: config.teacherConfig.maxAttempts ?? 1,
              clearHashBetweenPositions: config.teacherConfig.clearHashBetweenPositions ?? true,
              runId: operationId,
              resumeFromCheckpoint: resumeTeacherCheckpoint,
              checkpointInterval: config.teacherConfig.checkpointInterval ?? 25,
              signal: abortController.signal,
              onEvaluation(rec) {
                teacherEvaluations.push(rec);
                persistedTeacherPositionIds.add(rec.datasetPositionId);
                teacherBatchCount += 1;
                if (rec.status !== 'valid') {
                  postEvent({
                    protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
                    operationId,
                    type: 'recoverable_error',
                    timestamp: new Date().toISOString(),
                    error: {
                      code: `TEACHER_${rec.status.toUpperCase()}`,
                      message: rec.diagnostics[0] ?? `Teacher evaluation failed for ${rec.datasetPositionId}`,
                      positionId: rec.datasetPositionId,
                    },
                  });
                }
                if (teacherBatchCount >= batchSize) {
                  emitBatch(0, 0, teacherBatchCount);
                  teacherBatchCount = 0;
                }
              },
              onProgress(tp) {
                counters.teacherTotalPositions = tp.totalPositions;
                counters.teacherCompletedPositions = tp.completedPositions;
                counters.teacherValidEvaluations = tp.validEvaluations;
                counters.teacherFailedEvaluations = tp.failedEvaluations;
                emitProgress();
              },
              async onCheckpoint(tcp) {
                latestTeacherCheckpoint = tcp;
                await emitAndPersistCheckpoint();
              },
            });

            if (teacherBatchCount > 0) {
              emitBatch(0, 0, teacherBatchCount);
            }
            latestTeacherCheckpoint = teacherResult.checkpoint;

            if (teacherResult.status === 'cancelled' || abortController.signal.aborted) {
              await emitAndPersistCheckpoint();
              emitStage('cancelled');
              postEvent({
                protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
                operationId,
                type: 'cancelled',
                timestamp: new Date().toISOString(),
                reason: runState.cancelReason ?? 'Teacher evaluation cancelled.',
                elapsedMs: getNowMs() - startedAt,
                checkpoint: lastCheckpoint,
              });
              return;
            }
          } finally {
            await teacherHandle.dispose();
          }
        }
      }

      // Analytics
      emitStage('analytics');
      const analyticsReport = analyzeDatasetComposition({
        games: acceptedGames,
        positions: extractedPositions,
        teacherEvaluations,
        config: {
          datasetId,
          datasetVersion: version,
          ...config.analyticsOptions,
        },
      });

      // Packaging & Licensing verification
      emitStage('exporting');
      const registry = new DatasetProvenanceRegistry();
      registry.register(source);

      const exportScope = config.exportScope ?? 'internal_research_only';
      const exported = exportDatasetPackage({
        datasetId,
        version,
        registry,
        exportScope,
        sourceIds: [source.sourceId],
        games: acceptedGames,
        positions: extractedPositions,
        teacherEvaluations,
        splitManifest: splitManifest ?? undefined,
        analyticsReport,
        filterConfig: config.filterConfig,
        extractionConfig,
        balancingConfig: config.balancingConfig,
        formats: config.exportFormats ?? ['jsonl'],
        includeRawPgnInJsonl: config.includeRawPgnInJsonl ?? false,
        duplicateGamesCollapsed: deduped.summary.duplicateGamesCollapsed,
        canonicalPositionsCount: deduped.summary.canonicalPositions,
      });

      const roundTripReport = verifyExportImportRoundTrip(exported.files, exported.lossNotes);
      if (!roundTripReport.ok) {
        throw new Error(
          `EXPORT_ROUND_TRIP_FAILED: ${roundTripReport.errors.join('; ')}`,
        );
      }

      // Persistence
      let persistedPaths: readonly string[] = [];
      if (config.persistToStore ?? true) {
        emitStage('persisting');
        if (store.backend === 'unavailable') {
          emitWarning({
            code: 'STORAGE_UNAVAILABLE',
            message: 'Persistent dataset store is unavailable in this environment; returning summary in-memory.',
          });
        } else {
          const saved = await saveDatasetPackageToStore(
            store,
            datasetId,
            version,
            exported.files,
            {allowOverwrite: config.allowOverwrite ?? false},
          );
          persistedPaths = saved.writtenPaths;
        }
      }

      await emitAndPersistCheckpoint();
      emitStage('completed');
      emitProgress();

      const status =
        warnings.length > 0 || invalidGames > 0 || counters.teacherFailedEvaluations > 0
          ? 'completed_with_warnings'
          : 'completed';

      postEvent({
        protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
        operationId,
        type: 'completed',
        timestamp: new Date().toISOString(),
        result: {
          status,
          datasetId,
          version,
          sourceId: source.sourceId,
          elapsedMs: getNowMs() - startedAt,
          counts: {
            parsedGames: counters.parsedGames,
            validGames: counters.validatedGames,
            invalidGames,
            filteredAcceptedGames: acceptedGames.length,
            filteredRejectedGames,
            duplicateGamesCollapsed: deduped.summary.duplicateGamesCollapsed,
            extractedPositions: extractedPositions.length,
            canonicalPositions: deduped.summary.canonicalPositions,
            teacherEvaluationsValid: counters.teacherValidEvaluations,
            teacherEvaluationsFailed: counters.teacherFailedEvaluations,
            skippedDuplicateWrites,
          },
          manifest: exported.manifest,
          deduplicationSummary: deduped.summary,
          splitManifest,
          analyticsReport,
          compatibilityReport: exported.compatibilityReport,
          roundTripReport,
          checkpoint: buildPipelineCheckpoint(),
          persistedPaths,
          warnings,
          packageFiles: config.returnPackageFiles ? exported.files : undefined,
        },
      });
    } catch (err) {
      if (isAbortLikeError(err, abortController.signal)) {
        await emitAndPersistCheckpoint();
        emitStage('cancelled');
        postEvent({
          protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
          operationId,
          type: 'cancelled',
          timestamp: new Date().toISOString(),
          reason:
            runState.cancelReason ??
            (err instanceof Error ? err.message : 'Operation cancelled.'),
          elapsedMs: getNowMs() - startedAt,
          checkpoint: lastCheckpoint,
        });
      } else {
        emitStage('failed');
        postEvent({
          protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
          operationId,
          type: 'fatal_error',
          timestamp: new Date().toISOString(),
          code: 'DATASET_WORKER_FATAL_ERROR',
          message: err instanceof Error ? err.message : String(err),
          elapsedMs: getNowMs() - startedAt,
          checkpoint: lastCheckpoint,
        });
      }
    } finally {
      activeRuns.delete(operationId);
    }
  };

  const listener = (event: {readonly data: unknown}) => {
    const validated = validateDatasetWorkerCommand(event.data);
    if (!validated.ok) {
      const opId =
        event.data &&
        typeof event.data === 'object' &&
        typeof (event.data as Record<string, unknown>).operationId === 'string'
          ? String((event.data as Record<string, unknown>).operationId)
          : 'unknown';
      postEvent({
        protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
        operationId: opId,
        type: 'fatal_error',
        timestamp: new Date().toISOString(),
        code: 'INVALID_WORKER_COMMAND',
        message: validated.error,
        elapsedMs: 0,
        checkpoint: null,
      });
      return;
    }

    const cmd = validated.command;
    if (cmd.type === 'cancel') {
      const active = activeRuns.get(cmd.operationId);
      if (active) {
        active.cancelReason = cmd.reason ?? 'Cancelled by caller.';
        active.abortController.abort(active.cancelReason);
      }
      return;
    }

    if (activeRuns.has(cmd.operationId)) {
      postEvent({
        protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
        operationId: cmd.operationId,
        type: 'fatal_error',
        timestamp: new Date().toISOString(),
        code: 'DUPLICATE_OPERATION_ID',
        message: `Operation "${cmd.operationId}" is already active.`,
        elapsedMs: 0,
        checkpoint: null,
      });
      return;
    }

    void executeRun(cmd);
  };

  port.addEventListener('message', listener);

  return {
    dispose() {
      for (const run of activeRuns.values()) {
        run.abortController.abort('Worker runtime disposed.');
      }
      activeRuns.clear();
      port.removeEventListener?.('message', listener);
    },
  };
}

// Auto-wire only inside a genuine Web Worker global scope (never on browser main thread or Node).
const isWebWorkerScope =
  typeof globalThis !== 'undefined' &&
  typeof (globalThis as {window?: unknown}).window === 'undefined' &&
  typeof (globalThis as {importScripts?: unknown}).importScripts === 'function' &&
  typeof (globalThis as {postMessage?: unknown}).postMessage === 'function';

if (isWebWorkerScope) {
  attachDatasetWorkerRuntime(globalThis as unknown as DatasetWorkerPortLike);
}
