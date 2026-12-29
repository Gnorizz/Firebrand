/**
 * Perft (Performance Test) and Divide-Perft diagnostics for FIREBRAND Core.
 *
 * Preallocates move buffers per ply so inner loops avoid heap allocations while
 * verifying every legal transition via makeMove / unmakeMove.
 */

import {isInCheck} from './attacks';
import {makeMove, unmakeMove} from './makeMove';
import {generatePseudoLegalMovesInto} from './movegen';
import {moveToUci} from './squares';
import type {DivideEntry, DivideResult, PerftResult} from './types';
import type {EnginePosition} from './position';

const MAX_MOVES_PER_POSITION = 256;

function nowMs(): number {
  if (
    typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
  ) {
    return performance.now();
  }
  return Date.now();
}

function perftRecursive(
  pos: EnginePosition,
  depth: number,
  buffers: Int32Array[],
): number {
  if (depth <= 0) {
    return 1;
  }

  const moves = buffers[depth];
  const count = generatePseudoLegalMovesInto(pos, moves);
  const mover = pos.sideToMove;
  let nodes = 0;

  if (depth === 1) {
    for (let i = 0; i < count; i += 1) {
      makeMove(pos, moves[i]);
      if (!isInCheck(pos, mover)) {
        nodes += 1;
      }
      unmakeMove(pos);
    }
    return nodes;
  }

  for (let i = 0; i < count; i += 1) {
    makeMove(pos, moves[i]);
    if (!isInCheck(pos, mover)) {
      nodes += perftRecursive(pos, depth - 1, buffers);
    }
    unmakeMove(pos);
  }

  return nodes;
}

/**
 * Count leaf nodes at exact `depth` legal plies from `pos`.
 * Guarantees `pos` is restored to its exact prior state when finished.
 */
export function perft(pos: EnginePosition, depth: number): PerftResult {
  if (!Number.isInteger(depth) || depth < 0) {
    throw new RangeError(`Perft depth must be a non-negative integer, got ${depth}.`);
  }

  const start = nowMs();
  const working = pos.clone();
  const buffers: Int32Array[] = [];
  for (let d = 0; d <= depth; d += 1) {
    buffers.push(new Int32Array(MAX_MOVES_PER_POSITION));
  }

  const nodes = depth === 0 ? 1 : perftRecursive(working, depth, buffers);
  return {
    depth,
    nodes,
    elapsedMs: nowMs() - start,
  };
}

/**
 * Compute perft node counts broken down by each legal root move.
 * Sorted alphabetically by UCI notation for deterministic diagnostics.
 */
export function dividePerft(pos: EnginePosition, depth: number): DivideResult {
  if (!Number.isInteger(depth) || depth < 1) {
    throw new RangeError(`Divide depth must be an integer >= 1, got ${depth}.`);
  }

  const start = nowMs();
  const working = pos.clone();
  const rootMoves = new Int32Array(MAX_MOVES_PER_POSITION);
  const rootCount = generatePseudoLegalMovesInto(working, rootMoves);
  const mover = working.sideToMove;

  const buffers: Int32Array[] = [];
  for (let d = 0; d <= depth - 1; d += 1) {
    buffers.push(new Int32Array(MAX_MOVES_PER_POSITION));
  }

  const entries: DivideEntry[] = [];
  let totalNodes = 0;

  for (let i = 0; i < rootCount; i += 1) {
    const move = rootMoves[i];
    makeMove(working, move);
    if (!isInCheck(working, mover)) {
      const nodes =
        depth === 1 ? 1 : perftRecursive(working, depth - 1, buffers);
      totalNodes += nodes;
      entries.push({
        move,
        uci: moveToUci(move),
        nodes,
      });
    }
    unmakeMove(working);
  }

  entries.sort((a, b) => a.uci.localeCompare(b.uci));

  return {
    depth,
    totalNodes,
    entries,
    elapsedMs: nowMs() - start,
  };
}
