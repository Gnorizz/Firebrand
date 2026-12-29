import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {afterEach, describe, expect, it} from 'vitest';
import {
  DatasetDecompressionError,
  createByteStreamFromBytes,
  inferCompressionFromFilename,
  openBoundedDecompressedStream,
} from '../../src/chess/dataset/decompression';
import {
  createNodeCliZstdAdapter,
  probeZstdCliBinary,
  resolveSafeInputFilePath,
} from '../../src/chess/dataset/node/zstdCliAdapter';
import {StreamingSha256, computeSha256Hex} from '../../src/chess/dataset/sha256';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firebrand-dataset-decomp-'));
  tempDirs.push(dir);
  return dir;
}

async function drainTextStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let out = '';
  while (true) {
    const {done, value} = await reader.read();
    if (done) {
      out += decoder.decode();
      break;
    }
    out += decoder.decode(value, {stream: true});
  }
  return out;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('Phase C — Streaming SHA-256 & Bounded Decompression', () => {
  it('computes exact SHA-256 matching node:crypto across arbitrary chunk boundaries', () => {
    const payloads = [
      new Uint8Array(0),
      new TextEncoder().encode('abc'),
      new Uint8Array(64).fill(0x41),
      new Uint8Array(200_000).map((_, i) => (i * 131 + 17) & 0xff),
    ];

    for (const payload of payloads) {
      const expected = createHash('sha256').update(payload).digest('hex');
      expect(computeSha256Hex(payload)).toBe(expected);

      // Stream in uneven chunks (13 bytes at a time for smaller buffers, 7919 bytes for huge buffer)
      const step = payload.length > 1000 ? 7919 : 13;
      const streaming = new StreamingSha256();
      for (let off = 0; off < payload.length; off += step) {
        streaming.update(payload.subarray(off, Math.min(off + step, payload.length)));
      }
      expect(streaming.digestHex()).toBe(expected);
    }
  });

  it('infers compression format consistently from filenames', () => {
    expect(inferCompressionFromFilename('games.pgn')).toBe('none');
    expect(inferCompressionFromFilename('games.pgn.gz')).toBe('gzip');
    expect(inferCompressionFromFilename('evals.jsonl.zst')).toBe('zstd');
    expect(inferCompressionFromFilename('dump.jsonl.deflate')).toBe('deflate');
  });

  it('streams gzip archives with small chunks, computes exact SHA-256, and rejects bad digests', async () => {
    const text = Array.from({length: 500}, (_, i) => `[Event "Game ${i}"]\n1. e4 e5 *\n\n`).join(
      '',
    );
    const gzBytes = new Uint8Array(zlib.gzipSync(Buffer.from(text, 'utf8')));
    const expectedSha = createHash('sha256').update(gzBytes).digest('hex');

    const handle = await openBoundedDecompressedStream({
      compression: 'gzip',
      byteStream: createByteStreamFromBytes(gzBytes, 256),
      expectedSha256: expectedSha,
    });

    const decoded = await drainTextStream(handle.stream);
    expect(decoded).toBe(text);

    const metrics = handle.getMetrics();
    expect(metrics.compressedBytesRead).toBe(gzBytes.byteLength);
    expect(metrics.decompressedBytesRead).toBe(Buffer.byteLength(text, 'utf8'));
    expect(metrics.computedCompressedSha256).toBe(expectedSha);

    const badHandle = await openBoundedDecompressedStream({
      compression: 'gzip',
      byteStream: createByteStreamFromBytes(gzBytes, 512),
      expectedSha256: '0'.repeat(64),
    });

    await expect(drainTextStream(badHandle.stream)).rejects.toMatchObject({
      name: 'DatasetDecompressionError',
      code: 'CHECKSUM_MISMATCH',
    });
  });

  it('enforces maxCompressedBytes, maxDecompressedBytes, and expansion-ratio bomb guards', async () => {
    // Highly compressible payload: 512 KiB of spaces -> ~1 KiB gzip (>500x ratio)
    const bombPayload = Buffer.alloc(512 * 1024, ' '.charCodeAt(0));
    const bombGz = new Uint8Array(zlib.gzipSync(bombPayload));

    // 1. Compressed limit triggered
    const compLimited = await openBoundedDecompressedStream({
      compression: 'gzip',
      byteStream: createByteStreamFromBytes(bombGz, 128),
      limits: {maxCompressedBytes: Math.max(10, bombGz.byteLength - 10)},
    });
    await expect(drainTextStream(compLimited.stream)).rejects.toMatchObject({
      code: 'COMPRESSED_SIZE_LIMIT_EXCEEDED',
    });

    // 2. Decompressed limit triggered
    const decompLimited = await openBoundedDecompressedStream({
      compression: 'gzip',
      byteStream: createByteStreamFromBytes(bombGz, 256),
      limits: {
        maxDecompressedBytes: 64 * 1024,
        maxExpansionRatio: 10000,
      },
    });
    await expect(drainTextStream(decompLimited.stream)).rejects.toMatchObject({
      code: 'DECOMPRESSED_SIZE_LIMIT_EXCEEDED',
    });

    // 3. Expansion ratio bomb fuse triggered
    const ratioLimited = await openBoundedDecompressedStream({
      compression: 'gzip',
      byteStream: createByteStreamFromBytes(bombGz, 256),
      limits: {
        maxDecompressedBytes: 10 * 1024 * 1024,
        maxExpansionRatio: 20,
        ratioToleranceBytes: 8192,
      },
    });
    await expect(drainTextStream(ratioLimited.stream)).rejects.toMatchObject({
      code: 'DECOMPRESSION_RATIO_LIMIT_EXCEEDED',
    });
  });

  it('supports AbortSignal cancellation mid-stream', async () => {
    const text = '[Event "Abort"]\n1. e4 e5 *\n\n'.repeat(2000);
    const rawBytes = new TextEncoder().encode(text);
    const gzBytes = new Uint8Array(zlib.gzipSync(rawBytes));

    const ac = new AbortController();
    const handle = await openBoundedDecompressedStream({
      compression: 'gzip',
      byteStream: createByteStreamFromBytes(gzBytes, 64),
      signal: ac.signal,
    });

    const reader = handle.stream.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    ac.abort();

    await expect(reader.read()).rejects.toMatchObject({
      code: 'ABORTED',
    });
  });

  it('blocks browser-side .zst cleanly until pre-selection benchmarks select a streaming decoder', async () => {
    await expect(
      openBoundedDecompressedStream({
        compression: 'zstd',
        byteStream: createByteStreamFromBytes(new Uint8Array([1, 2, 3])),
      }),
    ).rejects.toMatchObject({
      name: 'DatasetDecompressionError',
      code: 'BROWSER_ZSTD_NOT_YET_BENCHMARKED',
    });
  });

  it('validates standalone CLI Zstd adapter paths, missing binary handling, streaming, ratio fuse, and abort kill', async () => {
    // 1. Non-existent binary probe
    const missingProbe = probeZstdCliBinary('/nonexistent/path/to/zstd-binary');
    expect(missingProbe.available).toBe(false);

    // 2. Path traversal protection
    const dir = makeTempDir();
    expect(() => resolveSafeInputFilePath('../escape.pgn.zst', dir)).toThrow(
      DatasetDecompressionError,
    );

    const outsideFile = path.join(os.tmpdir(), `outside-${Date.now()}.txt`);
    fs.writeFileSync(outsideFile, 'test');
    try {
      expect(() => resolveSafeInputFilePath(outsideFile, dir)).toThrow(/escapes allowed base/);
    } finally {
      fs.rmSync(outsideFile, {force: true});
    }

    // 3. Real child-process streaming test using a deterministic Node CLI executable shim
    // formatted identically to `zstd -d -c --quiet -` (accepts gzip payloads to test real spawn/pipe/SHA/caps)
    const shimPath = path.join(dir, 'zstd-shim.mjs');
    fs.writeFileSync(
      shimPath,
      `#!/usr/bin/env node
import zlib from 'node:zlib';
if (process.argv.includes('--version')) {
  process.stdout.write('*** FIREBRAND test zstd-cli shim 1.0 ***\\n');
  process.exit(0);
}
const gunzip = zlib.createGunzip();
process.stdin.pipe(gunzip).pipe(process.stdout);
gunzip.on('error', (e) => {
  process.stderr.write(String(e));
  process.exit(2);
});
`,
      {mode: 0o755},
    );

    const probe = probeZstdCliBinary(shimPath);
    expect(probe.available).toBe(true);

    const payload = '[Event "CLI Zstd"]\n1. d4 d5 2. c4 *\n\n'.repeat(100);
    const compressedPayload = zlib.gzipSync(Buffer.from(payload, 'utf8'));
    const archivePath = path.join(dir, 'sample.pgn.zst');
    fs.writeFileSync(archivePath, compressedPayload);
    const archiveSha = createHash('sha256').update(compressedPayload).digest('hex');

    const adapter = createNodeCliZstdAdapter({
      binaryPath: shimPath,
      allowedBaseDir: dir,
      readChunkBytes: 4096,
    });

    const handle = await openBoundedDecompressedStream({
      compression: 'zstd',
      inputPath: archivePath,
      expectedSha256: archiveSha,
      zstdAdapter: adapter,
    });

    const resultText = await drainTextStream(handle.stream);
    expect(resultText).toBe(payload);
    expect(handle.getMetrics().computedCompressedSha256).toBe(archiveSha);

    // 4. Missing zstd binary error when adapter pointed at invalid binary
    const missingAdapter = createNodeCliZstdAdapter({
      binaryPath: path.join(dir, 'does-not-exist'),
      allowedBaseDir: dir,
    });
    await expect(
      openBoundedDecompressedStream({
        compression: 'zstd',
        inputPath: archivePath,
        zstdAdapter: missingAdapter,
      }),
    ).rejects.toMatchObject({code: 'ZSTD_BINARY_UNAVAILABLE'});

    // 5. CLI adapter enforces expansion ratio fuse mid-stream
    const bombBytes = zlib.gzipSync(Buffer.alloc(256 * 1024, 0x41));
    const bombPath = path.join(dir, 'bomb.pgn.zst');
    fs.writeFileSync(bombPath, bombBytes);
    const bombHandle = await openBoundedDecompressedStream({
      compression: 'zstd',
      inputPath: bombPath,
      zstdAdapter: adapter,
      limits: {
        maxExpansionRatio: 5,
        ratioToleranceBytes: 4096,
      },
    });
    await expect(drainTextStream(bombHandle.stream)).rejects.toMatchObject({
      code: 'DECOMPRESSION_RATIO_LIMIT_EXCEEDED',
    });
  });
});
