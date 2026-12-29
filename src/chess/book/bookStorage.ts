/**
 * FIREBRAND — Browser-Safe Opening Book Binary Storage.
 *
 * Uses IndexedDB (`firebrand_books_v1`) to store imported Polyglot `.bin` files
 * and compiled PGN repertoires separately from small `localStorage` metadata.
 * Provides an in-memory implementation for headless tests and Node.js.
 */

export interface BookBinaryStore {
  readonly backend: 'indexeddb' | 'memory' | 'unavailable';
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  listKeys(): Promise<string[]>;
}

const DB_NAME = 'firebrand_books_v1';
const STORE_NAME = 'books';
const DB_VERSION = 1;

export class MemoryBookBinaryStore implements BookBinaryStore {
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

  public async listKeys(): Promise<string[]> {
    return Array.from(this.map.keys());
  }
}

export class UnavailableBookBinaryStore implements BookBinaryStore {
  public readonly backend = 'unavailable' as const;

  public async put(): Promise<void> {
    throw new Error('Browser IndexedDB opening book storage is unavailable in this environment.');
  }

  public async get(): Promise<Uint8Array | null> {
    return null;
  }

  public async delete(): Promise<void> {
    // No-op when unavailable
  }

  public async listKeys(): Promise<string[]> {
    return [];
  }
}

export class IndexedDbBookBinaryStore implements BookBinaryStore {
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
          reject(req.error ?? new Error('Failed to open IndexedDB opening book store.'));
        };
        req.onblocked = () => {
          this.dbPromise = null;
          reject(new Error('IndexedDB opening book store upgrade is blocked by another tab.'));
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
        reject(req.error ?? new Error('Failed to write opening book to IndexedDB.'));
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
        const result = req.result;
        if (!result) {
          resolve(null);
        } else if (result instanceof ArrayBuffer) {
          resolve(new Uint8Array(result));
        } else if (ArrayBuffer.isView(result)) {
          resolve(new Uint8Array(result.buffer, result.byteOffset, result.byteLength));
        } else {
          resolve(null);
        }
      };
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to read opening book from IndexedDB.'));
    });
  }

  public async delete(key: string): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to delete opening book from IndexedDB.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('IndexedDB delete transaction failed.'));
    });
  }

  public async listKeys(): Promise<string[]> {
    const db = await this.openDb();
    return new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAllKeys();
      req.onsuccess = () => resolve((req.result ?? []).map((k) => String(k)));
      req.onerror = () =>
        reject(req.error ?? new Error('Failed to list opening book keys.'));
    });
  }
}

export function createDefaultBookBinaryStore(): BookBinaryStore {
  if (typeof globalThis !== 'undefined' && typeof globalThis.indexedDB !== 'undefined') {
    return new IndexedDbBookBinaryStore();
  }
  return new MemoryBookBinaryStore();
}
