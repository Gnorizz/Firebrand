/**
 * FIREBRAND Stage 4C — Pure Evaluation, PV Notation, and History Helpers.
 *
 * Zero React, DOM, or browser storage dependencies.
 */

import {ChessGame} from '../game/ChessGame';
import {
  extractPositionKey,
  parseUciMove,
  type IntegrationDiagnostics,
  type IntegrationProgressEvent,
  type IntegrationScore,
} from '../engine/integration';
import {parseFenComponents} from '../notation/FenService';
import type {BoardOrientation, PieceColor, SquareName} from '../types/chess.types';
import type {
  EvaluatedPositionSnapshot,
  EvaluationHistoryEntry,
  EvaluationSource,
  FormattedPvLine,
  PvMoveDisplay,
  WhiteRelativeEvaluation,
} from './analysisTypes';

/**
 * Convert a side-to-move `IntegrationScore` into a consistent White-perspective
 * evaluation record without ever interpreting scores as win probabilities.
 */
export function toWhiteRelativeEvaluation(
  score: IntegrationScore,
  sideToMove: PieceColor,
): WhiteRelativeEvaluation {
  const signForWhite = sideToMove === 'w' ? 1 : -1;

  if (score.kind === 'mate') {
    if (score.moves === 0) {
      const winnerColor: PieceColor = sideToMove === 'w' ? 'b' : 'w';
      const winnerName = winnerColor === 'w' ? 'White' : 'Black';
      const label = winnerColor === 'w' ? '1-0' : '0-1';
      return {
        kind: 'checkmate',
        whiteCp: null,
        whiteMateIn: 0,
        winnerColor,
        label,
        barLabel: label,
        summary: `Checkmate (${winnerName})`,
        favoredColor: winnerColor,
      };
    }

    const whiteMateIn = score.moves * signForWhite;
    const winnerColor: PieceColor = whiteMateIn > 0 ? 'w' : 'b';
    const winnerName = winnerColor === 'w' ? 'White' : 'Black';
    const absMoves = Math.abs(whiteMateIn);
    return {
      kind: 'mate',
      whiteCp: null,
      whiteMateIn,
      winnerColor,
      label: whiteMateIn > 0 ? `+M${absMoves}` : `-M${absMoves}`,
      barLabel: whiteMateIn > 0 ? `M${absMoves}` : `-M${absMoves}`,
      summary: `${winnerName} mates in ${absMoves}`,
      favoredColor: winnerColor,
    };
  }

  const rawWhiteCp = score.value * signForWhite;
  const whiteCp = rawWhiteCp === 0 ? 0 : rawWhiteCp;
  if (whiteCp === 0) {
    return {
      kind: 'centipawns',
      whiteCp: 0,
      whiteMateIn: null,
      winnerColor: null,
      label: '0.00',
      barLabel: '0.0',
      summary: 'Equal (0.00)',
      favoredColor: null,
    };
  }

  const absPawns = Math.abs(whiteCp) / 100;
  const fullPawns = absPawns.toFixed(2);
  const compactPawns = absPawns >= 10 ? absPawns.toFixed(0) : absPawns.toFixed(1);
  const favoredColor: PieceColor = whiteCp > 0 ? 'w' : 'b';
  const favoredName = favoredColor === 'w' ? 'White' : 'Black';
  return {
    kind: 'centipawns',
    whiteCp,
    whiteMateIn: null,
    winnerColor: null,
    label: whiteCp > 0 ? `+${fullPawns}` : `-${fullPawns}`,
    barLabel: whiteCp > 0 ? `+${compactPawns}` : `-${compactPawns}`,
    summary: `${favoredName} +${fullPawns}`,
    favoredColor,
  };
}

/**
 * Compute White's visual fill fraction in [0, 1] for the Evaluation Bar.
 *
 * Uses a bounded hyperbolic-tangent scale strictly as a visual magnitude
 * indicator (NOT a win probability). Non-mate scores remain within [0.04, 0.96]
 * so forced mates (0.0 / 1.0) remain visually distinct even against extreme cp.
 */
export function computeEvaluationBarWhiteFraction(
  whiteEval: WhiteRelativeEvaluation | null,
): number {
  if (!whiteEval) {
    return 0.5;
  }
  if (whiteEval.kind === 'checkmate' || whiteEval.kind === 'mate') {
    return whiteEval.winnerColor === 'w' ? 1 : 0;
  }
  const cp = whiteEval.whiteCp ?? 0;
  if (cp === 0) {
    return 0.5;
  }
  const normalized = 0.5 + 0.46 * Math.tanh(cp / 450);
  return Math.max(0.04, Math.min(0.96, normalized));
}

/**
 * Describe which side of the board is favored from the current orientation.
 */
export function describeOrientationAdvantage(
  whiteEval: WhiteRelativeEvaluation,
  orientation: BoardOrientation,
): 'bottom' | 'top' | 'equal' {
  if (!whiteEval.favoredColor) {
    return 'equal';
  }
  const bottomColor: PieceColor = orientation === 'white' ? 'w' : 'b';
  return whiteEval.favoredColor === bottomColor ? 'bottom' : 'top';
}

/**
 * Convert a UCI PV line into readable SAN moves anchored at `fen`, safely falling
 * back to the original UCI notation if `fen` or any move cannot be converted.
 */
export function formatPvMoves(
  fen: string,
  pvUci: readonly string[],
  depth: number,
): FormattedPvLine {
  if (pvUci.length === 0) {
    return {
      fen,
      depth,
      bestMove: null,
      continuation: [],
      allMoves: [],
      usedFallback: false,
    };
  }

  let game: ChessGame | null = null;
  try {
    game = new ChessGame(fen);
  } catch {
    game = null;
  }

  const parsedStart = parseFenComponents(fen);
  let fallbackMoveNumber = parsedStart?.fullMoveNumber ?? 1;
  let fallbackColor: PieceColor = parsedStart?.activeColor ?? 'w';
  let conversionFailed = game === null;

  const allMoves: PvMoveDisplay[] = [];

  for (let i = 0; i < pvUci.length; i += 1) {
    const rawUci = pvUci[i];
    if (!conversionFailed && game) {
      const currentColor = game.getTurn();
      const currentMoveNum = game.getFullMoveNumber();
      const parsed = parseUciMove(rawUci);
      if (parsed) {
        const res = game.makeMove({
          from: parsed.from as SquareName,
          to: parsed.to as SquareName,
          promotion: parsed.promotion,
        });
        if (res.success && res.move) {
          const prefix =
            currentColor === 'w'
              ? `${currentMoveNum}.`
              : i === 0
                ? `${currentMoveNum}...`
                : '';
          allMoves.push({
            index: i,
            uci: res.move.uci,
            san: res.move.san,
            moveNumber: currentMoveNum,
            color: currentColor,
            movePrefix: prefix,
            notation: res.move.san,
            isFallback: false,
          });
          fallbackMoveNumber = game.getFullMoveNumber();
          fallbackColor = game.getTurn();
          continue;
        }
      }
      conversionFailed = true;
    }

    const prefix =
      fallbackColor === 'w'
        ? `${fallbackMoveNumber}.`
        : i === 0
          ? `${fallbackMoveNumber}...`
          : '';
    allMoves.push({
      index: i,
      uci: rawUci,
      san: null,
      moveNumber: fallbackMoveNumber,
      color: fallbackColor,
      movePrefix: prefix,
      notation: rawUci,
      isFallback: true,
    });
    if (fallbackColor === 'b') {
      fallbackMoveNumber += 1;
      fallbackColor = 'w';
    } else {
      fallbackColor = 'b';
    }
  }

  return {
    fen,
    depth,
    bestMove: allMoves[0] ?? null,
    continuation: allMoves.slice(1),
    allMoves,
    usedFallback: conversionFailed,
  };
}

export function createTimelinePositionKey(ply: number, fen: string): string {
  return `${ply}:${extractPositionKey(fen)}`;
}

export function snapshotFromProgressEvent(params: {
  readonly fen: string;
  readonly ply: number;
  readonly moveNumber: number;
  readonly sideToMove: PieceColor;
  readonly event: IntegrationProgressEvent;
  readonly source: EvaluationSource;
}): EvaluatedPositionSnapshot {
  const {fen, ply, moveNumber, sideToMove, event, source} = params;
  return {
    fen,
    positionKey: extractPositionKey(fen),
    ply,
    moveNumber,
    sideToMove,
    depth: event.depth,
    nodes: event.nodes,
    qNodes: event.qNodes,
    totalNodes: event.totalNodes,
    elapsedMs: event.elapsedMs,
    nodesPerSecond: event.nodesPerSecond,
    ttHits: event.ttStats.hits,
    ttCutoffs: event.ttStats.cutoffs,
    ttStores: event.ttStats.stores,
    ttCollisions: event.ttStats.collisions,
    betaCutoffs: event.betaCutoffs,
    score: event.score,
    whiteEval: toWhiteRelativeEvaluation(event.score, sideToMove),
    pvUci: [...event.pvUci],
    status: 'searching',
    stoppedReason: null,
    isComplete: false,
    isTerminal: false,
    source,
    requestId: event.requestId,
  };
}

export function snapshotFromDiagnostics(params: {
  readonly fen: string;
  readonly ply: number;
  readonly moveNumber: number;
  readonly sideToMove: PieceColor;
  readonly diagnostics: IntegrationDiagnostics;
  readonly requestId: string;
  readonly source: EvaluationSource;
}): EvaluatedPositionSnapshot {
  const {fen, ply, moveNumber, sideToMove, diagnostics, requestId, source} = params;
  return {
    fen,
    positionKey: extractPositionKey(fen),
    ply,
    moveNumber,
    sideToMove,
    depth: diagnostics.completedDepth,
    nodes: diagnostics.nodes,
    qNodes: diagnostics.qNodes,
    totalNodes: diagnostics.totalNodes,
    elapsedMs: diagnostics.elapsedMs,
    nodesPerSecond: diagnostics.nodesPerSecond,
    ttHits: diagnostics.ttStats.hits,
    ttCutoffs: diagnostics.ttStats.cutoffs,
    ttStores: diagnostics.ttStats.stores,
    ttCollisions: diagnostics.ttStats.collisions,
    betaCutoffs: diagnostics.betaCutoffs,
    score: diagnostics.score,
    whiteEval: toWhiteRelativeEvaluation(diagnostics.score, sideToMove),
    pvUci: [...diagnostics.pvUci],
    status: diagnostics.status,
    stoppedReason: diagnostics.stoppedReason,
    isComplete: true,
    isTerminal: diagnostics.isTerminal,
    source,
    requestId,
  };
}

export function evaluationHistoryEntryFromSnapshot(
  snap: EvaluatedPositionSnapshot,
): EvaluationHistoryEntry {
  return {
    id: `${snap.ply}:${snap.positionKey}`,
    fen: snap.fen,
    positionKey: snap.positionKey,
    ply: snap.ply,
    moveNumber: snap.moveNumber,
    sideToMove: snap.sideToMove,
    score: snap.score,
    whiteEval: snap.whiteEval,
    depth: snap.depth,
    source: snap.source,
    requestId: snap.requestId,
  };
}

function isSameScoreValue(a: IntegrationScore, b: IntegrationScore): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'centipawns' && b.kind === 'centipawns') {
    return a.value === b.value;
  }
  if (a.kind === 'mate' && b.kind === 'mate') {
    return a.moves === b.moves;
  }
  return false;
}

/**
 * Record an evaluation history point while strictly preventing duplicates from
 * React re-renders or identical updates, replacing shallower entries for the same
 * `(ply, positionKey)` when a deeper completed search supersedes them.
 */
export function upsertEvaluationHistoryEntry(
  entries: readonly EvaluationHistoryEntry[],
  candidate: EvaluationHistoryEntry,
): readonly EvaluationHistoryEntry[] {
  const idx = entries.findIndex(
    (item) =>
      item.ply === candidate.ply && item.positionKey === candidate.positionKey,
  );

  if (idx >= 0) {
    const existing = entries[idx];
    // Duplicate guard: identical depth, score, and requestId -> no-op (preserve array identity)
    if (
      existing.depth === candidate.depth &&
      existing.source === candidate.source &&
      existing.requestId === candidate.requestId &&
      isSameScoreValue(existing.score, candidate.score)
    ) {
      return entries;
    }
    // Same depth and identical score -> prevent duplicate chatter across re-runs
    if (
      existing.depth === candidate.depth &&
      isSameScoreValue(existing.score, candidate.score)
    ) {
      return entries;
    }
    // Do not downgrade an already deeper evaluation from the same ply unless new is explicit analysis
    if (
      candidate.source === 'gameplay' &&
      existing.source === 'analysis' &&
      existing.depth > candidate.depth
    ) {
      return entries;
    }
    if (candidate.depth < existing.depth && candidate.source === existing.source) {
      return entries;
    }

    const updated = entries.slice();
    updated[idx] = candidate;
    return updated;
  }

  const next = [...entries, candidate];
  next.sort((a, b) => a.ply - b.ply);
  return next;
}

/**
 * Keep only history entries matching the authoritative timeline FEN keys
 * so branching from an earlier move discards orphaned evaluations.
 */
export function pruneHistoryToTimeline(
  entries: readonly EvaluationHistoryEntry[],
  timelineFens: readonly string[],
): readonly EvaluationHistoryEntry[] {
  const next = entries.filter((entry) => {
    const fenAtPly = timelineFens[entry.ply];
    if (!fenAtPly) return false;
    return extractPositionKey(fenAtPly) === entry.positionKey;
  });
  return next.length === entries.length ? entries : next;
}

/**
 * Map a White-relative evaluation onto a signed normalized plotting scale [-1, +1]
 * strictly for rendering the compact evaluation history SVG (not a win probability).
 */
export function scoreToChartRatio(whiteEval: WhiteRelativeEvaluation): number {
  if (whiteEval.kind === 'checkmate' || whiteEval.kind === 'mate') {
    return whiteEval.winnerColor === 'w' ? 1 : -1;
  }
  const cp = whiteEval.whiteCp ?? 0;
  if (cp === 0) return 0;
  return Math.max(-0.92, Math.min(0.92, 0.92 * Math.tanh(cp / 450)));
}
