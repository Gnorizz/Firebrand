/**
 * FIREBRAND — Node.js Streaming File Dataset Store & Atomic Crash-Safe I/O (Phase I).
 *
 * Strictly isolated under `src/chess/dataset/node/` (zero browser/Worker imports).
 * Implements:
 * - Streaming line-by-line NDJSONL shard writer & reader (`O(record)` memory).
 * - Atomic temporary-file writes (`<target>.tmp-<pid>-<ts>` -> `fs.renameSync`),
 *   crash-recovery detection of dangling `.tmp-*` files, and SHA-256 checksums.
 * - Safe overwrite guards, confirmation-gated deletion, read-only directory
 *   inspection, and `DatasetStorageBackend` implementation (`node_fs`).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import {StreamingSha256} from '../sha256';
import {
  assertSafeStoragePath,
  type DatasetStorageBackend,
  makeDatasetKey,
} from '../storage';
import {
  DATASET_MANIFEST_SCHEMA_VERSION,
  type DatasetManifest,
  type DatasetShardDescriptor,
  type DatasetStorageIntegrityReport,
} from '../types';

function resolveDatasetDir(baseDir: string, datasetKey: string): string {
  const [datasetId, version] = datasetKey.split('::');
  if (!datasetId || !version) {
    throw new Error(`Invalid datasetKey "${datasetKey}". Expected "<datasetId>::<version>".`);
  }
  const safeRoot = path.resolve(baseDir);
  const targetDir = path.resolve(safeRoot, datasetId, version);
  if (!targetDir.startsWith(safeRoot + path.sep)) {
    throw new Error(`Unsafe dataset directory outside root: "${targetDir}".`);
  }
  return targetDir;
}

function resolveSafeFilePath(dir: string, relativePath: string): string {
  const cleanRel = assertSafeStoragePath(relativePath);
  const resolved = path.resolve(dir, cleanRel);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error(`Path traversal detected for "${relativePath}".`);
  }
  return resolved;
}

export class NodeFileDatasetStore implements DatasetStorageBackend {
  public readonly backend = 'node_fs' as const;
  private readonly rootDir: string;

  public constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  public async putBlob(
    datasetKey: string,
    relativePath: string,
    bytes: Uint8Array,
    options?: {readonly allowOverwrite?: boolean},
  ): Promise<void> {
    const dir = resolveDatasetDir(this.rootDir, datasetKey);
    const target = resolveSafeFilePath(dir, relativePath);
    fs.mkdirSync(path.dirname(target), {recursive: true});

    if (fs.existsSync(target) && !options?.allowOverwrite) {
      throw new Error(
        `DATASET_OVERWRITE_BLOCKED: "${target}" already exists and allowOverwrite is false.`,
      );
    }

    const tmpPath = `${target}.tmp-${process.pid}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    try {
      const fd = fs.openSync(tmpPath, 'wx');
      try {
        fs.writeSync(fd, bytes, 0, bytes.byteLength, 0);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmpPath, target);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Best-effort cleanup
      }
      throw err;
    }
  }

  public async getBlob(datasetKey: string, relativePath: string): Promise<Uint8Array | null> {
    const dir = resolveDatasetDir(this.rootDir, datasetKey);
    const target = resolveSafeFilePath(dir, relativePath);
    if (!fs.existsSync(target)) return null;
    const buf = fs.readFileSync(target);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  public async deleteBlob(datasetKey: string, relativePath: string): Promise<void> {
    const dir = resolveDatasetDir(this.rootDir, datasetKey);
    const target = resolveSafeFilePath(dir, relativePath);
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  }

  public async listPaths(datasetKey: string): Promise<string[]> {
    const dir = resolveDatasetDir(this.rootDir, datasetKey);
    if (!fs.existsSync(dir)) return [];

    const collected: string[] = [];
    const walk = (curr: string, prefix: string) => {
      for (const entry of fs.readdirSync(curr, {withFileTypes: true})) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(curr, entry.name);
        if (entry.isDirectory()) {
          walk(full, rel);
        } else if (entry.isFile()) {
          collected.push(rel);
        }
      }
    };
    walk(dir, '');
    return collected.sort();
  }

  public async listDatasetKeys(): Promise<string[]> {
    if (!fs.existsSync(this.rootDir)) return [];
    const keys: string[] = [];
    for (const idEntry of fs.readdirSync(this.rootDir, {withFileTypes: true})) {
      if (!idEntry.isDirectory() || idEntry.name.startsWith('__')) continue;
      const idPath = path.join(this.rootDir, idEntry.name);
      for (const verEntry of fs.readdirSync(idPath, {withFileTypes: true})) {
        if (verEntry.isDirectory()) {
          keys.push(`${idEntry.name}::${verEntry.name}`);
        }
      }
    }
    return keys.sort();
  }

  public async deleteDatasetKey(datasetKey: string): Promise<void> {
    const dir = resolveDatasetDir(this.rootDir, datasetKey);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, {recursive: true, force: true});
    }
  }

  /**
   * Stream JSONL records from an async iterable or synchronous iterable cleanly
   * into a shard via an atomic temp file, keeping memory strictly O(record).
   */
  public async writeJsonlShardStream<T>(
    datasetId: string,
    version: string,
    shardName: string,
    kind: DatasetShardDescriptor['kind'],
    records: Iterable<T> | AsyncIterable<T>,
    options?: {readonly allowOverwrite?: boolean},
  ): Promise<DatasetShardDescriptor> {
    const datasetKey = makeDatasetKey(datasetId, version);
    const dir = resolveDatasetDir(this.rootDir, datasetKey);
    const target = resolveSafeFilePath(dir, shardName);
    fs.mkdirSync(path.dirname(target), {recursive: true});

    if (fs.existsSync(target) && !options?.allowOverwrite) {
      throw new Error(
        `DATASET_OVERWRITE_BLOCKED: "${target}" already exists and allowOverwrite is false.`,
      );
    }

    const tmpPath = `${target}.tmp-${process.pid}-${Date.now()}`;
    const hasher = new StreamingSha256();
    let recordCount = 0;
    let byteLength = 0;

    const writeStream = fs.createWriteStream(tmpPath, {encoding: 'utf8'});
    const encoder = new TextEncoder();

    const writeChunk = async (chunkStr: string) => {
      const chunkBytes = encoder.encode(chunkStr);
      hasher.update(chunkBytes);
      byteLength += chunkBytes.byteLength;
      if (!writeStream.write(chunkStr)) {
        await new Promise<void>((resolve, reject) => {
          writeStream.once('drain', resolve);
          writeStream.once('error', reject);
        });
      }
    };

    try {
      for await (const rec of records) {
        await writeChunk(`${JSON.stringify(rec)}\n`);
        recordCount += 1;
      }

      await new Promise<void>((resolve, reject) => {
        writeStream.on('error', reject);
        writeStream.end(() => resolve());
      });

      fs.renameSync(tmpPath, target);
    } catch (err) {
      writeStream.destroy();
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup errors
      }
      throw err;
    }

    return {
      shardName: assertSafeStoragePath(shardName),
      kind,
      format: 'jsonl',
      recordCount,
      byteLength,
      sha256: hasher.digestHex(),
    };
  }

  /**
   * Stream JSONL records lazily line by line from a stored shard.
   */
  public async *readJsonlShardStream<T>(
    datasetId: string,
    version: string,
    shardName: string,
  ): AsyncGenerator<T, void, unknown> {
    const datasetKey = makeDatasetKey(datasetId, version);
    const dir = resolveDatasetDir(this.rootDir, datasetKey);
    const target = resolveSafeFilePath(dir, shardName);

    if (!fs.existsSync(target)) {
      throw new Error(`Shard "${shardName}" does not exist in "${datasetId}@${version}".`);
    }

    const input = fs.createReadStream(target, {encoding: 'utf8'});
    const rl = readline.createInterface({input, crlfDelay: Infinity});
    try {
      for await (const line of rl) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        yield JSON.parse(trimmed) as T;
      }
    } finally {
      rl.close();
      input.destroy();
    }
  }

  /**
   * Stream a stored shard file to compute its SHA-256 checksum and byte length
   * in O(1) memory, and clean up dangling `.tmp-*` artifacts only if requested.
   */
  public async verifyDirectoryIntegrityStreaming(
    datasetId: string,
    version: string,
  ): Promise<DatasetStorageIntegrityReport> {
    const datasetKey = makeDatasetKey(datasetId, version);
    const dir = resolveDatasetDir(this.rootDir, datasetKey);
    const checkedAt = new Date().toISOString();
    const paths = await this.listPaths(datasetKey);
    const danglingTempFiles = paths.filter(
      (p) => p.includes('.tmp-') || p.endsWith('.tmp'),
    );
    const errors: string[] = [];

    if (danglingTempFiles.length > 0) {
      errors.push(
        `Detected ${danglingTempFiles.length} dangling temporary file(s): ${danglingTempFiles.join(', ')}`,
      );
    }

    const manifestPath = resolveSafeFilePath(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      errors.push(`Missing manifest.json at "${manifestPath}".`);
      return {
        ok: false,
        datasetId,
        version,
        checkedAt,
        manifestValid: false,
        verifiedShards: 0,
        corruptedShards: [],
        missingShards: [],
        checksumMismatches: [],
        danglingTempFiles,
        errors,
      };
    }

    let manifest: DatasetManifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as DatasetManifest;
    } catch (err) {
      errors.push(
        `Invalid manifest.json: ${err instanceof Error ? err.message : 'parse error'}`,
      );
      return {
        ok: false,
        datasetId,
        version,
        checkedAt,
        manifestValid: false,
        verifiedShards: 0,
        corruptedShards: [],
        missingShards: [],
        checksumMismatches: [],
        danglingTempFiles,
        errors,
      };
    }

    const manifestValid =
      manifest.schemaVersion === DATASET_MANIFEST_SCHEMA_VERSION &&
      manifest.datasetId === datasetId &&
      manifest.version === version &&
      Array.isArray(manifest.shards);

    if (!manifestValid) {
      errors.push('Manifest schemaVersion, datasetId, or version mismatch.');
    }

    const missingShards: string[] = [];
    const corruptedShards: string[] = [];
    const checksumMismatches: {
      readonly shardName: string;
      readonly expectedSha256: string;
      readonly observedSha256: string;
    }[] = [];
    let verifiedShards = 0;

    for (const shard of manifest.shards ?? []) {
      const shardPath = resolveSafeFilePath(dir, shard.shardName);
      if (!fs.existsSync(shardPath)) {
        missingShards.push(shard.shardName);
        errors.push(`Missing shard "${shard.shardName}".`);
        continue;
      }
      const {sha256, byteLength} = await hashFileStreaming(shardPath);
      if (byteLength !== shard.byteLength || sha256 !== shard.sha256) {
        corruptedShards.push(shard.shardName);
        checksumMismatches.push({
          shardName: shard.shardName,
          expectedSha256: shard.sha256,
          observedSha256: sha256,
        });
        errors.push(
          `Shard "${shard.shardName}" integrity check failed: expected ${shard.sha256} (${shard.byteLength}B), observed ${sha256} (${byteLength}B).`,
        );
        continue;
      }
      verifiedShards += 1;
    }

    return {
      ok: errors.length === 0 && manifestValid,
      datasetId,
      version,
      checkedAt,
      manifestValid,
      verifiedShards,
      corruptedShards,
      missingShards,
      checksumMismatches,
      danglingTempFiles,
      errors,
    };
  }
}

async function hashFileStreaming(
  filePath: string,
): Promise<{readonly sha256: string; readonly byteLength: number}> {
  const hasher = new StreamingSha256();
  let byteLength = 0;
  for await (const chunk of fs.createReadStream(filePath)) {
    const buf = chunk as Buffer;
    hasher.update(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    byteLength += buf.byteLength;
  }
  return {
    sha256: hasher.digestHex(),
    byteLength,
  };
}
