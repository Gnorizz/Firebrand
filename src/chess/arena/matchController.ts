/**
 * FIREBRAND Stage 5 — Multi-Game Match Controller with Bounded Concurrency.
 *
 * Orchestrates single games or multi-game engine matches (self-play or
 * cross-engine via unified `ArenaEngineInstanceFactory`):
 * - Independent `ArenaGameRunner` per game (zero shared mutable search state)
 * - Alternating White/Black colors across games when configured
 * - Bounded worker concurrency (`maxConcurrency`, 1..4)
 * - Clean start, pause, resume, stop, restart, and live game inspection
 * - Prevents duplicate completions and stale updates across match generations
 */

import type {
  ArenaEngineInstanceFactory,
  ArenaGameState,
  MatchConfiguration,
  MatchLifecycleStatus,
  MatchSessionState,
  TournamentParticipant,
} from './arenaTypes';
import {ArenaGameRunner} from './arenaGameRunner';
import {computeMatchSummaryStats} from './arenaStats';
import {
  ArenaEngineRegistry,
  validateMatchConfiguration,
} from './engineRegistry';
import {deriveSeed, generateEntropySeed} from '../book/bookPolicy';
import {createArenaEngineInstanceFactory} from './firebrandArenaRunner';

export type MatchStateListener = (state: MatchSessionState) => void;

let matchCounter = 0;
function nextMatchId(): string {
  matchCounter += 1;
  return `match-${Date.now().toString(36)}-${matchCounter}`;
}

export class ArenaMatchController {
  private registry: ArenaEngineRegistry;
  private createEngineInstance: ArenaEngineInstanceFactory;
  private readonly listeners = new Set<MatchStateListener>();

  private matchId: string;
  private config: MatchConfiguration;
  private status: MatchLifecycleStatus = 'configured';
  private activeGameId: string | null = null;
  private errorMessage: string | null = null;
  private createdAt: string;
  private updatedAt: string;

  private runners: ArenaGameRunner[] = [];
  private gameStates = new Map<string, ArenaGameState>();
  private gameOrder: string[] = [];

  private participantA: TournamentParticipant;
  private participantB: TournamentParticipant;

  private matchGeneration = 0;
  private runningPromise: Promise<MatchSessionState> | null = null;
  private paused = false;
  private stopped = false;
  private disposed = false;
  private pauseWaiters: Array<() => void> = [];

  constructor(options: {
    readonly config: MatchConfiguration;
    readonly registry?: ArenaEngineRegistry;
    readonly createEngineInstance?: ArenaEngineInstanceFactory;
  }) {
    this.registry = options.registry ?? new ArenaEngineRegistry();
    this.createEngineInstance =
      options.createEngineInstance ??
      createArenaEngineInstanceFactory({registry: this.registry});
    this.matchId = options.config.matchId ?? nextMatchId();
    this.config = options.config;
    this.createdAt = new Date().toISOString();
    this.updatedAt = this.createdAt;

    const regA = this.registry.get(this.config.whiteProfile.engineId);
    const regB = this.registry.get(this.config.blackProfile.engineId);

    this.participantA = {
      participantId: 'player-a',
      profile: this.config.whiteProfile,
      identity: regA?.identity ?? {
        id: this.config.whiteProfile.engineId,
        name: this.config.whiteProfile.label,
        author: 'Unknown',
        version: 'Unknown',
        kind: 'firebrand',
        protocol: 'internal_worker',
      },
    };
    this.participantB = {
      participantId: 'player-b',
      profile: this.config.blackProfile,
      identity: regB?.identity ?? {
        id: this.config.blackProfile.engineId,
        name: this.config.blackProfile.label,
        author: 'Unknown',
        version: 'Unknown',
        kind: 'firebrand',
        protocol: 'internal_worker',
      },
    };

    this.buildRunners();
  }

  private buildRunners(): void {
    this.runners = [];
    this.gameStates.clear();
    this.gameOrder = [];

    for (let i = 0; i < this.config.gameCount; i += 1) {
      const gameIndex = i + 1;
      const swapColors = this.config.alternateColors && i % 2 === 1;
      const whiteParticipantId = swapColors
        ? this.participantB.participantId
        : this.participantA.participantId;
      const blackParticipantId = swapColors
        ? this.participantA.participantId
        : this.participantB.participantId;
      const whiteProfile = swapColors
        ? this.config.blackProfile
        : this.config.whiteProfile;
      const blackProfile = swapColors
        ? this.config.whiteProfile
        : this.config.blackProfile;

      const gameId = `${this.matchId}-g${gameIndex}`;
      const expectedGen = this.matchGeneration;
      const gameSeed =
        this.config.bookSeed !== undefined
          ? deriveSeed(this.config.bookSeed, 'match', this.matchId, 'game', gameIndex)
          : generateEntropySeed();

      const runner = new ArenaGameRunner({
        gameId,
        gameIndex,
        roundLabel: `Game ${gameIndex}/${this.config.gameCount}`,
        eventTitle: this.config.name,
        whiteParticipantId,
        blackParticipantId,
        whiteProfile,
        blackProfile,
        opening: this.config.opening,
        timeControl: this.config.timeControl,
        maxPlies: this.config.maxPlies,
        gameSeed,
        openingBook: this.config.openingBook,
        createEngineInstance: this.createEngineInstance,
        onUpdate: (nextGameState) => {
          if (this.disposed || expectedGen !== this.matchGeneration) return;
          this.gameStates.set(nextGameState.gameId, nextGameState);
          this.updatedAt = new Date().toISOString();
          this.emit();
        },
      });

      this.runners.push(runner);
      this.gameOrder.push(gameId);
      this.gameStates.set(gameId, runner.getState());
    }

    if (
      !this.activeGameId ||
      !this.gameStates.has(this.activeGameId)
    ) {
      this.activeGameId = this.gameOrder[0] ?? null;
    }
  }

  public subscribe(listener: MatchStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) {
      listener(state);
    }
  }

  public getState(): MatchSessionState {
    const games = this.gameOrder
      .map((id) => this.gameStates.get(id))
      .filter((g): g is ArenaGameState => g !== undefined);

    const summary = computeMatchSummaryStats({
      games,
      participantA: this.participantA,
      participantB: this.participantB,
    });

    return {
      matchId: this.matchId,
      config: this.config,
      status: this.status,
      activeGameId: this.activeGameId,
      games,
      summary,
      errorMessage: this.errorMessage,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }

  public selectGame(gameId: string): void {
    if (!this.gameStates.has(gameId)) return;
    this.activeGameId = gameId;
    this.emit();
  }

  public setRuntimeContext(
    registry: ArenaEngineRegistry,
    createEngineInstance: ArenaEngineInstanceFactory,
  ): void {
    this.registry = registry;
    this.createEngineInstance = createEngineInstance;
  }

  public async updateConfiguration(
    nextConfig: MatchConfiguration,
  ): Promise<{ok: true} | {ok: false; error: string}> {
    if (this.status === 'running' || this.status === 'paused') {
      return {
        ok: false,
        error: 'Stop the active match before changing match configuration.',
      };
    }
    const validation = validateMatchConfiguration(nextConfig, this.registry);
    if (!validation.ok) {
      return validation;
    }

    await this.disposeRunners();
    this.matchGeneration += 1;
    this.matchId = nextConfig.matchId ?? nextMatchId();
    this.config = nextConfig;
    this.status = 'configured';
    this.errorMessage = null;
    this.createdAt = new Date().toISOString();
    this.updatedAt = this.createdAt;
    this.paused = false;
    this.stopped = false;
    this.runningPromise = null;

    const regA = this.registry.get(nextConfig.whiteProfile.engineId)!;
    const regB = this.registry.get(nextConfig.blackProfile.engineId)!;
    this.participantA = {
      participantId: 'player-a',
      profile: nextConfig.whiteProfile,
      identity: regA.identity,
    };
    this.participantB = {
      participantId: 'player-b',
      profile: nextConfig.blackProfile,
      identity: regB.identity,
    };

    this.buildRunners();
    this.emit();
    return {ok: true};
  }

  private waitIfPaused(): Promise<void> {
    if (!this.paused || this.stopped || this.disposed) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.pauseWaiters.push(resolve);
    });
  }

  public async start(): Promise<MatchSessionState> {
    if (this.disposed) {
      return this.getState();
    }
    if (this.runningPromise) {
      if (this.status === 'paused') {
        this.resume();
      }
      return this.runningPromise;
    }

    const validation = validateMatchConfiguration(this.config, this.registry);
    if (!validation.ok) {
      this.status = 'error';
      this.errorMessage = validation.error;
      this.emit();
      return this.getState();
    }

    if (this.status === 'completed' || this.status === 'stopped' || this.status === 'error') {
      await this.disposeRunners();
      this.matchGeneration += 1;
      this.buildRunners();
    }

    this.paused = false;
    this.stopped = false;
    this.errorMessage = null;
    this.status = 'running';
    this.updatedAt = new Date().toISOString();
    this.emit();

    const expectedGen = this.matchGeneration;
    this.runningPromise = this.runQueue(expectedGen).finally(() => {
      if (this.matchGeneration === expectedGen) {
        this.runningPromise = null;
      }
    });
    return this.runningPromise;
  }

  private async runQueue(expectedGen: number): Promise<MatchSessionState> {
    const queue = [...this.runners];
    const workerCount = Math.min(this.config.maxConcurrency, queue.length);

    const workerLoop = async () => {
      while (queue.length > 0) {
        if (this.stopped || this.disposed || expectedGen !== this.matchGeneration) {
          return;
        }
        if (this.paused) {
          await this.waitIfPaused();
          continue;
        }
        const nextRunner = queue.shift();
        if (!nextRunner) return;

        // If user currently inspects a queued/finished game and no game is active,
        // keep activeGameId pointing to the currently selected valid game.
        const finalGameState = await nextRunner.run();
        if (this.disposed || expectedGen !== this.matchGeneration) {
          return;
        }
        this.gameStates.set(finalGameState.gameId, finalGameState);
        this.updatedAt = new Date().toISOString();
        this.emit();
      }
    };

    await Promise.all(Array.from({length: workerCount}, () => workerLoop()));

    if (this.disposed || expectedGen !== this.matchGeneration) {
      return this.getState();
    }

    if (this.stopped) {
      // Mark any untouched queued runners as stopped cleanly
      for (const runner of this.runners) {
        const cur = runner.getState();
        if (cur.status === 'queued') {
          await runner.stop();
          this.gameStates.set(cur.gameId, runner.getState());
        }
      }
      this.status = 'stopped';
    } else {
      const states = Array.from(this.gameStates.values());
      const anyFailed = states.some((g) => g.status === 'failed');
      const allFailed = states.length > 0 && states.every((g) => g.status === 'failed');
      this.status = allFailed ? 'error' : 'completed';
      if (anyFailed) {
        const failedCount = states.filter((g) => g.status === 'failed').length;
        this.errorMessage = `${failedCount} of ${states.length} game(s) failed due to an engine/worker/time fault.`;
      }
    }

    this.updatedAt = new Date().toISOString();
    this.emit();
    return this.getState();
  }

  public async pause(): Promise<void> {
    if (this.status !== 'running' || this.stopped || this.disposed) {
      return;
    }
    this.paused = true;
    this.status = 'paused';
    this.updatedAt = new Date().toISOString();
    await Promise.all(this.runners.map((r) => r.pause()));
    this.emit();
  }

  public resume(): void {
    if (this.status !== 'paused' || this.stopped || this.disposed) {
      return;
    }
    this.paused = false;
    this.status = 'running';
    this.updatedAt = new Date().toISOString();
    const waiters = this.pauseWaiters;
    this.pauseWaiters = [];
    for (const wake of waiters) wake();
    for (const runner of this.runners) {
      runner.resume();
    }
    this.emit();
  }

  public async stop(): Promise<void> {
    if (this.disposed) return;
    if (
      this.status !== 'running' &&
      this.status !== 'paused' &&
      this.status !== 'configured'
    ) {
      return;
    }
    this.stopped = true;
    this.paused = false;
    const waiters = this.pauseWaiters;
    this.pauseWaiters = [];
    for (const wake of waiters) wake();

    await Promise.all(this.runners.map((r) => r.stop()));
    this.status = 'stopped';
    this.updatedAt = new Date().toISOString();
    this.emit();
  }

  public async restart(): Promise<MatchSessionState> {
    await this.stop();
    await this.disposeRunners();
    this.matchGeneration += 1;
    this.status = 'configured';
    this.errorMessage = null;
    this.buildRunners();
    this.emit();
    return this.start();
  }

  private async disposeRunners(): Promise<void> {
    await Promise.all(this.runners.map((r) => r.dispose().catch(() => {})));
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.stopped = true;
    this.paused = false;
    const waiters = this.pauseWaiters;
    this.pauseWaiters = [];
    for (const wake of waiters) wake();
    await this.disposeRunners();
    this.listeners.clear();
  }
}
