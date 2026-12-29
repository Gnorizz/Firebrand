/**
 * FIREBRAND Stage 5 — Round-Robin Tournament Controller.
 *
 * Schedules round-robin pairings across 2..8 configured engine participants,
 * alternates White/Black colors, executes games with bounded concurrency via
 * isolated `ArenaGameRunner` instances, computes live standings & documented
 * tie-breakers, and strictly keeps unfinished/failed games out of chess standings.
 */

import type {
  ArenaEngineInstanceFactory,
  ArenaGameState,
  MatchLifecycleStatus,
  TournamentConfiguration,
  TournamentPairing,
  TournamentParticipant,
  TournamentSessionState,
} from './arenaTypes';
import {ArenaGameRunner} from './arenaGameRunner';
import {
  computeTournamentStandings,
  ROUND_ROBIN_TIE_BREAK_POLICY,
} from './arenaStats';
import {
  ArenaEngineRegistry,
  validateTournamentConfiguration,
} from './engineRegistry';
import {deriveSeed, generateEntropySeed} from '../book/bookPolicy';
import {createArenaEngineInstanceFactory} from './firebrandArenaRunner';

export type TournamentStateListener = (state: TournamentSessionState) => void;

let tournamentCounter = 0;
function nextTournamentId(): string {
  tournamentCounter += 1;
  return `tourney-${Date.now().toString(36)}-${tournamentCounter}`;
}

export interface ScheduledPairingSpec {
  readonly roundNumber: number;
  readonly gameIndex: number;
  readonly white: TournamentParticipant;
  readonly black: TournamentParticipant;
}

/**
 * Generates deterministic Circle-Method round-robin rounds across `participants`,
 * repeating `gamesPerPairing` times with alternating colors when `alternateColors` is true.
 */
export function buildRoundRobinSchedule(params: {
  readonly participants: readonly TournamentParticipant[];
  readonly gamesPerPairing: number;
  readonly alternateColors: boolean;
}): ScheduledPairingSpec[] {
  const {participants, gamesPerPairing, alternateColors} = params;
  const list: Array<TournamentParticipant | null> = [...participants];
  if (list.length % 2 === 1) {
    list.push(null); // bye slot
  }
  const n = list.length;
  const roundsPerCycle = n - 1;
  const half = n / 2;

  const basePairs: Array<{roundInCycle: number; a: TournamentParticipant; b: TournamentParticipant}> = [];
  const rotating = [...list];

  for (let roundIdx = 0; roundIdx < roundsPerCycle; roundIdx += 1) {
    for (let i = 0; i < half; i += 1) {
      const p1 = rotating[i];
      const p2 = rotating[n - 1 - i];
      if (p1 && p2) {
        const swap = roundIdx % 2 === 1 && i === 0;
        basePairs.push({
          roundInCycle: roundIdx + 1,
          a: swap ? p2 : p1,
          b: swap ? p1 : p2,
        });
      }
    }
    // Rotate keeping index 0 fixed
    const last = rotating.pop()!;
    rotating.splice(1, 0, last);
  }

  const schedule: ScheduledPairingSpec[] = [];
  let gameIndex = 0;
  for (let cycle = 0; cycle < gamesPerPairing; cycle += 1) {
    const flipCycleColors = alternateColors && cycle % 2 === 1;
    for (const pair of basePairs) {
      gameIndex += 1;
      schedule.push({
        roundNumber: cycle * roundsPerCycle + pair.roundInCycle,
        gameIndex,
        white: flipCycleColors ? pair.b : pair.a,
        black: flipCycleColors ? pair.a : pair.b,
      });
    }
  }

  return schedule;
}

export class ArenaTournamentController {
  private registry: ArenaEngineRegistry;
  private createEngineInstance: ArenaEngineInstanceFactory;
  private readonly listeners = new Set<TournamentStateListener>();

  private tournamentId: string;
  private config: TournamentConfiguration;
  private status: MatchLifecycleStatus = 'configured';
  private activeGameId: string | null = null;
  private errorMessage: string | null = null;
  private createdAt: string;
  private updatedAt: string;

  private runners: ArenaGameRunner[] = [];
  private runnerMeta = new Map<
    string,
    {roundNumber: number; gameIndex: number; pairingId: string}
  >();
  private gameStates = new Map<string, ArenaGameState>();
  private gameOrder: string[] = [];

  private generation = 0;
  private runningPromise: Promise<TournamentSessionState> | null = null;
  private paused = false;
  private stopped = false;
  private disposed = false;
  private pauseWaiters: Array<() => void> = [];

  constructor(options: {
    readonly config: TournamentConfiguration;
    readonly registry?: ArenaEngineRegistry;
    readonly createEngineInstance?: ArenaEngineInstanceFactory;
  }) {
    this.registry = options.registry ?? new ArenaEngineRegistry();
    this.createEngineInstance =
      options.createEngineInstance ??
      createArenaEngineInstanceFactory({registry: this.registry});
    this.tournamentId = options.config.tournamentId ?? nextTournamentId();
    this.config = options.config;
    this.createdAt = new Date().toISOString();
    this.updatedAt = this.createdAt;
    this.buildRunners();
  }

  private buildRunners(): void {
    this.runners = [];
    this.runnerMeta.clear();
    this.gameStates.clear();
    this.gameOrder = [];

    const schedule = buildRoundRobinSchedule({
      participants: this.config.participants,
      gamesPerPairing: this.config.gamesPerPairing,
      alternateColors: this.config.alternateColors,
    });

    for (const item of schedule) {
      const gameId = `${this.tournamentId}-r${item.roundNumber}-g${item.gameIndex}`;
      const pairingId = `pair-${item.roundNumber}-${item.gameIndex}`;
      const expectedGen = this.generation;
      const gameSeed =
        this.config.bookSeed !== undefined
          ? deriveSeed(
              this.config.bookSeed,
              'tournament',
              this.tournamentId,
              'round',
              item.roundNumber,
              'game',
              item.gameIndex,
            )
          : generateEntropySeed();

      const runner = new ArenaGameRunner({
        gameId,
        gameIndex: item.gameIndex,
        roundLabel: `Round ${item.roundNumber} · Game ${item.gameIndex}`,
        eventTitle: this.config.name,
        whiteParticipantId: item.white.participantId,
        blackParticipantId: item.black.participantId,
        whiteProfile: item.white.profile,
        blackProfile: item.black.profile,
        opening: this.config.opening,
        timeControl: this.config.timeControl,
        maxPlies: this.config.maxPlies,
        gameSeed,
        openingBook: this.config.openingBook,
        createEngineInstance: this.createEngineInstance,
        onUpdate: (nextGameState) => {
          if (this.disposed || expectedGen !== this.generation) return;
          this.gameStates.set(nextGameState.gameId, nextGameState);
          this.updatedAt = new Date().toISOString();
          this.emit();
        },
      });

      this.runners.push(runner);
      this.runnerMeta.set(gameId, {
        roundNumber: item.roundNumber,
        gameIndex: item.gameIndex,
        pairingId,
      });
      this.gameOrder.push(gameId);
      this.gameStates.set(gameId, runner.getState());
    }

    if (!this.activeGameId || !this.gameStates.has(this.activeGameId)) {
      this.activeGameId = this.gameOrder[0] ?? null;
    }
  }

  public subscribe(listener: TournamentStateListener): () => void {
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

  public getState(): TournamentSessionState {
    const games = this.gameOrder
      .map((id) => this.gameStates.get(id))
      .filter((g): g is ArenaGameState => g !== undefined);

    const standings = computeTournamentStandings({
      participants: this.config.participants,
      games,
    });

    const pairings: TournamentPairing[] = games.map((g) => {
      const meta = this.runnerMeta.get(g.gameId);
      return {
        pairingId: meta?.pairingId ?? g.gameId,
        roundNumber: meta?.roundNumber ?? 1,
        gameIndex: g.gameIndex,
        gameId: g.gameId,
        whiteParticipantId: g.whiteParticipantId,
        blackParticipantId: g.blackParticipantId,
        status: g.status,
        result: g.status === 'completed' ? g.gameStatus.result : '*',
        failureKind: g.failureKind,
      };
    });

    const completedGamesCount = games.filter((g) => g.status === 'completed').length;
    const failedGamesCount = games.filter((g) => g.status === 'failed').length;

    return {
      tournamentId: this.tournamentId,
      config: this.config,
      status: this.status,
      tieBreakPolicy: ROUND_ROBIN_TIE_BREAK_POLICY,
      standings,
      pairings,
      games,
      activeGameId: this.activeGameId,
      completedGamesCount,
      failedGamesCount,
      totalGamesCount: games.length,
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
    nextConfig: TournamentConfiguration,
  ): Promise<{ok: true} | {ok: false; error: string}> {
    if (this.status === 'running' || this.status === 'paused') {
      return {
        ok: false,
        error: 'Stop the active tournament before editing its configuration.',
      };
    }
    const validation = validateTournamentConfiguration(nextConfig, this.registry);
    if (!validation.ok) return validation;

    await this.disposeRunners();
    this.generation += 1;
    this.tournamentId = nextConfig.tournamentId ?? nextTournamentId();
    this.config = nextConfig;
    this.status = 'configured';
    this.errorMessage = null;
    this.createdAt = new Date().toISOString();
    this.updatedAt = this.createdAt;
    this.paused = false;
    this.stopped = false;
    this.runningPromise = null;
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

  public async start(): Promise<TournamentSessionState> {
    if (this.disposed) return this.getState();
    if (this.runningPromise) {
      if (this.status === 'paused') {
        this.resume();
      }
      return this.runningPromise;
    }

    const validation = validateTournamentConfiguration(this.config, this.registry);
    if (!validation.ok) {
      this.status = 'error';
      this.errorMessage = validation.error;
      this.emit();
      return this.getState();
    }

    if (
      this.status === 'completed' ||
      this.status === 'stopped' ||
      this.status === 'error'
    ) {
      await this.disposeRunners();
      this.generation += 1;
      this.buildRunners();
    }

    this.paused = false;
    this.stopped = false;
    this.errorMessage = null;
    this.status = 'running';
    this.updatedAt = new Date().toISOString();
    this.emit();

    const expectedGen = this.generation;
    this.runningPromise = this.runSchedule(expectedGen).finally(() => {
      if (this.generation === expectedGen) {
        this.runningPromise = null;
      }
    });
    return this.runningPromise;
  }

  private async runSchedule(expectedGen: number): Promise<TournamentSessionState> {
    const queue = [...this.runners];
    const workerCount = Math.min(this.config.maxConcurrency, queue.length);

    const workerLoop = async () => {
      while (queue.length > 0) {
        if (this.stopped || this.disposed || expectedGen !== this.generation) {
          return;
        }
        if (this.paused) {
          await this.waitIfPaused();
          continue;
        }
        const nextRunner = queue.shift();
        if (!nextRunner) return;

        const finalGame = await nextRunner.run();
        if (this.disposed || expectedGen !== this.generation) {
          return;
        }
        this.gameStates.set(finalGame.gameId, finalGame);
        this.updatedAt = new Date().toISOString();
        this.emit();
      }
    };

    await Promise.all(Array.from({length: workerCount}, () => workerLoop()));

    if (this.disposed || expectedGen !== this.generation) {
      return this.getState();
    }

    if (this.stopped) {
      for (const runner of this.runners) {
        const st = runner.getState();
        if (st.status === 'queued') {
          await runner.stop();
          this.gameStates.set(st.gameId, runner.getState());
        }
      }
      this.status = 'stopped';
    } else {
      const states = Array.from(this.gameStates.values());
      const failedCount = states.filter((g) => g.status === 'failed').length;
      const allFailed = states.length > 0 && failedCount === states.length;
      this.status = allFailed ? 'error' : 'completed';
      if (failedCount > 0) {
        this.errorMessage = `${failedCount} tournament game(s) failed and were excluded from chess standings.`;
      }
    }

    this.updatedAt = new Date().toISOString();
    this.emit();
    return this.getState();
  }

  public async pause(): Promise<void> {
    if (this.status !== 'running' || this.stopped || this.disposed) return;
    this.paused = true;
    this.status = 'paused';
    this.updatedAt = new Date().toISOString();
    await Promise.all(this.runners.map((r) => r.pause()));
    this.emit();
  }

  public resume(): void {
    if (this.status !== 'paused' || this.stopped || this.disposed) return;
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
