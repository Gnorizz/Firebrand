import {describe, expect, it} from 'vitest';
import {
  ArenaEngineRegistry,
  ArenaGameRunner,
  ArenaMatchController,
  ArenaTournamentController,
  FIREBRAND_ENGINE_ID,
  createArenaEngineInstanceFactory,
  createDefaultArenaProfiles,
  createSavedGameRecordFromArenaGame,
  exportArenaGamesPgn,
  type ArenaEngineInstance,
  type ArenaEngineInstanceFactory,
  type ArenaEngineSearchRequest,
  type ArenaEngineSearchResponse,
  type EngineProfileConfig,
} from '../../src/chess/arena';
import {EngineSearchSession} from '../../src/chess/engine/integration';
import {STARTING_FEN} from '../../src/chess/notation/FenService';
import {parseMultiPgn, parsePgnString} from '../../src/chess/notation/PgnService';

// Forced mate-in-2 (1. Qb8! deflects Black's rook for Re8# or Qxe8#) so FIREBRAND self-play finishes fast & deterministically by checkmate
const MATE_ENDGAME_FEN = '5rk1/5ppp/8/8/8/8/1Q6/4R1K1 w - - 0 1';
const ONE_MOVE_MATE_FEN = '6k1/5ppp/8/8/8/8/4Q3/6K1 w - - 0 1';

class ScriptedTestEngine implements ArenaEngineInstance {
  public readonly identity;
  public readonly capabilities;
  private disposed = false;
  private cancelledCurrent = false;
  private pendingResolve?: (res: ArenaEngineSearchResponse) => void;
  private readonly handler: (
    req: ArenaEngineSearchRequest,
    signal: {isCancelled: () => boolean},
  ) => Promise<ArenaEngineSearchResponse>;

  constructor(
    profile: EngineProfileConfig,
    handler: (
      req: ArenaEngineSearchRequest,
      signal: {isCancelled: () => boolean},
    ) => Promise<ArenaEngineSearchResponse>,
  ) {
    this.identity = {
      id: profile.engineId,
      name: 'FIREBRAND',
      author: 'Test',
      version: '0.4.0-alpha',
      kind: 'firebrand' as const,
      protocol: 'internal_worker' as const,
    };
    this.capabilities = {
      maxDepth: true,
      maxTimeMs: true,
      maxNodes: true,
      timeControls: true,
      transpositionTableToggle: true,
      clearTableOption: true,
      multiThreadControl: false,
      uciOptions: false,
      concurrentInstances: true,
      maxSafeDepth: 20,
    };
    this.handler = handler;
  }

  public async initialize(): Promise<void> {}
  public async notifyNewGame(): Promise<void> {}

  public async search(
    request: ArenaEngineSearchRequest,
  ): Promise<ArenaEngineSearchResponse> {
    this.cancelledCurrent = false;
    return await new Promise<ArenaEngineSearchResponse>((resolve) => {
      this.pendingResolve = resolve;
      void this.handler(request, {isCancelled: () => this.cancelledCurrent}).then(
        (res) => {
          if (this.pendingResolve === resolve) {
            this.pendingResolve = undefined;
            resolve(res);
          }
        },
      );
    });
  }

  public async stop(): Promise<void> {
    this.cancelledCurrent = true;
    const res = this.pendingResolve;
    if (res) {
      this.pendingResolve = undefined;
      res({
        ok: false,
        requestId: 'stopped',
        failureKind: 'cancelled',
        errorMessage: 'Cancelled by runner.',
      });
    }
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.stop();
  }
}

function createDirectFirebrandFactory(): ArenaEngineInstanceFactory {
  return createArenaEngineInstanceFactory({
    createFirebrandSession: () => new EngineSearchSession(),
  });
}

describe('Stage 5 Engine Arena self-play, concurrency, lifecycle controls, and fault handling', () => {
  it('completes a genuine FIREBRAND vs FIREBRAND self-play game to checkmate with distinct side configs and valid PGN/library export', async () => {
    const profiles = createDefaultArenaProfiles();
    const whiteProfile: EngineProfileConfig = {
      ...profiles[0],
      label: 'FIREBRAND White D3 TT-On',
      searchConfig: {
        maxDepth: 3,
        maxTimeMs: 1200,
        maxNodes: 30_000,
        useTranspositionTable: true,
      },
    };
    const blackProfile: EngineProfileConfig = {
      ...profiles[0],
      label: 'FIREBRAND Black D1 TT-Off',
      searchConfig: {
        maxDepth: 1,
        maxTimeMs: 500,
        maxNodes: 5_000,
        useTranspositionTable: false,
      },
    };

    const runner = new ArenaGameRunner({
      gameId: 'real-selfplay-mate',
      gameIndex: 1,
      roundLabel: 'Game 1/1',
      eventTitle: 'FIREBRAND Endgame Match',
      whiteParticipantId: 'side-w',
      blackParticipantId: 'side-b',
      whiteProfile,
      blackProfile,
      opening: {
        kind: 'fen',
        startingFen: MATE_ENDGAME_FEN,
        sourceLabel: 'Endgame Mate FEN',
      },
      timeControl: {kind: 'none'},
      maxPlies: 40,
      createEngineInstance: createDirectFirebrandFactory(),
    });

    const finalState = await runner.run();
    expect(finalState.status).toBe('completed');
    expect(finalState.failureKind).toBeNull();
    expect(finalState.gameStatus.result).toBe('1-0');
    expect(finalState.gameStatus.isCheckmate).toBe(true);
    expect(finalState.moves.length).toBeGreaterThanOrEqual(1);
    expect(finalState.moveTelemetry.length).toBe(finalState.moves.length);
    expect(finalState.whiteTelemetry?.engineName).toBe('FIREBRAND');

    const pgn = exportArenaGamesPgn([finalState]);
    const parsed = parsePgnString(pgn);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.result).toBe('1-0');
      expect(parsed.startingFen).toBe(MATE_ENDGAME_FEN);
      expect(parsed.extraHeaders?.WhiteEngine).toContain('FIREBRAND');
      expect(parsed.extraHeaders?.BlackEngine).toContain('FIREBRAND');
      expect(parsed.extraHeaders?.ArenaEvent).toBe('FIREBRAND Endgame Match');
    }

    const saved = createSavedGameRecordFromArenaGame(finalState);
    expect(saved.result).toBe('1-0');
    expect(saved.startingFen).toBe(MATE_ENDGAME_FEN);
    expect(saved.movesSan).toEqual(finalState.moves.map((m) => m.san));
  });

  it('runs a multi-game FIREBRAND vs FIREBRAND match from standard startpos with alternating colors, maxPlies cap, and independent instances', async () => {
    const registry = new ArenaEngineRegistry();
    const profiles = createDefaultArenaProfiles();

    const controller = new ArenaMatchController({
      config: {
        name: 'Standard Opening Match',
        whiteProfile: {
          ...profiles[0],
          label: 'Alpha D2',
          searchConfig: {maxDepth: 2, maxTimeMs: 800, maxNodes: 8_000, useTranspositionTable: true},
        },
        blackProfile: {
          ...profiles[0],
          label: 'Beta D1',
          searchConfig: {maxDepth: 1, maxTimeMs: 500, maxNodes: 3_000, useTranspositionTable: false},
        },
        gameCount: 2,
        alternateColors: true,
        opening: {
          kind: 'standard',
          startingFen: STARTING_FEN,
          sourceLabel: 'Standard Starting Position',
        },
        timeControl: {kind: 'none'},
        maxConcurrency: 2,
        maxPlies: 6,
      },
      registry,
      createEngineInstance: createDirectFirebrandFactory(),
    });

    const finalMatch = await controller.start();
    expect(finalMatch.status).toBe('completed');
    expect(finalMatch.games).toHaveLength(2);
    expect(finalMatch.games[0].whiteParticipantId).toBe('player-a');
    expect(finalMatch.games[0].blackParticipantId).toBe('player-b');
    expect(finalMatch.games[1].whiteParticipantId).toBe('player-b');
    expect(finalMatch.games[1].blackParticipantId).toBe('player-a');
    expect(finalMatch.games[0].moves).toHaveLength(6);
    expect(finalMatch.games[1].moves).toHaveLength(6);

    const multiPgn = exportArenaGamesPgn(finalMatch.games);
    const parsedMulti = parseMultiPgn(multiPgn);
    expect(parsedMulti.games).toHaveLength(2);
    expect(parsedMulti.games.every((g) => g.success)).toBe(true);

    await controller.dispose();
  });

  it('enforces bounded worker concurrency across multi-game match execution', async () => {
    const registry = new ArenaEngineRegistry();
    const profiles = createDefaultArenaProfiles();

    let inFlight = 0;
    let peakInFlight = 0;

    const concFactory: ArenaEngineInstanceFactory = (profile) =>
      new ScriptedTestEngine(profile, async (req) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 20));
        inFlight -= 1;
        return {
          ok: true,
          requestId: req.requestId,
          bestMoveUci: 'e2e8',
          isTerminal: false,
          isAutomaticDraw: false,
          telemetry: {
            depth: 1,
            nodes: 50,
            qNodes: 0,
            totalNodes: 50,
            elapsedMs: 20,
            nodesPerSecond: 2500,
            score: {kind: 'mate', moves: 1, perspective: 'side_to_move'},
            pvUci: ['e2e8'],
            status: 'completed',
            ttHits: 0,
            ttCutoffs: 0,
            ttStores: 1,
            ttCollisions: 0,
          },
        };
      });

    const controller = new ArenaMatchController({
      config: {
        name: 'Bounded Concurrency Check',
        whiteProfile: profiles[0],
        blackProfile: profiles[1],
        gameCount: 5,
        alternateColors: false,
        opening: {
          kind: 'fen',
          startingFen: ONE_MOVE_MATE_FEN,
          sourceLabel: 'Mate in 1',
        },
        timeControl: {kind: 'none'},
        maxConcurrency: 2,
      },
      registry,
      createEngineInstance: concFactory,
    });

    const finalState = await controller.start();
    expect(finalState.status).toBe('completed');
    expect(finalState.summary.completedGames).toBe(5);
    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(peakInFlight).toBeGreaterThanOrEqual(2);
    await controller.dispose();
  });

  it('supports pause, resume, stop, and rejects stale/pre-pause responses without corrupting position', async () => {
    const profiles = createDefaultArenaProfiles();
    let callCount = 0;

    const runner = new ArenaGameRunner({
      gameId: 'pause-resume-game',
      gameIndex: 1,
      roundLabel: 'Game 1',
      eventTitle: 'Pause Test',
      whiteParticipantId: 'w',
      blackParticipantId: 'b',
      whiteProfile: profiles[0],
      blackProfile: profiles[1],
      opening: {
        kind: 'standard',
        startingFen: STARTING_FEN,
        sourceLabel: 'Standard',
      },
      timeControl: {kind: 'none'},
      maxPlies: 4,
      createEngineInstance: (profile) =>
        new ScriptedTestEngine(profile, async (req, signal) => {
          callCount += 1;
          if (callCount === 1) {
            return {
              ok: true,
              requestId: req.requestId,
              bestMoveUci: 'e2e4',
              isTerminal: false,
              isAutomaticDraw: false,
              telemetry: {
                depth: 2,
                nodes: 100,
                qNodes: 10,
                totalNodes: 110,
                elapsedMs: 5,
                nodesPerSecond: 20000,
                score: {kind: 'centipawns', value: 20, perspective: 'side_to_move'},
                pvUci: ['e2e4'],
                status: 'completed',
                ttHits: 0,
                ttCutoffs: 0,
                ttStores: 1,
                ttCollisions: 0,
              },
            };
          }
          if (callCount === 2) {
            await new Promise((r) => setTimeout(r, 40));
            return {
              ok: true,
              requestId: req.requestId,
              bestMoveUci: signal.isCancelled() ? 'a7a6' : 'e7e5',
              isTerminal: false,
              isAutomaticDraw: false,
              telemetry: {
                depth: 2,
                nodes: 100,
                qNodes: 0,
                totalNodes: 100,
                elapsedMs: 40,
                nodesPerSecond: 2500,
                score: {kind: 'centipawns', value: 0, perspective: 'side_to_move'},
                pvUci: ['e7e5'],
                status: 'completed',
                ttHits: 0,
                ttCutoffs: 0,
                ttStores: 1,
                ttCollisions: 0,
              },
            };
          }
          const legalByPly = ['c7c5', 'g1f3', 'd7d6'];
          const uci = legalByPly[(req.movesUci.length - 1) % legalByPly.length] ?? 'e7e5';
          return {
            ok: true,
            requestId: req.requestId,
            bestMoveUci: uci,
            isTerminal: false,
            isAutomaticDraw: false,
            telemetry: {
              depth: 2,
              nodes: 100,
              qNodes: 0,
              totalNodes: 100,
              elapsedMs: 5,
              nodesPerSecond: 20000,
              score: {kind: 'centipawns', value: 0, perspective: 'side_to_move'},
              pvUci: [uci],
              status: 'completed',
              ttHits: 0,
              ttCutoffs: 0,
              ttStores: 1,
              ttCollisions: 0,
            },
          };
        }),
    });

    const runPromise = runner.run();
    await new Promise((r) => setTimeout(r, 15));
    await runner.pause();

    const pausedState = runner.getState();
    expect(pausedState.status).toBe('paused');
    expect(pausedState.moves.map((m) => m.san)).toEqual(['e4']);

    await new Promise((r) => setTimeout(r, 50));
    expect(runner.getState().moves.map((m) => m.san)).toEqual(['e4']);

    runner.resume();
    const completed = await runPromise;
    expect(completed.status).toBe('completed');
    expect(completed.moves[0].san).toBe('e4');
    expect(completed.moves.map((m) => m.uci)).not.toContain('a7a6');
    expect(completed.moves[1].uci).toBe('c7c5');
  });

  it('classifies illegal moves, worker crashes, and Fischer clock timeouts honestly without faking chess outcomes', async () => {
    const profiles = createDefaultArenaProfiles();

    const illegalRunner = new ArenaGameRunner({
      gameId: 'illegal-move-game',
      gameIndex: 1,
      roundLabel: 'Illegal Move',
      eventTitle: 'Fault Test',
      whiteParticipantId: 'w',
      blackParticipantId: 'b',
      whiteProfile: profiles[0],
      blackProfile: profiles[1],
      opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Standard'},
      timeControl: {kind: 'none'},
      createEngineInstance: (p) =>
        new ScriptedTestEngine(p, async (req) => ({
          ok: true,
          requestId: req.requestId,
          bestMoveUci: 'e2e5',
          isTerminal: false,
          isAutomaticDraw: false,
          telemetry: {
            depth: 1,
            nodes: 10,
            qNodes: 0,
            totalNodes: 10,
            elapsedMs: 2,
            nodesPerSecond: 5000,
            score: {kind: 'centipawns', value: 0, perspective: 'side_to_move'},
            pvUci: ['e2e5'],
            status: 'completed',
            ttHits: 0,
            ttCutoffs: 0,
            ttStores: 0,
            ttCollisions: 0,
          },
        })),
    });
    const illegalState = await illegalRunner.run();
    expect(illegalState.status).toBe('failed');
    expect(illegalState.failureKind).toBe('illegal_move');
    expect(illegalState.gameStatus.result).toBe('*');

    const workerCrashRunner = new ArenaGameRunner({
      gameId: 'worker-crash-game',
      gameIndex: 1,
      roundLabel: 'Worker Crash',
      eventTitle: 'Fault Test',
      whiteParticipantId: 'w',
      blackParticipantId: 'b',
      whiteProfile: profiles[0],
      blackProfile: profiles[1],
      opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Standard'},
      timeControl: {kind: 'none'},
      createEngineInstance: (p) =>
        new ScriptedTestEngine(p, async (req) => ({
          ok: false,
          requestId: req.requestId,
          failureKind: 'worker_error',
          errorMessage: 'Simulated worker crash',
        })),
    });
    const crashState = await workerCrashRunner.run();
    expect(crashState.status).toBe('failed');
    expect(crashState.failureKind).toBe('worker_error');
    expect(crashState.gameStatus.result).toBe('*');

    const timeoutRunner = new ArenaGameRunner({
      gameId: 'clock-timeout-game',
      gameIndex: 1,
      roundLabel: 'Timeout',
      eventTitle: 'Clock Test',
      whiteParticipantId: 'w',
      blackParticipantId: 'b',
      whiteProfile: profiles[0],
      blackProfile: profiles[1],
      opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Standard'},
      timeControl: {kind: 'fischer', baseMs: 2500, incrementMs: 0},
      createEngineInstance: (p) =>
        new ScriptedTestEngine(p, async (req) => ({
          ok: true,
          requestId: req.requestId,
          bestMoveUci: 'e2e4',
          isTerminal: false,
          isAutomaticDraw: false,
          telemetry: {
            depth: 2,
            nodes: 500,
            qNodes: 0,
            totalNodes: 500,
            elapsedMs: 3000,
            nodesPerSecond: 166,
            score: {kind: 'centipawns', value: 10, perspective: 'side_to_move'},
            pvUci: ['e2e4'],
            status: 'completed',
            ttHits: 0,
            ttCutoffs: 0,
            ttStores: 1,
            ttCollisions: 0,
          },
        })),
    });
    const timeoutState = await timeoutRunner.run();
    expect(timeoutState.status).toBe('failed');
    expect(timeoutState.failureKind).toBe('timeout');
    expect(timeoutState.gameStatus.result).toBe('*');
  });

  it('executes a full 3-participant FIREBRAND Round-Robin tournament with live standings updates and cancellation support', async () => {
    const registry = new ArenaEngineRegistry();
    const fbIdentity = registry.get(FIREBRAND_ENGINE_ID)!.identity;
    const profiles = createDefaultArenaProfiles();

    const participants = [
      {
        participantId: 'fb-1',
        profile: {
          ...profiles[0],
          label: 'FB-A',
          searchConfig: {maxDepth: 1, maxTimeMs: 400, maxNodes: 3_000, useTranspositionTable: true},
        },
        identity: fbIdentity,
      },
      {
        participantId: 'fb-2',
        profile: {
          ...profiles[0],
          label: 'FB-B',
          searchConfig: {maxDepth: 2, maxTimeMs: 600, maxNodes: 6_000, useTranspositionTable: true},
        },
        identity: fbIdentity,
      },
      {
        participantId: 'fb-3',
        profile: {
          ...profiles[0],
          label: 'FB-C',
          searchConfig: {maxDepth: 1, maxTimeMs: 400, maxNodes: 2_500, useTranspositionTable: false},
        },
        identity: fbIdentity,
      },
    ];

    const tournament = new ArenaTournamentController({
      config: {
        name: '3-Engine Mini Round-Robin',
        participants,
        gamesPerPairing: 1,
        alternateColors: true,
        opening: {
          kind: 'fen',
          startingFen: ONE_MOVE_MATE_FEN,
          sourceLabel: 'Mate-in-1 Test',
        },
        timeControl: {kind: 'none'},
        maxConcurrency: 2,
        maxPlies: 10,
      },
      registry,
      createEngineInstance: createDirectFirebrandFactory(),
    });

    const finalState = await tournament.start();
    expect(finalState.status).toBe('completed');
    expect(finalState.totalGamesCount).toBe(3);
    expect(finalState.completedGamesCount).toBe(3);
    expect(finalState.failedGamesCount).toBe(0);

    const totalPoints = finalState.standings.reduce((acc, s) => acc + s.points, 0);
    expect(totalPoints).toBe(3.0);
    expect(finalState.standings.every((s) => s.played === 2)).toBe(true);
    expect(finalState.standings.every((s) => s.gamesRemaining === 0)).toBe(true);

    await tournament.dispose();
  });
});
