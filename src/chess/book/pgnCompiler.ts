/**
 * FIREBRAND — PGN Opening Repertoire to Polyglot Binary Compiler.
 *
 * Compiles PGN move sequences into canonical, sorted, deduplicated Polyglot (.bin)
 * opening books with weights and binary search index integrity.
 */

import {FirebrandCore} from '../engine/core/FirebrandCore';
import {computePolyglotKey} from './polyglotHash';
import {encodePolyglotMove} from './polyglotMove';
import {PolyglotReader} from './polyglotReader';

export interface CompileLineInput {
  readonly uciMoves: string[];
  readonly weight?: number;
}

export interface CompilePgnOptions {
  readonly maxPly?: number;
  readonly defaultWeight?: number;
}

export interface CompiledBookResult {
  readonly binary: Uint8Array;
  readonly entriesCount: number;
  readonly positionsCount: number;
}

interface RawBookRecord {
  key: bigint;
  rawMove: number;
  weight: number;
}

/**
 * Compile an array of move sequences (lines) into a Polyglot .bin Uint8Array.
 */
export function compileLinesToPolyglot(
  lines: readonly CompileLineInput[],
  options: CompilePgnOptions = {},
): CompiledBookResult {
  const maxPly = options.maxPly ?? 30;
  const defaultWeight = options.defaultWeight ?? 100;

  // Map: `${key.toString(16)}_${rawMove}` -> RawBookRecord
  const entryMap = new Map<string, RawBookRecord>();
  const uniqueKeys = new Set<bigint>();

  for (const line of lines) {
    const lineWeight = line.weight ?? defaultWeight;
    const core = FirebrandCore.fromStartPosition();
    const movesToPlay = line.uciMoves.slice(0, maxPly);

    for (let ply = 0; ply < movesToPlay.length; ply += 1) {
      const uci = movesToPlay[ply];
      const key = computePolyglotKey(core.snapshot());

      try {
        const rawMove = encodePolyglotMove(uci);
        const mapKey = `${key.toString(16)}_${rawMove}`;
        const existing = entryMap.get(mapKey);

        if (existing) {
          // Accumulate weight across converging repertoire paths
          existing.weight = Math.min(0xffff, existing.weight + lineWeight);
        } else {
          entryMap.set(mapKey, {
            key,
            rawMove,
            weight: Math.min(0xffff, lineWeight),
          });
        }
        uniqueKeys.add(key);
      } catch {
        // Skip invalid move
        break;
      }

      if (!core.makeUciMove(uci)) {
        break;
      }
    }
  }

  // Convert to array and sort according to Polyglot specification:
  // Strictly ascending by unsigned 64-bit key, descending by weight
  const records = Array.from(entryMap.values());
  records.sort((a, b) => {
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    return b.weight - a.weight;
  });

  // Allocate 16 bytes per entry
  const binary = new Uint8Array(records.length * 16);
  const dataView = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const offset = i * 16;
    dataView.setBigUint64(offset, rec.key, false);
    dataView.setUint16(offset + 8, rec.rawMove, false);
    dataView.setUint16(offset + 10, rec.weight, false);
    dataView.setUint32(offset + 12, 0, false);
  }

  // Verify book integrity
  const reader = new PolyglotReader(binary);
  const validation = reader.validateBook();
  if (!validation.ok) {
    throw new Error(`Polyglot compiler verification failed: ${validation.error}`);
  }

  return {
    binary,
    entriesCount: records.length,
    positionsCount: uniqueKeys.size,
  };
}
