/**
 * FIREBRAND — Node.js 22+ Native `node:zlib` Zstandard Streaming Adapter.
 *
 * Strictly isolated under `src/chess/dataset/node/` (zero `node:*` imports in
 * browser/Worker bundles). Uses Node's built-in libzstd `zlib.createZstdDecompress`
 * for genuine RFC 8878 streaming decompression when no standalone system `zstd`
 * binary is installed. Enforces compressed/decompressed byte limits, expansion
 * ratio fuses, incremental O(1)-memory SHA-256 verification, and AbortSignal
 * cancellation.
 */

import fs from 'node:fs';
import zlib from 'node:zlib';
import {
  DatasetDecompressionError,
  checkExpansionRatioWithinLimits,
} from '../decompression';
import {StreamingSha256} from '../sha256';
import type {
  StreamByteMetrics,
  ZstdStreamDecoderAdapter,
  ZstdStreamDecoderHandle,
  ZstdStreamDecoderRequest,
} from '../types';
import {resolveSafeInputFilePath} from './zstdCliAdapter';

export interface NodeZlibZstdAvailability {
  readonly available: boolean;
  readonly nodeVersion: string;
  readonly reason?: string;
}

export function probeNodeZlibZstd(): NodeZlibZstdAvailability {
  const available = typeof zlib.createZstdDecompress === 'function';
  return available
    ? {available: true, nodeVersion: process.version}
    : {
        available: false,
        nodeVersion: process.version,
        reason: 'zlib.createZstdDecompress is unavailable in this Node.js runtime.',
      };
}

export interface NodeZlibZstdAdapterOptions {
  readonly allowedBaseDir?: string;
  readonly readChunkBytes?: number;
}

export function createNodeZlibZstdAdapter(
  options: NodeZlibZstdAdapterOptions = {},
): ZstdStreamDecoderAdapter {
  return {
    adapterId: 'node-zlib-zstd-streaming',
    supportsBrowserWorkers: false,
    supportsStreaming: true,
    benchmarkVerified: true,

    async openDecompressedStream(
      request: ZstdStreamDecoderRequest,
    ): Promise<ZstdStreamDecoderHandle> {
      if (request.signal?.aborted) {
        throw new DatasetDecompressionError('ABORTED', 'Zstd stream aborted before start.');
      }
      const probe = probeNodeZlibZstd();
      if (!probe.available) {
        throw new DatasetDecompressionError(
          'ZSTD_BINARY_UNAVAILABLE',
          probe.reason ?? 'Native node:zlib Zstandard support unavailable.',
        );
      }

      let sourceByteStream: ReadableStream<Uint8Array>;
      if (request.byteStream) {
        sourceByteStream = request.byteStream;
      } else if (request.inputPath) {
        const safePath = resolveSafeInputFilePath(request.inputPath, options.allowedBaseDir);
        const stat = fs.statSync(safePath);
        if (stat.size > request.limits.maxCompressedBytes) {
          throw new DatasetDecompressionError(
            'COMPRESSED_SIZE_LIMIT_EXCEEDED',
            `Archive "${safePath}" (${stat.size} bytes) exceeds maxCompressedBytes (${request.limits.maxCompressedBytes} bytes).`,
          );
        }
        const chunkBytes = Math.max(4096, options.readChunkBytes ?? 64 * 1024);
        const nodeRead = fs.createReadStream(safePath, {highWaterMark: chunkBytes});
        sourceByteStream = new ReadableStream<Uint8Array>({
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
      } else {
        throw new DatasetDecompressionError(
          'INVALID_STREAM_INPUT',
          'node:zlib zstd adapter requires either inputPath or byteStream.',
        );
      }

      const metrics: {
        compressedBytesRead: number;
        decompressedBytesRead: number;
        computedCompressedSha256?: string;
      } = {
        compressedBytesRead: 0,
        decompressedBytesRead: 0,
      };

      const sha = new StreamingSha256();
      const expectedSha256 = request.expectedSha256?.trim().toLowerCase();
      const decompressor = zlib.createZstdDecompress({chunkSize: 64 * 1024});

      let closed = false;
      let aborted = false;
      let pumpFailure: Error | null = null;
      let shaError: DatasetDecompressionError | null = null;
      let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;

      const failOnce = (err: Error) => {
        if (closed) return;
        closed = true;
        request.signal?.removeEventListener('abort', onAbort);
        if (!decompressor.destroyed) decompressor.destroy();
        controllerRef?.error(err);
      };

      const onAbort = () => {
        aborted = true;
        const err = new DatasetDecompressionError('ABORTED', 'Zstd decompression aborted by caller.');
        pumpFailure = err;
        failOnce(err);
      };
      request.signal?.addEventListener('abort', onAbort, {once: true});

      const pumpCompressedInput = (async () => {
        const reader = sourceByteStream.getReader();
        try {
          while (true) {
            if (aborted || request.signal?.aborted || closed) {
              await reader.cancel();
              return;
            }
            const {done, value} = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;

            metrics.compressedBytesRead += value.byteLength;
            if (metrics.compressedBytesRead > request.limits.maxCompressedBytes) {
              const limitErr = new DatasetDecompressionError(
                'COMPRESSED_SIZE_LIMIT_EXCEEDED',
                `Compressed stream exceeded maxCompressedBytes (${request.limits.maxCompressedBytes} bytes).`,
              );
              pumpFailure = limitErr;
              await reader.cancel(limitErr);
              failOnce(limitErr);
              return;
            }

            sha.update(value);
            const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
            const ok = decompressor.write(buf);
            if (!ok && !decompressor.destroyed && !closed) {
              await new Promise<void>((resolve) => {
                const doneCb = () => {
                  decompressor.off('drain', doneCb);
                  decompressor.off('close', doneCb);
                  decompressor.off('error', doneCb);
                  resolve();
                };
                decompressor.on('drain', doneCb);
                decompressor.on('close', doneCb);
                decompressor.on('error', doneCb);
              });
            }
          }

          const digest = sha.digestHex();
          metrics.computedCompressedSha256 = digest;
          if (expectedSha256 && digest !== expectedSha256) {
            shaError = new DatasetDecompressionError(
              'CHECKSUM_MISMATCH',
              `Compressed archive SHA-256 mismatch: expected ${expectedSha256}, observed ${digest}.`,
            );
            failOnce(shaError);
            return;
          }

          if (!decompressor.destroyed) {
            decompressor.end();
          }
        } catch (err) {
          if (!pumpFailure) {
            pumpFailure =
              err instanceof DatasetDecompressionError
                ? err
                : new DatasetDecompressionError(
                    'DECOMPRESSION_FAILED',
                    err instanceof Error ? err.message : String(err),
                    {cause: err},
                  );
          }
          failOnce(pumpFailure);
        }
      })();

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllerRef = controller;

          decompressor.on('data', (chunk: Buffer) => {
            if (closed) return;
            if (aborted || request.signal?.aborted) {
              failOnce(new DatasetDecompressionError('ABORTED', 'Zstd decompression aborted.'));
              return;
            }
            const u8 = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
            metrics.decompressedBytesRead += u8.byteLength;

            if (metrics.decompressedBytesRead > request.limits.maxDecompressedBytes) {
              failOnce(
                new DatasetDecompressionError(
                  'DECOMPRESSED_SIZE_LIMIT_EXCEEDED',
                  `Decompressed output exceeded maxDecompressedBytes (${request.limits.maxDecompressedBytes} bytes).`,
                ),
              );
              return;
            }

            if (
              !checkExpansionRatioWithinLimits(
                metrics.compressedBytesRead,
                metrics.decompressedBytesRead,
                request.limits,
              )
            ) {
              failOnce(
                new DatasetDecompressionError(
                  'DECOMPRESSION_RATIO_LIMIT_EXCEEDED',
                  `Zstd expansion ratio exceeded safe bound (decompressed=${metrics.decompressedBytesRead} bytes from compressed=${metrics.compressedBytesRead} bytes).`,
                ),
              );
              return;
            }

            controller.enqueue(u8.slice());
          });

          decompressor.on('error', (err) => {
            failOnce(
              pumpFailure ??
                shaError ??
                new DatasetDecompressionError(
                  'DECOMPRESSION_FAILED',
                  `Native zlib zstd error: ${err.message}`,
                  {cause: err},
                ),
            );
          });

          decompressor.on('end', async () => {
            await pumpCompressedInput.catch(() => undefined);
            if (closed) return;
            if (pumpFailure) {
              failOnce(pumpFailure);
              return;
            }
            if (shaError) {
              failOnce(shaError);
              return;
            }
            closed = true;
            request.signal?.removeEventListener('abort', onAbort);
            controller.close();
          });
        },
        cancel() {
          aborted = true;
          closed = true;
          request.signal?.removeEventListener('abort', onAbort);
          if (!decompressor.destroyed) decompressor.destroy();
        },
      });

      const getMetrics = (): StreamByteMetrics => ({...metrics});
      return {stream, getMetrics};
    },
  };
}
