/**
 * FIREBRAND — Streaming Dataset Ingestion Orchestrator (Phases B & C).
 *
 * Connects ProvenanceRegistry, bounded streaming decompression, incremental PGN
 * and JSONL readers, optional native FirebrandCore legality verification,
 * throttled progress events, AbortSignal cancellation, malformed-record error
 * tracking, and deterministic resumable checkpoints.
 *
 * Zero Node-only or DOM-only dependencies; safe in Browser Web Workers and Node.
 */

import {FirebrandCore} from '../engine/core/FirebrandCore';
import {
  DatasetDecompressionError,
  openBoundedDecompressedStream,
  resolveResourceLimits,
} from './decompression';
import {DatasetDiversityTracker} from './diversity';
import {DatasetPositionExtractor} from './extractor';
import {QualityFilterRunner} from './filtering';
import {resolveSanMove} from './san';
import {
  streamJsonlRecords,
  type ParsedStreamingJsonlRecord,
} from './streamingJsonl';
import {
  streamPgnGames,
  type ParsedStreamingPgnGame,
} from './streamingPgn';
import {
  validateStreamingPgnEvent,
  type GameValidationOptions,
} from './validator';
import type {
  DatasetCompositionReport,
  DatasetSourceRecord,
  DuplicateClassification,
  ExtractedPositionRecord,
  ExtractionAuditReport,
  GameValidationStatus,
  IngestionCheckpoint,
  IngestionProgress,
  MalformedRecordEntry,
  PositionExtractionConfig,
  QualityFilterAudit,
  QualityFilterConfig,
  RejectedFilteredGame,
  ResourceLimits,
  ValidatedGameRecord,
  ZstdStreamDecoderAdapter,
} from './types';

export interface RunDatasetIngestionOptions {
  readonly source: DatasetSourceRecord;
  readonly byteStream?: ReadableStream<Uint8Array>;
  readonly inputPath?: string;
  readonly zstdAdapter?: ZstdStreamDecoderAdapter;
  readonly limits?: Partial<ResourceLimits>;
  readonly verifyArchiveSha256?: boolean;
  readonly validateMovesWithCore?: boolean;
  readonly strictSanCaptureFlag?: boolean;
  readonly includeRawPgn?: boolean;
  readonly resumeFromCheckpoint?: IngestionCheckpoint;
  readonly maxStoredErrors?: number;
  readonly progressIntervalRecords?: number;
  readonly checkpointIntervalRecords?: number;
  readonly signal?: AbortSignal;
  readonly onValidPgnGame?: (game: ParsedStreamingPgnGame) => void | Promise<void>;
  readonly onValidJsonlRecord?: (record: ParsedStreamingJsonlRecord) => void | Promise<void>;
  readonly onMalformedRecord?: (entry: MalformedRecordEntry) => void | Promise<void>;
  readonly onProgress?: (progress: IngestionProgress) => void;
  readonly onCheckpoint?: (checkpoint: IngestionCheckpoint) => void | Promise<void>;
}

export interface DatasetIngestionSummary {
  readonly status: 'completed' | 'cancelled' | 'stopped_at_record_limit' | 'failed';
  readonly source: DatasetSourceRecord;
  readonly compressedBytesRead: number;
  readonly decompressedBytesRead: number;
  readonly computedCompressedSha256?: string;
  readonly sessionRecordsProcessed: number;
  readonly sessionValidCount: number;
  readonly sessionErrorCount: number;
  readonly cumulativeValidCount: number;
  readonly cumulativeErrorCount: number;
  readonly malformedRecords: readonly MalformedRecordEntry[];
  readonly totalMalformedStored: number;
  readonly malformedEntriesTruncated: boolean;
  readonly checkpoint: IngestionCheckpoint;
  readonly elapsedMs: number;
  readonly failureReason?: string;
  readonly failureCode?: string;
}

function validateGameLegalityWithCore(
  game: ParsedStreamingPgnGame,
  strictSanCaptureFlag: boolean,
): MalformedRecordEntry | null {
  let core: FirebrandCore;
  if (game.metadata.fen) {
    try {
      core = FirebrandCore.fromFen(game.metadata.fen, {strict: true});
    } catch (err) {
      return {
        sourceId: '',
        recordIndex: game.recordIndex,
        startByteOffset: game.startByteOffset,
        endByteOffset: game.endByteOffset,
        startLine: game.startLine,
        errorCode: 'PGN_INVALID_FEN',
        errorMessage: err instanceof Error ? err.message : 'Invalid starting FEN.',
        rawExcerpt: game.rawPgn.slice(0, 512),
        truncated: game.rawPgn.length > 512,
      };
    }
  } else {
    core = FirebrandCore.fromStartPosition();
  }

  for (const mv of game.moves) {
    const resolved = resolveSanMove(core, mv.san, {
      strictCaptureFlag: strictSanCaptureFlag,
    });
    if (!resolved.ok || !resolved.move) {
      return {
        sourceId: '',
        recordIndex: game.recordIndex,
        startByteOffset: game.startByteOffset,
        endByteOffset: game.endByteOffset,
        startLine: game.startLine,
        errorCode: 'PGN_ILLEGAL_MOVE',
        errorMessage: `Ply ${mv.ply} ("${mv.san}"): ${resolved.error ?? 'Illegal move.'}`,
        rawExcerpt: game.rawPgn.slice(0, 512),
        truncated: game.rawPgn.length > 512,
      };
    }
    core.makeMove(resolved.move.encoded);
  }

  return null;
}

export async function runDatasetIngestion(
  options: RunDatasetIngestionOptions,
): Promise<DatasetIngestionSummary> {
  const startedAt = Date.now();
  const limits = resolveResourceLimits(options.limits);
  const source = options.source;
  const maxStoredErrors = Math.max(0, options.maxStoredErrors ?? 500);
  const progressInterval = Math.max(1, options.progressIntervalRecords ?? 250);
  const checkpointInterval = Math.max(1, options.checkpointIntervalRecords ?? 500);
  const verifyArchiveSha256 = options.verifyArchiveSha256 ?? true;
  const validateMovesWithCore = options.validateMovesWithCore ?? false;
  const strictSanCaptureFlag = options.strictSanCaptureFlag ?? true;
  const includeRawPgn = options.includeRawPgn ?? validateMovesWithCore;

  // Validate resumable checkpoint coherence
  let startAtRecordIndex = 1;
  let priorValidCount = 0;
  let priorErrorCount = 0;
  let priorByteOffset = 0;
  let lastRecordDigest: string | undefined;

  if (options.resumeFromCheckpoint) {
    const cp = options.resumeFromCheckpoint;
    if (cp.schemaVersion !== 1) {
      throw new Error(`Unsupported checkpoint schemaVersion "${String(cp.schemaVersion)}".`);
    }
    if (cp.sourceSha256.toLowerCase() !== source.sha256.toLowerCase()) {
      throw new Error(
        `Checkpoint SHA-256 mismatch: checkpoint belongs to ${cp.sourceSha256}, active source is ${source.sha256}.`,
      );
    }
    if (cp.contentFormat !== source.contentFormat) {
      throw new Error(
        `Checkpoint format mismatch: expected ${cp.contentFormat}, received ${source.contentFormat}.`,
      );
    }
    startAtRecordIndex = Math.max(1, cp.nextRecordIndex);
    priorValidCount = cp.validCount;
    priorErrorCount = cp.errorCount;
    priorByteOffset = cp.decompressedByteOffset;
    lastRecordDigest = cp.lastRecordDigest;
  }

  const malformedRecords: MalformedRecordEntry[] = [];
  let malformedEntriesTruncated = false;

  let sessionRecordsProcessed = 0;
  let sessionValidCount = 0;
  let sessionErrorCount = 0;
  let highestRecordIndex = startAtRecordIndex - 1;
  let lastByteOffset = priorByteOffset;

  const pushMalformed = async (entry: MalformedRecordEntry) => {
    sessionErrorCount += 1;
    if (malformedRecords.length < maxStoredErrors) {
      malformedRecords.push(entry);
    } else {
      malformedEntriesTruncated = true;
    }
    await options.onMalformedRecord?.(entry);
  };

  let handle: Awaited<ReturnType<typeof openBoundedDecompressedStream>> | null = null;
  let status: DatasetIngestionSummary['status'] = 'completed';
  let failureReason: string | undefined;
  let failureCode: string | undefined;

  const emitProgress = (phase: IngestionProgress['phase']) => {
    const m = handle?.getMetrics();
    options.onProgress?.({
      phase,
      sourceId: source.sourceId,
      compressedBytesRead: m?.compressedBytesRead ?? 0,
      decompressedBytesRead: m?.decompressedBytesRead ?? 0,
      recordsDetected: highestRecordIndex,
      validRecords: priorValidCount + sessionValidCount,
      malformedRecords: priorErrorCount + sessionErrorCount,
      skippedResumedRecords: startAtRecordIndex - 1,
      elapsedMs: Date.now() - startedAt,
    });
  };

  const buildCheckpoint = (): IngestionCheckpoint => ({
    schemaVersion: 1,
    sourceId: source.sourceId,
    sourceSha256: source.sha256,
    contentFormat: source.contentFormat,
    compression: source.compression,
    decompressedByteOffset: lastByteOffset,
    nextRecordIndex: highestRecordIndex + 1,
    totalDetectedBeforeResume: highestRecordIndex,
    validCount: priorValidCount + sessionValidCount,
    errorCount: priorErrorCount + sessionErrorCount,
    lastRecordDigest,
    updatedAt: new Date().toISOString(),
  });

  emitProgress('initializing');

  try {
    handle = await openBoundedDecompressedStream({
      compression: source.compression,
      byteStream: options.byteStream,
      inputPath: options.inputPath,
      limits,
      expectedSha256: verifyArchiveSha256 ? source.sha256 : undefined,
      signal: options.signal,
      zstdAdapter: options.zstdAdapter,
    });

    emitProgress('parsing');

    if (source.contentFormat === 'pgn') {
      for await (const event of streamPgnGames(handle.stream, {
        sourceId: source.sourceId,
        maxRecordBytes: limits.maxRecordBytes,
        maxHeaderBytes: limits.maxHeaderBytes,
        maxRecords: limits.maxRecords,
        startAtRecordIndex,
        signal: options.signal,
        includeRawPgn,
      })) {
        sessionRecordsProcessed += 1;
        highestRecordIndex = event.recordIndex;

        if (!event.ok) {
          lastByteOffset = event.error.endByteOffset;
          await pushMalformed(event.error);
        } else {
          lastByteOffset = event.endByteOffset;
          lastRecordDigest = event.rawSha256;

          if (validateMovesWithCore) {
            const coreErr = validateGameLegalityWithCore(event, strictSanCaptureFlag);
            if (coreErr) {
              await pushMalformed({
                ...coreErr,
                sourceId: source.sourceId,
              });
            } else {
              sessionValidCount += 1;
              await options.onValidPgnGame?.(event);
            }
          } else {
            sessionValidCount += 1;
            await options.onValidPgnGame?.(event);
          }
        }

        if (sessionRecordsProcessed % progressInterval === 0) {
          emitProgress('parsing');
        }
        if (sessionRecordsProcessed % checkpointInterval === 0) {
          await options.onCheckpoint?.(buildCheckpoint());
        }
      }
    } else {
      for await (const event of streamJsonlRecords(handle.stream, {
        sourceId: source.sourceId,
        maxRecordBytes: limits.maxRecordBytes,
        maxRecords: limits.maxRecords,
        startAtRecordIndex,
        signal: options.signal,
      })) {
        sessionRecordsProcessed += 1;
        highestRecordIndex = event.recordIndex;

        if (!event.ok) {
          lastByteOffset = event.error.endByteOffset;
          await pushMalformed(event.error);
        } else {
          lastByteOffset = event.endByteOffset;
          lastRecordDigest = event.rawSha256;
          sessionValidCount += 1;
          await options.onValidJsonlRecord?.(event);
        }

        if (sessionRecordsProcessed % progressInterval === 0) {
          emitProgress('parsing');
        }
        if (sessionRecordsProcessed % checkpointInterval === 0) {
          await options.onCheckpoint?.(buildCheckpoint());
        }
      }
    }

    if (limits.maxRecords !== undefined && sessionRecordsProcessed >= limits.maxRecords) {
      status = 'stopped_at_record_limit';
    } else {
      status = 'completed';
    }
    emitProgress('completed');
  } catch (err) {
    const isAbort =
      options.signal?.aborted ||
      (err instanceof DatasetDecompressionError && err.code === 'ABORTED');

    if (isAbort) {
      status = 'cancelled';
      failureCode = 'ABORTED';
      failureReason = err instanceof Error ? err.message : 'Dataset ingestion cancelled.';
      emitProgress('cancelled');
    } else {
      status = 'failed';
      failureCode =
        err instanceof DatasetDecompressionError ? err.code : 'INGESTION_PIPELINE_ERROR';
      failureReason = err instanceof Error ? err.message : String(err);
      emitProgress('failed');
    }
  }

  const finalCheckpoint = buildCheckpoint();
  await options.onCheckpoint?.(finalCheckpoint);
  const metrics = handle?.getMetrics();

  return {
    status,
    source,
    compressedBytesRead: metrics?.compressedBytesRead ?? 0,
    decompressedBytesRead: metrics?.decompressedBytesRead ?? 0,
    computedCompressedSha256: metrics?.computedCompressedSha256,
    sessionRecordsProcessed,
    sessionValidCount,
    sessionErrorCount,
    cumulativeValidCount: priorValidCount + sessionValidCount,
    cumulativeErrorCount: priorErrorCount + sessionErrorCount,
    malformedRecords,
    totalMalformedStored: malformedRecords.length,
    malformedEntriesTruncated,
    checkpoint: finalCheckpoint,
    elapsedMs: Date.now() - startedAt,
    failureReason,
    failureCode,
  };
}

// ---------------------------------------------------------------------------
// Phases D & E Streaming Pipeline (Validation -> Filtering -> Extraction)
// ---------------------------------------------------------------------------

export interface RunValidatedDatasetPipelineOptions {
  readonly source: DatasetSourceRecord;
  readonly byteStream?: ReadableStream<Uint8Array>;
  readonly inputPath?: string;
  readonly zstdAdapter?: ZstdStreamDecoderAdapter;
  readonly limits?: Partial<ResourceLimits>;
  readonly verifyArchiveSha256?: boolean;
  readonly validationOptions?: GameValidationOptions;
  readonly filterConfig?: QualityFilterConfig;
  readonly extractionConfig?: PositionExtractionConfig;
  readonly sourceDatasetVersion?: string;
  readonly resumeFromCheckpoint?: IngestionCheckpoint;
  readonly maxStoredRejections?: number;
  readonly progressIntervalRecords?: number;
  readonly checkpointIntervalRecords?: number;
  readonly signal?: AbortSignal;
  readonly onValidatedGame?: (game: ValidatedGameRecord) => void | Promise<void>;
  readonly onAcceptedGame?: (
    game: ValidatedGameRecord,
    duplicateClassification: DuplicateClassification,
  ) => void | Promise<void>;
  readonly onRejectedGame?: (rejected: RejectedFilteredGame) => void | Promise<void>;
  readonly onExtractedPosition?: (position: ExtractedPositionRecord) => void | Promise<void>;
  readonly onProgress?: (progress: IngestionProgress) => void;
  readonly onCheckpoint?: (checkpoint: IngestionCheckpoint) => void | Promise<void>;
}

export interface RunValidatedDatasetPipelineSummary {
  readonly status: 'completed' | 'cancelled' | 'stopped_at_record_limit' | 'failed';
  readonly source: DatasetSourceRecord;
  readonly compressedBytesRead: number;
  readonly decompressedBytesRead: number;
  readonly computedCompressedSha256?: string;
  readonly totalGamesSeen: number;
  readonly validationStatusCounts: Readonly<Record<GameValidationStatus, number>>;
  readonly rejectedGamesSample: readonly RejectedFilteredGame[];
  readonly rejectedSampleTruncated: boolean;
  readonly filterAudit: QualityFilterAudit;
  readonly extractionAudit: ExtractionAuditReport | null;
  readonly validatedDiversity: DatasetCompositionReport;
  readonly acceptedDiversity: DatasetCompositionReport;
  readonly checkpoint: IngestionCheckpoint;
  readonly elapsedMs: number;
  readonly failureReason?: string;
  readonly failureCode?: string;
}

export async function runValidatedDatasetPipeline(
  options: RunValidatedDatasetPipelineOptions,
): Promise<RunValidatedDatasetPipelineSummary> {
  if (options.source.contentFormat !== 'pgn') {
    throw new Error(
      `runValidatedDatasetPipeline requires a "pgn" source, received "${options.source.contentFormat}".`,
    );
  }

  const startedAt = Date.now();
  const limits = resolveResourceLimits(options.limits);
  const source = options.source;
  const maxStoredRejections = Math.max(0, options.maxStoredRejections ?? 500);
  const progressInterval = Math.max(1, options.progressIntervalRecords ?? 100);
  const checkpointInterval = Math.max(1, options.checkpointIntervalRecords ?? 250);
  const sourceDatasetVersion =
    options.sourceDatasetVersion ??
    options.extractionConfig?.sourceDatasetVersion ??
    source.sourceId;

  let startAtRecordIndex = 1;
  let priorValidCount = 0;
  let priorErrorCount = 0;
  let priorByteOffset = 0;
  let lastRecordDigest: string | undefined;

  if (options.resumeFromCheckpoint) {
    const cp = options.resumeFromCheckpoint;
    if (cp.schemaVersion !== 1 || cp.sourceSha256.toLowerCase() !== source.sha256.toLowerCase()) {
      throw new Error('Invalid or mismatched resume checkpoint for validated pipeline.');
    }
    startAtRecordIndex = Math.max(1, cp.nextRecordIndex);
    priorValidCount = cp.validCount;
    priorErrorCount = cp.errorCount;
    priorByteOffset = cp.decompressedByteOffset;
    lastRecordDigest = cp.lastRecordDigest;
  }

  const filterRunner = new QualityFilterRunner(options.filterConfig ?? {}, {
    sourceDatasetVersion,
  });
  const extractor = options.extractionConfig
    ? new DatasetPositionExtractor({
        ...options.extractionConfig,
        sourceDatasetVersion,
      })
    : null;

  const validatedDiversity = new DatasetDiversityTracker();
  const acceptedDiversity = new DatasetDiversityTracker();
  const rejectedGamesSample: RejectedFilteredGame[] = [];
  let rejectedSampleTruncated = false;

  const validationStatusCounts: Record<GameValidationStatus, number> = {
    valid_complete: 0,
    valid_incomplete: 0,
    invalid_pgn: 0,
    illegal_move: 0,
    invalid_starting_position: 0,
    contradictory_result: 0,
    unsupported_variant: 0,
    incomplete_or_truncated: 0,
    validation_error: 0,
  };

  let handle: Awaited<ReturnType<typeof openBoundedDecompressedStream>> | null = null;
  let sessionRecords = 0;
  let sessionValid = 0;
  let sessionInvalid = 0;
  let highestRecordIndex = startAtRecordIndex - 1;
  let lastByteOffset = priorByteOffset;

  let status: RunValidatedDatasetPipelineSummary['status'] = 'completed';
  let failureReason: string | undefined;
  let failureCode: string | undefined;

  const buildCheckpoint = (): IngestionCheckpoint => ({
    schemaVersion: 1,
    sourceId: source.sourceId,
    sourceSha256: source.sha256,
    contentFormat: source.contentFormat,
    compression: source.compression,
    decompressedByteOffset: lastByteOffset,
    nextRecordIndex: highestRecordIndex + 1,
    totalDetectedBeforeResume: highestRecordIndex,
    validCount: priorValidCount + sessionValid,
    errorCount: priorErrorCount + sessionInvalid,
    lastRecordDigest,
    updatedAt: new Date().toISOString(),
  });

  const emitProgress = (phase: IngestionProgress['phase']) => {
    const m = handle?.getMetrics();
    options.onProgress?.({
      phase,
      sourceId: source.sourceId,
      compressedBytesRead: m?.compressedBytesRead ?? 0,
      decompressedBytesRead: m?.decompressedBytesRead ?? 0,
      recordsDetected: highestRecordIndex,
      validRecords: priorValidCount + sessionValid,
      malformedRecords: priorErrorCount + sessionInvalid,
      skippedResumedRecords: startAtRecordIndex - 1,
      elapsedMs: Date.now() - startedAt,
    });
  };

  try {
    handle = await openBoundedDecompressedStream({
      compression: source.compression,
      byteStream: options.byteStream,
      inputPath: options.inputPath,
      limits,
      expectedSha256: (options.verifyArchiveSha256 ?? true) ? source.sha256 : undefined,
      signal: options.signal,
      zstdAdapter: options.zstdAdapter,
    });

    emitProgress('parsing');

    for await (const rawEvent of streamPgnGames(handle.stream, {
      sourceId: source.sourceId,
      maxRecordBytes: limits.maxRecordBytes,
      maxHeaderBytes: limits.maxHeaderBytes,
      maxRecords: limits.maxRecords,
      startAtRecordIndex,
      signal: options.signal,
      includeRawPgn: options.validationOptions?.retainRawPgn ?? true,
    })) {
      sessionRecords += 1;
      highestRecordIndex = rawEvent.recordIndex;
      lastByteOffset = rawEvent.ok ? rawEvent.endByteOffset : rawEvent.error.endByteOffset;
      if (rawEvent.ok) lastRecordDigest = rawEvent.rawSha256;

      const validated = validateStreamingPgnEvent(rawEvent, source, options.validationOptions);
      validationStatusCounts[validated.validationStatus] += 1;
      if (validated.isValid) {
        sessionValid += 1;
        validatedDiversity.recordGame(validated);
      } else {
        sessionInvalid += 1;
      }

      await options.onValidatedGame?.(validated);

      const {decision, rejected} = filterRunner.evaluate(validated);
      if (rejected) {
        if (rejectedGamesSample.length < maxStoredRejections) {
          rejectedGamesSample.push(rejected);
        } else {
          rejectedSampleTruncated = true;
        }
        await options.onRejectedGame?.(rejected);
      } else {
        acceptedDiversity.recordGame(validated);
        await options.onAcceptedGame?.(validated, decision.duplicateInfo.classification);

        if (extractor) {
          for (const pos of extractor.extractFromGame(validated)) {
            if (options.signal?.aborted) {
              throw new DatasetDecompressionError('ABORTED', 'Position extraction aborted.');
            }
            acceptedDiversity.recordExtractedPosition(pos);
            await options.onExtractedPosition?.(pos);
          }
        }
      }

      if (sessionRecords % progressInterval === 0) {
        emitProgress('parsing');
      }
      if (sessionRecords % checkpointInterval === 0) {
        await options.onCheckpoint?.(buildCheckpoint());
      }
    }

    status =
      limits.maxRecords !== undefined && sessionRecords >= limits.maxRecords
        ? 'stopped_at_record_limit'
        : 'completed';
    emitProgress('completed');
  } catch (err) {
    const isAbort =
      options.signal?.aborted ||
      (err instanceof DatasetDecompressionError && err.code === 'ABORTED');
    if (isAbort) {
      status = 'cancelled';
      failureCode = 'ABORTED';
      failureReason = err instanceof Error ? err.message : 'Pipeline cancelled.';
      emitProgress('cancelled');
    } else {
      status = 'failed';
      failureCode =
        err instanceof DatasetDecompressionError ? err.code : 'VALIDATED_PIPELINE_ERROR';
      failureReason = err instanceof Error ? err.message : String(err);
      emitProgress('failed');
    }
  }

  const finalCheckpoint = buildCheckpoint();
  await options.onCheckpoint?.(finalCheckpoint);
  const m = handle?.getMetrics();

  return {
    status,
    source,
    compressedBytesRead: m?.compressedBytesRead ?? 0,
    decompressedBytesRead: m?.decompressedBytesRead ?? 0,
    computedCompressedSha256: m?.computedCompressedSha256,
    totalGamesSeen: sessionRecords,
    validationStatusCounts,
    rejectedGamesSample,
    rejectedSampleTruncated,
    filterAudit: filterRunner.buildAudit(),
    extractionAudit: extractor ? extractor.buildAudit() : null,
    validatedDiversity: validatedDiversity.buildReport(),
    acceptedDiversity: acceptedDiversity.buildReport(),
    checkpoint: finalCheckpoint,
    elapsedMs: Date.now() - startedAt,
    failureReason,
    failureCode,
  };
}
