/**
 * FIREBRAND — Browser/Worker-Safe Dataset Storage, Manifests, Checksums & Safe Lifecycle (Phase I).
 *
 * Implements:
 * - Storage backends (`IndexedDbDatasetStore`, `MemoryDatasetStore`, `UnavailableDatasetStore`)
 *   mirroring `EngineAssetStore` with zero Node built-ins.
 * - Versioned `DatasetManifest` assembly and deterministic reproducibility digests.
 * - Overwrite protection (`allowOverwrite: false` default), confirmation-gated deletion,
 *   read-only dataset inspection, integrity verification, and resumable checkpoint persistence.
 */

import {hasPathTraversalSegment} from './provenance';
import {StreamingSha256} from './sha256';
import {
  DATASET_ANALYTICS_SCHEMA_VERSION,
  DATASET_MANIFEST_SCHEMA_VERSION,
  DATASET_POSITION_SCHEMA_VERSION,
  DATASET_SPLIT_MANIFEST_SCHEMA_VERSION,
  DATASET_TEACHER_EVAL_SCHEMA_VERSION,
  DATASET_VALIDATION_SCHEMA_VERSION,
  type BalancingTargetConfig,
  type DatasetManifest,
  type DatasetShardDescriptor,
  type DatasetSourceRecord,
  type DatasetStorageIntegrityReport,
  type ExportCompatibilityReport,
  type PositionExtractionConfig,
  type QualityFilterConfig,
} from './types';

export const FIREBRAND_SOFTWARE_VERSION = '0.4.0-alpha';

export interface DatasetStorageBackend {
  readonly backend: 'indexeddb' | 'memory' | 'unavailable' | 'node_fs';
  putBlob(
    datasetKey: string,
    relativePath: string,
    bytes: Uint8Array,
    options?: {readonly allowOverwrite?: boolean},
  ): Promise<void>;
  getBlob(datasetKey: string, relativePath: string): Promise<Uint8Array | null>;
  deleteBlob(datasetKey: string, relativePath: string): Promise<void>;
  listPaths(datasetKey: string): Promise<string[]>;
  listDatasetKeys(): Promise<string[]>;
  deleteDatasetKey(datasetKey: string): Promise<void>;
}

export function makeDatasetKey(datasetId: string, version: string): string {
  const cleanId = datasetId.trim();
  const cleanVer = version.trim();
  if (!cleanId || !cleanVer) {
    throw new Error('datasetId and version must be non-empty strings.');
  }
  if (
    hasPathTraversalSegment(cleanId) ||
    hasPathTraversalSegment(cleanVer) ||
    cleanId.includes('/') ||
    cleanVer.includes('/') ||
    cleanId.includes('::') ||
    cleanVer.includes('::')
  ) {
    throw new Error(`Unsafe dataset identifier or version: "${datasetId}" / "${version}".`);
  }
  return `${cleanId}::${cleanVer}`;
}

export function assertSafeStoragePath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/').trim();
  if (!normalized || normalized.startsWith('/') || hasPathTraversalSegment(normalized)) {
    throw new Error(`Unsafe storage path "${relativePath}".`);
  }
  return normalized;
}

export class MemoryDatasetStore implements DatasetStorageBackend {
  public readonly backend = 'memory' as const;
  private readonly store = new Map<string, Map<string, Uint8Array>>();

  public async putBlob(
    datasetKey: string,
    relativePath: string,
    bytes: Uint8Array,
    options?: {readonly allowOverwrite?: boolean},
  ): Promise<void> {
    const cleanPath = assertSafeStoragePath(relativePath);
    let bucket = this.store.get(datasetKey);
    if (!bucket) {
      bucket = new Map<string, Uint8Array>();
      this.store.set(datasetKey, bucket);
    }
    if (bucket.has(cleanPath) && !options?.allowOverwrite) {
      throw new Error(
        `DATASET_OVERWRITE_BLOCKED: "${datasetKey}/${cleanPath}" already exists and allowOverwrite is false.`,
      );
    }
    bucket.set(cleanPath, new Uint8Array(bytes));
  }

  public async getBlob(datasetKey: string, relativePath: string): Promise<Uint8Array | null> {
    const cleanPath = assertSafeStoragePath(relativePath);
    const found = this.store.get(datasetKey)?.get(cleanPath);
    return found ? new Uint8Array(found) : null;
  }

  public async deleteBlob(datasetKey: string, relativePath: string): Promise<void> {
    const cleanPath = assertSafeStoragePath(relativePath);
    this.store.get(datasetKey)?.delete(cleanPath);
  }

  public async listPaths(datasetKey: string): Promise<string[]> {
    return Array.from(this.store.get(datasetKey)?.keys() ?? []).sort();
  }

  public async listDatasetKeys(): Promise<string[]> {
    return Array.from(this.store.keys()).sort();
  }

  public async deleteDatasetKey(datasetKey: string): Promise<void> {
    this.store.delete(datasetKey);
  }
}

export class UnavailableDatasetStore implements DatasetStorageBackend {
  public readonly backend = 'unavailable' as const;

  public async putBlob(): Promise<void> {
    throw new Error('Browser IndexedDB dataset storage is unavailable in this environment.');
  }

  public async getBlob(): Promise<Uint8Array | null> {
    return null;
  }

  public async deleteBlob(): Promise<void> {
    // No-op when unavailable
  }

  public async listPaths(): Promise<string[]> {
    return [];
  }

  public async listDatasetKeys(): Promise<string[]> {
    return [];
  }

  public async deleteDatasetKey(): Promise<void> {
    // No-op when unavailable
  }
}

const IDB_NAME = 'firebrand_datasets_v1';
const IDB_STORE = 'dataset_files';
const IDB_VERSION = 1;

export class IndexedDbDatasetStore implements DatasetStorageBackend {
  public readonly backend = 'indexeddb' as const;
  private dbPromise: Promise<IDBDatabase> | null = null;

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = globalThis.indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          this.dbPromise = null;
          reject(req.error ?? new Error('Failed to open IndexedDB dataset store.'));
        };
        req.onblocked = () => {
          this.dbPromise = null;
          reject(new Error('IndexedDB dataset store upgrade is blocked by another tab.'));
        };
      } catch (err) {
        this.dbPromise = null;
        reject(err instanceof Error ? err : new Error('Failed to open IndexedDB.'));
      }
    });
    return this.dbPromise;
  }

  private compositeKey(datasetKey: string, cleanPath: string): string {
    return `${datasetKey}///${cleanPath}`;
  }

  public async putBlob(
    datasetKey: string,
    relativePath: string,
    bytes: Uint8Array,
    options?: {readonly allowOverwrite?: boolean},
  ): Promise<void> {
    const cleanPath = assertSafeStoragePath(relativePath);
    if (!options?.allowOverwrite) {
      const existing = await this.getBlob(datasetKey, cleanPath);
      if (existing !== null) {
        throw new Error(
          `DATASET_OVERWRITE_BLOCKED: "${datasetKey}/${cleanPath}" already exists in IndexedDB and allowOverwrite is false.`,
        );
      }
    }

    const db = await this.openDb();
    const key = this.compositeKey(datasetKey, cleanPath);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const buffer = new Uint8Array(bytes).buffer;
      const req = store.put(buffer, key);
      req.onerror = () =>
        reject(req.error ?? new Error('IndexedDB dataset write failed (quota exceeded or blocked).'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
    });
  }

  public async getBlob(datasetKey: string, relativePath: string): Promise<Uint8Array | null> {
    const cleanPath = assertSafeStoragePath(relativePath);
    const db = await this.openDb();
    const key = this.compositeKey(datasetKey, cleanPath);
    return new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result;
        if (val instanceof ArrayBuffer) {
          resolve(new Uint8Array(val));
          return;
        }
        if (val instanceof Uint8Array) {
          resolve(new Uint8Array(val));
          return;
        }
        resolve(null);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB dataset read failed.'));
    });
  }

  public async deleteBlob(datasetKey: string, relativePath: string): Promise<void> {
    const cleanPath = assertSafeStoragePath(relativePath);
    const db = await this.openDb();
    const key = this.compositeKey(datasetKey, cleanPath);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = tx.objectStore(IDB_STORE).delete(key);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB dataset delete failed.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete transaction failed.'));
    });
  }

  public async listPaths(datasetKey: string): Promise<string[]> {
    const db = await this.openDb();
    const prefix = `${datasetKey}///`;
    return new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAllKeys();
      req.onsuccess = () => {
        const keys = (req.result ?? [])
          .map(String)
          .filter((k) => k.startsWith(prefix))
          .map((k) => k.slice(prefix.length))
          .sort();
        resolve(keys);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB listPaths failed.'));
    });
  }

  public async listDatasetKeys(): Promise<string[]> {
    const db = await this.openDb();
    return new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAllKeys();
      req.onsuccess = () => {
        const set = new Set<string>();
        for (const rawKey of req.result ?? []) {
          const str = String(rawKey);
          const sep = str.indexOf('///');
          if (sep > 0) set.add(str.slice(0, sep));
        }
        resolve(Array.from(set).sort());
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB listDatasetKeys failed.'));
    });
  }

  public async deleteDatasetKey(datasetKey: string): Promise<void> {
    const paths = await this.listPaths(datasetKey);
    if (paths.length === 0) return;
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      for (const p of paths) {
        store.delete(this.compositeKey(datasetKey, p));
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB batch delete failed.'));
    });
  }
}

export function createDefaultDatasetStore(): DatasetStorageBackend {
  try {
    if (typeof globalThis.indexedDB !== 'undefined') {
      return new IndexedDbDatasetStore();
    }
  } catch {
    // Fall back gracefully
  }
  return new UnavailableDatasetStore();
}

export function buildDatasetManifest(params: {
  readonly datasetId: string;
  readonly version: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly sources: readonly DatasetSourceRecord[];
  readonly compatibilityReport: ExportCompatibilityReport;
  readonly counts: DatasetManifest['counts'];
  readonly shards: readonly DatasetShardDescriptor[];
  readonly splitManifestSha256?: string;
  readonly analyticsReportSha256?: string;
  readonly filterConfig?: QualityFilterConfig;
  readonly extractionConfig?: PositionExtractionConfig;
  readonly balancingConfig?: BalancingTargetConfig;
}): DatasetManifest {
  const now = new Date().toISOString();
  const sortedShards = [...params.shards].sort((a, b) =>
    a.shardName.localeCompare(b.shardName),
  );

  const digestPayload = JSON.stringify({
    datasetId: params.datasetId,
    version: params.version,
    sources: [...params.sources].map((s) => `${s.sourceId}:${s.sha256}`).sort(),
    counts: params.counts,
    shards: sortedShards.map((s) => `${s.shardName}:${s.sha256}:${s.byteLength}`),
    splitManifestSha256: params.splitManifestSha256 ?? null,
    analyticsReportSha256: params.analyticsReportSha256 ?? null,
    filterConfig: params.filterConfig ?? null,
    extractionConfig: params.extractionConfig ?? null,
    balancingConfig: params.balancingConfig ?? null,
  });

  const reproducibilityDigestSha256 = new StreamingSha256()
    .updateUtf8(digestPayload)
    .digestHex();

  return {
    schemaVersion: DATASET_MANIFEST_SCHEMA_VERSION,
    datasetId: params.datasetId,
    version: params.version,
    createdAt: params.createdAt ?? now,
    updatedAt: params.updatedAt ?? now,
    softwareName: 'FIREBRAND',
    softwareVersion: FIREBRAND_SOFTWARE_VERSION,
    schemaVersions: {
      manifest: DATASET_MANIFEST_SCHEMA_VERSION,
      validation: DATASET_VALIDATION_SCHEMA_VERSION,
      position: DATASET_POSITION_SCHEMA_VERSION,
      teacherEvaluation: DATASET_TEACHER_EVAL_SCHEMA_VERSION,
      splitManifest: DATASET_SPLIT_MANIFEST_SCHEMA_VERSION,
      analytics: DATASET_ANALYTICS_SCHEMA_VERSION,
    },
    sources: [...params.sources],
    sourceLicenceSummary: {
      resultingBundleLicence: params.compatibilityReport.resultingBundleLicence,
      attributionRequired: params.compatibilityReport.attributionRequired,
      attributionNotices: [...params.compatibilityReport.attributionNotices],
      shareAlikeRequired: params.compatibilityReport.shareAlikeRequired,
      commercialUseAllowed: params.compatibilityReport.commercialUseAllowed,
      exportScope: params.compatibilityReport.targetScope,
    },
    counts: {...params.counts},
    shards: sortedShards,
    splitManifestSha256: params.splitManifestSha256,
    analyticsReportSha256: params.analyticsReportSha256,
    filterConfig: params.filterConfig,
    extractionConfig: params.extractionConfig,
    balancingConfig: params.balancingConfig,
    reproducibilityDigestSha256,
  };
}

export async function saveDatasetPackageToStore(
  store: DatasetStorageBackend,
  datasetId: string,
  version: string,
  files: Readonly<Record<string, string | Uint8Array>>,
  options?: {readonly allowOverwrite?: boolean},
): Promise<{readonly datasetKey: string; readonly writtenPaths: readonly string[]}> {
  const datasetKey = makeDatasetKey(datasetId, version);
  const allowOverwrite = options?.allowOverwrite ?? false;

  if (!allowOverwrite) {
    const existing = await store.getBlob(datasetKey, 'manifest.json');
    if (existing !== null) {
      throw new Error(
        `DATASET_ALREADY_EXISTS: "${datasetId}" version "${version}" already exists; pass allowOverwrite=true to replace intentionally.`,
      );
    }
  }

  const encoder = new TextEncoder();
  const writtenPaths: string[] = [];

  for (const [path, content] of Object.entries(files)) {
    const bytes = typeof content === 'string' ? encoder.encode(content) : content;
    await store.putBlob(datasetKey, path, bytes, {allowOverwrite});
    writtenPaths.push(path);
  }

  return {datasetKey, writtenPaths: writtenPaths.sort()};
}

export async function inspectStoredDataset(
  store: DatasetStorageBackend,
  datasetId: string,
  version: string,
): Promise<{
  readonly exists: boolean;
  readonly datasetKey: string;
  readonly manifest: DatasetManifest | null;
  readonly paths: readonly string[];
  readonly totalBytes: number;
}> {
  const datasetKey = makeDatasetKey(datasetId, version);
  const paths = await store.listPaths(datasetKey);
  if (paths.length === 0) {
    return {
      exists: false,
      datasetKey,
      manifest: null,
      paths: [],
      totalBytes: 0,
    };
  }

  let totalBytes = 0;
  for (const p of paths) {
    const bytes = await store.getBlob(datasetKey, p);
    if (bytes) totalBytes += bytes.byteLength;
  }

  let manifest: DatasetManifest | null = null;
  const manifestBytes = await store.getBlob(datasetKey, 'manifest.json');
  if (manifestBytes) {
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as DatasetManifest;
    } catch {
      manifest = null;
    }
  }

  return {
    exists: true,
    datasetKey,
    manifest,
    paths,
    totalBytes,
  };
}

export async function verifyStoredDatasetIntegrity(
  store: DatasetStorageBackend,
  datasetId: string,
  version: string,
): Promise<DatasetStorageIntegrityReport> {
  const datasetKey = makeDatasetKey(datasetId, version);
  const checkedAt = new Date().toISOString();
  const paths = await store.listPaths(datasetKey);
  const danglingTempFiles = paths.filter(
    (p) => p.includes('.tmp-') || p.endsWith('.tmp'),
  );
  const errors: string[] = [];

  if (danglingTempFiles.length > 0) {
    errors.push(
      `Detected ${danglingTempFiles.length} dangling temporary file(s) from an interrupted write.`,
    );
  }

  const manifestRaw = await store.getBlob(datasetKey, 'manifest.json');
  if (!manifestRaw) {
    errors.push(`Missing manifest.json for "${datasetId}" v"${version}".`);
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
    manifest = JSON.parse(new TextDecoder().decode(manifestRaw)) as DatasetManifest;
  } catch (err) {
    errors.push(
      `Corrupted manifest.json: ${err instanceof Error ? err.message : 'invalid JSON'}`,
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
    const bytes = await store.getBlob(datasetKey, shard.shardName);
    if (!bytes) {
      missingShards.push(shard.shardName);
      errors.push(`Missing shard "${shard.shardName}".`);
      continue;
    }
    const observedSha = new StreamingSha256().update(bytes).digestHex();
    if (bytes.byteLength !== shard.byteLength || observedSha !== shard.sha256) {
      corruptedShards.push(shard.shardName);
      checksumMismatches.push({
        shardName: shard.shardName,
        expectedSha256: shard.sha256,
        observedSha256: observedSha,
      });
      errors.push(
        `Checksum or byte-length mismatch for "${shard.shardName}": expected ${shard.sha256} (${shard.byteLength}B), observed ${observedSha} (${bytes.byteLength}B).`,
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

export async function deleteStoredDataset(
  store: DatasetStorageBackend,
  datasetId: string,
  version: string,
  confirmation: {
    readonly confirmDatasetId: string;
    readonly confirmVersion: string;
    readonly requireDeleteConfirmation?: boolean;
  },
): Promise<{readonly deleted: boolean; readonly datasetKey: string}> {
  const requireConfirm = confirmation.requireDeleteConfirmation ?? true;
  if (
    requireConfirm &&
    (confirmation.confirmDatasetId !== datasetId || confirmation.confirmVersion !== version)
  ) {
    throw new Error(
      `DATASET_DELETE_CONFIRMATION_FAILED: Confirmation "${confirmation.confirmDatasetId}@${confirmation.confirmVersion}" does not match target "${datasetId}@${version}".`,
    );
  }
  const datasetKey = makeDatasetKey(datasetId, version);
  const existing = await store.listPaths(datasetKey);
  if (existing.length === 0) {
    return {deleted: false, datasetKey};
  }
  await store.deleteDatasetKey(datasetKey);
  return {deleted: true, datasetKey};
}

export async function savePipelineCheckpoint<T extends {readonly schemaVersion: number}>(
  store: DatasetStorageBackend,
  namespace: string,
  runId: string,
  checkpoint: T,
): Promise<void> {
  const key = `__checkpoints__::${namespace}`;
  const path = `${assertSafeStoragePath(runId)}.json`;
  const bytes = new TextEncoder().encode(JSON.stringify(checkpoint, null, 2));
  await store.putBlob(key, path, bytes, {allowOverwrite: true});
}

export async function loadPipelineCheckpoint<T>(
  store: DatasetStorageBackend,
  namespace: string,
  runId: string,
): Promise<T | null> {
  const key = `__checkpoints__::${namespace}`;
  const path = `${assertSafeStoragePath(runId)}.json`;
  const bytes = await store.getBlob(key, path);
  if (!bytes) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}
