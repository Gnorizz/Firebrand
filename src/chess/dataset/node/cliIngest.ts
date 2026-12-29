/**
 * FIREBRAND — Standalone Node.js Local Dataset Ingestion Helper (Phase C).
 *
 * Streams local `.pgn`, `.pgn.gz`, `.pgn.zst`, `.jsonl`, `.jsonl.gz`, and
 * `.jsonl.zst` archives safely with path-traversal protection, atomic JSON
 * checkpoint persistence, and real SHA-256 verification.
 */

import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {inferCompressionFromFilename} from '../decompression';
import {runDatasetIngestion, type DatasetIngestionSummary} from '../pipeline';
import {hasPathTraversalSegment} from '../provenance';
import type {
  DatasetContentFormat,
  DatasetSourceRecord,
  IngestionCheckpoint,
  IngestionProgress,
  MalformedRecordEntry,
  ResourceLimits,
} from '../types';
import type {ParsedStreamingJsonlRecord} from '../streamingJsonl';
import type {ParsedStreamingPgnGame} from '../streamingPgn';
import {createNodeCliZstdAdapter, resolveSafeInputFilePath} from './zstdCliAdapter';

export interface IngestLocalFileOptions {
  readonly filePath: string;
  readonly allowedBaseDir?: string;
  readonly source: DatasetSourceRecord;
  readonly zstdBinaryPath?: string;
  readonly checkpointPath?: string;
  readonly resume?: boolean;
  readonly limits?: Partial<ResourceLimits>;
  readonly validateMovesWithCore?: boolean;
  readonly verifyArchiveSha256?: boolean;
  readonly signal?: AbortSignal;
  readonly onValidPgnGame?: (game: ParsedStreamingPgnGame) => void | Promise<void>;
  readonly onValidJsonlRecord?: (record: ParsedStreamingJsonlRecord) => void | Promise<void>;
  readonly onMalformedRecord?: (entry: MalformedRecordEntry) => void | Promise<void>;
  readonly onProgress?: (progress: IngestionProgress) => void;
}

export async function computeLocalFileDigest(
  filePath: string,
  allowedBaseDir?: string,
): Promise<{readonly sha256: string; readonly bytes: number}> {
  const safePath = resolveSafeInputFilePath(filePath, allowedBaseDir);
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    let bytes = 0;
    const stream = fs.createReadStream(safePath);
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      bytes += buf.byteLength;
      hash.update(buf);
    });
    stream.on('end', () => {
      resolve({sha256: hash.digest('hex'), bytes});
    });
    stream.on('error', reject);
  });
}

export function inferContentFormatFromFilename(filename: string): DatasetContentFormat {
  const lower = filename.trim().toLowerCase();
  const stripped = lower.replace(/\.(zst|zstd|gz|gzip|deflate)$/i, '');
  if (stripped.endsWith('.jsonl') || stripped.endsWith('.ndjson')) {
    return 'jsonl';
  }
  return 'pgn';
}

function writeCheckpointAtomically(checkpointPath: string, checkpoint: IngestionCheckpoint): void {
  if (hasPathTraversalSegment(checkpointPath)) {
    throw new Error(`Unsafe checkpointPath "${checkpointPath}".`);
  }
  const resolved = path.resolve(checkpointPath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, {recursive: true});
  const tmpPath = `${resolved}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(checkpoint, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, resolved);
}

function readCheckpointIfPresent(checkpointPath: string): IngestionCheckpoint | undefined {
  if (hasPathTraversalSegment(checkpointPath)) {
    throw new Error(`Unsafe checkpointPath "${checkpointPath}".`);
  }
  const resolved = path.resolve(checkpointPath);
  if (!fs.existsSync(resolved)) return undefined;
  const raw = fs.readFileSync(resolved, 'utf8');
  return JSON.parse(raw) as IngestionCheckpoint;
}

export async function ingestLocalDatasetFile(
  options: IngestLocalFileOptions,
): Promise<DatasetIngestionSummary> {
  const safePath = resolveSafeInputFilePath(options.filePath, options.allowedBaseDir);
  const inferredCompression = inferCompressionFromFilename(safePath);
  const effectiveSource: DatasetSourceRecord =
    options.source.compression === inferredCompression
      ? options.source
      : {
          ...options.source,
          compression: options.source.compression,
        };

  let resumeFromCheckpoint: IngestionCheckpoint | undefined;
  if (options.resume && options.checkpointPath) {
    resumeFromCheckpoint = readCheckpointIfPresent(options.checkpointPath);
  }

  const zstdAdapter =
    effectiveSource.compression === 'zstd'
      ? createNodeCliZstdAdapter({
          binaryPath: options.zstdBinaryPath,
          allowedBaseDir: options.allowedBaseDir,
        })
      : undefined;

  let byteStream: ReadableStream<Uint8Array> | undefined;
  if (effectiveSource.compression !== 'zstd') {
    const nodeRead = fs.createReadStream(safePath, {highWaterMark: 64 * 1024});
    byteStream = new ReadableStream<Uint8Array>({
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

  return runDatasetIngestion({
    source: effectiveSource,
    byteStream,
    inputPath: effectiveSource.compression === 'zstd' ? safePath : undefined,
    zstdAdapter,
    limits: options.limits,
    verifyArchiveSha256: options.verifyArchiveSha256 ?? true,
    validateMovesWithCore: options.validateMovesWithCore ?? false,
    resumeFromCheckpoint,
    signal: options.signal,
    onValidPgnGame: options.onValidPgnGame,
    onValidJsonlRecord: options.onValidJsonlRecord,
    onMalformedRecord: options.onMalformedRecord,
    onProgress: options.onProgress,
    onCheckpoint: options.checkpointPath
      ? (cp) => {
          writeCheckpointAtomically(options.checkpointPath!, cp);
        }
      : undefined,
  });
}
