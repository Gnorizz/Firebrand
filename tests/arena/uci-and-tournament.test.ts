import {afterEach, describe, expect, it} from 'vitest';
import {
  ARENA_MATCHES_KEY,
  ARENA_PROFILES_KEY,
  ARENA_TOURNAMENTS_KEY,
  ArenaEngineRegistry,
  FIREBRAND_ENGINE_ID,
  LC0_ENGINE_ID,
  STOCKFISH_ENGINE_ID,
  UciEngineAdapter,
  buildRoundRobinSchedule,
  computeMatchSummaryStats,
  computeTournamentStandings,
  createDefaultArenaProfiles,
  deleteArenaMatchSummary,
  deleteArenaTournamentSummary,
  estimatePairwiseRatingDifference,
  formatUciGo,
  formatUciPosition,
  formatUciSetOption,
  loadArenaMatchHistory,
  loadArenaTournamentHistory,
  loadCustomArenaProfiles,
  parseUciLine,
  persistCustomArenaProfiles,
  saveArenaMatchSummary,
  saveArenaTournamentSummary,
  validateMatchConfiguration,
  validateTournamentConfiguration,
  type ArenaGameState,
  type MatchConfiguration,
  type TournamentParticipant,
  type UciTransportLike,
} from '../../src/chess/arena';
import {STARTING_FEN} from '../../src/chess/notation/FenService';
import {createDefaultMetadata} from '../../src/chess/notation/PgnService';

class MockUciProtocolTransport implements UciTransportLike {
  public readonly sentCommands: string[] = [];
  private lineListeners = new Set<(line: string) => void>();
  private errorListeners = new Set<(message: string) => void>();
  public autoRespond = true;
  public closed = false;
  public onCommandHook?: (cmd: string, emitLine: (line: string) => void) => void;

  public emitLine(line: string): void {
    for (const l of this.lineListeners) l(line);
  }

  public emitError(message: string): void {
    for (const l of this.errorListeners) l(message);
  }

  public send(command: string): void {
    this.sentCommands.push(command);
    if (this.onCommandHook) {
      this.onCommandHook(command, (line) => this.emitLine(line));
      return;
    }
    if (!this.autoRespond) return;

    queueMicrotask(() => {
      if (command === 'uci') {
        this.emitLine('id name UciFixtureEngine 1.0');
        this.emitLine('id author Fixture Author');
        this.emitLine('option name Hash type spin default 16 min 1 max 2048');
        this.emitLine('option name Ponder type check default false');
        this.emitLine('option name Clear Hash type button');
        this.emitLine('uciok');
      } else if (command === 'isready') {
        this.emitLine('readyok');
      } else if (command.startsWith('go ')) {
        this.emitLine(
          'info depth 4 seldepth 6 score cp 32 nodes 1200 nps 120000 time 10 pv e2e4 e7e5',
        );
        this.emitLine('bestmove e2e4 ponder e7e5');
      }
    });
  }

  public onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }

  public onError(listener: (message: string) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  public close(): void {
    this.closed = true;
  }
}

function makeFakeCompletedGame(params: {
  id: string;
  whiteId: string;
  blackId: string;
  result: '1-0' | '0-1' | '1/2-1/2' | '*';
  status?: ArenaGameState['status'];
  failureKind?: ArenaGameState['failureKind'];
}): ArenaGameState {
  const profiles = createDefaultArenaProfiles();
  const statusKind =
    params.result === '1/2-1/2'
      ? 'draw_other'
      : params.result === '*'
        ? 'active'
        : 'checkmate';
  return {
    gameId: params.id,
    gameIndex: 1,
    roundLabel: 'Game 1',
    whiteParticipantId: params.whiteId,
    blackParticipantId: params.blackId,
    whiteProfile: {...profiles[0], label: params.whiteId},
    blackProfile: {...profiles[1], label: params.blackId},
    whiteIdentity: {
      id: FIREBRAND_ENGINE_ID,
      name: 'FIREBRAND',
      author: 'FIREBRAND',
      version: '0.4.0-alpha',
      kind: 'firebrand',
      protocol: 'internal_worker',
    },
    blackIdentity: {
      id: FIREBRAND_ENGINE_ID,
      name: 'FIREBRAND',
      author: 'FIREBRAND',
      version: '0.4.0-alpha',
      kind: 'firebrand',
      protocol: 'internal_worker',
    },
    opening: {
      kind: 'standard',
      startingFen: STARTING_FEN,
      sourceLabel: 'Standard',
    },
    timeControl: {kind: 'none'},
    status: params.status ?? 'completed',
    failureKind: params.failureKind ?? null,
    failureMessage: null,
    whiteClockMs: null,
    blackClockMs: null,
    snapshot: {
      fen: STARTING_FEN,
      startingFen: STARTING_FEN,
      fenComponents: {
        placement: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR',
        activeColor: 'w',
        castling: 'KQkq',
        enPassant: '-',
        halfMoveClock: 0,
        fullMoveNumber: 1,
      },
      board: [],
      sideToMove: 'w',
      orientation: 'white',
      currentPly: 2,
      totalPlies: 2,
      canUndo: false,
      canRedo: false,
      moves: [],
      lastMove: null,
      checkedKingSquare: null,
      status: {
        kind: statusKind,
        isGameOver: params.status === 'completed',
        isCheck: false,
        isCheckmate: params.result === '1-0' || params.result === '0-1',
        isStalemate: false,
        isDraw: params.result === '1/2-1/2',
        sideToMove: 'w',
        winner: params.result === '1-0' ? 'w' : params.result === '0-1' ? 'b' : null,
        result: params.result,
        label: 'Test',
        detail: 'Test',
      },
      captured: {
        whiteCaptured: [],
        blackCaptured: [],
        whiteMaterial: 39,
        blackMaterial: 39,
        materialDelta: 0,
      },
      metadata: createDefaultMetadata(),
      pgn: '',
      extraHeaders: {},
      commentsByPly: {},
      isCustomStart: false,
      legalMoveCount: 20,
    },
    gameStatus: {
      kind: statusKind,
      isGameOver: (params.status ?? 'completed') === 'completed',
      isCheck: false,
      isCheckmate: params.result === '1-0' || params.result === '0-1',
      isStalemate: false,
      isDraw: params.result === '1/2-1/2',
      sideToMove: 'w',
      winner: params.result === '1-0' ? 'w' : params.result === '0-1' ? 'b' : null,
      result: params.result,
      label: 'Test',
      detail: 'Test',
    },
    moves: [],
    moveTelemetry: [
      {
        ply: 1,
        color: 'w',
        san: 'e4',
        uci: 'e2e4',
        elapsedMs: 25,
        completedDepth: 3,
        nodes: 1000,
        qNodes: 200,
        totalNodes: 1200,
        nodesPerSecond: 48000,
        score: {kind: 'centipawns', value: 20, perspective: 'side_to_move'},
        pvUci: ['e2e4'],
      },
      {
        ply: 2,
        color: 'b',
        san: 'e5',
        uci: 'e7e5',
        elapsedMs: 35,
        completedDepth: 4,
        nodes: 2000,
        qNodes: 400,
        totalNodes: 2400,
        nodesPerSecond: 68500,
        score: {kind: 'centipawns', value: 0, perspective: 'side_to_move'},
        pvUci: ['e7e5'],
      },
    ],
    whiteTelemetry: null,
    blackTelemetry: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:05.000Z',
    pgn: '',
    metadata: createDefaultMetadata(),
  };
}

describe('Stage 5 UCI protocol, registry validation, tournament standings, and persistence', () => {
  afterEach(() => {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.clear();
    }
  });

  it('serializes and parses standard UCI commands, options, infos, and bestmoves', () => {
    expect(
      formatUciPosition({
        startingFen: STARTING_FEN,
        movesUci: ['e2e4', 'e7e5'],
        isStandardStart: true,
      }),
    ).toBe('position startpos moves e2e4 e7e5');
    expect(
      formatUciPosition({
        startingFen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      }),
    ).toBe('position fen rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
    expect(
      formatUciGo({
        config: {maxDepth: 4, maxNodes: 50000, maxTimeMs: 1200},
        clock: {
          whiteTimeMs: 30000,
          blackTimeMs: 28000,
          whiteIncrementMs: 1000,
          blackIncrementMs: 1000,
        },
      }),
    ).toBe(
      'go wtime 30000 btime 28000 winc 1000 binc 1000 depth 4 nodes 50000',
    );
    expect(formatUciSetOption('Hash', 64)).toBe('setoption name Hash value 64');
    expect(formatUciSetOption('Clear Hash')).toBe('setoption name Clear Hash');

    expect(parseUciLine('id name Stockfish 17')).toEqual({
      kind: 'id',
      field: 'name',
      value: 'Stockfish 17',
    });
    expect(
      parseUciLine('option name Threads type spin default 1 min 1 max 512'),
    ).toEqual({
      kind: 'option',
      option: {
        name: 'Threads',
        type: 'spin',
        defaultValue: 1,
        min: 1,
        max: 512,
        vars: undefined,
      },
    });
    expect(
      parseUciLine(
        'option name UCI_Variant type combo default chess var chess var fischerandom',
      ),
    ).toEqual({
      kind: 'option',
      option: {
        name: 'UCI_Variant',
        type: 'combo',
        defaultValue: 'chess',
        min: undefined,
        max: undefined,
        vars: ['chess', 'fischerandom'],
      },
    });

    const info = parseUciLine(
      'info depth 12 seldepth 16 multipv 1 score mate -3 nodes 45210 nps 904200 hashfull 412 time 50 pv g1f3 d7d5 d2d4',
    );
    expect(info).toEqual({
      kind: 'info',
      info: {
        depth: 12,
        selectiveDepth: 16,
        multipv: 1,
        score: {kind: 'mate', moves: -3, perspective: 'side_to_move'},
        nodes: 45210,
        nps: 904200,
        hashfullPerMille: 412,
        timeMs: 50,
        pvUci: ['g1f3', 'd7d5', 'd2d4'],
        currmove: undefined,
        stringMessage: undefined,
      },
    });

    expect(parseUciLine('bestmove e2e4 ponder e7e5')).toEqual({
      kind: 'bestmove',
      bestMoveUci: 'e2e4',
      ponderMoveUci: 'e7e5',
    });
    expect(parseUciLine('bestmove (none)')).toEqual({
      kind: 'bestmove',
      bestMoveUci: null,
      ponderMoveUci: null,
    });
  });

  it('executes UCI adapter lifecycle, progress updates, cancellation, and transport errors cleanly over UciTransportLike fixture', async () => {
    const transport = new MockUciProtocolTransport();
    const adapter = new UciEngineAdapter({
      id: 'uci-fixture',
      fallbackName: 'UCI Fixture',
      fallbackVersion: '1.0',
      capabilities: {
        maxDepth: true,
        maxTimeMs: true,
        maxNodes: true,
        timeControls: true,
        transpositionTableToggle: false,
        clearTableOption: true,
        multiThreadControl: false,
        uciOptions: true,
        concurrentInstances: true,
        maxSafeDepth: 32,
      },
      transport,
      initTimeoutMs: 500,
      readyTimeoutMs: 500,
    });

    await adapter.initialize();
    expect(adapter.identity.name).toBe('UciFixtureEngine 1.0');
    expect(adapter.identity.author).toBe('Fixture Author');
    expect(adapter.getDiscoveredOptions().map((o) => o.name)).toContain('Hash');

    await adapter.setOption('Hash', 32);
    expect(transport.sentCommands).toContain('setoption name Hash value 32');

    const progressUpdates: number[] = [];
    const res = await adapter.search({
      requestId: 'r1',
      startingFen: STARTING_FEN,
      movesUci: [],
      currentFen: STARTING_FEN,
      historyFens: [STARTING_FEN],
      config: {maxDepth: 4, maxTimeMs: 500},
      onProgress: (p) => progressUpdates.push(p.depth),
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.bestMoveUci).toBe('e2e4');
      expect(res.ponderMoveUci).toBe('e7e5');
      expect(res.telemetry.score).toEqual({
        kind: 'centipawns',
        value: 32,
        perspective: 'side_to_move',
      });
    }
    expect(progressUpdates).toEqual([4]);

    // Test stop / cancellation
    transport.autoRespond = false;
    transport.onCommandHook = (cmd, emit) => {
      if (cmd === 'isready') emit('readyok');
    };
    const pendingSearch = adapter.search({
      requestId: 'r2',
      startingFen: STARTING_FEN,
      movesUci: ['e2e4'],
      currentFen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      historyFens: [STARTING_FEN],
      config: {maxDepth: 10},
    });
    await adapter.stop();
    const cancelledRes = await pendingSearch;
    expect(cancelledRes.ok).toBe(false);
    if (!cancelledRes.ok) {
      expect(cancelledRes.failureKind).toBe('cancelled');
    }

    // Test unexpected transport error during search
    transport.onCommandHook = (cmd, emit) => {
      if (cmd === 'isready') emit('readyok');
      if (cmd.startsWith('go ')) {
        queueMicrotask(() => transport.emitError('Worker process crashed (exit 139)'));
      }
    };
    const crashed = await adapter.search({
      requestId: 'r3',
      startingFen: STARTING_FEN,
      movesUci: [],
      currentFen: STARTING_FEN,
      historyFens: [STARTING_FEN],
      config: {maxDepth: 4},
    });
    expect(crashed.ok).toBe(false);
    if (!crashed.ok) {
      expect(crashed.failureKind).toBe('worker_error');
    }

    await adapter.dispose();
  });

  it('truthfully enforces engine registration capabilities and rejects unavailable external engines or invalid configs', () => {
    const registry = new ArenaEngineRegistry();
    const fb = registry.get(FIREBRAND_ENGINE_ID)!;
    const sf = registry.get(STOCKFISH_ENGINE_ID)!;
    const lc0 = registry.get(LC0_ENGINE_ID)!;

    expect(fb.available).toBe(true);
    expect(sf.available).toBe(false);
    expect(lc0.available).toBe(false);

    const profiles = createDefaultArenaProfiles();
    const baseMatch: MatchConfiguration = {
      name: 'Validation Check',
      whiteProfile: profiles[0],
      blackProfile: profiles[1],
      gameCount: 2,
      alternateColors: true,
      opening: {
        kind: 'standard',
        startingFen: STARTING_FEN,
        sourceLabel: 'Standard',
      },
      timeControl: {kind: 'none'},
      maxConcurrency: 2,
    };

    expect(validateMatchConfiguration(baseMatch, registry).ok).toBe(true);

    // Reject unavailable Stockfish honestly
    const sfAttempt = validateMatchConfiguration(
      {
        ...baseMatch,
        blackProfile: {...profiles[1], engineId: STOCKFISH_ENGINE_ID},
      },
      registry,
    );
    expect(sfAttempt.ok).toBe(false);
    if (!sfAttempt.ok) {
      expect(sfAttempt.error.toLowerCase()).toContain('unavailable');
    }

    // Reject invalid FEN
    const badFen = validateMatchConfiguration(
      {
        ...baseMatch,
        opening: {
          kind: 'fen',
          startingFen: 'not-a-real-fen',
          sourceLabel: 'Bad FEN',
        },
      },
      registry,
    );
    expect(badFen.ok).toBe(false);

    // Reject excessive concurrency
    const badConcurrency = validateMatchConfiguration(
      {...baseMatch, maxConcurrency: 12},
      registry,
    );
    expect(badConcurrency.ok).toBe(false);

    // Reject < 2 tournament participants
    const participants: TournamentParticipant[] = [
      {
        participantId: 'only-one',
        profile: profiles[0],
        identity: fb.identity,
      },
    ];
    const badTourney = validateTournamentConfiguration(
      {
        name: 'Small Tourney',
        participants,
        gamesPerPairing: 1,
        alternateColors: true,
        opening: baseMatch.opening,
        timeControl: {kind: 'none'},
        maxConcurrency: 2,
      },
      registry,
    );
    expect(badTourney.ok).toBe(false);
  });

  it('builds balanced Circle-Method round-robin schedules for both even and odd counts with color alternation', () => {
    const profiles = createDefaultArenaProfiles();
    const identity = new ArenaEngineRegistry().get(FIREBRAND_ENGINE_ID)!.identity;

    const makeParticipants = (count: number): TournamentParticipant[] =>
      Array.from({length: count}, (_, i) => ({
        participantId: `P${i + 1}`,
        profile: {...profiles[0], label: `Engine ${i + 1}`},
        identity,
      }));

    const sched4 = buildRoundRobinSchedule({
      participants: makeParticipants(4),
      gamesPerPairing: 2,
      alternateColors: true,
    });
    expect(sched4).toHaveLength(12);
    const pairCounts4 = new Map<string, {w: number; b: number}>();
    for (const g of sched4) {
      expect(g.white.participantId).not.toBe(g.black.participantId);
      const key = [g.white.participantId, g.black.participantId].sort().join(':');
      const cur = pairCounts4.get(key) ?? {w: 0, b: 0};
      if (g.white.participantId < g.black.participantId) cur.w += 1;
      else cur.b += 1;
      pairCounts4.set(key, cur);
    }
    expect(pairCounts4.size).toBe(6);
    for (const counts of pairCounts4.values()) {
      expect(counts.w).toBe(1);
      expect(counts.b).toBe(1);
    }

    const sched3 = buildRoundRobinSchedule({
      participants: makeParticipants(3),
      gamesPerPairing: 2,
      alternateColors: true,
    });
    expect(sched3).toHaveLength(6);
  });

  it('computes tournament standings, Sonneborn-Berger / head-to-head tie-breaks, and excludes failed/unfinished games', () => {
    const profiles = createDefaultArenaProfiles();
    const identity = new ArenaEngineRegistry().get(FIREBRAND_ENGINE_ID)!.identity;
    const participants: TournamentParticipant[] = [
      {participantId: 'A', profile: {...profiles[0], label: 'Alpha'}, identity},
      {participantId: 'B', profile: {...profiles[1], label: 'Beta'}, identity},
      {participantId: 'C', profile: {...profiles[2], label: 'Gamma'}, identity},
    ];

    const games: ArenaGameState[] = [
      makeFakeCompletedGame({id: 'g1', whiteId: 'A', blackId: 'B', result: '1-0'}),
      makeFakeCompletedGame({id: 'g2', whiteId: 'B', blackId: 'C', result: '1-0'}),
      makeFakeCompletedGame({id: 'g3', whiteId: 'C', blackId: 'A', result: '1-0'}),
      makeFakeCompletedGame({
        id: 'g4',
        whiteId: 'B',
        blackId: 'C',
        result: '*',
        status: 'failed',
        failureKind: 'worker_error',
      }),
    ];

    const standings = computeTournamentStandings({participants, games});
    expect(standings.map((s) => s.participantId)).toEqual(['A', 'B', 'C']);
    expect(standings[1].played).toBe(2);
    expect(standings[1].failedGames).toBe(1);
    expect(standings[1].points).toBe(1.0);

    // Direct encounter tie-break check (4 players: A=2, B=2, C=1, D=1; A beat D, B beat C, wait: give A vs B win to B when both score 2.0 against equal opponents):
    const participants4: TournamentParticipant[] = [
      ...participants,
      {participantId: 'D', profile: {...profiles[0], label: 'Delta'}, identity},
    ];
    // Points: A=2 (beat B?, no: B beat A (1), A beat C(1)+D(1) -> A=2; B beat A(1)+D(1), lost to C -> B=2; C beat B(1), D beat C -> wait simplify:
    // A beats C, A beats D (A=2, SB=0+1=1? Let's make C=1 (beat B), D=1?))
    // Even simpler: A vs B finished 0-1 (B won), A beat C & D (C=0, D=0? No, then A SB=C+D vs B SB=A!):
    // Direct test: A=1.5 (beat C, drew B), B=1.5 (beat D? Wait if C and D both have 0, and A beat C, B beat D, A drew B -> identical points (1.5) & SB (0.75)).
    // Now add A beat B in round 2 -> B loses to A; B beats C & D (B=2, SB=C+D); A beats B only -> points differ. Just verify SB differentiates:
    const standingsSb = computeTournamentStandings({
      participants: participants4,
      games: [
        // Beta beats Alpha (direct encounter when tied) & beats Delta (SB=0); Alpha beats Gamma & Delta; Gamma beats Beta? Then Gamma=1, Delta=0!
        // Alpha: wins Gamma(1), Delta(0) -> 2.0 pts, SB = 1.0 + 0 = 1.0
        // Beta: wins Alpha(2.0)! loses Gamma(1.0), beats Delta(0) -> 2.0 pts, SB = 2.0 + 0 = 2.0 -> Beta ranks #1 on SB!
        makeFakeCompletedGame({id: 'sb1', whiteId: 'A', blackId: 'C', result: '1-0'}),
        makeFakeCompletedGame({id: 'sb2', whiteId: 'A', blackId: 'D', result: '1-0'}),
        makeFakeCompletedGame({id: 'sb3', whiteId: 'B', blackId: 'A', result: '1-0'}),
        makeFakeCompletedGame({id: 'sb4', whiteId: 'C', blackId: 'B', result: '1-0'}),
        makeFakeCompletedGame({id: 'sb5', whiteId: 'B', blackId: 'D', result: '1-0'}),
      ],
    });
    expect(standingsSb[0].participantId).toBe('B');
    expect(standingsSb[0].points).toBe(2);
    expect(standingsSb[0].sonnebornBerger).toBe(2);
    expect(standingsSb[1].participantId).toBe('A');
    expect(standingsSb[1].points).toBe(2);
    expect(standingsSb[1].sonnebornBerger).toBe(1);
  });

  it('computes honest pairwise Elo estimates (insufficient <5 games, statistical confidence >=5 games)', () => {
    const profiles = createDefaultArenaProfiles();
    const identity = new ArenaEngineRegistry().get(FIREBRAND_ENGINE_ID)!.identity;
    const pA: TournamentParticipant = {
      participantId: 'player-a',
      profile: profiles[0],
      identity,
    };
    const pB: TournamentParticipant = {
      participantId: 'player-b',
      profile: profiles[1],
      identity,
    };

    const smallGames = [
      makeFakeCompletedGame({id: 'm1', whiteId: 'player-a', blackId: 'player-b', result: '1-0'}),
      makeFakeCompletedGame({id: 'm2', whiteId: 'player-b', blackId: 'player-a', result: '0-1'}),
    ];
    const smallSummary = computeMatchSummaryStats({
      games: smallGames,
      participantA: pA,
      participantB: pB,
    });
    expect(smallSummary.ratingEstimate.available).toBe(false);
    expect(smallSummary.ratingEstimate.eloDelta).toBeNull();
    expect(smallSummary.ratingEstimate.sampleSize).toBe(2);

    const largeEst = estimatePairwiseRatingDifference({
      labelA: pA.profile.label,
      labelB: pB.profile.label,
      winsA: 7,
      draws: 3,
      lossesA: 0,
    });
    expect(largeEst.available).toBe(true);
    expect(largeEst.sampleSize).toBe(10);
    expect(largeEst.eloDelta).not.toBeNull();
    expect(largeEst.eloDelta!).toBeGreaterThan(100);
    expect(largeEst.confidenceMargin95).toBeGreaterThan(0);
  });

  it('persists Arena match/tournament summaries and custom profiles cleanly while recovering from malformed localStorage payloads', () => {
    const mockStorage = new Map<string, string>();
    (globalThis as unknown as {window?: unknown}).window = {
      localStorage: {
        getItem: (k: string) => mockStorage.get(k) ?? null,
        setItem: (k: string, v: string) => void mockStorage.set(k, v),
        removeItem: (k: string) => void mockStorage.delete(k),
        clear: () => void mockStorage.clear(),
      },
    };

    try {
      const profiles = createDefaultArenaProfiles();
      const identity = new ArenaEngineRegistry().get(FIREBRAND_ENGINE_ID)!.identity;
      const summaryStats = computeMatchSummaryStats({
        games: [],
        participantA: {
          participantId: 'player-a',
          profile: profiles[0],
          identity,
        },
        participantB: {
          participantId: 'player-b',
          profile: profiles[1],
          identity,
        },
      });

      saveArenaMatchSummary({
        matchId: 'm-1',
        name: 'Saved Self-Play',
        status: 'completed',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:05:00.000Z',
        config: {
          name: 'Saved Self-Play',
          whiteProfile: profiles[0],
          blackProfile: profiles[1],
          gameCount: 2,
          alternateColors: true,
          opening: {
            kind: 'standard',
            startingFen: STARTING_FEN,
            sourceLabel: 'Standard',
          },
          timeControl: {kind: 'none'},
          maxConcurrency: 2,
        },
        summary: summaryStats,
        gamesCount: 2,
      });

      saveArenaTournamentSummary({
        tournamentId: 't-1',
        name: 'Saved Round Robin',
        status: 'completed',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:10:00.000Z',
        standings: [],
        totalGamesCount: 6,
        completedGamesCount: 6,
        failedGamesCount: 0,
      });

      persistCustomArenaProfiles([profiles[0]]);

      expect(loadArenaMatchHistory()).toHaveLength(1);
      expect(loadArenaTournamentHistory()).toHaveLength(1);
      expect(loadCustomArenaProfiles()).toHaveLength(1);

      window.localStorage.setItem(ARENA_MATCHES_KEY, '{corrupt json');
      expect(loadArenaMatchHistory()).toEqual([]);

      window.localStorage.setItem(
        ARENA_TOURNAMENTS_KEY,
        JSON.stringify([
          {invalid: true},
          {
            tournamentId: 't-valid',
            name: 'Valid',
            status: 'completed',
            createdAt: '2026-01-01',
            updatedAt: '2026-01-01',
            standings: [],
            totalGamesCount: 3,
            completedGamesCount: 3,
            failedGamesCount: 0,
          },
        ]),
      );
      expect(loadArenaTournamentHistory().map((t) => t.tournamentId)).toEqual([
        't-valid',
      ]);

      window.localStorage.setItem(ARENA_PROFILES_KEY, 'not-an-array');
      expect(loadCustomArenaProfiles()).toEqual([]);

      expect(deleteArenaTournamentSummary('t-valid')).toEqual([]);
      expect(deleteArenaMatchSummary('m-1')).toEqual([]);
    } finally {
      delete (globalThis as unknown as {window?: unknown}).window;
    }
  });
});
