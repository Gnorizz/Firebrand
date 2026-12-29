/**
 * FIREBRAND — Versioned Dataset Worker Protocol & Checkpoint Validation (Phase J).
 *
 * Browser- and Worker-safe message contracts (`zero node:* dependencies`).
 * Enforces:
 * - Explicit protocol versioning (`DATASET_WORKER_PROTOCOL_VERSION`).
 * - Unique `operationId` routing so stale events from superseded or cancelled
 *   runs are cleanly ignored.
 * - Honest progress & timing reporting (`indeterminate` + `estimatedRemainingMs: null`
 *   when totals or throughput cannot be reliably measured).
 * - Strict checkpoint compatibility checks covering schema version, source SHA-256,
 *   archive format/compression, and canonical processing configuration digest.
 */

import type {UciOptionValue} from '../engineManager/engineManagerTypes';
import {StreamingSha256} from './sha256';
import type {
  AnalyzeDatasetConfig,
} from './analytics';
import {
  DATASET_ANALYTICS_SCHEMA_VERSION,
  DATASET_MANIFEST_SCHEMA_VERSION,
  DATASET_POSITION_SCHEMA_VERSION,
  DATASET_SPLIT_MANIFEST_SCHEMA_VERSION,
  DATASET_TEACHER_EVAL_SCHEMA_VERSION,
  DATASET_VALIDATION_SCHEMA_VERSION,
  type BalancingTargetConfig,
  type DatasetAnalyticsReport,
  type DatasetExportFormat,
  type DatasetManifest,
  type DatasetSourceRecord,
  type DeduplicationSummary,
  type ExportCompatibilityReport,
  type ExportScope,
  type IngestionCheckpoint,
  type PositionExtractionConfig,
  type QualityFilterConfig,
  type ResourceLimits,
  type RoundTripVerificationReport,
  type SplitManifest,
  type SplittingConfig,
  type TeacherEvaluationCheckpoint,
  type TeacherSearchLimits,
} from './types';
import type {GameValidationOptions} from './validator';

export const DATASET_WORKER_PROTOCOL_VERSION = 1 as const;
export const DATASET_PIPELINE_CHECKPOINT_SCHEMA_VERSION = 1 as const;

export type DatasetWorkerStage =
  | 'initializing'
  | 'checking_resume'
  | 'decompressing'
  | 'parsing_validating'
  | 'filtering_extracting'
  | 'deduplicating'
  | 'splitting'
  | 'teacher_evaluation'
  | 'analytics'
  | 'exporting'
  | 'persisting'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface DatasetWorkerTeacherConfig {
  readonly enabled: boolean;
  readonly engineFamily?: 'stockfish' | 'lc0' | 'custom_uci' | 'external_imported';
  readonly binaryOrAssetSha256?: string;
  readonly searchLimits: TeacherSearchLimits;
  readonly requestedOptions?: Readonly<Record<string, UciOptionValue>>;
  readonly strictOptionValidation?: boolean;
  readonly maxPositions?: number;
  readonly maxAttempts?: number;
  readonly clearHashBetweenPositions?: boolean;
  readonly checkpointInterval?: number;
}

export interface DatasetWorkerProcessingConfig {
  readonly limits?: Partial<ResourceLimits>;
  readonly validationOptions?: GameValidationOptions;
  readonly filterConfig?: QualityFilterConfig;
  readonly extractionConfig?: PositionExtractionConfig;
  readonly splittingConfig?: Omit<SplittingConfig, 'datasetId'> & {readonly datasetId?: string};
  readonly balancingConfig?: BalancingTargetConfig;
  readonly analyticsOptions?: Omit<
    AnalyzeDatasetConfig,
    'datasetId' | 'datasetVersion' | 'sourceManifestSha256'
  >;
  readonly exportScope?: ExportScope;
  readonly exportFormats?: readonly DatasetExportFormat[];
  readonly includeRawPgnInJsonl?: boolean;
  readonly teacherConfig?: DatasetWorkerTeacherConfig;
  readonly verifyArchiveSha256?: boolean;
  readonly progressIntervalRecords?: number;
  readonly checkpointIntervalRecords?: number;
  readonly batchEmitSize?: number;
  readonly persistToStore?: boolean;
  readonly allowOverwrite?: boolean;
  readonly returnPackageFiles?: boolean;
}

export interface DatasetPipelineCheckpoint {
  readonly schemaVersion: typeof DATASET_PIPELINE_CHECKPOINT_SCHEMA_VERSION;
  readonly manifestSchemaVersion: typeof DATASET_MANIFEST_SCHEMA_VERSION;
  readonly runId: string;
  readonly datasetId: string;
  readonly version: string;
  readonly sourceId: string;
  readonly sourceSha256: string;
  readonly contentFormat: DatasetSourceRecord['contentFormat'];
  readonly compression: DatasetSourceRecord['compression'];
  readonly configDigestSha256: string;
  readonly ingestionCheckpoint: IngestionCheckpoint;
  readonly teacherCheckpoint?: TeacherEvaluationCheckpoint;
  readonly persistedGameIds: readonly string[];
  readonly persistedPositionIds: readonly string[];
  readonly persistedTeacherPositionIds: readonly string[];
  readonly updatedAt: string;
}

export interface CheckpointCompatibilityIssue {
  readonly code:
    | 'SCHEMA_VERSION_MISMATCH'
    | 'MANIFEST_SCHEMA_MISMATCH'
    | 'SOURCE_ID_MISMATCH'
    | 'SOURCE_HASH_MISMATCH'
    | 'FORMAT_MISMATCH'
    | 'COMPRESSION_MISMATCH'
    | 'CONFIG_DIGEST_MISMATCH'
    | 'DATASET_ID_MISMATCH';
  readonly message: string;
  readonly expected?: string;
  readonly actual?: string;
}

export interface CheckpointCompatibilityResult {
  readonly compatible: boolean;
  readonly issues: readonly CheckpointCompatibilityIssue[];
  readonly requiresReprocessingCount: number;
  readonly skipGameIds: ReadonlySet<string>;
  readonly skipPositionIds: ReadonlySet<string>;
  readonly skipTeacherPositionIds: ReadonlySet<string>;
}

export interface DatasetWorkerProgressPayload {
  readonly stage: DatasetWorkerStage;
  readonly compressedBytesRead: number;
  readonly decompressedBytesRead: number;
  readonly totalInputBytes: number | null;
  readonly parsedGames: number;
  readonly validatedGames: number;
  readonly rejectedGames: number;
  readonly filteredGames: number;
  readonly duplicateGames: number;
  readonly extractedPositions: number;
  readonly teacherTotalPositions: number;
  readonly teacherCompletedPositions: number;
  readonly teacherValidEvaluations: number;
  readonly teacherFailedEvaluations: number;
  readonly currentBatch: number;
  readonly elapsedMs: number;
  readonly indeterminate: boolean;
  readonly estimatedRemainingMs: number | null;
  readonly throughputRecordsPerSec: number | null;
}

export interface DatasetWorkerBatchPayload {
  readonly batchIndex: number;
  readonly stage: DatasetWorkerStage;
  readonly gamesInBatch: number;
  readonly positionsInBatch: number;
  readonly teacherEvaluationsInBatch: number;
}

export interface DatasetWorkerWarningPayload {
  readonly code: string;
  readonly message: string;
  readonly details?: string;
}

export interface DatasetWorkerRecoverableErrorPayload {
  readonly code: string;
  readonly message: string;
  readonly recordIndex?: number;
  readonly positionId?: string;
}

export interface DatasetWorkerCompletionPayload {
  readonly status: 'completed' | 'completed_with_warnings';
  readonly datasetId: string;
  readonly version: string;
  readonly sourceId: string;
  readonly elapsedMs: number;
  readonly counts: {
    readonly parsedGames: number;
    readonly validGames: number;
    readonly invalidGames: number;
    readonly filteredAcceptedGames: number;
    readonly filteredRejectedGames: number;
    readonly duplicateGamesCollapsed: number;
    readonly extractedPositions: number;
    readonly canonicalPositions: number;
    readonly teacherEvaluationsValid: number;
    readonly teacherEvaluationsFailed: number;
    readonly skippedDuplicateWrites: number;
  };
  readonly manifest: DatasetManifest;
  readonly deduplicationSummary: DeduplicationSummary;
  readonly splitManifest: SplitManifest | null;
  readonly analyticsReport: DatasetAnalyticsReport;
  readonly compatibilityReport: ExportCompatibilityReport;
  readonly roundTripReport: RoundTripVerificationReport;
  readonly checkpoint: DatasetPipelineCheckpoint;
  readonly persistedPaths: readonly string[];
  readonly warnings: readonly DatasetWorkerWarningPayload[];
  readonly packageFiles?: Readonly<Record<string, string>>;
}

export type DatasetWorkerInputPayload =
  | {
      readonly kind: 'bytes';
      readonly bytes: Uint8Array | ArrayBuffer;
    }
  | {
      readonly kind: 'stream';
      readonly stream: ReadableStream<Uint8Array>;
    };

export type DatasetWorkerCommand =
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'start';
      readonly timestamp: string;
      readonly datasetId: string;
      readonly version: string;
      readonly source: DatasetSourceRecord;
      readonly payload: DatasetWorkerInputPayload;
      readonly config: DatasetWorkerProcessingConfig;
      readonly expectedConfigDigestSha256?: string;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'resume';
      readonly timestamp: string;
      readonly datasetId: string;
      readonly version: string;
      readonly source: DatasetSourceRecord;
      readonly payload: DatasetWorkerInputPayload;
      readonly config: DatasetWorkerProcessingConfig;
      readonly checkpoint: DatasetPipelineCheckpoint;
      readonly allowConfigMismatchReprocess?: boolean;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'cancel';
      readonly timestamp: string;
      readonly reason?: string;
    };

export type DatasetWorkerEvent =
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'stage';
      readonly timestamp: string;
      readonly stage: DatasetWorkerStage;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'progress';
      readonly timestamp: string;
      readonly progress: DatasetWorkerProgressPayload;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'batch_completed';
      readonly timestamp: string;
      readonly batch: DatasetWorkerBatchPayload;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'warning';
      readonly timestamp: string;
      readonly warning: DatasetWorkerWarningPayload;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'recoverable_error';
      readonly timestamp: string;
      readonly error: DatasetWorkerRecoverableErrorPayload;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'checkpoint';
      readonly timestamp: string;
      readonly checkpoint: DatasetPipelineCheckpoint;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'completed';
      readonly timestamp: string;
      readonly result: DatasetWorkerCompletionPayload;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'cancelled';
      readonly timestamp: string;
      readonly reason: string;
      readonly elapsedMs: number;
      readonly checkpoint: DatasetPipelineCheckpoint | null;
    }
  | {
      readonly protocolVersion: typeof DATASET_WORKER_PROTOCOL_VERSION;
      readonly operationId: string;
      readonly type: 'fatal_error';
      readonly timestamp: string;
      readonly code: string;
      readonly message: string;
      readonly elapsedMs: number;
      readonly checkpoint: DatasetPipelineCheckpoint | null;
    };

function sortJsonKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonKeys);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = sortJsonKeys(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * Computes a deterministic canonical SHA-256 digest representing the pipeline
 * processing rules so checkpoint resumes detect changed filters, extraction
 * settings, validation flags, or splitting/teacher configurations.
 */
export function computeProcessingConfigDigest(config: DatasetWorkerProcessingConfig): string {
  const canonicalPayload = sortJsonKeys({
    schemaSnapshot: {
      validation: DATASET_VALIDATION_SCHEMA_VERSION,
      position: DATASET_POSITION_SCHEMA_VERSION,
      teacher: DATASET_TEACHER_EVAL_SCHEMA_VERSION,
      split: DATASET_SPLIT_MANIFEST_SCHEMA_VERSION,
      analytics: DATASET_ANALYTICS_SCHEMA_VERSION,
      manifest: DATASET_MANIFEST_SCHEMA_VERSION,
    },
    validationOptions: config.validationOptions ?? null,
    filterConfig: config.filterConfig ?? null,
    extractionConfig: config.extractionConfig ?? null,
    splittingConfig: config.splittingConfig ?? null,
    teacherConfig: config.teacherConfig ?? null,
    exportScope: config.exportScope ?? 'internal_research_only',
  });
  return new StreamingSha256().updateUtf8(JSON.stringify(canonicalPayload)).digestHex();
}

export function validateCheckpointCompatibility(params: {
  readonly checkpoint: DatasetPipelineCheckpoint;
  readonly datasetId: string;
  readonly source: DatasetSourceRecord;
  readonly config: DatasetWorkerProcessingConfig;
}): CheckpointCompatibilityResult {
  const issues: CheckpointCompatibilityIssue[] = [];
  const cp = params.checkpoint;
  const activeConfigDigest = computeProcessingConfigDigest(params.config);

  if (cp.schemaVersion !== DATASET_PIPELINE_CHECKPOINT_SCHEMA_VERSION) {
    issues.push({
      code: 'SCHEMA_VERSION_MISMATCH',
      message: `Checkpoint schemaVersion ${String(cp.schemaVersion)} is unsupported (expected ${DATASET_PIPELINE_CHECKPOINT_SCHEMA_VERSION}).`,
      expected: String(DATASET_PIPELINE_CHECKPOINT_SCHEMA_VERSION),
      actual: String(cp.schemaVersion),
    });
  }
  if (cp.manifestSchemaVersion !== DATASET_MANIFEST_SCHEMA_VERSION) {
    issues.push({
      code: 'MANIFEST_SCHEMA_MISMATCH',
      message: `Checkpoint manifestSchemaVersion ${String(cp.manifestSchemaVersion)} does not match ${DATASET_MANIFEST_SCHEMA_VERSION}.`,
      expected: String(DATASET_MANIFEST_SCHEMA_VERSION),
      actual: String(cp.manifestSchemaVersion),
    });
  }
  if (cp.datasetId !== params.datasetId) {
    issues.push({
      code: 'DATASET_ID_MISMATCH',
      message: `Checkpoint datasetId "${cp.datasetId}" does not match "${params.datasetId}".`,
      expected: params.datasetId,
      actual: cp.datasetId,
    });
  }
  if (cp.sourceId !== params.source.sourceId) {
    issues.push({
      code: 'SOURCE_ID_MISMATCH',
      message: `Checkpoint sourceId "${cp.sourceId}" does not match "${params.source.sourceId}".`,
      expected: params.source.sourceId,
      actual: cp.sourceId,
    });
  }
  if (cp.sourceSha256.toLowerCase() !== params.source.sha256.toLowerCase()) {
    issues.push({
      code: 'SOURCE_HASH_MISMATCH',
      message: `Source archive SHA-256 changed (${cp.sourceSha256} -> ${params.source.sha256}).`,
      expected: params.source.sha256,
      actual: cp.sourceSha256,
    });
  }
  if (cp.contentFormat !== params.source.contentFormat) {
    issues.push({
      code: 'FORMAT_MISMATCH',
      message: `Content format changed (${cp.contentFormat} -> ${params.source.contentFormat}).`,
      expected: params.source.contentFormat,
      actual: cp.contentFormat,
    });
  }
  if (cp.compression !== params.source.compression) {
    issues.push({
      code: 'COMPRESSION_MISMATCH',
      message: `Compression changed (${cp.compression} -> ${params.source.compression}).`,
      expected: params.source.compression,
      actual: cp.compression,
    });
  }
  if (cp.configDigestSha256 !== activeConfigDigest) {
    issues.push({
      code: 'CONFIG_DIGEST_MISMATCH',
      message: `Processing configuration digest changed (${cp.configDigestSha256} -> ${activeConfigDigest}). Previously extracted records must be reprocessed under the new rules.`,
      expected: activeConfigDigest,
      actual: cp.configDigestSha256,
    });
  }

  const compatible = issues.length === 0;
  const requiresReprocessingCount = compatible
    ? 0
    : cp.persistedGameIds.length + cp.persistedPositionIds.length;

  return {
    compatible,
    issues,
    requiresReprocessingCount,
    skipGameIds: new Set(compatible ? cp.persistedGameIds : []),
    skipPositionIds: new Set(compatible ? cp.persistedPositionIds : []),
    skipTeacherPositionIds: new Set(compatible ? cp.persistedTeacherPositionIds : []),
  };
}

export function validateDatasetWorkerCommand(
  raw: unknown,
): {readonly ok: true; readonly command: DatasetWorkerCommand} | {readonly ok: false; readonly error: string} {
  if (!raw || typeof raw !== 'object') {
    return {ok: false, error: 'Command must be a non-null object.'};
  }
  const obj = raw as Record<string, unknown>;
  if (obj.protocolVersion !== DATASET_WORKER_PROTOCOL_VERSION) {
    return {
      ok: false,
      error: `Unsupported protocolVersion "${String(obj.protocolVersion)}" (expected ${DATASET_WORKER_PROTOCOL_VERSION}).`,
    };
  }
  if (typeof obj.operationId !== 'string' || obj.operationId.trim().length === 0) {
    return {ok: false, error: 'Command operationId must be a non-empty string.'};
  }
  if (obj.type === 'cancel') {
    return {ok: true, command: raw as DatasetWorkerCommand};
  }
  if (obj.type !== 'start' && obj.type !== 'resume') {
    return {ok: false, error: `Unknown Worker command type "${String(obj.type)}".`};
  }
  if (typeof obj.datasetId !== 'string' || !obj.datasetId.trim()) {
    return {ok: false, error: 'Command datasetId must be a non-empty string.'};
  }
  if (typeof obj.version !== 'string' || !obj.version.trim()) {
    return {ok: false, error: 'Command version must be a non-empty string.'};
  }
  if (!obj.source || typeof obj.source !== 'object') {
    return {ok: false, error: 'Command source record is required.'};
  }
  if (!obj.payload || typeof obj.payload !== 'object') {
    return {ok: false, error: 'Command payload is required.'};
  }
  if (obj.type === 'resume' && (!obj.checkpoint || typeof obj.checkpoint !== 'object')) {
    return {ok: false, error: 'Resume command requires a valid checkpoint object.'};
  }
  return {ok: true, command: raw as DatasetWorkerCommand};
}

export function validateDatasetWorkerEvent(
  raw: unknown,
): {readonly ok: true; readonly event: DatasetWorkerEvent} | {readonly ok: false; readonly error: string} {
  if (!raw || typeof raw !== 'object') {
    return {ok: false, error: 'Worker event must be a non-null object.'};
  }
  const obj = raw as Record<string, unknown>;
  if (obj.protocolVersion !== DATASET_WORKER_PROTOCOL_VERSION) {
    return {
      ok: false,
      error: `Unexpected Worker event protocolVersion "${String(obj.protocolVersion)}".`,
    };
  }
  if (typeof obj.operationId !== 'string' || obj.operationId.trim().length === 0) {
    return {ok: false, error: 'Worker event is missing operationId.'};
  }
  const validTypes = new Set([
    'stage',
    'progress',
    'batch_completed',
    'warning',
    'recoverable_error',
    'checkpoint',
    'completed',
    'cancelled',
    'fatal_error',
  ]);
  if (typeof obj.type !== 'string' || !validTypes.has(obj.type)) {
    return {ok: false, error: `Unknown Worker event type "${String(obj.type)}".`};
  }
  return {ok: true, event: raw as DatasetWorkerEvent};
}

export function buildHonestProgressPayload(params: {
  readonly stage: DatasetWorkerStage;
  readonly compressedBytesRead: number;
  readonly decompressedBytesRead: number;
  readonly totalInputBytes: number | null;
  readonly parsedGames: number;
  readonly validatedGames: number;
  readonly rejectedGames: number;
  readonly filteredGames: number;
  readonly duplicateGames: number;
  readonly extractedPositions: number;
  readonly teacherTotalPositions: number;
  readonly teacherCompletedPositions: number;
  readonly teacherValidEvaluations: number;
  readonly teacherFailedEvaluations: number;
  readonly currentBatch: number;
  readonly elapsedMs: number;
}): DatasetWorkerProgressPayload {
  const safeElapsed = Math.max(0, params.elapsedMs);
  let indeterminate = true;
  let estimatedRemainingMs: number | null = null;

  if (
    params.stage === 'teacher_evaluation' &&
    params.teacherTotalPositions > 0 &&
    params.teacherCompletedPositions >= 0
  ) {
    indeterminate = false;
    if (params.teacherCompletedPositions >= 2 && safeElapsed >= 200) {
      const remaining = Math.max(
        0,
        params.teacherTotalPositions - params.teacherCompletedPositions,
      );
      const msPerPos = safeElapsed / params.teacherCompletedPositions;
      estimatedRemainingMs = Math.round(remaining * msPerPos);
    }
  } else if (params.totalInputBytes !== null && params.totalInputBytes > 0) {
    indeterminate = false;
    if (params.compressedBytesRead >= 4096 && safeElapsed >= 200) {
      const fraction = Math.min(1, params.compressedBytesRead / params.totalInputBytes);
      if (fraction > 0.01 && fraction < 1) {
        estimatedRemainingMs = Math.round((safeElapsed / fraction) * (1 - fraction));
      } else if (fraction >= 1) {
        estimatedRemainingMs = 0;
      }
    }
  }

  const throughputRecordsPerSec =
    safeElapsed >= 50 && params.parsedGames > 0
      ? Number(((params.parsedGames / safeElapsed) * 1000).toFixed(2))
      : null;

  return {
    ...params,
    elapsedMs: safeElapsed,
    indeterminate,
    estimatedRemainingMs,
    throughputRecordsPerSec,
  };
}
