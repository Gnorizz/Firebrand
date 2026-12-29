/**
 * FIREBRAND Stage 8 — Standalone Engine Identity & Supported UCI Options.
 *
 * Only options that are genuinely implemented by `FirebrandSearchEngine`,
 * `TranspositionTable`, and the native Polyglot opening book subsystem are
 * exposed. Unsupported options (such as Threads, MultiPV, Ponder, or SyzygyPath)
 * are intentionally excluded.
 */

import type {BookSelectionPolicy} from '../book/bookPolicy';
import {DEFAULT_TT_SIZE_BITS} from '../engine/search';

export const STANDALONE_ENGINE_NAME = 'FIREBRAND';
export const STANDALONE_ENGINE_VERSION = '0.4.0-alpha';
export const STANDALONE_ENGINE_ID_NAME = `${STANDALONE_ENGINE_NAME} ${STANDALONE_ENGINE_VERSION}`;
export const STANDALONE_ENGINE_AUTHOR = 'M. Gnorizz';

/**
 * Exact byte footprint per entry in Stage 3 `TranspositionTable`:
 * keyHi (4) + keyLo (4) + depth (1) + score (4) + bound (1) + move (4) + age (2) = 20 bytes.
 */
export const TT_BYTES_PER_ENTRY = 20;
export const MIN_TT_SIZE_BITS = 15; // 32,768 entries (~0.63 MB)
export const MAX_TT_SIZE_BITS = 22; // 4,194,304 entries (~80.0 MB)

export const MIN_HASH_MB = 1;
export const MAX_HASH_MB = 80;
export const DEFAULT_HASH_MB = 3; // maps cleanly to DEFAULT_TT_SIZE_BITS (17 -> ~2.5 MB)

export const MIN_BOOK_DEPTH = 1;
export const MAX_BOOK_DEPTH = 60;
export const DEFAULT_BOOK_DEPTH = 16;

export const MIN_BOOK_WEIGHT = 0;
export const MAX_BOOK_WEIGHT = 65535;
export const DEFAULT_BOOK_MIN_WEIGHT = 1;

export const MIN_BOOK_VARIETY = 0;
export const MAX_BOOK_VARIETY = 10;
export const DEFAULT_BOOK_VARIETY = 3;

export interface StandaloneEngineOptions {
  readonly hashMb: number;
  readonly useTranspositionTable: boolean;
  readonly ownBook: boolean;
  readonly bookFile: string;
  readonly bookDepth: number;
  readonly bookPolicy: BookSelectionPolicy;
  readonly bookMinWeight: number;
  readonly bookVariety: number;
  readonly bookSafetyCheck: boolean;
}

export const DEFAULT_STANDALONE_OPTIONS: StandaloneEngineOptions = {
  hashMb: DEFAULT_HASH_MB,
  useTranspositionTable: true,
  ownBook: false,
  bookFile: '',
  bookDepth: DEFAULT_BOOK_DEPTH,
  bookPolicy: 'weighted',
  bookMinWeight: DEFAULT_BOOK_MIN_WEIGHT,
  bookVariety: DEFAULT_BOOK_VARIETY,
  bookSafetyCheck: true,
};

/** Exact UCI option lines emitted in response to `uci`. */
export const STANDALONE_UCI_OPTION_LINES: readonly string[] = [
  `option name Hash type spin default ${DEFAULT_HASH_MB} min ${MIN_HASH_MB} max ${MAX_HASH_MB}`,
  'option name Clear Hash type button',
  'option name Use Transposition Table type check default true',
  'option name OwnBook type check default false',
  'option name BookFile type string default <empty>',
  `option name BookDepth type spin default ${DEFAULT_BOOK_DEPTH} min ${MIN_BOOK_DEPTH} max ${MAX_BOOK_DEPTH}`,
  'option name BookPolicy type combo default weighted var strongest var weighted var varied',
  `option name BookMinWeight type spin default ${DEFAULT_BOOK_MIN_WEIGHT} min ${MIN_BOOK_WEIGHT} max ${MAX_BOOK_WEIGHT}`,
  `option name BookVariety type spin default ${DEFAULT_BOOK_VARIETY} min ${MIN_BOOK_VARIETY} max ${MAX_BOOK_VARIETY}`,
  'option name BookSafetyCheck type check default true',
];

/**
 * Map a UCI `Hash` size in megabytes (1..80) to the largest power-of-two
 * `TranspositionTable` `sizeBits` (15..22) that fits within that byte budget.
 */
export function hashMbToSizeBits(hashMb: number): number {
  if (!Number.isFinite(hashMb)) {
    return DEFAULT_TT_SIZE_BITS;
  }
  const clampedMb = Math.max(MIN_HASH_MB, Math.min(MAX_HASH_MB, Math.floor(hashMb)));
  const maxEntries = Math.floor((clampedMb * 1024 * 1024) / TT_BYTES_PER_ENTRY);
  const bits = Math.floor(Math.log2(Math.max(1, maxEntries)));
  return Math.max(MIN_TT_SIZE_BITS, Math.min(MAX_TT_SIZE_BITS, bits));
}

/** Exact allocated byte count for a given TT `sizeBits`. */
export function getTtAllocatedBytes(sizeBits: number): number {
  const clampedBits = Math.max(MIN_TT_SIZE_BITS, Math.min(MAX_TT_SIZE_BITS, Math.trunc(sizeBits)));
  return (1 << clampedBits) * TT_BYTES_PER_ENTRY;
}

export const DEFAULT_MOVE_OVERHEAD_MS = 15;
export const DEFAULT_GO_DEPTH = 4;
