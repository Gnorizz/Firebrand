/**
 * FIREBRAND — Standalone Node.js CLI `.zst` Streaming Adapter (Phase C).
 *
 * Isolates all Node built-ins (`node:child_process`, `node:fs`, `node:path`)
 * outside browser bundles. Never uses shell interpolation; strictly resolves a
 * validated `zstd` binary, hashes compressed bytes incrementally via O(1)-memory
 * SHA-256, and enforces compressed/decompressed byte caps, expansion-ratio
 * limits, and clean process termination on abort.
 */

import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  DatasetDecompressionError,
  checkExpansionRatioWithinLimits,
} from '../decompression';
import {hasPathTraversalSegment} from '../provenance';
import {StreamingSha256} from '../sha256';
import type {
  StreamByteMetrics,
  ZstdStreamDecoderAdapter,
  ZstdStreamDecoderHandle,
  ZstdStreamDecoderRequest,
} from '../types';

export interface ZstdBinaryProbeResult {
  readonly available: boolean;
  readonly executablePath: string | null;
  readonly versionText: string | null;
  readonly error?: string;
}

export interface NodeCliZstdAdapterOptions {
  /** Override path to `zstd` binary (must exist and pass `--version` check). */
  readonly binaryPath?: string;
  /** Optional base directory sandbox for `inputPath` resolution (forbid escaping root). */
  readonly allowedBaseDir?: string;
  /** Compressed chunk read size when streaming a local `.zst` file into `zstd`. */
  readonly readChunkBytes?: number;
}

export function probeZstdCliBinary(customBinaryPath?: string): ZstdBinaryProbeResult {
  const candidates = customBinaryPath ? [customBinaryPath] : ['zstd'];
  for (const candidate of candidates) {
    if (customBinaryPath && hasPathTraversalSegment(customBinaryPath)) {
      return {
        available: false,
        executablePath: null,
        versionText: null,
        error: `Unsafe zstd binary path "${customBinaryPath}".`,
      };
    }

    const res = spawnSync(candidate, ['--version'], {
      encoding: 'utf8',
      shell: false,
      timeout: 5000,
    });

    if (!res.error && res.status === 0) {
      let resolvedPath = candidate;
      if (!path.isAbsolute(candidate)) {
        const whichRes = spawnSync('which', [candidate], {encoding: 'utf8', shell: false});
        if (whichRes.status === 0 && whichRes.stdout.trim()) {
          resolvedPath = whichRes.stdout.trim();
        }
      }
      return {
        available: true,
        executablePath: resolvedPath,
        versionText: (res.stdout || res.stderr || '').trim() || 'zstd',
      };
    }
  }

  return {
    available: false,
    executablePath: null,
    versionText: null,
    error: customBinaryPath
      ? `Configured zstd binary "${customBinaryPath}" is unavailable or failed "--version".`
      : 'No system "zstd" CLI binary found on PATH.',
  };
}

export function resolveSafeInputFilePath(inputPath: string, allowedBaseDir?: string): string {
  if (!inputPath || !inputPath.trim() || inputPath.includes('\0')) {
    throw new DatasetDecompressionError('INVALID_STREAM_INPUT', 'Empty or unsafe inputPath.');
  }

  if (hasPathTraversalSegment(inputPath)) {
    throw new DatasetDecompressionError(
      'INVALID_STREAM_INPUT',
      `Path traversal ("..") is forbidden in dataset path "${inputPath}".`,
    );
  }

  const resolved = path.resolve(inputPath);
  if (allowedBaseDir) {
    const baseResolved = path.resolve(allowedBaseDir);
    const relative = path.relative(baseResolved, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new DatasetDecompressionError(
        'INVALID_STREAM_INPUT',
        `Dataset path "${resolved}" escapes allowed base directory "${baseResolved}".`,
      );
    }
  }

  if (!fs.existsSync(resolved)) {
    throw new DatasetDecompressionError(
      'INVALID_STREAM_INPUT',
      `Dataset file not found: "${resolved}".`,
    );
  }

  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new DatasetDecompressionError(
      'INVALID_STREAM_INPUT',
      `Dataset path is not a regular file: "${resolved}".`,
    );
  }

  return resolved;
}

export function createNodeCliZstdAdapter(
  options: NodeCliZstdAdapterOptions = {},
): ZstdStreamDecoderAdapter {
  return {
    adapterId: 'node-cli-zstd-streaming',
    supportsBrowserWorkers: false,
    supportsStreaming: true,
    benchmarkVerified: true,

    async openDecompressedStream(
      request: ZstdStreamDecoderRequest,
    ): Promise<ZstdStreamDecoderHandle> {
      if (request.signal?.aborted) {
        throw new DatasetDecompressionError('ABORTED', 'Zstd stream aborted before start.');
      }

      const probe = probeZstdCliBinary(options.binaryPath);
      if (!probe.available || !probe.executablePath) {
        throw new DatasetDecompressionError(
          'ZSTD_BINARY_UNAVAILABLE',
          probe.error ?? 'System zstd CLI executable is unavailable.',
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
          'CLI zstd adapter requires either inputPath or byteStream.',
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

      const child = spawn(probe.executablePath, ['-d', '-c', '--quiet', '-'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      });

      const stderrChunks: string[] = [];
      child.stderr.on('data', (d: Buffer) => {
        if (stderrChunks.length < 16) {
          stderrChunks.push(d.toString('utf8'));
        }
      });

      let terminatedEarly = false;
      const killChild = () => {
        if (!terminatedEarly) {
          terminatedEarly = true;
          if (!child.stdin.destroyed) {
            child.stdin.destroy();
          }
          if (!child.killed) {
            child.kill('SIGTERM');
            setTimeout(() => {
              if (!child.killed) child.kill('SIGKILL');
            }, 250).unref?.();
          }
        }
      };

      const sha = new StreamingSha256();
      const expectedSha256 = request.expectedSha256?.trim().toLowerCase();
      let inputFinished = false;
      let shaValidatedError: DatasetDecompressionError | null = null;
      let pumpFailure: Error | null = null;

      const onAbort = () => {
        pumpFailure = new DatasetDecompressionError('ABORTED', 'Zstd decompression aborted by caller.');
        killChild();
      };
      request.signal?.addEventListener('abort', onAbort, {once: true});

      // Pump compressed stream into child.stdin while enforcing compressed byte cap & SHA-256
      const pumpCompressedInput = (async () => {
        const reader = sourceByteStream.getReader();
        try {
          while (true) {
            if (request.signal?.aborted || terminatedEarly) {
              await reader.cancel();
              break;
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
              killChild();
              await reader.cancel(limitErr);
              throw limitErr;
            }

            sha.update(value);

            const okToContinue = child.stdin.write(
              Buffer.from(value.buffer, value.byteOffset, value.byteLength),
            );
            if (!okToContinue && !child.stdin.destroyed) {
              await new Promise<void>((resolve, reject) => {
                const onDrain = () => {
                  cleanup();
                  resolve();
                };
                const onClose = () => {
                  cleanup();
                  resolve();
                };
                const onErr = (err: Error) => {
                  cleanup();
                  reject(err);
                };
                const cleanup = () => {
                  child.stdin.off('drain', onDrain);
                  child.stdin.off('close', onClose);
                  child.stdin.off('error', onErr);
                };
                child.stdin.on('drain', onDrain);
                child.stdin.on('close', onClose);
                child.stdin.on('error', onErr);
              });
            }
          }

          if (!child.stdin.destroyed) {
            child.stdin.end();
          }
          inputFinished = true;
          const digest = sha.digestHex();
          metrics.computedCompressedSha256 = digest;
          if (expectedSha256 && digest !== expectedSha256) {
            shaValidatedError = new DatasetDecompressionError(
              'CHECKSUM_MISMATCH',
              `Compressed archive SHA-256 mismatch: expected ${expectedSha256}, observed ${digest}.`,
            );
            killChild();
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
          if (!child.stdin.destroyed) child.stdin.destroy();
          killChild();
        }
      })();

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let closed = false;
          const failOnce = (err: Error) => {
            if (closed) return;
            closed = true;
            request.signal?.removeEventListener('abort', onAbort);
            killChild();
            controller.error(err);
          };

          child.stdout.on('data', (chunk: Buffer) => {
            if (closed) return;
            if (request.signal?.aborted) {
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

            // Copy slice so Node buffer reuse cannot mutate downstream consumer buffers
            controller.enqueue(u8.slice());
          });

          child.on('error', (err) => {
            failOnce(
              new DatasetDecompressionError(
                'ZSTD_PROCESS_FAILED',
                `Failed to spawn/run zstd process: ${err.message}`,
                {cause: err},
              ),
            );
          });

          child.on('close', async (code) => {
            await pumpCompressedInput.catch(() => undefined);
            if (closed) return;

            if (pumpFailure) {
              failOnce(pumpFailure);
              return;
            }
            if (shaValidatedError) {
              failOnce(shaValidatedError);
              return;
            }
            if (code !== 0) {
              const stderrMsg = stderrChunks.join('').trim();
              failOnce(
                new DatasetDecompressionError(
                  'ZSTD_PROCESS_FAILED',
                  `zstd exited with status ${code}${stderrMsg ? `: ${stderrMsg}` : ''}`,
                ),
              );
              return;
            }
            if (!inputFinished && expectedSha256) {
              failOnce(
                new DatasetDecompressionError(
                  'CHECKSUM_MISMATCH',
                  'Zstd input terminated before SHA-256 verification completed.',
                ),
              );
              return;
            }

            closed = true;
            request.signal?.removeEventListener('abort', onAbort);
            controller.close();
          });
        },
        cancel() {
          killChild();
          request.signal?.removeEventListener('abort', onAbort);
        },
      });

      const getMetrics = (): StreamByteMetrics => ({...metrics});
      return {stream, getMetrics};
    },
  };
}
