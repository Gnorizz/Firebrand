/**
 * FIREBRAND Stage 5 — Engine Arena Domain Types (Framework-Free).
 *
 * Pure TypeScript contracts separating:
 * - Engine registrations, identities, capabilities, and profiles
 * - Unified engine execution interface (FIREBRAND & external UCI)
 * - Opening sources, time controls, match configurations, and games
 * - Match sessions, tournament standings, performance metrics, and honest rating estimates
 */

import type {
  GameMetadata,
  GameSnapshot,
  GameStatusInfo,
  MoveRecord,
  PieceColor,
} from '../types/chess.types';
import type {
  BookExitReason,
  IntegrationBookDiagnostics,
  IntegrationBookInfo,
  IntegrationScore,
  OpeningBookSearchConfig,
  ValidatedSearchConfig,
} from '../engine/integration';

export type EngineKind = 'firebrand' | 'uci_external';

export interface EngineIdentity {
  readonly id: string;
  readonly name: string;
  readonly author: string;
  readonly version: string;
  readonly kind: EngineKind;
  readonly protocol: 'internal_worker' | 'uci';
}

export interface EngineCapability {
  readonly maxDepth: boolean;
  readonly maxTimeMs: boolean;
  readonly maxNodes: boolean;
  readonly timeControls: boolean;
  readonly transpositionTableToggle: boolean;
  readonly clearTableOption: boolean;
  readonly multiThreadControl: boolean;
  readonly uciOptions: boolean;
  readonly concurrentInstances: boolean;
  readonly maxSafeDepth: number;
}

export interface EngineRegistration {
  readonly id: string;
  readonly identity: EngineIdentity;
  readonly available: boolean;
  readonly availabilityReason: string;
  readonly capabilities: EngineCapability;
  readonly runtimeRequirements: readonly string[];
}

export interface EngineProfileConfig {
  readonly profileId: string;
  readonly label: string;
  readonly engineId: string;
  readonly presetId: 'quick' | 'standard' | 'deep' | 'custom';
  readonly searchConfig: ValidatedSearchConfig;
}

export type OpeningSourceKind = 'standard' | 'fen' | 'pgn' | 'curated';

export interface OpeningPositionSpec {
  readonly kind: OpeningSourceKind;
  readonly startingFen: string;
  readonly sourceLabel: string;
  readonly pgnSourceTitle?: string;
}

export type TimeControlConfig =
  | {readonly kind: 'none'}
  | {
      readonly kind: 'fischer';
      readonly baseMs: number;
      readonly incrementMs: number;
    };

export interface ArenaSideTelemetry {
  readonly engineId: string;
  readonly engineName: string;
  readonly engineVersion: string;
  readonly profileLabel: string;
  readonly depth: number;
  readonly selectiveDepth?: number;
  readonly nodes: number;
  readonly qNodes: number;
  readonly totalNodes: number;
  readonly elapsedMs: number;
  readonly nodesPerSecond: number;
  readonly score: IntegrationScore | null;
  readonly scoreSideToMove: PieceColor;
  readonly pvUci: readonly string[];
  readonly status: string;
  readonly ttHits: number;
  readonly ttCutoffs: number;
  readonly ttStores: number;
  readonly ttCollisions: number;
  readonly source?: 'book' | 'search';
  readonly bookInfo?: IntegrationBookInfo;
  readonly bookExitReason?: BookExitReason;
  readonly bookDiagnostics?: IntegrationBookDiagnostics;
}

export interface ArenaMoveSearchRecord {
  readonly ply: number;
  readonly color: PieceColor;
  readonly san: string;
  readonly uci: string;
  readonly elapsedMs: number;
  readonly completedDepth: number;
  readonly nodes: number;
  readonly qNodes: number;
  readonly totalNodes: number;
  readonly nodesPerSecond: number;
  readonly score: IntegrationScore | null;
  readonly pvUci: readonly string[];
  readonly source?: 'book' | 'search';
  readonly bookInfo?: IntegrationBookInfo;
  readonly bookExitReason?: BookExitReason;
  readonly bookDiagnostics?: IntegrationBookDiagnostics;
}

export type ArenaGameLifecycleStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'stopped'
  | 'failed';

export type ArenaFailureKind =
  | 'engine_error'
  | 'worker_error'
  | 'illegal_move'
  | 'timeout'
  | 'protocol_error'
  | 'cancelled';

export interface ArenaGameState {
  readonly gameId: string;
  readonly gameIndex: number;
  readonly roundLabel: string;
  readonly whiteParticipantId: string;
  readonly blackParticipantId: string;
  readonly whiteProfile: EngineProfileConfig;
  readonly blackProfile: EngineProfileConfig;
  readonly whiteIdentity: EngineIdentity;
  readonly blackIdentity: EngineIdentity;
  readonly opening: OpeningPositionSpec;
  readonly timeControl: TimeControlConfig;
  readonly status: ArenaGameLifecycleStatus;
  readonly failureKind: ArenaFailureKind | null;
  readonly failureMessage: string | null;
  readonly whiteClockMs: number | null;
  readonly blackClockMs: number | null;
  readonly snapshot: GameSnapshot;
  readonly gameStatus: GameStatusInfo;
  readonly moves: readonly MoveRecord[];
  readonly moveTelemetry: readonly ArenaMoveSearchRecord[];
  readonly whiteTelemetry: ArenaSideTelemetry | null;
  readonly blackTelemetry: ArenaSideTelemetry | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  readonly pgn: string;
  readonly metadata: GameMetadata;
  readonly gameSeed?: number;
  readonly whiteBookSeed?: number;
  readonly blackBookSeed?: number;
}

export interface MatchConfiguration {
  readonly matchId?: string;
  readonly name: string;
  readonly whiteProfile: EngineProfileConfig;
  readonly blackProfile: EngineProfileConfig;
  readonly gameCount: number;
  readonly alternateColors: boolean;
  readonly opening: OpeningPositionSpec;
  readonly timeControl: TimeControlConfig;
  readonly maxConcurrency: number;
  readonly maxPlies?: number;
  readonly bookSeed?: number;
  readonly openingBook?: OpeningBookSearchConfig;
}

export type MatchLifecycleStatus =
  | 'configured'
  | 'running'
  | 'paused'
  | 'completed'
  | 'stopped'
  | 'error';

export interface EngineMatchPerformance {
  readonly participantId: string;
  readonly label: string;
  readonly engineName: string;
  readonly engineVersion: string;
  readonly profileSummary: string;
  readonly completedGames: number;
  readonly wins: number;
  readonly draws: number;
  readonly losses: number;
  readonly failedGames: number;
  readonly stoppedGames: number;
  readonly points: number;
  readonly scorePercentage: number | null;
  readonly totalMoveSearches: number;
  readonly avgNodesPerGame: number | null;
  readonly avgSearchTimeMs: number | null;
  readonly avgCompletedDepth: number | null;
  readonly avgNps: number | null;
}

export interface PairwiseRatingEstimate {
  readonly available: boolean;
  readonly methodology: string;
  readonly sampleSize: number;
  readonly participantALabel: string;
  readonly participantBLabel: string;
  readonly eloDelta: number | null;
  readonly confidenceMargin95: number | null;
  readonly note: string;
}

export interface MatchSummaryStats {
  readonly totalGames: number;
  readonly completedGames: number;
  readonly failedGames: number;
  readonly stoppedGames: number;
  readonly activeGames: number;
  readonly queuedGames: number;
  readonly participantA: EngineMatchPerformance;
  readonly participantB: EngineMatchPerformance;
  readonly ratingEstimate: PairwiseRatingEstimate;
}

export interface MatchSessionState {
  readonly matchId: string;
  readonly config: MatchConfiguration;
  readonly status: MatchLifecycleStatus;
  readonly activeGameId: string | null;
  readonly games: readonly ArenaGameState[];
  readonly summary: MatchSummaryStats;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TournamentParticipant {
  readonly participantId: string;
  readonly profile: EngineProfileConfig;
  readonly identity: EngineIdentity;
}

export interface TournamentConfiguration {
  readonly tournamentId?: string;
  readonly name: string;
  readonly participants: readonly TournamentParticipant[];
  readonly gamesPerPairing: number;
  readonly alternateColors: boolean;
  readonly opening: OpeningPositionSpec;
  readonly timeControl: TimeControlConfig;
  readonly maxConcurrency: number;
  readonly maxPlies?: number;
  readonly bookSeed?: number;
  readonly openingBook?: OpeningBookSearchConfig;
}

export interface TournamentStandingRow {
  readonly rank: number;
  readonly participantId: string;
  readonly label: string;
  readonly engineName: string;
  readonly engineVersion: string;
  readonly played: number;
  readonly wins: number;
  readonly draws: number;
  readonly losses: number;
  readonly points: number;
  readonly scorePercentage: number | null;
  readonly gamesRemaining: number;
  readonly failedGames: number;
  readonly sonnebornBerger: number;
  readonly avgNodesPerGame: number | null;
  readonly avgSearchTimeMs: number | null;
  readonly avgCompletedDepth: number | null;
  readonly avgNps: number | null;
}

export interface TournamentPairing {
  readonly pairingId: string;
  readonly roundNumber: number;
  readonly gameIndex: number;
  readonly gameId: string;
  readonly whiteParticipantId: string;
  readonly blackParticipantId: string;
  readonly status: ArenaGameLifecycleStatus;
  readonly result: '*' | '1-0' | '0-1' | '1/2-1/2';
  readonly failureKind: ArenaFailureKind | null;
}

export interface TournamentSessionState {
  readonly tournamentId: string;
  readonly config: TournamentConfiguration;
  readonly status: MatchLifecycleStatus;
  readonly tieBreakPolicy: string;
  readonly standings: readonly TournamentStandingRow[];
  readonly pairings: readonly TournamentPairing[];
  readonly games: readonly ArenaGameState[];
  readonly activeGameId: string | null;
  readonly completedGamesCount: number;
  readonly failedGamesCount: number;
  readonly totalGamesCount: number;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Unified execution contract implemented by FIREBRAND workers & external UCI adapters. */
export interface ArenaEngineSearchRequest {
  readonly requestId: string;
  readonly startingFen: string;
  readonly movesUci: readonly string[];
  readonly currentFen: string;
  readonly historyFens: readonly string[];
  readonly config: ValidatedSearchConfig;
  readonly clock?: {
    readonly whiteTimeMs: number;
    readonly blackTimeMs: number;
    readonly whiteIncrementMs: number;
    readonly blackIncrementMs: number;
    readonly sideToMove: PieceColor;
  };
  readonly onProgress?: (telemetry: Omit<ArenaSideTelemetry, 'engineId' | 'engineName' | 'engineVersion' | 'profileLabel' | 'scoreSideToMove'>) => void;
}

export type ArenaEngineSearchResponse =
  | {
      readonly ok: true;
      readonly requestId: string;
      readonly bestMoveUci: string | null;
      readonly ponderMoveUci?: string | null;
      readonly isTerminal: boolean;
      readonly isAutomaticDraw: boolean;
      readonly telemetry: Omit<
        ArenaSideTelemetry,
        'engineId' | 'engineName' | 'engineVersion' | 'profileLabel' | 'scoreSideToMove'
      >;
    }
  | {
      readonly ok: false;
      readonly requestId: string;
      readonly failureKind: ArenaFailureKind;
      readonly errorMessage: string;
    };

export interface ArenaEngineInstance {
  readonly identity: EngineIdentity;
  readonly capabilities: EngineCapability;
  initialize(): Promise<void>;
  notifyNewGame(startingFen: string): Promise<void>;
  search(request: ArenaEngineSearchRequest): Promise<ArenaEngineSearchResponse>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
}

export type ArenaEngineInstanceFactory = (
  profile: EngineProfileConfig,
) => ArenaEngineInstance;

export interface PersistedArenaMatchSummary {
  readonly matchId: string;
  readonly name: string;
  readonly status: MatchLifecycleStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly config: MatchConfiguration;
  readonly summary: MatchSummaryStats;
  readonly gamesCount: number;
}

export interface PersistedArenaTournamentSummary {
  readonly tournamentId: string;
  readonly name: string;
  readonly status: MatchLifecycleStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly standings: readonly TournamentStandingRow[];
  readonly totalGamesCount: number;
  readonly completedGamesCount: number;
  readonly failedGamesCount: number;
}
