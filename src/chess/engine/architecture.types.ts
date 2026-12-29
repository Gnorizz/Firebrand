/**
 * FIREBRAND Roadmap Architectural Boundary Contracts (Types Only).
 *
 * These pure TypeScript interfaces document the long-term separation between:
 * - Play modes & game orchestration
 * - External UCI engine registration, licensing & options
 * - Concurrent Engine Arena matches & tournaments
 * - Optional separate Hosted Developer API
 *
 * ZERO runtime logic, ZERO mock engines, ZERO network calls, and ZERO API keys
 * exist in Stage 1. Local standalone engine execution must never require an API key.
 */

import type {
  EngineScore,
  EngineSearchLimits,
  EngineSearchStatistics,
} from './engine.types';

/** Planned play modes across FIREBRAND Studio and Engine Arena. */
export type PlayMode =
  | 'human_vs_human'
  | 'human_vs_firebrand'
  | 'firebrand_vs_firebrand'
  | 'firebrand_vs_external'
  | 'external_vs_external'
  | 'engine_tournament'
  | 'position_challenge';

/**
 * Planned FIREBRAND playing personalities for future evaluation/search stages.
 * Not implemented in Stage 2 and must never alter legal move generation.
 */
export type PlayingStyleId =
  | 'normal'
  | 'aggressive'
  | 'positional'
  | 'defensive'
  | 'tactical'
  | 'gambit_player'
  | 'endgame_specialist'
  | 'random_personality';

export type EngineOriginKind =
  | 'firebrand_builtin_wasm'
  | 'firebrand_local_uci'
  | 'external_catalog_uci'
  | 'external_user_import_uci'
  | 'external_wasm';

export type EngineProtocol = 'uci' | 'firebrand_worker';

export type EngineTrustState =
  | 'unverified'
  | 'handshake_verified'
  | 'user_trusted'
  | 'disabled';

export interface EngineAttribution {
  author: string;
  licenceSpdx: string;
  sourceCodeUrl?: string;
  officialHomepageUrl?: string;
  redistributionAllowed: boolean;
  noticeText?: string;
}

export type UciOptionType = 'check' | 'spin' | 'combo' | 'button' | 'string';

export interface UciOptionDefinition {
  name: string;
  type: UciOptionType;
  defaultValue?: string | number | boolean;
  min?: number;
  max?: number;
  choices?: string[];
}

export interface EngineRegistration {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly origin: EngineOriginKind;
  readonly protocol: EngineProtocol;
  readonly attribution: EngineAttribution;
  readonly trustState: EngineTrustState;
  readonly options: Record<string, string | number | boolean>;
  readonly availableOptions?: UciOptionDefinition[];
}

export type ParticipantSpec =
  | {kind: 'human'; displayName: string}
  | {
      kind: 'engine';
      engineId: string;
      displayName: string;
      engineVersion: string;
      optionsSnapshot: Record<string, string | number | boolean>;
    };

export interface TimeControlConfig {
  kind: 'unlimited' | 'fixed_move_time' | 'fischer' | 'depth_limit' | 'node_limit';
  initialTimeMs?: number;
  incrementMs?: number;
  moveTimeMs?: number;
  maxDepth?: number;
  maxNodes?: number;
}

export type MatchLifecycleState =
  | 'scheduled'
  | 'running'
  | 'paused'
  | 'stopped'
  | 'completed'
  | 'error';

/**
 * Isolated per-game specification for Engine Arena.
 * Each concurrent match must own an isolated ChessGame instance and dedicated
 * engine instance/worker handle to prevent shared-state corruption.
 */
export interface ArenaMatchConfig {
  readonly matchId: string;
  readonly tournamentId?: string;
  readonly mode: PlayMode;
  readonly white: ParticipantSpec;
  readonly black: ParticipantSpec;
  readonly startingFen: string;
  readonly openingBookId?: string;
  readonly timeControl: TimeControlConfig;
  readonly seed?: string;
}

export interface ArenaStandingsEntry {
  engineId: string;
  displayName: string;
  gamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
  points: number;
  estimatedRating?: number;
  ratingUncertainty?: number;
}

export interface ArenaTournamentConfig {
  readonly tournamentId: string;
  readonly name: string;
  readonly engineIds: string[];
  readonly rounds: number;
  readonly alternateColors: boolean;
  readonly maxConcurrentGames: number;
  readonly openingSuiteFens: string[];
  readonly timeControl: TimeControlConfig;
}

/**
 * Contract for the future SEPARATE Hosted Developer API.
 * Browser bundles must never contain private developer API credentials.
 */
export interface HostedApiAnalyzeRequest {
  fen: string;
  movesUci?: string[];
  limits: EngineSearchLimits;
}

export interface HostedApiAnalyzeResponse {
  requestId: string;
  engineVersion: string;
  fen: string;
  bestMove: string | null;
  ponderMove?: string | null;
  score?: EngineScore;
  principalVariation: string[];
  stats: EngineSearchStatistics;
}

export interface HostedApiErrorResponse {
  error: {
    code:
      | 'unauthorized'
      | 'rate_limited'
      | 'quota_exceeded'
      | 'invalid_fen'
      | 'invalid_request'
      | 'engine_unavailable'
      | 'internal_error';
    message: string;
    requestId?: string;
  };
}
