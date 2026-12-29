/**
 * FIREBRAND Stage 4A — Engine Integration Boundary Types.
 *
 * Pure TypeScript types independent of React, DOM, browser storage, and chess.js.
 * Defines the typed bridge between FIREBRAND Studio (GameController / chess.js)
 * and the independent FIREBRAND engine (FirebrandCore + FirebrandSearchEngine).
 */

import type {EngineInfo, EngineLifecycleState} from '../engine.types';
import type {ClaimableDrawKind, SearchResult, SearchStopReason} from '../search';
import type {BookSelectionPolicy} from '../../book/bookPolicy';

export const FIREBRAND_ENGINE_INFO: EngineInfo = {
  id: 'firebrand',
  name: 'FIREBRAND',
  author: 'M. Gnorizz',
  version: '0.4.0-alpha',
};

/**
 * Uniquely identifies the game position that requested a search.
 * Including `sessionId` and monotonic `revision` ensures a delayed result
 * cannot match a newer state even if the board later returns to the same FEN.
 */
export interface EnginePositionIdentity {
  readonly sessionId: string;
  readonly revision: number;
  readonly fen: string;
  /** First 4 FEN fields (placement, active color, castling, EP). */
  readonly positionKey: string;
}

/** Opening book lookup options passed through the engine integration boundary. */
export interface OpeningBookSearchConfig {
  readonly enabled: boolean;
  readonly policy?: BookSelectionPolicy;
  readonly maxPly?: number;
  readonly minWeight?: number;
  readonly variety?: number;
  readonly safetyCheck?: boolean;
  readonly seed?: number;
}

export type BookExitReason =
  | 'played'
  | 'disabled'
  | 'max_ply'
  | 'out_of_book'
  | 'min_weight_filtered'
  | 'safety_rejected'
  | 'illegal_candidates';

export interface IntegrationBookDiagnostics {
  readonly enabled: boolean;
  readonly seedUsed?: number;
  readonly policy?: BookSelectionPolicy;
  readonly maxPly?: number;
  readonly minWeight?: number;
  readonly variety?: number;
  readonly safetyCheck?: boolean;
  readonly rawEntriesCount: number;
  readonly candidateCount: number;
  readonly filteredOutCount: number;
  readonly rejectedBySafetyCount: number;
  readonly rejectedMoves: readonly string[];
  readonly bookExitReason: BookExitReason;
}

export interface IntegrationBookInfo {
  readonly bookId: string;
  readonly bookName: string;
  readonly weight: number;
  readonly percentage: number;
  readonly candidateCount: number;
  readonly policy: BookSelectionPolicy;
  readonly eco: string;
  readonly openingName: string;
  readonly variation?: string;
  readonly safetyChecked: boolean;
  readonly safetyEvalCp?: number;
  readonly seedUsed?: number;
  readonly rawEntriesCount?: number;
  readonly rejectedBySafetyCount?: number;
  readonly rejectedMoves?: readonly string[];
  readonly bookExitReason?: BookExitReason;
}

/**
 * Search configuration limited strictly to controls genuinely supported by
 * Stage 3 `FirebrandSearchEngine` and the native opening book subsystem.
 */
export interface ValidatedSearchConfig {
  /** Maximum iterative-deepening depth in plies (1..MAX_SEARCH_DEPTH). */
  readonly maxDepth?: number;
  /** Wall-clock thinking limit in milliseconds (>= 0). */
  readonly maxTimeMs?: number;
  /** Maximum total nodes (main + quiescence, >= 1). */
  readonly maxNodes?: number;
  /** Whether to clear the engine TT and ordering tables before searching. */
  readonly clearTable?: boolean;
  /** Whether to enable TT reads/writes (defaults to true). */
  readonly useTranspositionTable?: boolean;
  /** Optional native opening book configuration for this search. */
  readonly openingBook?: OpeningBookSearchConfig;
}

export interface IntegrationSearchRequest {
  readonly requestId: string;
  readonly position: EnginePositionIdentity;
  readonly historyFens?: readonly string[];
  readonly config?: ValidatedSearchConfig;
}

/** Explicit evaluation score keeping perspective unambiguous. */
export type IntegrationScore =
  | {
      readonly kind: 'centipawns';
      readonly value: number;
      readonly perspective: 'side_to_move';
      readonly bound?: 'exact' | 'lowerbound' | 'upperbound';
    }
  | {
      readonly kind: 'mate';
      /** +N = side to move delivers mate in N; -N = side to move gets mated in N; 0 = checkmated. */
      readonly moves: number;
      readonly perspective: 'side_to_move';
      readonly bound?: 'exact' | 'lowerbound' | 'upperbound';
    };

/** Real transposition-table counters exposed by Stage 3 `SearchStats`. */
export interface IntegrationTtStats {
  readonly hits: number;
  readonly cutoffs: number;
  readonly stores: number;
  readonly collisions: number;
}

export type IntegrationSearchStatus =
  | 'completed'
  | 'depth_limit'
  | 'time_limit'
  | 'node_limit'
  | 'forced_mate'
  | 'cancelled'
  | 'no_legal_moves'
  | 'draw'
  | 'error';

/**
 * Diagnostics strictly backed by real Stage 3 search outputs.
 * Unsupported metrics (e.g., selective depth, hashfull per mille, tablebases)
 * are intentionally NOT fabricated.
 */
export interface IntegrationDiagnostics {
  readonly completedDepth: number;
  readonly nodes: number;
  readonly qNodes: number;
  readonly totalNodes: number;
  readonly elapsedMs: number;
  readonly nodesPerSecond: number;
  readonly score: IntegrationScore;
  readonly pvUci: readonly string[];
  readonly ttStats: IntegrationTtStats;
  readonly betaCutoffs: number;
  readonly stoppedReason: SearchStopReason;
  readonly status: IntegrationSearchStatus;
  readonly isTerminal: boolean;
  readonly isAutomaticDraw: boolean;
  readonly claimableDraws: readonly ClaimableDrawKind[];
  readonly terminalKind: SearchResult['terminalKind'];
  readonly source?: 'book' | 'search';
  readonly bookInfo?: IntegrationBookInfo;
  readonly bookExitReason?: BookExitReason;
  readonly bookDiagnostics?: IntegrationBookDiagnostics;
}

export type IntegrationErrorCode =
  | 'invalid_fen'
  | 'invalid_config'
  | 'illegal_move'
  | 'stale_result'
  | 'cancelled'
  | 'search_failed'
  | 'worker_error'
  | 'disposed';

export type IntegrationSearchResult =
  | {
      readonly ok: true;
      readonly requestId: string;
      readonly position: EnginePositionIdentity;
      /** Best legal move in coordinate UCI notation, or null if terminal/automatic draw. */
      readonly bestMoveUci: string | null;
      readonly diagnostics: IntegrationDiagnostics;
    }
  | {
      readonly ok: false;
      readonly requestId: string;
      readonly position: EnginePositionIdentity;
      readonly errorCode: IntegrationErrorCode;
      readonly errorMessage: string;
      readonly diagnostics?: IntegrationDiagnostics;
    };

export interface IntegrationProgressEvent {
  readonly requestId: string;
  readonly position: EnginePositionIdentity;
  readonly depth: number;
  readonly bestMoveUci: string;
  readonly score: IntegrationScore;
  readonly pvUci: readonly string[];
  readonly nodes: number;
  readonly qNodes: number;
  readonly totalNodes: number;
  readonly elapsedMs: number;
  readonly nodesPerSecond: number;
  readonly ttStats: IntegrationTtStats;
  readonly betaCutoffs: number;
}

export type IntegrationProgressHandler = (event: IntegrationProgressEvent) => void;

export type MoveAcceptanceResult =
  | {
      readonly accepted: true;
      readonly moveUci: string | null;
      readonly parsedMove: {
        readonly from: string;
        readonly to: string;
        readonly promotion?: 'q' | 'r' | 'b' | 'n';
      } | null;
    }
  | {
      readonly accepted: false;
      readonly reason: IntegrationErrorCode;
      readonly message: string;
    };

/** Typed commands sent from the host session to the isolated engine worker. */
export type FirebrandWorkerCommand =
  | {readonly type: 'init'}
  | {readonly type: 'search'; readonly request: IntegrationSearchRequest}
  | {readonly type: 'stop'; readonly requestId?: string}
  | {readonly type: 'reset'}
  | {readonly type: 'dispose'}
  | {
      readonly type: 'setBook';
      readonly book: {readonly id: string; readonly name: string; readonly binary: Uint8Array} | null;
    };

/** Typed events emitted from the isolated engine worker to the host session. */
export type FirebrandWorkerEvent =
  | {readonly type: 'ready'; readonly info: EngineInfo}
  | {readonly type: 'state'; readonly state: EngineLifecycleState}
  | {readonly type: 'progress'; readonly event: IntegrationProgressEvent}
  | {readonly type: 'result'; readonly result: IntegrationSearchResult}
  | {readonly type: 'error'; readonly requestId?: string; readonly message: string};

/** Minimal Web Worker surface enabling browser execution and deterministic tests. */
export interface WorkerLike {
  postMessage(message: FirebrandWorkerCommand): void;
  terminate(): void;
  addEventListener(
    type: 'message',
    listener: (event: {data: FirebrandWorkerEvent}) => void,
  ): void;
  addEventListener(
    type: 'error',
    listener: (event: {message?: string}) => void,
  ): void;
  removeEventListener(
    type: 'message',
    listener: (event: {data: FirebrandWorkerEvent}) => void,
  ): void;
  removeEventListener(
    type: 'error',
    listener: (event: {message?: string}) => void,
  ): void;
}
