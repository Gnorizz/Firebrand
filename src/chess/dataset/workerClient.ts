/**
 * FIREBRAND — Browser Dataset Worker Client Controller (Phase J).
 *
 * Manages versioned communication with `datasetWorker.ts` (either a real
 * browser `new Worker(...)` or a test `MessagePort` / worker-like bridge),
 * guaranteeing:
 * - Unique monotonic `operationId` generation per invocation.
 * - Strict filtering of stale `progress` / `checkpoint` / `completed` events
 *   belonging to prior or cancelled operations.
 * - Clean Promise lifecycle with true active cancellation (`cancel()` + `AbortSignal`).
 */

import {
  computeProcessingConfigDigest,
  DATASET_WORKER_PROTOCOL_VERSION,
  validateDatasetWorkerEvent,
  type DatasetPipelineCheckpoint,
  type DatasetWorkerBatchPayload,
  type DatasetWorkerCommand,
  type DatasetWorkerCompletionPayload,
  type DatasetWorkerEvent,
  type DatasetWorkerInputPayload,
  type DatasetWorkerProcessingConfig,
  type DatasetWorkerProgressPayload,
  type DatasetWorkerRecoverableErrorPayload,
  type DatasetWorkerStage,
  type DatasetWorkerWarningPayload,
} from './workerProtocol';
import type {DatasetSourceRecord} from './types';

export interface WorkerLikeEndpoint {
  postMessage(message: DatasetWorkerCommand, transfer?: Transferable[]): void;
  addEventListener(
    type: 'message',
    listener: (event: {readonly data: unknown}) => void,
  ): void;
  removeEventListener(
    type: 'message',
    listener: (event: {readonly data: unknown}) => void,
  ): void;
  terminate?(): void;
}

export interface RunDatasetWorkerJobOptions {
  readonly datasetId: string;
  readonly version: string;
  readonly source: DatasetSourceRecord;
  readonly payload: DatasetWorkerInputPayload;
  readonly config?: DatasetWorkerProcessingConfig;
  readonly resumeFromCheckpoint?: DatasetPipelineCheckpoint;
  readonly allowConfigMismatchReprocess?: boolean;
  readonly operationId?: string;
  readonly signal?: AbortSignal;
  readonly onStage?: (stage: DatasetWorkerStage) => void;
  readonly onProgress?: (progress: DatasetWorkerProgressPayload) => void;
  readonly onBatchCompleted?: (batch: DatasetWorkerBatchPayload) => void;
  readonly onWarning?: (warning: DatasetWorkerWarningPayload) => void;
  readonly onRecoverableError?: (err: DatasetWorkerRecoverableErrorPayload) => void;
  readonly onCheckpoint?: (checkpoint: DatasetPipelineCheckpoint) => void;
}

export type DatasetWorkerJobOutcome =
  | {readonly outcome: 'completed'; readonly result: DatasetWorkerCompletionPayload}
  | {
      readonly outcome: 'cancelled';
      readonly reason: string;
      readonly elapsedMs: number;
      readonly checkpoint: DatasetPipelineCheckpoint | null;
    };

let monotonicOpCounter = 0;

export function generateOperationId(prefix = 'dsop'): string {
  monotonicOpCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${monotonicOpCounter.toString(36)}`;
}

export class DatasetWorkerClient {
  private readonly worker: WorkerLikeEndpoint;
  private activeOperationId: string | null = null;
  private activeCleanup: (() => void) | null = null;

  public constructor(worker: WorkerLikeEndpoint) {
    this.worker = worker;
  }

  public getActiveOperationId(): string | null {
    return this.activeOperationId;
  }

  public cancelActive(reason = 'Cancelled by client.'): boolean {
    if (!this.activeOperationId) return false;
    this.worker.postMessage({
      protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
      operationId: this.activeOperationId,
      type: 'cancel',
      timestamp: new Date().toISOString(),
      reason,
    });
    return true;
  }

  public dispose(): void {
    this.cancelActive('Client disposed.');
    this.activeCleanup?.();
    this.activeCleanup = null;
    this.activeOperationId = null;
    this.worker.terminate?.();
  }

  public runJob(options: RunDatasetWorkerJobOptions): Promise<DatasetWorkerJobOutcome> {
    if (this.activeOperationId !== null) {
      return Promise.reject(
        new Error(
          `DatasetWorkerClient already has an active operation ("${this.activeOperationId}"). Cancel or await completion before starting another.`,
        ),
      );
    }

    const operationId = options.operationId ?? generateOperationId();
    const config: DatasetWorkerProcessingConfig = options.config ?? {};
    const expectedConfigDigestSha256 = computeProcessingConfigDigest(config);

    if (options.signal?.aborted) {
      return Promise.resolve({
        outcome: 'cancelled',
        reason: 'Aborted prior to Worker launch.',
        elapsedMs: 0,
        checkpoint: options.resumeFromCheckpoint ?? null,
      });
    }

    this.activeOperationId = operationId;

    return new Promise<DatasetWorkerJobOutcome>((resolve, reject) => {
      let settled = false;

      const finishCleanup = () => {
        this.worker.removeEventListener('message', onMessage);
        options.signal?.removeEventListener('abort', onAbort);
        if (this.activeOperationId === operationId) {
          this.activeOperationId = null;
          this.activeCleanup = null;
        }
      };

      const onAbort = () => {
        this.cancelActive('Aborted via AbortSignal.');
      };

      const onMessage = (rawEvent: {readonly data: unknown}) => {
        const parsed = validateDatasetWorkerEvent(rawEvent.data);
        if (!parsed.ok) return;
        const ev: DatasetWorkerEvent = parsed.event;

        // Ignore stale events from prior or cancelled operations
        if (ev.operationId !== operationId || settled) {
          return;
        }

        switch (ev.type) {
          case 'stage':
            options.onStage?.(ev.stage);
            break;
          case 'progress':
            options.onProgress?.(ev.progress);
            break;
          case 'batch_completed':
            options.onBatchCompleted?.(ev.batch);
            break;
          case 'warning':
            options.onWarning?.(ev.warning);
            break;
          case 'recoverable_error':
            options.onRecoverableError?.(ev.error);
            break;
          case 'checkpoint':
            options.onCheckpoint?.(ev.checkpoint);
            break;
          case 'completed':
            settled = true;
            finishCleanup();
            resolve({outcome: 'completed', result: ev.result});
            break;
          case 'cancelled':
            settled = true;
            finishCleanup();
            resolve({
              outcome: 'cancelled',
              reason: ev.reason,
              elapsedMs: ev.elapsedMs,
              checkpoint: ev.checkpoint,
            });
            break;
          case 'fatal_error':
            settled = true;
            finishCleanup();
            reject(new Error(`${ev.code}: ${ev.message}`));
            break;
        }
      };

      this.activeCleanup = finishCleanup;
      this.worker.addEventListener('message', onMessage);
      options.signal?.addEventListener('abort', onAbort, {once: true});

      const transfer: Transferable[] = [];
      if (options.payload.kind === 'bytes' && options.payload.bytes instanceof ArrayBuffer) {
        transfer.push(options.payload.bytes);
      } else if (options.payload.kind === 'stream') {
        // ReadableStream is transferable in modern Worker runtimes when detached
      }

      const cmd: DatasetWorkerCommand = options.resumeFromCheckpoint
        ? {
            protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
            operationId,
            type: 'resume',
            timestamp: new Date().toISOString(),
            datasetId: options.datasetId,
            version: options.version,
            source: options.source,
            payload: options.payload,
            config,
            checkpoint: options.resumeFromCheckpoint,
            allowConfigMismatchReprocess: options.allowConfigMismatchReprocess,
          }
        : {
            protocolVersion: DATASET_WORKER_PROTOCOL_VERSION,
            operationId,
            type: 'start',
            timestamp: new Date().toISOString(),
            datasetId: options.datasetId,
            version: options.version,
            source: options.source,
            payload: options.payload,
            config,
            expectedConfigDigestSha256,
          };

      this.worker.postMessage(cmd, transfer.length > 0 ? transfer : undefined);
    });
  }
}

export function createBrowserDatasetWorkerClient(): DatasetWorkerClient {
  if (typeof globalThis.Worker === 'undefined') {
    throw new Error('Web Worker API is unavailable in this environment.');
  }
  const worker = new Worker(new URL('./datasetWorker.ts', import.meta.url), {
    type: 'module',
    name: 'firebrand-dataset-pipeline',
  });
  return new DatasetWorkerClient(worker as unknown as WorkerLikeEndpoint);
}
