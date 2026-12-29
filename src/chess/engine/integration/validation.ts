/**
 * FIREBRAND Stage 4A — Pure Integration Config, Identity, and Diagnostics Helpers.
 *
 * Zero dependencies on React, DOM, browser storage, or `chess.js`.
 * Authoritative `chess.js` move verification lives in `rulesValidation.ts`.
 */

import type {
  PromotionPieceType,
  SquareName,
} from '../../types/chess.types';
import {MAX_SEARCH_DEPTH} from '../search';
import type {SearchResult, SearchStopReason} from '../search';
import type {
  EnginePositionIdentity,
  IntegrationDiagnostics,
  IntegrationScore,
  IntegrationSearchStatus,
  ValidatedSearchConfig,
} from './types';

export const DEFAULT_MAX_DEPTH = 4;

const UCI_MOVE_PATTERN = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

export function extractPositionKey(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.length >= 4 ? parts.slice(0, 4).join(' ') : fen.trim();
}

export function createPositionIdentity(
  fen: string,
  sessionId: string,
  revision: number,
): EnginePositionIdentity {
  const normalizedFen = fen.trim();
  return {
    sessionId,
    revision,
    fen: normalizedFen,
    positionKey: extractPositionKey(normalizedFen),
  };
}

export function isSamePositionIdentity(
  expected: EnginePositionIdentity,
  actual: EnginePositionIdentity,
): boolean {
  return (
    expected.sessionId === actual.sessionId &&
    expected.revision === actual.revision &&
    expected.fen === actual.fen
  );
}

/**
 * Validate and normalize user/caller search configuration strictly to limits
 * supported by Stage 3 `FirebrandSearchEngine`.
 */
export function validateSearchConfig(
  raw?: ValidatedSearchConfig,
):
  | {readonly ok: true; readonly value: ValidatedSearchConfig}
  | {readonly ok: false; readonly error: string} {
  const cfg = raw ?? {};

  let maxDepth = cfg.maxDepth;
  if (maxDepth !== undefined) {
    if (
      typeof maxDepth !== 'number' ||
      !Number.isFinite(maxDepth) ||
      !Number.isInteger(maxDepth) ||
      maxDepth < 1 ||
      maxDepth > MAX_SEARCH_DEPTH
    ) {
      return {
        ok: false,
        error: `maxDepth must be an integer between 1 and ${MAX_SEARCH_DEPTH}.`,
      };
    }
  }

  let maxTimeMs = cfg.maxTimeMs;
  if (maxTimeMs !== undefined) {
    if (
      typeof maxTimeMs !== 'number' ||
      !Number.isFinite(maxTimeMs) ||
      maxTimeMs < 0
    ) {
      return {
        ok: false,
        error: 'maxTimeMs must be a finite number >= 0.',
      };
    }
  }

  let maxNodes = cfg.maxNodes;
  if (maxNodes !== undefined) {
    if (
      typeof maxNodes !== 'number' ||
      !Number.isFinite(maxNodes) ||
      !Number.isInteger(maxNodes) ||
      maxNodes < 1
    ) {
      return {
        ok: false,
        error: 'maxNodes must be an integer >= 1.',
      };
    }
  }

  // Apply safe default depth when no termination constraint is supplied
  if (maxDepth === undefined && maxTimeMs === undefined && maxNodes === undefined) {
    maxDepth = DEFAULT_MAX_DEPTH;
  }

  return {
    ok: true,
    value: {
      maxDepth,
      maxTimeMs,
      maxNodes,
      clearTable: cfg.clearTable,
      useTranspositionTable: cfg.useTranspositionTable,
      openingBook: cfg.openingBook,
    },
  };
}

export function mapScore(scoreCp: number, mateIn: number | null): IntegrationScore {
  if (mateIn !== null) {
    return {
      kind: 'mate',
      moves: mateIn,
      perspective: 'side_to_move',
    };
  }
  return {
    kind: 'centipawns',
    value: scoreCp === 0 ? 0 : scoreCp,
    perspective: 'side_to_move',
  };
}

export function mapStopReasonToStatus(
  stoppedReason: SearchStopReason,
): IntegrationSearchStatus {
  switch (stoppedReason) {
    case 'depth_limit':
      return 'depth_limit';
    case 'time_limit':
      return 'time_limit';
    case 'node_limit':
      return 'node_limit';
    case 'forced_mate':
      return 'forced_mate';
    case 'cancelled':
      return 'cancelled';
    case 'no_legal_moves':
      return 'no_legal_moves';
    case 'draw':
      return 'draw';
    default:
      return 'completed';
  }
}

export function mapSearchResultToDiagnostics(
  result: SearchResult,
  ttCollisions: number,
): IntegrationDiagnostics {
  return {
    completedDepth: result.completedDepth,
    nodes: result.stats.nodes,
    qNodes: result.stats.qNodes,
    totalNodes: result.stats.totalNodes,
    elapsedMs: result.stats.elapsedMs,
    nodesPerSecond: result.stats.nodesPerSecond,
    score: mapScore(result.scoreCp, result.mateIn),
    pvUci: [...result.pvUci],
    ttStats: {
      hits: result.stats.ttHits,
      cutoffs: result.stats.ttCutoffs,
      stores: result.stats.ttStores,
      collisions: ttCollisions,
    },
    betaCutoffs: result.stats.betaCutoffs,
    stoppedReason: result.stoppedReason,
    status: mapStopReasonToStatus(result.stoppedReason),
    isTerminal: result.isTerminal,
    isAutomaticDraw: result.isAutomaticDraw,
    claimableDraws: [...result.claimableDraws],
    terminalKind: result.terminalKind,
  };
}

export function parseUciMove(
  uci: string,
): {
  readonly from: SquareName;
  readonly to: SquareName;
  readonly promotion?: PromotionPieceType;
} | null {
  const normalized = uci.trim().toLowerCase();
  const match = UCI_MOVE_PATTERN.exec(normalized);
  if (!match) {
    return null;
  }
  return {
    from: match[1] as SquareName,
    to: match[2] as SquareName,
    promotion: match[3] as PromotionPieceType | undefined,
  };
}
