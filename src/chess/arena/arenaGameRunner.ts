/**
 * FIREBRAND Stage 5 — Single-Game Engine-vs-Engine Runner & PGN/Library Helpers.
 *
 * Manages an isolated chess game between two independent `ArenaEngineInstance`
 * runners over a dedicated `GameController` (chess.js rules authority).
 *
 * Guarantees:
 * - No shared mutable search state between White and Black or across games
 * - Strict generation fencing so cancelled/paused/stopped responses cannot mutate state
 * - Authoritative move verification via `verifyMoveAgainstChessJs`
 * - Honest classification of engine errors, worker crashes, illegal moves, and timeouts
 *   (never silently treated as normal chess losses)
 * - Clean pause / resume / stop with hard worker interruption via `stop()` + `dispose()`
 */

import {
  deriveSeed,
  generateEntropySeed,
  normalizeSeed,
} from '../book/bookPolicy';
import {getSharedOpeningBookManager} from '../book/openingBookManager';
import {
  verifyMoveAgainstChessJs,
  type OpeningBookSearchConfig,
} from '../engine/integration';
import {GameController} from '../game/GameController';
import {
  exportMultiGamePgn,
  getTodayPgnDate,
  sanitizePgnTextValue,
} from '../notation/PgnService';
import {CURRENT_SAVED_GAME_SCHEMA_VERSION} from '../storage/localStorageService';
import type {
  GameMetadata,
  GameStatusInfo,
  PieceColor,
  SavedGameRecord,
  SquareName,
} from '../types/chess.types';
import type {
  ArenaEngineInstance,
  ArenaEngineInstanceFactory,
  ArenaFailureKind,
  ArenaGameState,
  ArenaMoveSearchRecord,
  ArenaSideTelemetry,
  EngineProfileConfig,
  OpeningPositionSpec,
  TimeControlConfig,
} from './arenaTypes';
import {MAX_ARENA_GAME_PLIES} from './engineRegistry';

function buildTimeControlHeader(tc: TimeControlConfig): string {
  if (tc.kind === 'none') return '-';
  const baseSec = Math.round(tc.baseMs / 1000);
  const incSec = Math.round(tc.incrementMs / 1000);
  return incSec > 0 ? `${baseSec}+${incSec}` : `${baseSec}`;
}

function buildEngineLabel(name: string, version: string, profileLabel: string): string {
  const base = version ? `${name} ${version}` : name;
  return profileLabel && profileLabel !== base ? `${base} (${profileLabel})` : base;
}

function buildArenaExtraHeaders(params: {
  readonly eventTitle: string;
  readonly whiteEngineName: string;
  readonly whiteEngineVersion: string;
  readonly whiteProfile: EngineProfileConfig;
  readonly blackEngineName: string;
  readonly blackEngineVersion: string;
  readonly blackProfile: EngineProfileConfig;
  readonly timeControl: TimeControlConfig;
  readonly opening: OpeningPositionSpec;
  readonly gameSeed: number;
  readonly whiteBookSeed: number;
  readonly blackBookSeed: number;
}): Record<string, string> {
  return {
    WhiteEngine: sanitizePgnTextValue(
      buildEngineLabel(
        params.whiteEngineName,
        params.whiteEngineVersion,
        params.whiteProfile.label,
      ),
    ),
    BlackEngine: sanitizePgnTextValue(
      buildEngineLabel(
        params.blackEngineName,
        params.blackEngineVersion,
        params.blackProfile.label,
      ),
    ),
    TimeControl: buildTimeControlHeader(params.timeControl),
    OpeningSource: sanitizePgnTextValue(params.opening.sourceLabel),
    ArenaEvent: sanitizePgnTextValue(params.eventTitle),
    GameSeed: String(params.gameSeed),
    WhiteBookSeed: String(params.whiteBookSeed),
    BlackBookSeed: String(params.blackBookSeed),
  };
}

export function createSavedGameRecordFromArenaGame(
  game: ArenaGameState,
): SavedGameRecord {
  const title = `${game.metadata.white} vs ${game.metadata.black} (${game.roundLabel})`;
  return {
    id: `arena-${game.gameId}`,
    savedAt: game.finishedAt ?? game.startedAt ?? new Date().toISOString(),
    updatedAt: game.finishedAt ?? new Date().toISOString(),
    schemaVersion: CURRENT_SAVED_GAME_SCHEMA_VERSION,
    title,
    startingFen: game.opening.startingFen,
    finalFen: game.snapshot.fen,
    pgn: game.pgn,
    metadata: {...game.metadata},
    result: game.gameStatus.result,
    plyCount: game.moves.length,
    movesSan: game.moves.map((m) => m.san),
    gameMode: 'local',
    termination:
      game.gameStatus.termination ??
      (game.failureKind ? `arena_${game.failureKind}` : undefined),
    extraHeaders: game.snapshot.extraHeaders,
  };
}

export function exportArenaGamesPgn(games: readonly ArenaGameState[]): string {
  return exportMultiGamePgn(
    games.map((g) => ({
      startingFen: g.opening.startingFen,
      movesSan: g.moves.map((m) => m.san),
      metadata: g.metadata,
      result: g.gameStatus.result,
      termination:
        g.gameStatus.termination ??
        (g.failureKind ? `arena_${g.failureKind}` : undefined),
      extraHeaders: g.snapshot.extraHeaders,
    })),
  );
}

export interface ArenaSingleGameOptions {
  readonly gameId: string;
  readonly gameIndex: number;
  readonly roundLabel: string;
  readonly eventTitle: string;
  readonly whiteParticipantId: string;
  readonly blackParticipantId: string;
  readonly whiteProfile: EngineProfileConfig;
  readonly blackProfile: EngineProfileConfig;
  readonly opening: OpeningPositionSpec;
  readonly timeControl: TimeControlConfig;
  readonly maxPlies?: number;
  readonly gameSeed?: number;
  readonly whiteBookSeed?: number;
  readonly blackBookSeed?: number;
  readonly openingBook?: OpeningBookSearchConfig;
  readonly createEngineInstance: ArenaEngineInstanceFactory;
  readonly onUpdate?: (state: ArenaGameState) => void;
}

export class ArenaGameRunner {
  private readonly opts: ArenaSingleGameOptions;
  private readonly controller: GameController;
  private readonly whiteEngine: ArenaEngineInstance;
  private readonly blackEngine: ArenaEngineInstance;
  private readonly maxPlies: number;
  private readonly gameSeed: number;
  private readonly whiteBookSeed: number;
  private readonly blackBookSeed: number;

  private status: ArenaGameState['status'] = 'queued';
  private failureKind: ArenaFailureKind | null = null;
  private failureMessage: string | null = null;
  private whiteClockMs: number | null;
  private blackClockMs: number | null;
  private moveTelemetry: ArenaMoveSearchRecord[] = [];
  private whiteTelemetry: ArenaSideTelemetry | null = null;
  private blackTelemetry: ArenaSideTelemetry | null = null;
  private startedAt: string | null = null;
  private finishedAt: string | null = null;

  private generation = 0;
  private pauseResolve: (() => void) | null = null;
  private isPaused = false;
  private isStopped = false;
  private disposed = false;
  private runPromise: Promise<ArenaGameState> | null = null;

  constructor(options: ArenaSingleGameOptions) {
    this.opts = options;
    this.maxPlies = options.maxPlies ?? MAX_ARENA_GAME_PLIES;
    this.gameSeed =
      options.gameSeed !== undefined
        ? normalizeSeed(options.gameSeed)
        : generateEntropySeed();
    this.whiteBookSeed =
      options.whiteBookSeed !== undefined
        ? normalizeSeed(options.whiteBookSeed)
        : deriveSeed(this.gameSeed, 'white', options.gameId, options.whiteParticipantId);
    this.blackBookSeed =
      options.blackBookSeed !== undefined
        ? normalizeSeed(options.blackBookSeed)
        : deriveSeed(this.gameSeed, 'black', options.gameId, options.blackParticipantId);

    this.whiteEngine = options.createEngineInstance(options.whiteProfile);
    this.blackEngine = options.createEngineInstance(options.blackProfile);

    this.whiteClockMs =
      options.timeControl.kind === 'fischer' ? options.timeControl.baseMs : null;
    this.blackClockMs =
      options.timeControl.kind === 'fischer' ? options.timeControl.baseMs : null;

    const metadata: GameMetadata = {
      event: options.eventTitle,
      site: 'FIREBRAND Engine Arena',
      date: getTodayPgnDate(),
      round: String(options.gameIndex),
      white: buildEngineLabel(
        this.whiteEngine.identity.name,
        this.whiteEngine.identity.version,
        options.whiteProfile.label,
      ),
      black: buildEngineLabel(
        this.blackEngine.identity.name,
        this.blackEngine.identity.version,
        options.blackProfile.label,
      ),
    };

    this.controller = new GameController({
      startingFen: options.opening.startingFen,
      orientation: 'white',
      metadata,
    });

    this.controller.setExtraHeaders(
      buildArenaExtraHeaders({
        eventTitle: options.eventTitle,
        whiteEngineName: this.whiteEngine.identity.name,
        whiteEngineVersion: this.whiteEngine.identity.version,
        whiteProfile: options.whiteProfile,
        blackEngineName: this.blackEngine.identity.name,
        blackEngineVersion: this.blackEngine.identity.version,
        blackProfile: options.blackProfile,
        timeControl: options.timeControl,
        opening: options.opening,
        gameSeed: this.gameSeed,
        whiteBookSeed: this.whiteBookSeed,
        blackBookSeed: this.blackBookSeed,
      }),
    );
  }

  public getState(): ArenaGameState {
    const snap = this.controller.getSnapshot();
    const gameStatus: GameStatusInfo = this.failureKind
      ? {
          ...snap.status,
          isGameOver: true,
          result: '*',
          termination: `arena_${this.failureKind}`,
        }
      : snap.status;

    return {
      gameId: this.opts.gameId,
      gameIndex: this.opts.gameIndex,
      roundLabel: this.opts.roundLabel,
      whiteParticipantId: this.opts.whiteParticipantId,
      blackParticipantId: this.opts.blackParticipantId,
      whiteProfile: this.opts.whiteProfile,
      blackProfile: this.opts.blackProfile,
      whiteIdentity: this.whiteEngine.identity,
      blackIdentity: this.blackEngine.identity,
      opening: this.opts.opening,
      timeControl: this.opts.timeControl,
      status: this.status,
      failureKind: this.failureKind,
      failureMessage: this.failureMessage,
      whiteClockMs: this.whiteClockMs,
      blackClockMs: this.blackClockMs,
      snapshot: snap,
      gameStatus,
      moves: snap.moves,
      moveTelemetry: [...this.moveTelemetry],
      whiteTelemetry: this.whiteTelemetry,
      blackTelemetry: this.blackTelemetry,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      pgn: snap.pgn,
      metadata: snap.metadata,
      gameSeed: this.gameSeed,
      whiteBookSeed: this.whiteBookSeed,
      blackBookSeed: this.blackBookSeed,
    };
  }

  private emit(): void {
    this.opts.onUpdate?.(this.getState());
  }

  private waitIfPaused(): Promise<void> {
    if (!this.isPaused || this.isStopped || this.disposed) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.pauseResolve = resolve;
    });
  }

  public async pause(): Promise<void> {
    if (this.status !== 'running' || this.isStopped || this.disposed) {
      return;
    }
    this.isPaused = true;
    this.generation += 1;
    this.status = 'paused';
    await Promise.all([
      this.whiteEngine.stop().catch(() => {}),
      this.blackEngine.stop().catch(() => {}),
    ]);
    this.emit();
  }

  public resume(): void {
    if (this.status !== 'paused' || this.isStopped || this.disposed) {
      return;
    }
    this.isPaused = false;
    this.status = 'running';
    const wake = this.pauseResolve;
    this.pauseResolve = null;
    this.emit();
    wake?.();
  }

  public async stop(): Promise<void> {
    if (
      this.status === 'completed' ||
      this.status === 'failed' ||
      this.status === 'stopped'
    ) {
      return;
    }
    this.isStopped = true;
    this.isPaused = false;
    this.generation += 1;
    this.status = 'stopped';
    this.finishedAt = new Date().toISOString();

    const wake = this.pauseResolve;
    this.pauseResolve = null;
    wake?.();

    await Promise.all([
      this.whiteEngine.stop().catch(() => {}),
      this.blackEngine.stop().catch(() => {}),
    ]);
    this.emit();
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.stop();
    await Promise.all([
      this.whiteEngine.dispose().catch(() => {}),
      this.blackEngine.dispose().catch(() => {}),
    ]);
  }

  private checkNaturalOrClaimableDraw(): boolean {
    const snap = this.controller.getSnapshot();
    if (snap.status.isGameOver) {
      return true;
    }
    const drawClass = this.controller.getDrawClassification();
    if (drawClass.claimableReasons.length > 0) {
      // In engine-vs-engine matches, automatically claim FIDE 3-fold / 50-move draws
      // so games never oscillate indefinitely.
      const res = this.controller.claimDraw(drawClass.claimableReasons[0]);
      if (res.success) return true;
    }
    if (snap.totalPlies >= this.maxPlies) {
      this.controller.setArenaDrawOutcome(
        'draw_other',
        'Draw (Max Plies)',
        `Reached Arena maximum ply limit (${this.maxPlies} plies).`,
        'max_plies_adjudication',
      );
      return true;
    }
    return false;
  }

  private failGame(kind: ArenaFailureKind, message: string): ArenaGameState {
    this.status = 'failed';
    this.failureKind = kind;
    this.failureMessage = message;
    this.finishedAt = new Date().toISOString();
    this.emit();
    return this.getState();
  }

  public run(): Promise<ArenaGameState> {
    if (this.runPromise) return this.runPromise;
    this.runPromise = this.executeLoop();
    return this.runPromise;
  }

  private async executeLoop(): Promise<ArenaGameState> {
    this.startedAt = new Date().toISOString();
    this.status = 'running';
    this.emit();

    try {
      await Promise.all([
        this.whiteEngine.initialize(),
        this.blackEngine.initialize(),
      ]);
      await Promise.all([
        this.whiteEngine.notifyNewGame(this.opts.opening.startingFen),
        this.blackEngine.notifyNewGame(this.opts.opening.startingFen),
      ]);
    } catch (error) {
      if (this.isStopped || this.disposed) {
        return this.getState();
      }
      return this.failGame(
        'worker_error',
        error instanceof Error
          ? error.message
          : 'Failed to initialize engine runners.',
      );
    }

    try {
      while (!this.isStopped && !this.disposed) {
        if (this.isPaused) {
          await this.waitIfPaused();
          continue;
        }

        if (this.checkNaturalOrClaimableDraw()) {
          this.status = 'completed';
          this.finishedAt = new Date().toISOString();
          this.emit();
          return this.getState();
        }

        const snap = this.controller.getSnapshot();
        const side: PieceColor = snap.sideToMove;
        const activeEngine = side === 'w' ? this.whiteEngine : this.blackEngine;
        const activeProfile =
          side === 'w' ? this.opts.whiteProfile : this.opts.blackProfile;

        if (this.opts.timeControl.kind === 'fischer') {
          const clockVal = side === 'w' ? this.whiteClockMs : this.blackClockMs;
          if (clockVal !== null && clockVal <= 0) {
            return this.failGame(
              'timeout',
              `${side === 'w' ? 'White' : 'Black'} flagged on time (technical clock expiry).`,
            );
          }
        }

        const turnGen = this.generation;
        const requestId = `arena-${this.opts.gameId}-ply-${snap.totalPlies}-${turnGen}`;
        const turnStartMs = Date.now();
        const historyFens = this.controller.getPositionHistoryFens();
        const movesUci = snap.moves.map((m) => m.uci);
        const sideSeed = side === 'w' ? this.whiteBookSeed : this.blackBookSeed;

        const sharedBookSettings = getSharedOpeningBookManager().getSettings();
        const defaultBookConfig: OpeningBookSearchConfig = {
          enabled: sharedBookSettings.enabled,
          policy: sharedBookSettings.policy,
          maxPly: sharedBookSettings.maxPly,
          minWeight: sharedBookSettings.minWeight,
          variety: sharedBookSettings.variety,
          safetyCheck: sharedBookSettings.safetyCheck,
          seed: sharedBookSettings.seed,
        };

        const rawBookConfig: OpeningBookSearchConfig =
          activeProfile.searchConfig.openingBook ??
          this.opts.openingBook ??
          defaultBookConfig;

        const resolvedOpeningBook: OpeningBookSearchConfig =
          activeProfile.searchConfig.openingBook?.seed !== undefined
            ? {...rawBookConfig}
            : {
                ...rawBookConfig,
                seed:
                  rawBookConfig.seed !== undefined
                    ? deriveSeed(rawBookConfig.seed, sideSeed)
                    : sideSeed,
              };

        const searchResult = await activeEngine.search({
          requestId,
          startingFen: this.opts.opening.startingFen,
          movesUci,
          currentFen: snap.fen,
          historyFens,
          config: {
            ...activeProfile.searchConfig,
            openingBook: resolvedOpeningBook,
          },
          clock:
            this.opts.timeControl.kind === 'fischer' &&
            this.whiteClockMs !== null &&
            this.blackClockMs !== null
              ? {
                  whiteTimeMs: this.whiteClockMs,
                  blackTimeMs: this.blackClockMs,
                  whiteIncrementMs: this.opts.timeControl.incrementMs,
                  blackIncrementMs: this.opts.timeControl.incrementMs,
                  sideToMove: side,
                }
              : undefined,
          onProgress: (partial) => {
            if (
              this.isStopped ||
              this.isPaused ||
              this.disposed ||
              turnGen !== this.generation
            ) {
              return;
            }
            const sideTelem: ArenaSideTelemetry = {
              ...partial,
              engineId: activeEngine.identity.id,
              engineName: activeEngine.identity.name,
              engineVersion: activeEngine.identity.version,
              profileLabel: activeProfile.label,
              scoreSideToMove: side,
            };
            if (side === 'w') this.whiteTelemetry = sideTelem;
            else this.blackTelemetry = sideTelem;
            this.emit();
          },
        });

        // If paused, stopped, or disposed while awaiting worker response:
        // Strictly ignore/discard result and loop/exit cleanly without corrupting board.
        if (this.isStopped || this.disposed) {
          return this.getState();
        }
        if (this.isPaused || turnGen !== this.generation) {
          await this.waitIfPaused();
          continue;
        }

        if (!searchResult.ok) {
          if (searchResult.failureKind === 'cancelled') {
            if (this.isPaused) {
              await this.waitIfPaused();
              continue;
            }
            if (this.isStopped || this.disposed) {
              return this.getState();
            }
          }
          return this.failGame(
            searchResult.failureKind,
            searchResult.errorMessage,
          );
        }

        // Verify clocks strictly if Fischer time control enabled
        const elapsedWallMs = Math.max(
          1,
          searchResult.telemetry.elapsedMs || Date.now() - turnStartMs,
        );
        if (this.opts.timeControl.kind === 'fischer') {
          if (side === 'w' && this.whiteClockMs !== null) {
            this.whiteClockMs = Math.max(
              0,
              this.whiteClockMs - elapsedWallMs,
            );
            if (this.whiteClockMs <= 0) {
              return this.failGame('timeout', 'White ran out of time during move search.');
            }
            this.whiteClockMs += this.opts.timeControl.incrementMs;
          } else if (side === 'b' && this.blackClockMs !== null) {
            this.blackClockMs = Math.max(
              0,
              this.blackClockMs - elapsedWallMs,
            );
            if (this.blackClockMs <= 0) {
              return this.failGame('timeout', 'Black ran out of time during move search.');
            }
            this.blackClockMs += this.opts.timeControl.incrementMs;
          }
        }

        const sideTelem: ArenaSideTelemetry = {
          ...searchResult.telemetry,
          engineId: activeEngine.identity.id,
          engineName: activeEngine.identity.name,
          engineVersion: activeEngine.identity.version,
          profileLabel: activeProfile.label,
          scoreSideToMove: side,
        };
        if (side === 'w') this.whiteTelemetry = sideTelem;
        else this.blackTelemetry = sideTelem;

        // If engine signaled terminal at current position, verify rules status
        if (!searchResult.bestMoveUci) {
          if (this.checkNaturalOrClaimableDraw()) {
            this.status = 'completed';
            this.finishedAt = new Date().toISOString();
            this.emit();
            return this.getState();
          }
          return this.failGame(
            'illegal_move',
            `${activeProfile.label} returned null move in a non-terminal position.`,
          );
        }

        // Strictly validate returned move against authoritative chess.js rules
        const acceptance = verifyMoveAgainstChessJs(
          snap.fen,
          searchResult.bestMoveUci,
        );
        if (!acceptance.accepted || !acceptance.parsedMove) {
          return this.failGame(
            'illegal_move',
            acceptance.accepted
              ? 'Missing parsed move fields.'
              : acceptance.message,
          );
        }

        const applied = this.controller.makeMove({
          from: acceptance.parsedMove.from as SquareName,
          to: acceptance.parsedMove.to as SquareName,
          promotion: acceptance.parsedMove.promotion,
        });

        if (!applied.success || !applied.move) {
          return this.failGame(
            'illegal_move',
            applied.error ??
              `Failed to apply engine move ${searchResult.bestMoveUci}.`,
          );
        }

        this.moveTelemetry.push({
          ply: applied.move.ply,
          color: side,
          san: applied.move.san,
          uci: applied.move.uci,
          elapsedMs: searchResult.telemetry.elapsedMs,
          completedDepth: searchResult.telemetry.depth,
          nodes: searchResult.telemetry.nodes,
          qNodes: searchResult.telemetry.qNodes,
          totalNodes: searchResult.telemetry.totalNodes,
          nodesPerSecond: searchResult.telemetry.nodesPerSecond,
          score: searchResult.telemetry.score,
          pvUci: searchResult.telemetry.pvUci,
          source: searchResult.telemetry.source,
          bookInfo: searchResult.telemetry.bookInfo,
          bookExitReason: searchResult.telemetry.bookExitReason,
          bookDiagnostics: searchResult.telemetry.bookDiagnostics,
        });

        this.emit();
      }
    } catch (error) {
      if (this.isStopped || this.disposed) {
        return this.getState();
      }
      return this.failGame(
        'engine_error',
        error instanceof Error ? error.message : 'Unexpected Arena game runner error.',
      );
    } finally {
      await Promise.all([
        this.whiteEngine.dispose().catch(() => {}),
        this.blackEngine.dispose().catch(() => {}),
      ]);
    }

    return this.getState();
  }
}
