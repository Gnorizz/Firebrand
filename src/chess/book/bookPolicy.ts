/**
 * FIREBRAND — Opening Book Selection Policies and Deterministic PRNG.
 *
 * Implements:
 *   - "strongest": strictly chooses candidate with highest weight (top master move)
 *   - "weighted": chooses candidates randomly proportional to their weights
 *   - "varied": applies temperature flattening to introduce opening variety while respecting weights
 *   - Mulberry32: fast 32-bit deterministic PRNG for reproducible tournament / test runs
 */

import {type BookCandidateMove} from './polyglotReader';

export type BookSelectionPolicy = 'strongest' | 'weighted' | 'varied';

let entropyCounter = 0;

function mix32(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Normalize any numeric seed to a non-zero unsigned 32-bit integer.
 */
export function normalizeSeed(seed: number): number {
  if (!Number.isFinite(seed)) {
    return 0x12345678;
  }
  const normalized = (Math.trunc(seed) >>> 0);
  return normalized === 0 ? 0x12345678 : normalized;
}

/**
 * Deterministically derive an independent non-zero unsigned 32-bit seed from
 * a base seed and arbitrary string/number domain tags (e.g. gameId, side, playerId).
 */
export function deriveSeed(
  baseSeed: number,
  ...tags: readonly (string | number)[]
): number {
  let hash = (0x811c9dc5 ^ normalizeSeed(baseSeed)) >>> 0;
  for (const tag of tags) {
    const str = String(tag);
    for (let i = 0; i < str.length; i += 1) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash ^= 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return normalizeSeed(mix32(hash));
}

/**
 * Generate a fresh non-zero unsigned 32-bit seed using platform CSPRNG entropy
 * when available, with a high-resolution clock + monotonic counter fallback.
 * Never calls Math.random().
 */
export function generateEntropySeed(): number {
  entropyCounter = (entropyCounter + 1) >>> 0;

  const cryptoObj =
    typeof globalThis !== 'undefined' && 'crypto' in globalThis
      ? globalThis.crypto
      : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return normalizeSeed(mix32(buf[0] ^ Math.imul(entropyCounter, 0x9e3779b1)));
  }

  const nowMs = Date.now();
  const perfNow =
    typeof globalThis !== 'undefined' &&
    typeof globalThis.performance?.now === 'function'
      ? Math.floor(globalThis.performance.now() * 1000)
      : 0;
  const mixed =
    mix32(nowMs >>> 0) ^
    mix32(Math.floor(nowMs / 0x100000000) >>> 0) ^
    mix32(perfNow >>> 0) ^
    mix32(Math.imul(entropyCounter, 0x9e3779b1));
  return normalizeSeed(mixed);
}

/**
 * 32-bit Mulberry32 PRNG.
 * Generates uniform floats in [0, 1) from an integer seed.
 */
export function createMulberry32(seed: number): () => number {
  let s = normalizeSeed(seed);
  return function next(): number {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SeededPrng {
  readonly next: () => number;
  getSeed(): number;
  getSteps(): number;
  reseed(seed: number): void;
}

/**
 * Stateful seeded PRNG wrapper so each engine instance advances through its
 * stream across moves instead of resetting every ply.
 */
export function createSeededPrng(seed: number): SeededPrng {
  let currentSeed = normalizeSeed(seed);
  let generator = createMulberry32(currentSeed);
  let steps = 0;

  return {
    next: () => {
      steps += 1;
      return generator();
    },
    getSeed: () => currentSeed,
    getSteps: () => steps,
    reseed: (nextSeed: number) => {
      currentSeed = normalizeSeed(nextSeed);
      generator = createMulberry32(currentSeed);
      steps = 0;
    },
  };
}

/**
 * Select a move from available candidates according to the given policy.
 */
export function selectBookMove(
  candidates: BookCandidateMove[],
  policy: BookSelectionPolicy = 'weighted',
  rng?: () => number,
  variationLevel = 3,
): BookCandidateMove | null {
  if (!candidates || candidates.length === 0) {
    return null;
  }

  if (candidates.length === 1 || policy === 'strongest') {
    return candidates[0];
  }

  const nextRand = rng ?? createMulberry32(generateEntropySeed());

  if (policy === 'weighted') {
    const totalWeight = candidates.reduce((sum, c) => sum + Math.max(1, c.weight), 0);
    const target = nextRand() * totalWeight;
    let running = 0;
    for (const cand of candidates) {
      running += Math.max(1, cand.weight);
      if (running >= target) {
        return cand;
      }
    }
    return candidates[0];
  }

  if (policy === 'varied') {
    // Variation: exponent flatten = 1 / (1 + (variationLevel * 0.4))
    // e.g. level 0: factor 1.0 (exact weights)
    // level 3: factor ~0.45 (moderately flattened)
    // level 8: factor ~0.23 (wide variety across all book entries)
    const exponent = 1.0 / (1.0 + Math.max(0, variationLevel) * 0.4);
    const adjustedWeights = candidates.map((c) => Math.pow(Math.max(1, c.weight), exponent));
    const totalAdjusted = adjustedWeights.reduce((sum, w) => sum + w, 0);

    const target = nextRand() * totalAdjusted;
    let running = 0;
    for (let i = 0; i < candidates.length; i += 1) {
      running += adjustedWeights[i];
      if (running >= target) {
        return candidates[i];
      }
    }
    return candidates[0];
  }

  return candidates[0];
}
