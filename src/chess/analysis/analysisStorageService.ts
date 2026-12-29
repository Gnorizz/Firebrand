/**
 * FIREBRAND Stage 6 — Dedicated Local Storage for Saved Analysis Sessions.
 *
 * Persists analysis sessions under a completely separate storage key
 * (`firebrand.analysis.sessions.v1`) so Stage 4D saved games
 * (`firebrand.studio.saved_games.v1`) are NEVER overwritten or mutated.
 */

import type {ValidatedSearchConfig} from '../engine/integration';
import {STARTING_FEN, validateFenString} from '../notation/FenService';
import {createDefaultMetadata, sanitizePgnTextValue} from '../notation/PgnService';
import type {
  GameMetadata,
  GameStatusInfo,
  PieceColor,
} from '../types/chess.types';
import {toWhiteRelativeEvaluation} from './analysisHelpers';
import type {
  AnalysisSourceKind,
  AnalysisSourceMeta,
  AnalyzedPlyRecord,
  EvaluatedPositionSnapshot,
  GameAnalysisCompletionStatus,
  GameAnalysisSessionRecord,
  PlyAnalysisStatus,
  VariationLineRecord,
  VariationMoveNode,
} from './analysisTypes';
import {deriveBatchCompletionStatus} from './studioHelpers';

export const ANALYSIS_SESSIONS_KEY = 'firebrand.analysis.sessions.v1';
export const CURRENT_ANALYSIS_SESSION_SCHEMA_VERSION = 1;

const VALID_SOURCE_KINDS = new Set<AnalysisSourceKind>([
  'library_game',
  'active_play',
  'fen',
  'pgn',
]);

const VALID_RESULTS = new Set<GameStatusInfo['result']>([
  '1-0',
  '0-1',
  '1/2-1/2',
  '*',
]);

const VALID_PLY_STATUSES = new Set<PlyAnalysisStatus>([
  'not_analyzed',
  'analyzing',
  'analyzed',
  'interrupted',
  'failed',
  'terminal',
]);

function canUseStorage(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.localStorage !== 'undefined'
    );
  } catch {
    return false;
  }
}

function sanitizeMetadata(raw: unknown): GameMetadata {
  const defaults = createDefaultMetadata();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const str = (val: unknown, fallback: string) =>
    typeof val === 'string' && sanitizePgnTextValue(val).length > 0
      ? sanitizePgnTextValue(val)
      : fallback;

  return {
    event: str(obj.event, defaults.event),
    site: str(obj.site, defaults.site),
    date: str(obj.date, defaults.date),
    round: str(obj.round, defaults.round),
    white: str(obj.white, defaults.white),
    black: str(obj.black, defaults.black),
  };
}

function sanitizeSearchConfig(raw: unknown): ValidatedSearchConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {maxDepth: 6, maxTimeMs: 4000, maxNodes: 1_000_000};
  }
  const obj = raw as Record<string, unknown>;
  const out: {maxDepth?: number; maxTimeMs?: number; maxNodes?: number} = {};
  if (typeof obj.maxDepth === 'number' && Number.isInteger(obj.maxDepth) && obj.maxDepth > 0) {
    out.maxDepth = obj.maxDepth;
  }
  if (typeof obj.maxTimeMs === 'number' && Number.isFinite(obj.maxTimeMs) && obj.maxTimeMs >= 0) {
    out.maxTimeMs = obj.maxTimeMs;
  }
  if (typeof obj.maxNodes === 'number' && Number.isInteger(obj.maxNodes) && obj.maxNodes > 0) {
    out.maxNodes = obj.maxNodes;
  }
  if (
    out.maxDepth === undefined &&
    out.maxTimeMs === undefined &&
    out.maxNodes === undefined
  ) {
    return {maxDepth: 6, maxTimeMs: 4000, maxNodes: 1_000_000};
  }
  return out;
}

function sanitizeSnapshot(raw: unknown): EvaluatedPositionSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const s = raw as Record<string, unknown>;
  if (typeof s.fen !== 'string' || typeof s.positionKey !== 'string') {
    return null;
  }
  const sideToMove: PieceColor = s.sideToMove === 'b' ? 'b' : 'w';
  const rawScore = s.score as Record<string, unknown> | undefined;
  if (!rawScore || (rawScore.kind !== 'centipawns' && rawScore.kind !== 'mate')) {
    return null;
  }

  const score =
    rawScore.kind === 'mate'
      ? {
          kind: 'mate' as const,
          moves: typeof rawScore.moves === 'number' ? rawScore.moves : 0,
          perspective: 'side_to_move' as const,
        }
      : {
          kind: 'centipawns' as const,
          value: typeof rawScore.value === 'number' ? rawScore.value : 0,
          perspective: 'side_to_move' as const,
        };

  const num = (v: unknown, fallback = 0) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;

  return {
    fen: s.fen,
    positionKey: s.positionKey,
    ply: num(s.ply, 0),
    moveNumber: num(s.moveNumber, 1),
    sideToMove,
    depth: num(s.depth, 0),
    nodes: num(s.nodes, 0),
    qNodes: num(s.qNodes, 0),
    totalNodes: num(s.totalNodes, 0),
    elapsedMs: num(s.elapsedMs, 0),
    nodesPerSecond: num(s.nodesPerSecond, 0),
    ttHits: num(s.ttHits, 0),
    ttCutoffs: num(s.ttCutoffs, 0),
    ttStores: num(s.ttStores, 0),
    ttCollisions: num(s.ttCollisions, 0),
    betaCutoffs: num(s.betaCutoffs, 0),
    score,
    whiteEval: toWhiteRelativeEvaluation(score, sideToMove),
    pvUci: Array.isArray(s.pvUci)
      ? s.pvUci.filter((m): m is string => typeof m === 'string')
      : [],
    status: typeof s.status === 'string' ? s.status : 'completed',
    stoppedReason: typeof s.stoppedReason === 'string' ? s.stoppedReason : null,
    isComplete: Boolean(s.isComplete),
    isTerminal: Boolean(s.isTerminal),
    source: s.source === 'gameplay' ? 'gameplay' : 'analysis',
    requestId: typeof s.requestId === 'string' ? s.requestId : 'persisted',
  };
}

function sanitizePlyRecord(raw: unknown): AnalyzedPlyRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const p = raw as Record<string, unknown>;
  if (typeof p.ply !== 'number' || !Number.isInteger(p.ply) || p.ply < 0) {
    return null;
  }
  if (typeof p.fen !== 'string' || !validateFenString(p.fen).valid) {
    return null;
  }

  let status: PlyAnalysisStatus = VALID_PLY_STATUSES.has(p.status as PlyAnalysisStatus)
    ? (p.status as PlyAnalysisStatus)
    : 'not_analyzed';
  // Recover interrupted state honestly if a tab closed mid-search
  if (status === 'analyzing') {
    status = 'interrupted';
  }

  const snapshot = sanitizeSnapshot(p.snapshot);
  if (status === 'analyzed' && !snapshot) {
    status = 'not_analyzed';
  }

  return {
    ply: p.ply,
    moveNumber: typeof p.moveNumber === 'number' && p.moveNumber >= 1 ? p.moveNumber : 1,
    sideToMove: p.sideToMove === 'b' ? 'b' : 'w',
    fen: p.fen,
    positionKey:
      typeof p.positionKey === 'string'
        ? p.positionKey
        : p.fen.split(/\s+/).slice(0, 4).join(' '),
    moveSanPlayed: typeof p.moveSanPlayed === 'string' ? p.moveSanPlayed : null,
    moveUciPlayed: typeof p.moveUciPlayed === 'string' ? p.moveUciPlayed : null,
    status,
    snapshot,
    errorMessage: typeof p.errorMessage === 'string' ? p.errorMessage : null,
    analyzedAt: typeof p.analyzedAt === 'string' ? p.analyzedAt : null,
  };
}

function sanitizeVariationLine(raw: unknown): VariationLineRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const v = raw as Record<string, unknown>;
  if (
    typeof v.id !== 'string' ||
    typeof v.anchorFen !== 'string' ||
    !validateFenString(v.anchorFen).valid ||
    !Array.isArray(v.moves)
  ) {
    return null;
  }

  const moves: VariationMoveNode[] = [];
  for (const m of v.moves) {
    if (!m || typeof m !== 'object') continue;
    const node = m as Record<string, unknown>;
    if (
      typeof node.uci !== 'string' ||
      typeof node.san !== 'string' ||
      typeof node.fenAfter !== 'string' ||
      typeof node.from !== 'string' ||
      typeof node.to !== 'string'
    ) {
      continue;
    }
    moves.push({
      id: typeof node.id === 'string' ? node.id : `var-${moves.length + 1}-${node.uci}`,
      plyOffset: typeof node.plyOffset === 'number' ? node.plyOffset : moves.length + 1,
      moveNumber: typeof node.moveNumber === 'number' ? node.moveNumber : 1,
      color: node.color === 'b' ? 'b' : 'w',
      uci: node.uci,
      san: node.san,
      fenAfter: node.fenAfter,
      from: node.from as VariationMoveNode['from'],
      to: node.to as VariationMoveNode['to'],
      promotion:
        node.promotion === 'q' ||
        node.promotion === 'r' ||
        node.promotion === 'b' ||
        node.promotion === 'n'
          ? node.promotion
          : undefined,
    });
  }

  const terminalFen =
    typeof v.terminalFen === 'string' && validateFenString(v.terminalFen).valid
      ? v.terminalFen
      : moves[moves.length - 1]?.fenAfter ?? v.anchorFen;

  return {
    id: v.id,
    label: typeof v.label === 'string' && v.label.trim() ? v.label : 'Candidate variation',
    anchorPly: typeof v.anchorPly === 'number' && v.anchorPly >= 0 ? v.anchorPly : 0,
    anchorFen: v.anchorFen,
    origin: v.origin === 'pv_preview' ? 'pv_preview' : 'manual_exploration',
    moves,
    terminalFen,
    evaluation: sanitizeSnapshot(v.evaluation),
  };
}

export function sanitizeAnalysisSessionRecord(
  raw: unknown,
): GameAnalysisSessionRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const sessionId =
    typeof rec.sessionId === 'string' && rec.sessionId.trim().length > 0
      ? rec.sessionId.trim()
      : null;
  if (!sessionId) return null;

  const rawSource = rec.source as Record<string, unknown> | undefined;
  if (!rawSource || typeof rawSource !== 'object') return null;

  const startFenRaw =
    typeof rawSource.startingFen === 'string' && rawSource.startingFen.trim()
      ? rawSource.startingFen.trim()
      : STARTING_FEN;
  const fenCheck = validateFenString(startFenRaw);
  if (!fenCheck.valid || !fenCheck.normalizedFen) {
    return null;
  }

  const source: AnalysisSourceMeta = {
    sourceKind: VALID_SOURCE_KINDS.has(rawSource.sourceKind as AnalysisSourceKind)
      ? (rawSource.sourceKind as AnalysisSourceKind)
      : 'library_game',
    sourceGameId:
      typeof rawSource.sourceGameId === 'string' ? rawSource.sourceGameId : null,
    title:
      typeof rawSource.title === 'string' && rawSource.title.trim()
        ? sanitizePgnTextValue(rawSource.title)
        : 'Saved Analysis Session',
    startingFen: fenCheck.normalizedFen,
    result: VALID_RESULTS.has(rawSource.result as GameStatusInfo['result'])
      ? (rawSource.result as GameStatusInfo['result'])
      : '*',
    metadata: sanitizeMetadata(rawSource.metadata),
    termination:
      typeof rawSource.termination === 'string'
        ? sanitizePgnTextValue(rawSource.termination)
        : undefined,
  };

  const movesSan = Array.isArray(rec.movesSan)
    ? rec.movesSan.filter((m): m is string => typeof m === 'string')
    : [];

  const plies: AnalyzedPlyRecord[] = [];
  if (Array.isArray(rec.plies)) {
    for (const p of rec.plies) {
      const sanitizedPly = sanitizePlyRecord(p);
      if (sanitizedPly) plies.push(sanitizedPly);
    }
  }
  if (plies.length === 0) {
    return null;
  }
  plies.sort((a, b) => a.ply - b.ply);

  const savedVariations: VariationLineRecord[] = [];
  if (Array.isArray(rec.savedVariations)) {
    for (const v of rec.savedVariations) {
      const sanitizedVar = sanitizeVariationLine(v);
      if (sanitizedVar) savedVariations.push(sanitizedVar);
    }
  }

  const analyzedPlyCount = plies.filter((p) => p.status === 'analyzed').length;
  const totalPositions = plies.length;
  const completionStatus: GameAnalysisCompletionStatus = deriveBatchCompletionStatus(
    plies,
    false,
    rec.completionStatus === 'interrupted' || rec.completionStatus === 'in_progress',
  );

  const savedAt =
    typeof rec.savedAt === 'string' && !Number.isNaN(Date.parse(rec.savedAt))
      ? rec.savedAt
      : new Date().toISOString();
  const updatedAt =
    typeof rec.updatedAt === 'string' && !Number.isNaN(Date.parse(rec.updatedAt))
      ? rec.updatedAt
      : savedAt;

  return {
    sessionId,
    schemaVersion:
      typeof rec.schemaVersion === 'number'
        ? rec.schemaVersion
        : CURRENT_ANALYSIS_SESSION_SCHEMA_VERSION,
    savedAt,
    updatedAt,
    source,
    movesSan,
    searchConfig: sanitizeSearchConfig(rec.searchConfig),
    completionStatus,
    evaluationPerspective: 'white',
    analyzedPlyCount,
    totalPositions,
    plies,
    savedVariations,
  };
}

export function loadSavedAnalysisSessions(): GameAnalysisSessionRecord[] {
  if (!canUseStorage()) return [];
  try {
    const raw = window.localStorage.getItem(ANALYSIS_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: GameAnalysisSessionRecord[] = [];
    for (const item of parsed) {
      const sanitized = sanitizeAnalysisSessionRecord(item);
      if (sanitized) out.push(sanitized);
    }
    return out;
  } catch {
    return [];
  }
}

export function persistSavedAnalysisSessions(
  sessions: readonly GameAnalysisSessionRecord[],
): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(ANALYSIS_SESSIONS_KEY, JSON.stringify(sessions));
  } catch {
    // Ignore storage quota / restricted environment errors
  }
}

export function upsertSavedAnalysisSession(
  existing: readonly GameAnalysisSessionRecord[],
  candidate: GameAnalysisSessionRecord,
): GameAnalysisSessionRecord[] {
  const withoutExisting = existing.filter(
    (s) => s.sessionId !== candidate.sessionId,
  );
  return [candidate, ...withoutExisting];
}

export function deleteSavedAnalysisSession(
  existing: readonly GameAnalysisSessionRecord[],
  sessionId: string,
): GameAnalysisSessionRecord[] {
  return existing.filter((s) => s.sessionId !== sessionId);
}
