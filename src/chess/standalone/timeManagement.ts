/**
 * FIREBRAND Stage 8 — Standalone Search Limit & Time Management.
 *
 * Translates parsed UCI `go` parameters into Stage 3 `SearchLimits`.
 * Guarantees valid, non-negative bounds and keeps a small safety margin
 * so clocks do not flag on stdio/IPC overhead.
 */

import {CoreColor} from '../engine/core';
import {MAX_SEARCH_DEPTH, type SearchLimits} from '../engine/search';
import {DEFAULT_GO_DEPTH, DEFAULT_MOVE_OVERHEAD_MS} from './standaloneConstants';
import type {ParsedGoParams} from './uciCommandParser';

/**
 * Compute a safe wall-clock thinking budget (in milliseconds) from UCI
 * clock parameters for the side currently to move.
 */
export function allocateClockTimeMs(
  remainingMs: number,
  incrementMs: number,
  movesToGo?: number,
): number {
  const safeRemaining = Math.max(0, Math.floor(remainingMs));
  const safeInc = Math.max(0, Math.floor(incrementMs));
  if (safeRemaining <= 1) {
    return 1;
  }

  const overhead = Math.min(DEFAULT_MOVE_OVERHEAD_MS, Math.floor(safeRemaining / 2));
  const usable = Math.max(1, safeRemaining - overhead);

  const divisor =
    movesToGo !== undefined && movesToGo > 0
      ? Math.max(1, Math.min(60, Math.floor(movesToGo)))
      : 30;

  let budget = Math.floor(usable / divisor) + Math.floor(safeInc * 0.8);
  // Never exceed 80% of usable remaining time in a single move
  const maxSingleMove = Math.max(1, Math.floor(usable * 0.8));
  budget = Math.max(1, Math.min(budget, maxSingleMove));
  return budget;
}

/**
 * Convert UCI `go` parameters and side to move into Stage 3 `SearchLimits`.
 */
export function resolveGoSearchLimits(
  params: ParsedGoParams,
  sideToMove: CoreColor,
): SearchLimits {
  if (params.infinite) {
    return {maxDepth: MAX_SEARCH_DEPTH};
  }

  let maxDepth: number | undefined;
  let maxNodes: number | undefined;
  let maxTimeMs: number | undefined;

  if (params.depth !== undefined) {
    maxDepth = Math.max(1, Math.min(MAX_SEARCH_DEPTH, params.depth));
  }
  if (params.nodes !== undefined) {
    maxNodes = Math.max(1, params.nodes);
  }
  if (params.movetime !== undefined) {
    maxTimeMs = Math.max(1, params.movetime);
  } else {
    const remaining =
      sideToMove === CoreColor.White ? params.wtime : params.btime;
    const inc =
      sideToMove === CoreColor.White ? (params.winc ?? 0) : (params.binc ?? 0);
    if (remaining !== undefined) {
      maxTimeMs = allocateClockTimeMs(remaining, inc, params.movestogo);
    }
  }

  if (maxDepth === undefined && maxNodes === undefined && maxTimeMs === undefined) {
    return {maxDepth: DEFAULT_GO_DEPTH};
  }

  return {
    ...(maxDepth !== undefined ? {maxDepth} : {}),
    ...(maxNodes !== undefined ? {maxNodes} : {}),
    ...(maxTimeMs !== undefined ? {maxTimeMs} : {}),
  };
}
