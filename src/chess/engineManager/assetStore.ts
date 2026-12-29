/**
 * FIREBRAND Stage 7 — Browser-Safe Binary Asset Storage.
 *
 * Uses IndexedDB (`firebrand_engine_assets_v1`) to store imported external
 * engine binaries (WASM, JS loaders, NNUE/ONNX weights) separately from small
 * localStorage metadata. Provides an in-memory implementation for headless unit
 * tests and safe error reporting when storage is unavailable or full.
 */

export interface EngineAssetStore {
  readonly backend: 'indexeddb' | 'memory' | 'unavailable';
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  deleteByPrefix(prefix: string): Promise<void>;
  listKeys(prefix?: string): Promise<string[]>;
}

const DB_NAME = 'firebrand_engine_assets_v1';
const STORE_NAME = 'assets';
const DB_VERSION = 1;

export class MemoryEngineAssetStore implements EngineAssetStore {
  public readonly backend = 'memory' as const;
  private readonly map = new Map<string, Uint8Array>();

  public async put(key: string, bytes: Uint8Array): Promise<void> {
    this.map.set(key, new Uint8Array(bytes));
  }

  public async get(key: string): Promise<Uint8Array | null> {
    const found = this.map.get(key);
    return found ? new Uint8Array(found) : null;
  }

  public async delete(key: string): Promise<void> {
    this.map.delete(key);
  }

  public async deleteByPrefix(prefix: string): Promise<void> {
    for (const k of Array.from(this.map.keys())) {
      if (k.startsWith(prefix)) {
        this.map.delete(k);
      }
    }
  }

  public async listKeys(prefix = ''): Promise<string[]> {
    return Array.from(this.map.keys()).filter((k) => k.startsWith(prefix));
  }
}

export class UnavailableEngineAssetStore implements EngineAssetStore {
  public readonly backend = 'unavailable' as const;

  public async put(): Promise<void> {
    throw new Error('Browser IndexedDB binary storage is unavailable in this environment.');
  }

  public async get(): Promise<Uint8Array | null> {
    return null;
  }

  public async delete(): Promise<void> {
    // No-op when unavailable
  }

  public async deleteByPrefix(): Promise<void> {
    // No-op when unavailable
  }

  public async listKeys(): Promise<string[]> {
    return [];
  }
}

export class IndexedDbEngineAssetStore implements EngineAssetStore {
  public readonly backend = 'indexeddb' as const;
  private dbPromise: Promise<IDBDatabase> | null = null;

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          this.dbPromise = null;
          reject(req.error ?? new Error('Failed to open IndexedDB engine asset store.'));
        };
        req.onblocked = () => {
          this.dbPromise = null;
          reject(new Error('IndexedDB engine asset store upgrade is blocked by another tab.'));
        };
      } catch (err) {
        this.dbPromise = null;
        reject(err instanceof Error ? err : new Error('Failed to open IndexedDB.'));
      }
    });
    return this.dbPromise;
  }

  public async put(key: string, bytes: Uint8Array): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const copy = new Uint8Array(bytes).buffer;
      const req = store.put(copy, key);
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to write asset to IndexedDB (quota exceeded or blocked).'));
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('IndexedDB write transaction failed.'));
      tx.onabort = () =>
        reject(tx.error ?? new Error('IndexedDB write transaction aborted.'));
    });
  }

  public async get(key: string): Promise<Uint8Array | null> {
    const db = await this.openDb();
    return new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result;
        if (!val) {
          resolve(null);
          return;
        }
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
      req.onerror = () => reject(req.error ?? new Error('Failed to read asset from IndexedDB.'));
    });
  }

  public async delete(key: string): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onerror = () => reject(req.error ?? new Error('Failed to delete asset from IndexedDB.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete transaction failed.'));
    });
  }

  public async deleteByPrefix(prefix: string): Promise<void> {
    const keys = await this.listKeys(prefix);
    if (keys.length === 0) return;
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const k of keys) {
        store.delete(k);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB batch delete failed.'));
    });
  }

  public async listKeys(prefix = ''): Promise<string[]> {
    const db = await this.openDb();
    return new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAllKeys();
      req.onsuccess = () => {
        const all = (req.result ?? []).map(String);
        resolve(prefix ? all.filter((k) => k.startsWith(prefix)) : all);
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to list IndexedDB keys.'));
    });
  }
}

export function createDefaultEngineAssetStore(): EngineAssetStore {
  try {
    if (typeof globalThis.indexedDB !== 'undefined') {
      return new IndexedDbEngineAssetStore();
    }
  } catch {
    // Fall through to unavailable
  }
  return new UnavailableEngineAssetStore();
}

export function buildAssetStorageKey(engineId: string, role: string): string {
  return `${engineId}::${role}`;
}
