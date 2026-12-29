/**
 * FIREBRAND — Opening Book Manager.
 *
 * Manages the bundled master opening repertoire, user-imported Polyglot (.bin)
 * books, PGN repertoire compilation, persistent metadata/settings, and active
 * book selection across Play vs Engine, Analysis, Engine Arena, and Manager.
 */

import {Chess} from 'chess.js';
import {parseMultiPgn} from '../notation/PgnService';
import type {BookSelectionPolicy} from './bookPolicy';
import {
  createDefaultBookBinaryStore,
  type BookBinaryStore,
} from './bookStorage';
import {
  getBundledMasterBookBinary,
  getBundledMasterBookReader,
} from './defaultRepertoire';
import {compileLinesToPolyglot, type CompileLineInput} from './pgnCompiler';
import {PolyglotReader} from './polyglotReader';

export const BUNDLED_MASTER_BOOK_ID = 'bundled-master';
export const BUNDLED_MASTER_BOOK_NAME = 'FIREBRAND Master Repertoire';

const CATALOG_STORAGE_KEY = 'firebrand.openingBooks.catalog.v1';
const SETTINGS_STORAGE_KEY = 'firebrand.openingBooks.settings.v1';

export type OpeningBookSource = 'bundled' | 'polyglot' | 'pgn';

export interface OpeningBookMetadata {
  readonly id: string;
  readonly name: string;
  readonly source: OpeningBookSource;
  readonly entriesCount: number;
  readonly positionsCount: number;
  readonly sizeBytes: number;
  readonly createdAt: string;
  readonly isDefault: boolean;
  readonly verified: boolean;
}

export interface OpeningBookSettings {
  readonly enabled: boolean;
  readonly activeBookId: string;
  readonly policy: BookSelectionPolicy;
  readonly maxPly: number;
  readonly minWeight: number;
  readonly variety: number;
  readonly safetyCheck: boolean;
  readonly seed?: number;
}

export const DEFAULT_OPENING_BOOK_SETTINGS: OpeningBookSettings = {
  enabled: true,
  activeBookId: BUNDLED_MASTER_BOOK_ID,
  policy: 'weighted',
  maxPly: 16,
  minWeight: 1,
  variety: 3,
  safetyCheck: true,
};

export interface BookImportResult {
  readonly ok: boolean;
  readonly book?: OpeningBookMetadata;
  readonly error?: string;
  readonly warnings?: readonly string[];
}

export interface ActiveBookPayload {
  readonly id: string;
  readonly name: string;
  readonly binary: Uint8Array;
}

export interface OpeningBookManagerState {
  readonly books: readonly OpeningBookMetadata[];
  readonly settings: OpeningBookSettings;
  readonly storageBackend: BookBinaryStore['backend'];
  readonly lastError: string | null;
}

function getBundledMetadata(): OpeningBookMetadata {
  const binary = getBundledMasterBookBinary();
  const reader = getBundledMasterBookReader();
  const uniqueKeys = new Set<bigint>();
  for (let i = 0; i < reader.size; i += 1) {
    uniqueKeys.add(reader.getEntry(i).key);
  }
  return {
    id: BUNDLED_MASTER_BOOK_ID,
    name: BUNDLED_MASTER_BOOK_NAME,
    source: 'bundled',
    entriesCount: reader.size,
    positionsCount: uniqueKeys.size,
    sizeBytes: binary.byteLength,
    createdAt: '2026-01-01T00:00:00.000Z',
    isDefault: true,
    verified: true,
  };
}

function safeReadStorage(key: string): string | null {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
      return null;
    }
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    if (typeof globalThis === 'undefined' || !('localStorage' in globalThis)) {
      return;
    }
    globalThis.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function countUniqueKeys(reader: PolyglotReader): number {
  const keys = new Set<bigint>();
  for (let i = 0; i < reader.size; i += 1) {
    keys.add(reader.getEntry(i).key);
  }
  return keys.size;
}

function generateBookId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class OpeningBookManager {
  private readonly store: BookBinaryStore;
  private readonly listeners = new Set<(state: OpeningBookManagerState) => void>();
  private readonly readerCache = new Map<string, PolyglotReader>();
  private readonly binaryCache = new Map<string, Uint8Array>();

  private customBooks: OpeningBookMetadata[] = [];
  private settings: OpeningBookSettings = {...DEFAULT_OPENING_BOOK_SETTINGS};
  private lastError: string | null = null;

  constructor(store?: BookBinaryStore) {
    this.store = store ?? createDefaultBookBinaryStore();
    this.loadMetadataFromStorage();
    this.loadSettingsFromStorage();
  }

  private loadMetadataFromStorage(): void {
    const raw = safeReadStorage(CATALOG_STORAGE_KEY);
    if (!raw) {
      this.customBooks = [];
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.customBooks = parsed.filter(
          (item): item is OpeningBookMetadata =>
            Boolean(item) &&
            typeof item.id === 'string' &&
            item.id !== BUNDLED_MASTER_BOOK_ID &&
            typeof item.name === 'string' &&
            typeof item.entriesCount === 'number' &&
            typeof item.sizeBytes === 'number',
        );
      }
    } catch {
      this.customBooks = [];
    }
  }

  private saveMetadataToStorage(): void {
    safeWriteStorage(CATALOG_STORAGE_KEY, JSON.stringify(this.customBooks));
  }

  private loadSettingsFromStorage(): void {
    const raw = safeReadStorage(SETTINGS_STORAGE_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Partial<OpeningBookSettings>;
      const validPolicies: BookSelectionPolicy[] = ['strongest', 'weighted', 'varied'];
      const policy =
        parsed.policy && validPolicies.includes(parsed.policy)
          ? parsed.policy
          : DEFAULT_OPENING_BOOK_SETTINGS.policy;
      const activeId =
        typeof parsed.activeBookId === 'string' &&
        (parsed.activeBookId === BUNDLED_MASTER_BOOK_ID ||
          this.customBooks.some((b) => b.id === parsed.activeBookId))
          ? parsed.activeBookId
          : BUNDLED_MASTER_BOOK_ID;

      this.settings = {
        enabled:
          typeof parsed.enabled === 'boolean'
            ? parsed.enabled
            : DEFAULT_OPENING_BOOK_SETTINGS.enabled,
        activeBookId: activeId,
        policy,
        maxPly:
          typeof parsed.maxPly === 'number' && Number.isFinite(parsed.maxPly)
            ? Math.max(1, Math.min(60, Math.round(parsed.maxPly)))
            : DEFAULT_OPENING_BOOK_SETTINGS.maxPly,
        minWeight:
          typeof parsed.minWeight === 'number' && Number.isFinite(parsed.minWeight)
            ? Math.max(0, Math.min(65535, Math.round(parsed.minWeight)))
            : DEFAULT_OPENING_BOOK_SETTINGS.minWeight,
        variety:
          typeof parsed.variety === 'number' && Number.isFinite(parsed.variety)
            ? Math.max(0, Math.min(10, Math.round(parsed.variety)))
            : DEFAULT_OPENING_BOOK_SETTINGS.variety,
        safetyCheck:
          typeof parsed.safetyCheck === 'boolean'
            ? parsed.safetyCheck
            : DEFAULT_OPENING_BOOK_SETTINGS.safetyCheck,
        seed:
          typeof parsed.seed === 'number' && Number.isFinite(parsed.seed)
            ? parsed.seed | 0
            : undefined,
      };
    } catch {
      this.settings = {...DEFAULT_OPENING_BOOK_SETTINGS};
    }
  }

  private saveSettingsToStorage(): void {
    safeWriteStorage(SETTINGS_STORAGE_KEY, JSON.stringify(this.settings));
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) {
      listener(state);
    }
  }

  public subscribe(listener: (state: OpeningBookManagerState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getState(): OpeningBookManagerState {
    return {
      books: [getBundledMetadata(), ...this.customBooks],
      settings: {...this.settings},
      storageBackend: this.store.backend,
      lastError: this.lastError,
    };
  }

  public getSettings(): OpeningBookSettings {
    return {...this.settings};
  }

  public updateSettings(patch: Partial<OpeningBookSettings>): OpeningBookSettings {
    const next: OpeningBookSettings = {
      ...this.settings,
      ...patch,
      maxPly:
        patch.maxPly !== undefined
          ? Math.max(1, Math.min(60, Math.round(patch.maxPly)))
          : this.settings.maxPly,
      minWeight:
        patch.minWeight !== undefined
          ? Math.max(0, Math.min(65535, Math.round(patch.minWeight)))
          : this.settings.minWeight,
      variety:
        patch.variety !== undefined
          ? Math.max(0, Math.min(10, Math.round(patch.variety)))
          : this.settings.variety,
    };

    // Ensure activeBookId exists
    if (
      next.activeBookId !== BUNDLED_MASTER_BOOK_ID &&
      !this.customBooks.some((b) => b.id === next.activeBookId)
    ) {
      this.settings = {...next, activeBookId: BUNDLED_MASTER_BOOK_ID};
    } else {
      this.settings = next;
    }

    this.lastError = null;
    this.saveSettingsToStorage();
    this.emit();
    return this.getSettings();
  }

  public async importPolyglotBinary(
    name: string,
    bytes: Uint8Array | ArrayBuffer,
  ): Promise<BookImportResult> {
    const trimmedName = name.trim() || 'Imported Polyglot Book';
    const data = bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(bytes);

    if (data.byteLength === 0) {
      this.lastError = 'Polyglot file is empty.';
      this.emit();
      return {ok: false, error: this.lastError};
    }

    if (data.byteLength % 16 !== 0) {
      this.lastError = `Invalid Polyglot file length (${data.byteLength} bytes). Expected a multiple of 16 bytes.`;
      this.emit();
      return {ok: false, error: this.lastError};
    }

    let reader: PolyglotReader;
    try {
      reader = new PolyglotReader(data);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Failed to parse Polyglot book.';
      this.emit();
      return {ok: false, error: this.lastError};
    }

    const validation = reader.validateBook();
    if (!validation.ok) {
      this.lastError = validation.error ?? 'Polyglot book is not properly sorted.';
      this.emit();
      return {ok: false, error: this.lastError};
    }

    const id = generateBookId('bin');
    try {
      await this.store.put(id, data);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Failed to store opening book binary.';
      this.emit();
      return {ok: false, error: this.lastError};
    }

    const metadata: OpeningBookMetadata = {
      id,
      name: trimmedName,
      source: 'polyglot',
      entriesCount: reader.size,
      positionsCount: countUniqueKeys(reader),
      sizeBytes: data.byteLength,
      createdAt: new Date().toISOString(),
      isDefault: false,
      verified: true,
    };

    this.binaryCache.set(id, data);
    this.readerCache.set(id, reader);
    this.customBooks = [...this.customBooks, metadata];
    this.saveMetadataToStorage();
    this.lastError = null;
    this.emit();
    return {ok: true, book: metadata};
  }

  public async importPgnRepertoire(
    name: string,
    pgnText: string,
    options?: {maxPly?: number; defaultWeight?: number},
  ): Promise<BookImportResult> {
    const trimmedName = name.trim() || 'Compiled PGN Repertoire';
    const maxPly = options?.maxPly ?? 24;
    const defaultWeight = options?.defaultWeight ?? 100;

    if (!pgnText.trim()) {
      this.lastError = 'PGN input is empty.';
      this.emit();
      return {ok: false, error: this.lastError};
    }

    const parsed = parseMultiPgn(pgnText);
    const warnings: string[] = [];
    const lines: CompileLineInput[] = [];

    for (const game of parsed.games) {
      if (!game.success) {
        warnings.push(game.error ?? `Game #${game.index}: Invalid PGN.`);
        continue;
      }
      if (
        game.startingFen &&
        !game.startingFen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR')
      ) {
        warnings.push(
          `Skipped game "${game.metadata?.white ?? '?'} vs ${game.metadata?.black ?? '?'}": custom starting FEN not supported for repertoire compilation.`,
        );
        continue;
      }
      const movesSan = game.movesSan ?? [];
      const chess = new Chess();
      const uciMoves: string[] = [];
      for (let i = 0; i < Math.min(maxPly, movesSan.length); i += 1) {
        const res = chess.move(movesSan[i]);
        if (!res) break;
        uciMoves.push(`${res.from}${res.to}${res.promotion ?? ''}`);
      }
      if (uciMoves.length > 0) {
        lines.push({uciMoves, weight: defaultWeight});
      }
    }

    if (lines.length === 0) {
      this.lastError =
        warnings[0] ?? 'No valid standard-start chess games found in PGN input.';
      this.emit();
      return {ok: false, error: this.lastError, warnings};
    }

    let compiled;
    try {
      compiled = compileLinesToPolyglot(lines, {maxPly, defaultWeight});
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Failed to compile PGN repertoire.';
      this.emit();
      return {ok: false, error: this.lastError, warnings};
    }

    const id = generateBookId('pgn');
    try {
      await this.store.put(id, compiled.binary);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'Failed to store compiled book.';
      this.emit();
      return {ok: false, error: this.lastError, warnings};
    }

    const metadata: OpeningBookMetadata = {
      id,
      name: trimmedName,
      source: 'pgn',
      entriesCount: compiled.entriesCount,
      positionsCount: compiled.positionsCount,
      sizeBytes: compiled.binary.byteLength,
      createdAt: new Date().toISOString(),
      isDefault: false,
      verified: true,
    };

    this.binaryCache.set(id, compiled.binary);
    this.readerCache.set(id, new PolyglotReader(compiled.binary));
    this.customBooks = [...this.customBooks, metadata];
    this.saveMetadataToStorage();
    this.lastError = null;
    this.emit();
    return {
      ok: true,
      book: metadata,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  public async deleteBook(id: string): Promise<{ok: boolean; error?: string}> {
    if (id === BUNDLED_MASTER_BOOK_ID) {
      return {ok: false, error: 'The bundled FIREBRAND Master Repertoire cannot be deleted.'};
    }

    const existing = this.customBooks.find((b) => b.id === id);
    if (!existing) {
      return {ok: false, error: 'Opening book not found.'};
    }

    await this.store.delete(id);
    this.binaryCache.delete(id);
    this.readerCache.delete(id);
    this.customBooks = this.customBooks.filter((b) => b.id !== id);
    this.saveMetadataToStorage();

    if (this.settings.activeBookId === id) {
      this.settings = {...this.settings, activeBookId: BUNDLED_MASTER_BOOK_ID};
      this.saveSettingsToStorage();
    }

    this.lastError = null;
    this.emit();
    return {ok: true};
  }

  public async getBookBinary(id: string): Promise<Uint8Array | null> {
    if (id === BUNDLED_MASTER_BOOK_ID) {
      return getBundledMasterBookBinary();
    }
    const cached = this.binaryCache.get(id);
    if (cached) return cached;

    const loaded = await this.store.get(id);
    if (!loaded) return null;
    this.binaryCache.set(id, loaded);
    return loaded;
  }

  public async getBookReader(id: string): Promise<PolyglotReader | null> {
    if (id === BUNDLED_MASTER_BOOK_ID) {
      return getBundledMasterBookReader();
    }
    const cached = this.readerCache.get(id);
    if (cached) return cached;

    const binary = await this.getBookBinary(id);
    if (!binary) return null;
    const reader = new PolyglotReader(binary);
    this.readerCache.set(id, reader);
    return reader;
  }

  public async getActiveBookPayload(): Promise<ActiveBookPayload> {
    const id = this.settings.activeBookId;
    if (id !== BUNDLED_MASTER_BOOK_ID) {
      const meta = this.customBooks.find((b) => b.id === id);
      const binary = await this.getBookBinary(id);
      if (meta && binary) {
        return {id: meta.id, name: meta.name, binary};
      }
    }
    return {
      id: BUNDLED_MASTER_BOOK_ID,
      name: BUNDLED_MASTER_BOOK_NAME,
      binary: getBundledMasterBookBinary(),
    };
  }

  public async getActiveBookReader(): Promise<PolyglotReader> {
    const id = this.settings.activeBookId;
    if (id !== BUNDLED_MASTER_BOOK_ID) {
      const reader = await this.getBookReader(id);
      if (reader) return reader;
    }
    return getBundledMasterBookReader();
  }
}

let sharedManager: OpeningBookManager | null = null;

export function getSharedOpeningBookManager(): OpeningBookManager {
  if (!sharedManager) {
    sharedManager = new OpeningBookManager();
  }
  return sharedManager;
}
