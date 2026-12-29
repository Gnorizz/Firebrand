/**
 * FIREBRAND — Polyglot Binary Opening Book Reader.
 *
 * Implements high-performance binary search over 16-byte Polyglot entries:
 *   Offset 0..7:   key (uint64 big-endian)
 *   Offset 8..9:   raw move (uint16 big-endian)
 *   Offset 10..11: weight (uint16 big-endian)
 *   Offset 12..15: learn (uint32 big-endian)
 *
 * Pure TypeScript, zero external dependencies, works across Node.js and browser workers.
 */

import {serializePositionToFen, type EnginePosition} from '../engine/core';
import {FirebrandCore} from '../engine/core/FirebrandCore';
import {computePolyglotKey} from './polyglotHash';
import {decodePolyglotMove} from './polyglotMove';

export interface PolyglotEntry {
  readonly key: bigint;
  readonly rawMove: number;
  readonly weight: number;
  readonly learn: number;
}

export interface BookCandidateMove {
  readonly uci: string;
  readonly weight: number;
  readonly percentage: number;
  readonly rawMove: number;
  readonly learn: number;
}

export class PolyglotReader {
  private readonly dataView: DataView;
  private readonly totalEntries: number;

  constructor(bufferOrArray: ArrayBuffer | Uint8Array) {
    if (bufferOrArray instanceof Uint8Array) {
      this.dataView = new DataView(
        bufferOrArray.buffer,
        bufferOrArray.byteOffset,
        bufferOrArray.byteLength,
      );
    } else {
      this.dataView = new DataView(bufferOrArray);
    }

    if (this.dataView.byteLength % 16 !== 0) {
      throw new RangeError(
        `Invalid Polyglot book length ${this.dataView.byteLength}: must be a multiple of 16 bytes.`,
      );
    }

    this.totalEntries = this.dataView.byteLength / 16;
  }

  /** Total number of 16-byte entries in the book. */
  public get size(): number {
    return this.totalEntries;
  }

  /** Read a single entry at index [0..totalEntries - 1]. */
  public getEntry(index: number): PolyglotEntry {
    if (index < 0 || index >= this.totalEntries) {
      throw new RangeError(`Entry index ${index} out of bounds (size=${this.totalEntries})`);
    }
    const offset = index * 16;
    const key = this.dataView.getBigUint64(offset, false);
    const rawMove = this.dataView.getUint16(offset + 8, false);
    const weight = this.dataView.getUint16(offset + 10, false);
    const learn = this.dataView.getUint32(offset + 12, false);

    return {key, rawMove, weight, learn};
  }

  /** Read only the 64-bit key of entry at `index`. */
  private getKey(index: number): bigint {
    return this.dataView.getBigUint64(index * 16, false);
  }

  /**
   * Find all contiguous entries matching `key` using unsigned binary search.
   * Returns empty array if position is not found in book.
   */
  public findEntries(key: bigint, minWeight = 1): PolyglotEntry[] {
    if (this.totalEntries === 0) {
      return [];
    }

    let low = 0;
    let high = this.totalEntries - 1;
    let matchIndex = -1;

    while (low <= high) {
      const mid = (low + high) >>> 1;
      const midKey = this.getKey(mid);

      if (midKey === key) {
        matchIndex = mid;
        break;
      } else if (midKey < key) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (matchIndex === -1) {
      return [];
    }

    // Expand backwards to first matching key
    let first = matchIndex;
    while (first > 0 && this.getKey(first - 1) === key) {
      first -= 1;
    }

    // Expand forwards to last matching key
    let last = matchIndex;
    while (last < this.totalEntries - 1 && this.getKey(last + 1) === key) {
      last += 1;
    }

    const results: PolyglotEntry[] = [];
    for (let i = first; i <= last; i += 1) {
      const entry = this.getEntry(i);
      if (entry.weight >= minWeight) {
        results.push(entry);
      }
    }

    return results;
  }

  /**
   * Query book candidates for the given position.
   * Verifies each decoded move against strictly legal moves in `posOrCore`.
   */
  public getCandidates(
    posOrCore: EnginePosition | FirebrandCore,
    minWeight = 1,
  ): BookCandidateMove[] {
    const core =
      posOrCore instanceof FirebrandCore
        ? posOrCore
        : FirebrandCore.fromFen(serializePositionToFen(posOrCore));

    const key = computePolyglotKey(
      posOrCore instanceof FirebrandCore ? posOrCore.snapshot() : posOrCore,
    );
    const rawEntries = this.findEntries(key, minWeight);

    if (rawEntries.length === 0) {
      return [];
    }

    const legalUcis = core.getLegalMovesUci();
    const validMoves: {entry: PolyglotEntry; uci: string}[] = [];
    let totalWeight = 0;

    for (let i = 0; i < rawEntries.length; i += 1) {
      const entry = rawEntries[i];
      const decoded = decodePolyglotMove(entry.rawMove, core);
      if (decoded && legalUcis.includes(decoded.uci)) {
        // Prevent duplicates if book has multiple entries for same move
        if (!validMoves.some((m) => m.uci === decoded.uci)) {
          validMoves.push({entry, uci: decoded.uci});
          totalWeight += entry.weight;
        }
      }
    }

    if (validMoves.length === 0) {
      return [];
    }

    // Sort descending by weight
    validMoves.sort((a, b) => b.entry.weight - a.entry.weight);

    return validMoves.map(({entry, uci}) => {
      const percentage =
        totalWeight > 0
          ? Math.round((entry.weight / totalWeight) * 1000) / 10
          : 0;
      return {
        uci,
        weight: entry.weight,
        percentage,
        rawMove: entry.rawMove,
        learn: entry.learn,
      };
    });
  }

  /** Validate whether book is sorted and structurally sound. */
  public validateBook(): {ok: boolean; entries: number; error?: string} {
    if (this.totalEntries === 0) {
      return {ok: true, entries: 0};
    }

    let prevKey = this.getKey(0);
    for (let i = 1; i < this.totalEntries; i += 1) {
      const currentKey = this.getKey(i);
      if (currentKey < prevKey) {
        return {
          ok: false,
          entries: this.totalEntries,
          error: `Book is not sorted at entry index ${i}: prev key 0x${prevKey.toString(16)} > current key 0x${currentKey.toString(16)}`,
        };
      }
      prevKey = currentKey;
    }

    return {ok: true, entries: this.totalEntries};
  }
}
