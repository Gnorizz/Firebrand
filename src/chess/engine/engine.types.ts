/**
 * FIREBRAND Engine Integration Boundary (Stage 1 Contract Only).
 *
 * This module defines the decoupled TypeScript interface that the future
 * independently implemented FIREBRAND chess engine (running inside a Web Worker)
 * will conform to.
 *
 * Stage 1 intentionally provides NO engine implementation, NO mock responses,
 * NO simulated search progress, and NO fabricated evaluation scores.
 */

export type EngineLifecycleState =
  | 'uninitialized'
  | 'ready'
  | 'searching'
  | 'stopped'
  | 'error';

export type EngineScore =
  | {
      type: 'centipawns';
      /** Score from the side-to-move perspective in centipawns. */
      value: number;
    }
  | {
      type: 'mate';
      /** Positive = side to move delivers mate in N; negative = gets mated in N. */
      moves: number;
    };

export interface EngineSearchLimits {
  /** Maximum nominal search depth in plies. */
  maxDepth?: number;
  /** Maximum node count before terminating search. */
  maxNodes?: number;
  /** Fixed wall-clock thinking budget in milliseconds. */
  moveTimeMs?: number;
  /** Search continuously until cancelled via stopSearch(). */
  infinite?: boolean;
  /** Number of principal variations to calculate (Multi-PV). */
  multiPv?: number;
}

export interface EngineSearchRequest {
  /** Caller-assigned identifier used to correlate progress and cancellation. */
  requestId: string;
  /** Authoritative position to analyze or search in FEN notation. */
  fen: string;
  /** Search termination constraints. */
  limits: EngineSearchLimits;
  /** Optional UCI move sequence leading from fen for repetition history. */
  historyUci?: string[];
}

export interface EngineSearchStatistics {
  depth: number;
  selectiveDepth?: number;
  nodes: number;
  elapsedMs: number;
  nodesPerSecond: number;
  hashFullPerMille?: number;
  tablebaseHits?: number;
}

export interface EngineCandidateMove {
  /** 1-based PV index (1 = best line). */
  rank: number;
  /** Candidate move in coordinate UCI notation (e.g. "e2e4", "a7a8q"). */
  uciMove: string;
  /** Optional SAN formatting if provided by the host layer. */
  sanMove?: string;
  score: EngineScore;
  depth: number;
  selectiveDepth?: number;
  /** Principal variation sequence in UCI notation. */
  principalVariation: string[];
}

export interface EngineSearchProgress {
  requestId: string;
  stats: EngineSearchStatistics;
  candidates: EngineCandidateMove[];
  currentMove?: string;
  currentMoveNumber?: number;
}

export type EngineStopReason =
  | 'completed'
  | 'cancelled'
  | 'time_limit'
  | 'node_limit'
  | 'depth_limit'
  | 'no_legal_moves'
  | 'error';

export interface EngineSearchResult {
  requestId: string;
  bestMove: string | null;
  ponderMove?: string | null;
  score?: EngineScore;
  principalVariation: string[];
  stats: EngineSearchStatistics;
  stoppedReason: EngineStopReason;
  errorMessage?: string;
}

export interface EngineInfo {
  readonly id: string;
  readonly name: string;
  readonly author: string;
  readonly version: string;
}

export type EngineProgressHandler = (progress: EngineSearchProgress) => void;

export interface ChessEngineAdapter {
  readonly info: EngineInfo;
  getState(): EngineLifecycleState;
  initialize(): Promise<void>;
  setPosition(fen: string, historyUci?: string[]): Promise<void>;
  startSearch(
    request: EngineSearchRequest,
    onProgress: EngineProgressHandler,
  ): Promise<EngineSearchResult>;
  stopSearch(): Promise<void>;
  reset(): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * Planned worker message envelope for future Web Worker transport.
 * Reserved for Stage 2+; unused in Stage 1.
 */
export type EngineWorkerCommand =
  | {type: 'init'}
  | {type: 'set_position'; fen: string; historyUci?: string[]}
  | {type: 'search'; request: EngineSearchRequest}
  | {type: 'stop'}
  | {type: 'reset'}
  | {type: 'dispose'};

export type EngineWorkerEvent =
  | {type: 'ready'; info: EngineInfo}
  | {type: 'state'; state: EngineLifecycleState}
  | {type: 'progress'; progress: EngineSearchProgress}
  | {type: 'result'; result: EngineSearchResult}
  | {type: 'error'; message: string; requestId?: string};
