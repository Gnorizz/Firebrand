/**
 * FIREBRAND — Streaming Decompression & Security Bounds Layer (Phase C).
 *
 * Provides universal zero-dependency `.pgn` / `.jsonl` and `.gz` / `.deflate`
 * streaming decompression via Web `DecompressionStream`, enforces strict
 * compressed size, decompressed size, and expansion-ratio caps mid-stream,
 * computes incremental compressed SHA-256 checksums, supports cancellation
 * (`AbortSignal`), and exposes a clean modular `ZstdStreamDecoderAdapter` slot
 * so browser-side Zstandard decoding can be plugged in later once benchmarked.
 *
 * Zero Node-only imports in this file so it runs identically in Web Workers,
 * Vite browsers, Node.js (>=20), and Bun.
 */

import {StreamingSha256} from './sha256';
import type {
  DatasetCompressionFormat,
  DecompressionErrorCode,
  ResourceLimits,
  StreamByteMetrics,
  ZstdStreamDecoderAdapter,
} from './types';

export const DEFAULT_DATASET_RESOURCE_LIMITS: ResourceLimits = {
  maxCompressedBytes: 512 * 1024 * 1024, // 512 MiB
  maxDecompressedBytes: 2 * 1024 * 1024 * 1024, // 2 GiB
  maxExpansionRatio: 50,
  ratioToleranceBytes: 256 * 1024, // 256 KiB header/small-file allowance
  maxRecordBytes: 1024 * 1024, // 1 MiB per single game or JSONL line
  maxHeaderBytes: 64 * 1024, // 64 KiB header guard
};

export class DatasetDecompressionError extends Error {
  public readonly code: DecompressionErrorCode;

  public constructor(code: DecompressionErrorCode, message: string, options?: {cause?: unknown}) {
    super(message, options);
    this.name = 'DatasetDecompressionError';
    this.code = code;
  }
}

export function resolveResourceLimits(overrides?: Partial<ResourceLimits>): ResourceLimits {
  const merged: ResourceLimits = {
    maxCompressedBytes:
      overrides?.maxCompressedBytes ?? DEFAULT_DATASET_RESOURCE_LIMITS.maxCompressedBytes,
    maxDecompressedBytes:
      overrides?.maxDecompressedBytes ?? DEFAULT_DATASET_RESOURCE_LIMITS.maxDecompressedBytes,
    maxExpansionRatio:
      overrides?.maxExpansionRatio ?? DEFAULT_DATASET_RESOURCE_LIMITS.maxExpansionRatio,
    ratioToleranceBytes:
      overrides?.ratioToleranceBytes ?? DEFAULT_DATASET_RESOURCE_LIMITS.ratioToleranceBytes,
    maxRecordBytes: overrides?.maxRecordBytes ?? DEFAULT_DATASET_RESOURCE_LIMITS.maxRecordBytes,
    maxHeaderBytes: overrides?.maxHeaderBytes ?? DEFAULT_DATASET_RESOURCE_LIMITS.maxHeaderBytes,
    maxRecords: overrides?.maxRecords,
  };

  if (merged.maxCompressedBytes <= 0 || merged.maxDecompressedBytes <= 0) {
    throw new DatasetDecompressionError(
      'INVALID_STREAM_INPUT',
      'ResourceLimits maxCompressedBytes and maxDecompressedBytes must be positive.',
    );
  }
  if (merged.maxExpansionRatio < 1) {
    throw new DatasetDecompressionError(
      'INVALID_STREAM_INPUT',
      'ResourceLimits maxExpansionRatio must be >= 1.',
    );
  }
  if (merged.maxRecordBytes <= 0 || merged.maxHeaderBytes <= 0) {
    throw new DatasetDecompressionError(
      'INVALID_STREAM_INPUT',
      'ResourceLimits maxRecordBytes and maxHeaderBytes must be positive.',
    );
  }
  return merged;
}

export function inferCompressionFromFilename(filename: string): DatasetCompressionFormat {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.zst') || lower.endsWith('.zstd')) return 'zstd';
  if (lower.endsWith('.gz') || lower.endsWith('.gzip')) return 'gzip';
  if (lower.endsWith('.deflate')) return 'deflate';
  return 'none';
}

export function checkExpansionRatioWithinLimits(
  compressedBytesRead: number,
  decompressedBytesRead: number,
  limits: ResourceLimits,
): boolean {
  const allowedDecompressed =
    compressedBytesRead * limits.maxExpansionRatio + limits.ratioToleranceBytes;
  return decompressedBytesRead <= allowedDecompressed;
}

/**
 * Default browser/Worker Zstandard placeholder adapter.
 * Deliberately rejects browser `.zst` execution until a candidate library passes
 * incremental memory, worker compatibility, and ratio-guard benchmarks.
 */
export const UNBENCHMARKED_BROWSER_ZSTD_ADAPTER: ZstdStreamDecoderAdapter = {
  adapterId: 'unbenchmarked-browser-zstd-placeholder',
  supportsBrowserWorkers: false,
  supportsStreaming: false,
  benchmarkVerified: false,
  async openDecompressedStream(): Promise<never> {
    throw new DatasetDecompressionError(
      'BROWSER_ZSTD_NOT_YET_BENCHMARKED',
      'Browser-side .zst decoding is disabled until a streaming decoder passes peak-memory, Worker-compatibility, and bomb-guard benchmarks. Use .pgn.gz/.jsonl.gz in browser Workers or the validated standalone CLI .zst adapter.',
    );
  },
};

export interface OpenDecompressedStreamOptions {
  readonly compression: DatasetCompressionFormat;
  readonly byteStream?: ReadableStream<Uint8Array>;
  readonly inputPath?: string;
  readonly limits?: Partial<ResourceLimits>;
  readonly expectedSha256?: string;
  readonly signal?: AbortSignal;
  readonly zstdAdapter?: ZstdStreamDecoderAdapter;
}

export interface BoundedDecompressedStreamHandle {
  readonly stream: ReadableStream<Uint8Array>;
  readonly getMetrics: () => StreamByteMetrics;
}

/**
 * Open a bounded, checksummed, abortable decompressed `ReadableStream<Uint8Array>`.
 * Handles `none`, `gzip`, `deflate`, `deflate-raw` universally via Web Streams,
 * and routes `zstd` through a modular `ZstdStreamDecoderAdapter`.
 */
export async function openBoundedDecompressedStream(
  options: OpenDecompressedStreamOptions,
): Promise<BoundedDecompressedStreamHandle> {
  const limits = resolveResourceLimits(options.limits);
  const expectedSha256 = options.expectedSha256?.trim().toLowerCase();

  if (options.signal?.aborted) {
    throw new DatasetDecompressionError('ABORTED', 'Dataset stream aborted before start.');
  }

  if (options.compression === 'zstd') {
    const adapter = options.zstdAdapter ?? UNBENCHMARKED_BROWSER_ZSTD_ADAPTER;
    const rawHandle = await adapter.openDecompressedStream({
      inputPath: options.inputPath,
      byteStream: options.byteStream,
      limits,
      signal: options.signal,
      expectedSha256,
    });
    return rawHandle;
  }

  if (!options.byteStream) {
    throw new DatasetDecompressionError(
      'INVALID_STREAM_INPUT',
      `Opening "${options.compression}" stream requires a ReadableStream<Uint8Array> byteStream.`,
    );
  }

  const metricsState = {
    compressedBytesRead: 0,
    decompressedBytesRead: 0,
    computedCompressedSha256: undefined as string | undefined,
  };
  const sha = new StreamingSha256();

  // Stage 1: Guard & hash compressed input chunks BEFORE native decompression
  const compressedGuard = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (options.signal?.aborted) {
        controller.error(new DatasetDecompressionError('ABORTED', 'Stream aborted by caller.'));
        return;
      }
      if (chunk.byteLength === 0) return;

      metricsState.compressedBytesRead += chunk.byteLength;
      if (metricsState.compressedBytesRead > limits.maxCompressedBytes) {
        controller.error(
          new DatasetDecompressionError(
            'COMPRESSED_SIZE_LIMIT_EXCEEDED',
            `Compressed input exceeded maxCompressedBytes limit (${limits.maxCompressedBytes} bytes).`,
          ),
        );
        return;
      }

      sha.update(chunk);
      controller.enqueue(chunk);
    },
    flush(controller) {
      const digest = sha.digestHex();
      metricsState.computedCompressedSha256 = digest;
      if (expectedSha256 && digest !== expectedSha256) {
        controller.error(
          new DatasetDecompressionError(
            'CHECKSUM_MISMATCH',
            `Archive SHA-256 mismatch: expected ${expectedSha256}, observed ${digest}.`,
          ),
        );
      }
    },
  });

  // Cancel listener cancels source reader cleanly on AbortSignal
  const abortControllerForUpstream = new AbortController();
  const onAbort = () => abortControllerForUpstream.abort();
  options.signal?.addEventListener('abort', onAbort, {once: true});

  let decompressedReadable: ReadableStream<Uint8Array>;
  const checkedCompressedStream = options.byteStream.pipeThrough(compressedGuard);

  if (options.compression === 'none') {
    decompressedReadable = checkedCompressedStream;
  } else {
    if (typeof DecompressionStream !== 'function') {
      options.signal?.removeEventListener('abort', onAbort);
      throw new DatasetDecompressionError(
        'UNSUPPORTED_COMPRESSION',
        `Native DecompressionStream is unavailable in this runtime for "${options.compression}".`,
      );
    }
    const format: CompressionFormat =
      options.compression === 'gzip'
        ? 'gzip'
        : options.compression === 'deflate'
          ? 'deflate'
          : 'deflate-raw';
    try {
      const ds = new DecompressionStream(format);
      decompressedReadable = checkedCompressedStream.pipeThrough(
        ds as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
      );
    } catch (err) {
      options.signal?.removeEventListener('abort', onAbort);
      throw new DatasetDecompressionError(
        'UNSUPPORTED_COMPRESSION',
        `Failed to initialize DecompressionStream("${format}"): ${
          err instanceof Error ? err.message : String(err)
        }`,
        {cause: err},
      );
    }
  }

  // Stage 2: Enforce decompressed size limit and expansion-ratio bomb guard
  const decompressedGuard = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (options.signal?.aborted || abortControllerForUpstream.signal.aborted) {
        controller.error(new DatasetDecompressionError('ABORTED', 'Stream aborted by caller.'));
        return;
      }
      metricsState.decompressedBytesRead += chunk.byteLength;

      if (metricsState.decompressedBytesRead > limits.maxDecompressedBytes) {
        controller.error(
          new DatasetDecompressionError(
            'DECOMPRESSED_SIZE_LIMIT_EXCEEDED',
            `Decompressed output exceeded maxDecompressedBytes limit (${limits.maxDecompressedBytes} bytes).`,
          ),
        );
        return;
      }

      if (
        options.compression !== 'none' &&
        !checkExpansionRatioWithinLimits(
          metricsState.compressedBytesRead,
          metricsState.decompressedBytesRead,
          limits,
        )
      ) {
        controller.error(
          new DatasetDecompressionError(
            'DECOMPRESSION_RATIO_LIMIT_EXCEEDED',
            `Decompression expansion ratio exceeded safe bound (decompressed=${metricsState.decompressedBytesRead} bytes from compressed=${metricsState.compressedBytesRead} bytes; maxRatio=${limits.maxExpansionRatio}x).`,
          ),
        );
        return;
      }

      controller.enqueue(chunk);
    },
    flush() {
      options.signal?.removeEventListener('abort', onAbort);
    },
  });

  const guardedStream = decompressedReadable.pipeThrough(decompressedGuard);

  return {
    stream: guardedStream,
    getMetrics: () => ({...metricsState}),
  };
}

export function createByteStreamFromBytes(
  bytes: Uint8Array,
  chunkSizeBytes: number = 64 * 1024,
): ReadableStream<Uint8Array> {
  const safeChunkSize = Math.max(1, Math.floor(chunkSizeBytes));
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + safeChunkSize, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
}
