/**
 * FIREBRAND Stage 6 — Pure Variation Exploration, Evaluation Swings, Coverage & Export Helpers.
 *
 * Strictly pure TypeScript (no React, DOM, or localStorage dependencies).
 */

import {parseUciMove} from '../engine/integration';
import {ChessGame} from '../game/ChessGame';
import {parseFenComponents} from '../notation/FenService';
import {exportGamePgn} from '../notation/PgnService';
import type {
  GameMetadata,
  MoveInput,
  MoveRecord,
  PieceColor,
  PromotionPieceType,
  SquareName,
} from '../types/chess.types';
import type {
  ActiveVariationExploration,
  AnalyzedPlyRecord,
  EvaluationSwingRecord,
  GameAnalysisCompletionStatus,
  GameAnalysisSessionRecord,
  MultiPvCapabilityInfo,
  VariationLineRecord,
  VariationMoveNode,
  WhiteRelativeEvaluation,
} from './analysisTypes';

export const MODERATE_SWING_CP_THRESHOLD = 100;
export const MAJOR_SWING_CP_THRESHOLD = 200;

export const FIREBRAND_MULTI_PV_CAPABILITY: MultiPvCapabilityInfo = {
  supported: false,
  activePvCount: 1,
  title: 'Multi-PV: Single Line Active (Multi-PV = 1)',
  detail:
    'The Stage 3 search engine computes and stores a single principal variation per search. Simultaneous Multi-PV > 1 is not implemented and is never simulated by running hidden duplicate searches.',
  technicalProposal:
    'Future implementation: extend Stage 3 SearchRunner iterative deepening at ply 0 to track top-K root candidate lines via aspiration re-searches with an excluded-moves set per PV index.',
};

export interface DiagnosticMetricGuideItem {
  readonly key: string;
  readonly label: string;
  readonly description: string;
}

export const DIAGNOSTIC_METRIC_GUIDE: readonly DiagnosticMetricGuideItem[] = [
  {
    key: 'depth',
    label: 'Search Depth',
    description:
      'Completed full iterative-deepening plies. Deeper searches inspect longer forcing sequences before quiescence.',
  },
  {
    key: 'nodes',
    label: 'Main & Quiescence Nodes',
    description:
      'Main alpha-beta nodes explore full legal trees; Q-nodes extend captures and check evasions at leaf positions to avoid horizon tactics.',
  },
  {
    key: 'nps',
    label: 'NPS (Nodes / sec)',
    description:
      'Worker throughput across main and quiescence search. Hardware and JS JIT warm-up affect NPS alongside position complexity.',
  },
  {
    key: 'tt',
    label: 'Transposition Table',
    description:
      'Hits reuse stored evaluations or bounds for identical Zobrist keys; cutoffs prune subtrees safely within 50-move draw bounds.',
  },
];

export const UNSUPPORTED_DIAGNOSTICS_LIST: readonly string[] = [
  'Selective depth (seldepth) — Stage 3 does not track maximum quiescence depth reached per search.',
  'Hash saturation (hashfull per mille) — TT exposes hits, cutoffs, stores, and collisions only.',
  'Syzygy / Endgame tablebase hits — No tablebase probing exists.',
  'Win probability, accuracy %, or engine confidence — Evaluates strictly in White-relative centipawns and mate distance.',
  'Multi-PV > 1 simultaneous root lines — Single PV is active per search.',
];

export function buildVariationNodesFromUci(
  anchorFen: string,
  pvUci: readonly string[],
): VariationMoveNode[] {
  let game: ChessGame;
  try {
    game = new ChessGame(anchorFen);
  } catch {
    return [];
  }

  const nodes: VariationMoveNode[] = [];
  for (let i = 0; i < pvUci.length; i += 1) {
    const parsed = parseUciMove(pvUci[i]);
    if (!parsed) break;
    const res = game.makeMove({
      from: parsed.from as SquareName,
      to: parsed.to as SquareName,
      promotion: parsed.promotion,
    });
    if (!res.success || !res.move) break;
    nodes.push({
      id: `var-${i + 1}-${res.move.uci}`,
      plyOffset: i + 1,
      moveNumber: res.move.moveNumber,
      color: res.move.color,
      uci: res.move.uci,
      san: res.move.san,
      fenAfter: res.move.fenAfter,
      from: res.move.from,
      to: res.move.to,
      promotion: res.move.promotion,
    });
  }
  return nodes;
}

export function getVariationFenAtCursor(
  anchorFen: string,
  moves: readonly VariationMoveNode[],
  cursorIndex: number,
): string {
  const clamped = Math.max(0, Math.min(cursorIndex, moves.length));
  if (clamped === 0) return anchorFen;
  return moves[clamped - 1]?.fenAfter ?? anchorFen;
}

export function applyMoveToActiveVariation(
  variation: ActiveVariationExploration,
  input: MoveInput,
): {
  ok: true;
  nextVariation: ActiveVariationExploration;
  move: VariationMoveNode;
} | {
  ok: false;
  error: string;
} {
  const baseFen = getVariationFenAtCursor(
    variation.anchorFen,
    variation.moves,
    variation.cursorIndex,
  );
  let game: ChessGame;
  try {
    game = new ChessGame(baseFen);
  } catch {
    return {ok: false, error: 'Invalid variation anchor position.'};
  }

  const moveRes = game.makeMove(input);
  if (!moveRes.success || !moveRes.move) {
    return {ok: false, error: moveRes.error ?? 'Illegal move in variation.'};
  }

  const prefix = variation.moves.slice(0, variation.cursorIndex);
  const nextOffset = prefix.length + 1;
  const newNode: VariationMoveNode = {
    id: `var-${nextOffset}-${moveRes.move.uci}`,
    plyOffset: nextOffset,
    moveNumber: moveRes.move.moveNumber,
    color: moveRes.move.color,
    uci: moveRes.move.uci,
    san: moveRes.move.san,
    fenAfter: moveRes.move.fenAfter,
    from: moveRes.move.from,
    to: moveRes.move.to,
    promotion: moveRes.move.promotion as PromotionPieceType | undefined,
  };

  const nextMoves = [...prefix, newNode];
  return {
    ok: true,
    move: newNode,
    nextVariation: {
      ...variation,
      origin: 'manual_exploration',
      moves: nextMoves,
      cursorIndex: nextMoves.length,
      currentFen: newNode.fenAfter,
      snapshot: null,
    },
  };
}

export function formatVariationMovesText(
  moves: readonly VariationMoveNode[],
): string {
  if (moves.length === 0) return 'Anchor position (0 variation moves)';
  const parts: string[] = [];
  for (let i = 0; i < moves.length; i += 1) {
    const m = moves[i];
    if (m.color === 'w') {
      parts.push(`${m.moveNumber}.${m.san}`);
    } else if (i === 0) {
      parts.push(`${m.moveNumber}...${m.san}`);
    } else {
      parts.push(m.san);
    }
  }
  return parts.join(' ');
}

export function buildBaselinePliesFromTimeline(params: {
  startingFen: string;
  moves: readonly MoveRecord[];
}): AnalyzedPlyRecord[] {
  const plies: AnalyzedPlyRecord[] = [];
  const startParts = parseFenComponents(params.startingFen);
  const startColor: PieceColor = startParts?.activeColor ?? 'w';
  const startMoveNum = startParts?.fullMoveNumber ?? 1;

  const checkTerminal = (fen: string): boolean => {
    try {
      const g = new ChessGame(fen);
      return g.getStatus().isGameOver;
    } catch {
      return false;
    }
  };

  const isStartTerm = checkTerminal(params.startingFen);
  plies.push({
    ply: 0,
    moveNumber: startMoveNum,
    sideToMove: startColor,
    fen: params.startingFen,
    positionKey: params.startingFen.split(/\s+/).slice(0, 4).join(' '),
    moveSanPlayed: null,
    moveUciPlayed: null,
    status: isStartTerm ? 'terminal' : 'not_analyzed',
    snapshot: null,
    errorMessage: null,
    analyzedAt: null,
  });

  for (const mv of params.moves) {
    const fen = mv.fenAfter;
    const parts = parseFenComponents(fen);
    const isTerm = checkTerminal(fen);
    plies.push({
      ply: mv.ply,
      moveNumber: parts?.fullMoveNumber ?? mv.moveNumber,
      sideToMove: parts?.activeColor ?? (mv.color === 'w' ? 'b' : 'w'),
      fen,
      positionKey: fen.split(/\s+/).slice(0, 4).join(' '),
      moveSanPlayed: mv.san,
      moveUciPlayed: mv.uci,
      status: isTerm ? 'terminal' : 'not_analyzed',
      snapshot: null,
      errorMessage: null,
      analyzedAt: null,
    });
  }

  return plies;
}

/**
 * Derive consecutive evaluation changes strictly from genuinely analyzed
 * adjacent plies. Never estimates unsearched plies or converts cp to win %.
 */
export function computeEvaluationSwings(
  plies: readonly AnalyzedPlyRecord[],
): EvaluationSwingRecord[] {
  const swings: EvaluationSwingRecord[] = [];

  for (let i = 1; i < plies.length; i += 1) {
    const before = plies[i - 1];
    const after = plies[i];
    if (!before.snapshot || !after.snapshot) continue;
    if (
      (!before.snapshot.isComplete && before.snapshot.depth < 1) ||
      (!after.snapshot.isComplete && after.snapshot.depth < 1)
    ) {
      continue;
    }

    const beforeEval: WhiteRelativeEvaluation = before.snapshot.whiteEval;
    const afterEval: WhiteRelativeEvaluation = after.snapshot.whiteEval;
    const movedColor = before.sideToMove;
    const moverName = movedColor === 'w' ? 'White' : 'Black';
    const moveLabel = after.moveSanPlayed
      ? `${before.moveNumber}${movedColor === 'w' ? '.' : '...'}${after.moveSanPlayed}`
      : `Ply ${after.ply}`;

    if (beforeEval.kind === 'centipawns' && afterEval.kind === 'centipawns') {
      const beforeCp = beforeEval.whiteCp ?? 0;
      const afterCp = afterEval.whiteCp ?? 0;
      const whiteCpDelta = afterCp - beforeCp;
      const absCpDelta = Math.abs(whiteCpDelta);
      if (absCpDelta < MODERATE_SWING_CP_THRESHOLD) {
        continue;
      }

      const moverCpChange = movedColor === 'w' ? whiteCpDelta : -whiteCpDelta;
      const kind =
        absCpDelta >= MAJOR_SWING_CP_THRESHOLD ? 'major_swing' : 'moderate_shift';
      const deltaPawns = (absCpDelta / 100).toFixed(2);
      const directionText =
        moverCpChange < 0
          ? `${moverName} evaluation dropped by ${deltaPawns} pawns`
          : `${moverName} evaluation improved by ${deltaPawns} pawns`;

      swings.push({
        id: `swing-${before.ply}-${after.ply}`,
        fromPly: before.ply,
        toPly: after.ply,
        moveNumber: before.moveNumber,
        movedColor,
        moveSan: after.moveSanPlayed,
        beforeEval,
        afterEval,
        whiteCpDelta,
        absCpDelta,
        moverCpChange,
        kind,
        explanation: `${moveLabel}: ${beforeEval.label} → ${afterEval.label} (${directionText})`,
      });
      continue;
    }

    // Mate-state transition check (only flag if winner changed or mate entered/exited)
    const beforeWinner =
      beforeEval.kind === 'mate' || beforeEval.kind === 'checkmate'
        ? beforeEval.winnerColor
        : null;
    const afterWinner =
      afterEval.kind === 'mate' || afterEval.kind === 'checkmate'
        ? afterEval.winnerColor
        : null;

    if (beforeEval.kind !== afterEval.kind || beforeWinner !== afterWinner) {
      swings.push({
        id: `swing-${before.ply}-${after.ply}`,
        fromPly: before.ply,
        toPly: after.ply,
        moveNumber: before.moveNumber,
        movedColor,
        moveSan: after.moveSanPlayed,
        beforeEval,
        afterEval,
        whiteCpDelta: null,
        absCpDelta: null,
        moverCpChange: null,
        kind: 'mate_change',
        explanation: `${moveLabel}: Evaluation shifted ${beforeEval.label} → ${afterEval.label}`,
      });
    }
  }

  return swings;
}

export function deriveBatchCompletionStatus(
  plies: readonly AnalyzedPlyRecord[],
  isAnalyzingGame: boolean,
  stoppedByUser: boolean,
): GameAnalysisCompletionStatus {
  if (isAnalyzingGame) {
    return 'in_progress';
  }
  if (plies.length === 0) {
    return 'not_started';
  }

  const hasFailed = plies.some((p) => p.status === 'failed');
  const hasInterrupted = plies.some((p) => p.status === 'interrupted');
  const analyzedCount = plies.filter((p) => p.status === 'analyzed').length;
  const inspectedTerminalCount = plies.filter(
    (p) => p.status === 'terminal' && p.snapshot !== null,
  ).length;
  const unresolvedCount = plies.filter(
    (p) => p.status !== 'analyzed' && p.status !== 'terminal',
  ).length;

  if (analyzedCount === 0 && inspectedTerminalCount === 0 && !hasFailed && !hasInterrupted) {
    return stoppedByUser ? 'interrupted' : 'not_started';
  }
  if (hasFailed && unresolvedCount === plies.filter((p) => p.status === 'failed').length) {
    return analyzedCount === 0 ? 'error' : 'partial';
  }
  if (unresolvedCount === 0) {
    return hasFailed ? 'partial' : 'completed';
  }
  if (stoppedByUser || hasInterrupted) {
    return 'interrupted';
  }
  return 'partial';
}

export function findNextPendingPlyIndex(
  plies: readonly AnalyzedPlyRecord[],
  startFromPly = 0,
): number {
  const clampedStart = Math.max(0, Math.min(startFromPly, plies.length));
  for (let i = clampedStart; i < plies.length; i += 1) {
    const st = plies[i].status;
    if (st === 'not_analyzed' || st === 'interrupted' || st === 'failed') {
      return i;
    }
  }
  for (let i = 0; i < clampedStart; i += 1) {
    const st = plies[i].status;
    if (st === 'not_analyzed' || st === 'interrupted' || st === 'failed') {
      return i;
    }
  }
  return -1;
}

export function buildAnalysisExportJson(
  session: GameAnalysisSessionRecord,
): string {
  const swings = computeEvaluationSwings(session.plies);
  const payload = {
    format: 'firebrand.analysis.export.v1',
    exportedAt: new Date().toISOString(),
    honestyNotice:
      'All scores are White-relative centipawns or forced mate distance produced by FIREBRAND Stage 3 search. Unanalyzed plies remain null. No win probability or accuracy % is claimed.',
    sessionId: session.sessionId,
    completionStatus: session.completionStatus,
    evaluationPerspective: session.evaluationPerspective,
    coverage: {
      analyzedPositions: session.analyzedPlyCount,
      totalPositions: session.totalPositions,
    },
    source: session.source,
    searchConfig: session.searchConfig,
    plies: session.plies.map((p) => ({
      ply: p.ply,
      moveNumber: p.moveNumber,
      sideToMove: p.sideToMove,
      moveSanPlayed: p.moveSanPlayed,
      status: p.status,
      fen: p.fen,
      evaluation: p.snapshot
        ? {
            label: p.snapshot.whiteEval.label,
            summary: p.snapshot.whiteEval.summary,
            whiteCp: p.snapshot.whiteEval.whiteCp,
            whiteMateIn: p.snapshot.whiteEval.whiteMateIn,
            depth: p.snapshot.depth,
            nodes: p.snapshot.nodes,
            qNodes: p.snapshot.qNodes,
            totalNodes: p.snapshot.totalNodes,
            elapsedMs: p.snapshot.elapsedMs,
            pvUci: p.snapshot.pvUci,
            stoppedReason: p.snapshot.stoppedReason,
          }
        : null,
      errorMessage: p.errorMessage,
    })),
    derivedEvaluationSwings: swings,
    exploredVariations: session.savedVariations.map((v: VariationLineRecord) => ({
      label: v.label,
      origin: v.origin,
      anchorPly: v.anchorPly,
      anchorFen: v.anchorFen,
      lineText: formatVariationMovesText(v.moves),
      terminalFen: v.terminalFen,
      evaluation: v.evaluation
        ? {
            label: v.evaluation.whiteEval.label,
            depth: v.evaluation.depth,
            pvUci: v.evaluation.pvUci,
          }
        : null,
    })),
  };

  return JSON.stringify(payload, null, 2);
}

export function exportAnalysisAnnotatedPgn(
  session: GameAnalysisSessionRecord,
): string {
  const commentsByPly: Record<number, string> = {};
  for (const plyRec of session.plies) {
    if (plyRec.status === 'analyzed' && plyRec.snapshot) {
      const snap = plyRec.snapshot;
      const pvPart =
        snap.pvUci.length > 0 ? `; PV ${snap.pvUci.slice(0, 6).join(' ')}` : '';
      commentsByPly[plyRec.ply] =
        `Eval ${snap.whiteEval.label} (Depth ${snap.depth}${pvPart})`;
    }
  }

  const metadata: GameMetadata = session.source.metadata;
  return exportGamePgn({
    startingFen: session.source.startingFen,
    movesSan: [...session.movesSan],
    metadata,
    result: session.source.result,
    termination: session.source.termination,
    commentsByPly,
    extraHeaders: {
      Annotator: 'FIREBRAND Analysis Studio (Stage 6)',
      AnalysisStatus: session.completionStatus,
      AnalysisCoverage: `${session.analyzedPlyCount}/${session.totalPositions}`,
    },
  });
}

export function triggerTextFileDownload(
  filename: string,
  content: string,
  mimeType: string,
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  const blob = new Blob([content], {type: mimeType});
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
