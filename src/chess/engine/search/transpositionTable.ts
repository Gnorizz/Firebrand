/**
 * Typed-array Transposition Table with full 64-bit key collision checking,
 * bound types (EXACT / LOWER / UPPER), search generation/age tracking,
 * ply-relative mate score normalization, and optional owner-scoped static
 * evaluation caching.
 *
 * Safety invariants for static evaluation caching:
 * - Stored strictly in a separate `staticEvalArr` (never mixed with search
 *   bounds, depths, best moves, or mate-score encoding).
 * - Owner-scoped by evaluator object reference identity (`staticEvalOwner`) so
 *   two distinct `Evaluator` instances can never reuse each other's cached
 *   values even if they share the same `id` string.
 * - `storeStaticEval()` NEVER evicts an existing bound entry belonging to a
 *   different position.
 * - Replacing a slot with a different key in `store()` clears the cached static
 *   eval; updating the same key preserves it.
 * - Eval-only slots keep `bound === BoundType.None`, so `probe()` never treats
 *   them as bound hits or move-ordering hits.
 */

import {
  DEFAULT_TT_SIZE_BITS,
  SCORE_MATE_THRESHOLD,
} from './constants';
import {BoundType} from './types';
import type {EncodedMove} from '../core';

/** Sentinel stored in `staticEvalArr` when no static evaluation is cached. */
export const STATIC_EVAL_NONE = -2147483648; // -0x80000000

const INT32_MIN_CACHEABLE = -2147483647;
const INT32_MAX_CACHEABLE = 2147483647;

export interface TTProbeResult {
  readonly hit: boolean;
  readonly keyMatch: boolean;
  readonly depth: number;
  readonly score: number;
  readonly bound: BoundType;
  readonly bestMove: EncodedMove;
  readonly age: number;
}

/** Normalize a mate score to be ply-independent when writing into the TT. */
export function encodeMateScoreForTT(score: number, ply: number): number {
  if (score >= SCORE_MATE_THRESHOLD) return score + ply;
  if (score <= -SCORE_MATE_THRESHOLD) return score - ply;
  return score;
}

/** Restore a mate score back to the current search ply when reading from the TT. */
export function decodeMateScoreFromTT(score: number, ply: number): number {
  if (score >= SCORE_MATE_THRESHOLD) return score - ply;
  if (score <= -SCORE_MATE_THRESHOLD) return score + ply;
  return score;
}

export class TranspositionTable {
  private readonly size: number;
  private readonly mask: number;
  private readonly keyHi: Uint32Array;
  private readonly keyLo: Uint32Array;
  private readonly depthArr: Int8Array;
  private readonly scoreArr: Int32Array;
  private readonly boundArr: Uint8Array;
  private readonly moveArr: Int32Array;
  private readonly ageArr: Uint16Array;
  private readonly staticEvalArr: Int32Array;
  private staticEvalOwner: object | null = null;
  private generation = 1;

  public hits = 0;
  public cutoffs = 0;
  public stores = 0;
  public collisions = 0;

  constructor(sizeBits: number = DEFAULT_TT_SIZE_BITS) {
    const clampedBits = Math.max(4, Math.min(22, Math.trunc(sizeBits)));
    this.size = 1 << clampedBits;
    this.mask = this.size - 1;
    this.keyHi = new Uint32Array(this.size);
    this.keyLo = new Uint32Array(this.size);
    this.depthArr = new Int8Array(this.size);
    this.scoreArr = new Int32Array(this.size);
    this.boundArr = new Uint8Array(this.size);
    this.moveArr = new Int32Array(this.size);
    this.ageArr = new Uint16Array(this.size);
    this.staticEvalArr = new Int32Array(this.size);
    this.depthArr.fill(-1);
    this.staticEvalArr.fill(STATIC_EVAL_NONE);
  }

  public getCapacity(): number {
    return this.size;
  }

  public clear(): void {
    this.keyHi.fill(0);
    this.keyLo.fill(0);
    this.depthArr.fill(-1);
    this.scoreArr.fill(0);
    this.boundArr.fill(BoundType.None);
    this.moveArr.fill(0);
    this.ageArr.fill(0);
    this.staticEvalArr.fill(STATIC_EVAL_NONE);
    this.staticEvalOwner = null;
    this.generation = 1;
    this.resetStats();
  }

  public resetStats(): void {
    this.hits = 0;
    this.cutoffs = 0;
    this.stores = 0;
    this.collisions = 0;
  }

  public nextGeneration(): void {
    this.generation = (this.generation + 1) & 0xffff;
    if (this.generation === 0) {
      this.generation = 1;
    }
  }

  public getGeneration(): number {
    return this.generation;
  }

  /**
   * Bind the static evaluation cache to a specific evaluator instance by
   * reference identity. If the evaluator instance changed, clears ONLY the
   * cached static evaluations while preserving search bounds and best moves.
   */
  public bindStaticEvalOwner(owner: object): void {
    if (this.staticEvalOwner === owner) {
      return;
    }
    this.staticEvalArr.fill(STATIC_EVAL_NONE);
    this.staticEvalOwner = owner;
  }

  public getStaticEvalOwner(): object | null {
    return this.staticEvalOwner;
  }

  /**
   * Probe cached static evaluation for the exact 64-bit key `(hi, lo)`.
   * Returns `STATIC_EVAL_NONE` on a miss. Zero heap allocations.
   */
  public probeStaticEval(hi: number, lo: number): number {
    const idx = lo & this.mask;
    const cached = this.staticEvalArr[idx];
    if (cached === STATIC_EVAL_NONE) {
      return STATIC_EVAL_NONE;
    }
    if (this.keyHi[idx] !== (hi >>> 0) || this.keyLo[idx] !== (lo >>> 0)) {
      return STATIC_EVAL_NONE;
    }
    return cached;
  }

  /**
   * Store a static evaluation for `(hi, lo)` ONLY if the slot is empty or
   * already holds the exact same 64-bit key. Never evicts an existing bound
   * entry belonging to another position.
   */
  public storeStaticEval(hi: number, lo: number, evalScore: number): void {
    if (
      !Number.isInteger(evalScore) ||
      evalScore < INT32_MIN_CACHEABLE ||
      evalScore > INT32_MAX_CACHEABLE
    ) {
      return;
    }
    const uHi = hi >>> 0;
    const uLo = lo >>> 0;
    const idx = uLo & this.mask;
    const existingBound = this.boundArr[idx] as BoundType;
    const existingEval = this.staticEvalArr[idx];

    if (existingBound === BoundType.None && existingEval === STATIC_EVAL_NONE) {
      // Completely empty slot: record key + eval-only entry (bound stays None)
      this.keyHi[idx] = uHi;
      this.keyLo[idx] = uLo;
      this.staticEvalArr[idx] = evalScore;
      this.ageArr[idx] = this.generation;
      return;
    }

    if (this.keyHi[idx] === uHi && this.keyLo[idx] === uLo) {
      // Same position: populate/refresh static eval without touching bounds/depth/move
      this.staticEvalArr[idx] = evalScore;
    }
  }

  /**
   * Store a position entry with replacement favoring:
   * 1. Empty slots
   * 2. Stale entries from older search generations
   * 3. Same-position entries of equal or shallower depth
   * 4. Greater or equal depth entries (preserving an existing best move if new one is 0)
   */
  public store(
    hi: number,
    lo: number,
    depth: number,
    score: number,
    bound: BoundType,
    bestMove: EncodedMove,
    ply: number,
  ): void {
    const uHi = hi >>> 0;
    const uLo = lo >>> 0;
    const idx = uLo & this.mask;
    const existingBound = this.boundArr[idx] as BoundType;
    const existingEval = this.staticEvalArr[idx];
    const hasKey = existingBound !== BoundType.None || existingEval !== STATIC_EVAL_NONE;
    const sameKey =
      hasKey && this.keyHi[idx] === uHi && this.keyLo[idx] === uLo;

    const occupiedByOther = existingBound !== BoundType.None && !sameKey;
    const shouldReplace =
      existingBound === BoundType.None ||
      this.ageArr[idx] !== this.generation ||
      (sameKey && depth >= this.depthArr[idx]) ||
      (occupiedByOther && depth >= this.depthArr[idx]);

    if (!shouldReplace) {
      return;
    }

    if (occupiedByOther) {
      this.collisions += 1;
    }

    const preservedMove =
      sameKey && bestMove === 0 ? this.moveArr[idx] : bestMove;
    const preservedStaticEval = sameKey ? existingEval : STATIC_EVAL_NONE;

    this.keyHi[idx] = uHi;
    this.keyLo[idx] = uLo;
    this.depthArr[idx] = depth;
    this.scoreArr[idx] = encodeMateScoreForTT(score, ply);
    this.boundArr[idx] = bound;
    this.moveArr[idx] = preservedMove;
    this.ageArr[idx] = this.generation;
    this.staticEvalArr[idx] = preservedStaticEval;
    this.stores += 1;
  }

  /** Probe the table, verifying the FULL 64-bit stored key before trusting any entry. */
  public probe(hi: number, lo: number, ply: number): TTProbeResult {
    const idx = lo & this.mask;
    const bound = this.boundArr[idx] as BoundType;

    if (bound === BoundType.None) {
      return {
        hit: false,
        keyMatch: false,
        depth: -1,
        score: 0,
        bound: BoundType.None,
        bestMove: 0,
        age: 0,
      };
    }

    const keyMatch =
      this.keyHi[idx] === (hi >>> 0) && this.keyLo[idx] === (lo >>> 0);

    if (!keyMatch) {
      return {
        hit: false,
        keyMatch: false,
        depth: -1,
        score: 0,
        bound: BoundType.None,
        bestMove: 0,
        age: 0,
      };
    }

    this.hits += 1;
    return {
      hit: true,
      keyMatch: true,
      depth: this.depthArr[idx],
      score: decodeMateScoreFromTT(this.scoreArr[idx], ply),
      bound,
      bestMove: this.moveArr[idx],
      age: this.ageArr[idx],
    };
  }
}
