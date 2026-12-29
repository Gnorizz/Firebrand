import {Chess} from 'chess.js';
import {describe, expect, it} from 'vitest';
import {
  BALANCED_OPENING_SUITE,
  BENCHMARK_RUNS_STORAGE_KEY,
  BENCHMARK_SCHEMA_VERSION,
  DEFAULT_BENCHMARK_POSITIONS,
  DEFAULT_TEST_SUITE_POSITIONS,
  MIN_BENCHMARK_MATCH_GAMES,
  buildMatchSchedule,
  compareBenchmarkRuns,
  computeEloEstimate,
  computeLogisticSprt,
  computeMatchStatistics,
  computeTimingSummary,
  deleteSavedBenchmarkRun,
  eloFromScore,
  expectedScoreFromElo,
  exportBenchmarkRunToJson,
  exportComparisonToJson,
  exportMatchGamesToCsv,
  exportPositionRecordsToCsv,
  exportSuiteResultsToCsv,
  formatEpdEntry,
  loadSavedBenchmarkRuns,
  parseBenchmarkRunJson,
  parseEpdText,
  resolveMoveTokenToUci,
  runBenchmarkMatch,
  runPositionBenchmark,
  runTacticalSuite,
  runWorkerPositionBenchmark,
  saveBenchmarkRun,
  validateBenchmarkMatchConfig,
  validateOpeningSuite,
  type BenchmarkMatchConfig,
  type BenchmarkMatchGameRecord,
  type BenchmarkSideConfig,
} from '../../src/chess/benchmark';
import {
  EngineSearchSession,
  createEngineWorkerHost,
  type FirebrandWorkerCommand,
  type FirebrandWorkerEvent,
  type WorkerLike,
} from '../../src/chess/engine/integration';
import {parseMultiPgn} from '../../src/chess/notation/PgnService';
import type {ArenaEngineInstance} from '../../src/chess/arena';

function createDeterministicClock(): () => number {
  let t = 0;
  return () => {
    t += 1;
    return t;
  };
}

function createInMemoryWorker(): WorkerLike {
  const messageListeners = new Set<(event: {data: FirebrandWorkerEvent}) => void>();
  const errorListeners = new Set<(event: {message?: string}) => void>();
  const host = createEngineWorkerHost((event) => {
    for (const listener of messageListeners) {
      listener({data: event});
    }
  });
  return {
    postMessage(cmd: FirebrandWorkerCommand) {
      host.handleCommand(cmd);
    },
    terminate() {
      messageListeners.clear();
      errorListeners.clear();
    },
    addEventListener(type, listener) {
      if (type === 'message') messageListeners.add(listener as (event: {data: FirebrandWorkerEvent}) => void);
      else errorListeners.add(listener as (event: {message?: string}) => void);
    },
    removeEventListener(type, listener) {
      if (type === 'message') messageListeners.delete(listener as (event: {data: FirebrandWorkerEvent}) => void);
      else errorListeners.delete(listener as (event: {message?: string}) => void);
    },
  };
}

function makeSide(
  id: string,
  label: string,
  searchConfig: BenchmarkSideConfig['searchConfig'],
): BenchmarkSideConfig {
  return {
    participantId: id,
    label,
    engineId: 'firebrand',
    engineName: 'FIREBRAND',
    engineVersion: '0.4.0-alpha',
    buildId: 'test-build',
    protocol: 'internal_direct',
    searchConfig,
  };
}

describe('FIREBRAND Benchmark & Measurement Infrastructure', () => {
  describe('Openings & seed reproducibility', () => {
    it('validates all balanced opening FENs and move consistency', () => {
      const checked = validateOpeningSuite(BALANCED_OPENING_SUITE);
      expect(checked.ok).toBe(true);
      for (const entry of BALANCED_OPENING_SUITE) {
        const chess = new Chess(entry.startingFen);
        expect(chess.isGameOver()).toBe(false);
        expect(chess.moves().length).toBeGreaterThan(10);
      }
    });

    it('produces reproducible paired colour-reversed schedules from masterSeed', () => {
      const s1 = buildMatchSchedule({
        gameCount: 10,
        openingSuite: BALANCED_OPENING_SUITE,
        masterSeed: 424242,
        alternateColors: true,
        pairOpenings: true,
        matchId: 'det-match',
      });
      const s2 = buildMatchSchedule({
        gameCount: 10,
        openingSuite: BALANCED_OPENING_SUITE,
        masterSeed: 424242,
        alternateColors: true,
        pairOpenings: true,
        matchId: 'det-match',
      });
      const s3 = buildMatchSchedule({
        gameCount: 10,
        openingSuite: BALANCED_OPENING_SUITE,
        masterSeed: 999999,
        alternateColors: true,
        pairOpenings: true,
        matchId: 'det-match',
      });

      expect(s1).toEqual(s2);
      expect(s1.map((g) => g.opening.id)).not.toEqual(s3.map((g) => g.opening.id));
      expect(s1.length).toBe(10);

      for (let i = 0; i < s1.length; i += 2) {
        const gA = s1[i];
        const gB = s1[i + 1];
        expect(gA.pairIndex).toBe(gB.pairIndex);
        expect(gA.opening.id).toBe(gB.opening.id);
        expect(gA.gameSeed).toBe(gB.gameSeed);
        expect(gA.whiteSide).toBe('A');
        expect(gA.blackSide).toBe('B');
        expect(gB.whiteSide).toBe('B');
        expect(gB.blackSide).toBe('A');
      }
    });
  });

  describe('Reproducible position benchmark runner', () => {
    it('reproduces identical nodes, best moves, scores, and PVs under fixed depth', () => {
      const positions = DEFAULT_BENCHMARK_POSITIONS.slice(0, 4).map((p) => ({
        ...p,
        maxDepth: 2,
      }));
      const runA = runPositionBenchmark({
        label: 'Det A',
        positions,
        maxDepth: 2,
        timingRounds: 2,
        warmupRounds: 1,
        nowMs: createDeterministicClock(),
      });
      const runB = runPositionBenchmark({
        label: 'Det B',
        positions,
        maxDepth: 2,
        timingRounds: 2,
        warmupRounds: 1,
        nowMs: createDeterministicClock(),
      });

      expect(runA.schemaVersion).toBe(BENCHMARK_SCHEMA_VERSION);
      expect(runA.runtime.isWarmRun).toBe(true);
      expect(runA.positionRecords.length).toBe(4);
      expect(runA.positionSummary?.errorCount).toBe(0);

      for (let i = 0; i < 4; i += 1) {
        const a = runA.positionRecords[i];
        const b = runB.positionRecords[i];
        expect(a.bestMoveUci).toBe(b.bestMoveUci);
        expect(a.pvUci).toEqual(b.pvUci);
        expect(a.scoreCp).toBe(b.scoreCp);
        expect(a.totalNodes).toBe(b.totalNodes);
        expect(a.timingSummary?.rounds).toBe(2);
        expect(a.stats?.zobristRecomputations).toBe(1);
      }
    }, 15_000);

    it('supports fixed-node and fixed-time limits consistently', () => {
      const pos = DEFAULT_BENCHMARK_POSITIONS.slice(0, 2);
      const nodeRun = runPositionBenchmark({
        positions: pos,
        maxNodes: 250,
      });
      expect(nodeRun.searchConfig?.limitMode).toBe('fixed_nodes');
      for (const r of nodeRun.positionRecords) {
        expect(r.errorMessage).toBeNull();
        expect(r.requestedNodes).toBe(250);
        expect(r.totalNodes ?? 0).toBeLessThanOrEqual(450);
        expect(r.bestMoveUci).not.toBeNull();
      }

      const timeRun = runPositionBenchmark({
        positions: pos,
        maxTimeMs: 40,
      });
      expect(timeRun.searchConfig?.limitMode).toBe('fixed_time');
      for (const r of timeRun.positionRecords) {
        expect(r.errorMessage).toBeNull();
        expect(r.requestedTimeMs).toBe(40);
        expect(r.bestMoveUci).not.toBeNull();
      }
    });

    it('computes accurate median, mean, min, max, and stdDev timing summaries', () => {
      const sum = computeTimingSummary([30, 10, 50, 20, 40], 1500);
      expect(sum.rounds).toBe(5);
      expect(sum.medianMs).toBe(30);
      expect(sum.meanMs).toBe(30);
      expect(sum.minMs).toBe(10);
      expect(sum.maxMs).toBe(50);
      expect(sum.stdDevMs).toBeCloseTo(Math.sqrt(200), 2);
      expect(sum.medianNps).toBe(50000);
    });

    it('executes cleanly through EngineSearchSession worker protocol host', async () => {
      const session = new EngineSearchSession({
        createWorker: createInMemoryWorker,
      });
      const progressCalls: string[] = [];
      const run = await runWorkerPositionBenchmark({
        session,
        positions: DEFAULT_BENCHMARK_POSITIONS.slice(0, 2),
        maxDepth: 2,
        onProgress: (_done, _total, id) => progressCalls.push(id),
      });
      session.dispose();

      expect(run.runtime.runtime).toBe('worker');
      expect(run.positionRecords.length).toBe(2);
      expect(progressCalls).toEqual(['start', 'kiwipete']);
      for (const r of run.positionRecords) {
        expect(r.errorMessage).toBeNull();
        expect(r.bestMoveUci).not.toBeNull();
        // Worker diagnostics do not expose cache-hygiene sub-counters: must NOT be fabricated
        expect(r.stats?.evalCalls).toBeUndefined();
      }
    });
  });

  describe('EPD parser & multi-category test suite', () => {
    it('parses valid EPD lines, collects malformed line errors, and round-trips formatting', () => {
      const epdText = [
        '# Sample comment',
        '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - bm Rd8#; dm 1; id "BackRank1"; c0 "Mate in 1";',
        'bad-line-here',
        'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - am f6; id "AvoidF6"; ce 30; eco "C50";',
      ].join('\n');

      const parsed = parseEpdText(epdText, 'tactical');
      expect(parsed.entries.length).toBe(2);
      expect(parsed.errors.length).toBe(1);
      expect(parsed.errors[0].line).toBe(3);

      expect(parsed.entries[0].bestMoves).toEqual(['Rd8#']);
      expect(parsed.entries[0].mateInMoves).toBe(1);
      expect(parsed.entries[0].hasTrustedAnswer).toBe(true);
      expect(parsed.entries[1].avoidMoves).toEqual(['f6']);
      expect(parsed.entries[1].eco).toBe('C50');

      const formatted = formatEpdEntry(parsed.entries[0]);
      const reparsed = parseEpdText(formatted, 'tactical');
      expect(reparsed.errors.length).toBe(0);
      expect(reparsed.entries[0].bestMoves).toEqual(['Rd8#']);
      expect(reparsed.entries[0].id).toBe('BackRank1');
    });

    it('validates every default test-suite position and runs all categories accurately', () => {
      for (const e of DEFAULT_TEST_SUITE_POSITIONS) {
        const chess = new Chess(e.fen);
        expect(chess).toBeDefined();
        for (const bm of e.bestMoves) {
          expect(resolveMoveTokenToUci(e.fen, bm)).not.toBeNull();
        }
        for (const am of e.avoidMoves) {
          expect(resolveMoveTokenToUci(e.fen, am)).not.toBeNull();
        }
      }

      const run = runTacticalSuite({
        maxDepth: 2,
        entries: DEFAULT_TEST_SUITE_POSITIONS,
      });

      expect(run.suiteSummary).not.toBeNull();
      expect(run.suiteSummary!.errorCount).toBe(0);
      expect(run.suiteSummary!.unscoredCount).toBeGreaterThan(0);
      expect(run.suiteSummary!.scoredPositions).toBeGreaterThan(0);
      expect(run.suiteSummary!.solvedCount).toBe(run.suiteSummary!.scoredPositions);
      expect(run.suiteSummary!.byCategory.length).toBe(11);
    });
  });

  describe('Statistical analysis & SPRT', () => {
    it('implements exact logistic Elo formula E = 1 / (1 + 10^(-d/400))', () => {
      expect(expectedScoreFromElo(0)).toBeCloseTo(0.5, 10);
      expect(expectedScoreFromElo(400)).toBeCloseTo(10 / 11, 10);
      expect(expectedScoreFromElo(-400)).toBeCloseTo(1 / 11, 10);
      expect(eloFromScore(expectedScoreFromElo(137))).toBeCloseTo(137, 6);
    });

    it('handles all-win, all-loss, all-draw, and small-sample edge cases without Infinity/NaN', () => {
      const tiny = computeEloEstimate({wins: 2, draws: 1, losses: 1});
      expect(tiny.available).toBe(false);
      expect(tiny.smallSampleWarning).toBe(true);
      expect(tiny.uncertaintyLevel).toBe('insufficient');

      const allWin = computeEloEstimate({wins: 10, draws: 0, losses: 0});
      expect(allWin.available).toBe(true);
      expect(allWin.isRegularised).toBe(true);
      expect(Number.isFinite(allWin.eloDelta)).toBe(true);
      expect(allWin.eloDelta!).toBeGreaterThan(0);
      expect(allWin.isOfficialRating).toBe(false);
      expect(allWin.smallSampleWarning).toBe(true);

      const allLoss = computeEloEstimate({wins: 0, draws: 0, losses: 10});
      expect(allLoss.available).toBe(true);
      expect(allLoss.isRegularised).toBe(true);
      expect(Number.isFinite(allLoss.eloDelta)).toBe(true);
      expect(allLoss.eloDelta!).toBeLessThan(0);

      const allDraw = computeEloEstimate({wins: 0, draws: 20, losses: 0});
      expect(allDraw.available).toBe(true);
      expect(allDraw.isAllDraws).toBe(true);
      expect(allDraw.eloDelta).toBe(0);
      expect(allDraw.pValueTwoSided).toBe(1);
      expect(allDraw.statisticallySignificant95).toBe(false);
      expect(allDraw.confidenceInterval95!.marginElo!).toBeGreaterThan(0);
    });

    it('excludes abandoned, failed, and unfinished games from rating stats and tracks colour/opening splits', () => {
      const mkGame = (
        idx: number,
        outcomeKind: BenchmarkMatchGameRecord['outcomeKind'],
        result: BenchmarkMatchGameRecord['result'],
        whiteSide: 'A' | 'B',
        openingId: string,
        plyCount = 40,
      ): BenchmarkMatchGameRecord => ({
        gameId: `g-${idx}`,
        gameIndex: idx,
        pairIndex: Math.ceil(idx / 2),
        openingId,
        openingName: openingId,
        openingEco: 'C53',
        startingFen: BALANCED_OPENING_SUITE[0].startingFen,
        whiteSide,
        blackSide: whiteSide === 'A' ? 'B' : 'A',
        whiteLabel: whiteSide === 'A' ? 'A' : 'B',
        blackLabel: whiteSide === 'A' ? 'B' : 'A',
        outcomeKind,
        result,
        winnerSide: outcomeKind === 'drawn' ? 'draw' : outcomeKind === 'completed' ? (result === '1-0' ? whiteSide : whiteSide === 'A' ? 'B' : 'A') : null,
        termination: null,
        failureKind: outcomeKind === 'failed' ? 'worker_error' : null,
        failureMessage: outcomeKind === 'failed' ? 'Simulated crash' : null,
        plyCount,
        gameSeed: idx,
        whiteBookSeed: idx * 2,
        blackBookSeed: idx * 3,
        whiteMovesCount: 20,
        blackMovesCount: 20,
        whiteTotalNodes: 1000,
        blackTotalNodes: 1000,
        whiteTotalTimeMs: 50,
        blackTotalTimeMs: 50,
        bookMovesWhite: 0,
        bookMovesBlack: 0,
        pgn: '',
        startedAt: null,
        finishedAt: null,
        lastScoreWhitePov: null,
      });

      const games: BenchmarkMatchGameRecord[] = [
        mkGame(1, 'completed', '1-0', 'A', 'italian', 30),
        mkGame(2, 'completed', '0-1', 'B', 'italian', 50),
        mkGame(3, 'drawn', '1/2-1/2', 'A', 'sicilian', 40),
        mkGame(4, 'drawn', '1/2-1/2', 'B', 'sicilian', 40),
        mkGame(5, 'completed', '1-0', 'A', 'qgd', 40),
        mkGame(6, 'failed', '*', 'B', 'qgd', 12),
        mkGame(7, 'abandoned', '*', 'A', 'qgd', 8),
        mkGame(8, 'unfinished', '*', 'B', 'qgd', 0),
      ];

      const stats = computeMatchStatistics({
        sideALabel: 'Side A',
        sideBLabel: 'Side B',
        games,
      });

      expect(stats.totalScheduled).toBe(8);
      expect(stats.countedGames).toBe(5);
      expect(stats.winsA).toBe(3);
      expect(stats.draws).toBe(2);
      expect(stats.lossesA).toBe(0);
      expect(stats.failedGames).toBe(1);
      expect(stats.abandonedGames).toBe(1);
      expect(stats.unfinishedGames).toBe(1);
      expect(stats.averageGamePlies).toBe(40);
      expect(stats.sideAAsWhite.wins).toBe(2);
      expect(stats.sideAAsWhite.draws).toBe(1);
      expect(stats.sideAAsBlack.wins).toBe(1);
      expect(stats.sideAAsBlack.draws).toBe(1);
      expect(stats.byOpening.length).toBe(3);
    });

    it('computes proper trinomial logistic SPRT decisions', () => {
      const h1 = computeLogisticSprt({
        wins: 120,
        draws: 100,
        losses: 40,
        config: {elo0: 0, elo1: 10, alpha: 0.05, beta: 0.05},
      });
      expect(h1.status).toBe('H1');
      expect(h1.llr).toBeGreaterThanOrEqual(h1.upperBound);

      const h0 = computeLogisticSprt({
        wins: 40,
        draws: 100,
        losses: 120,
        config: {elo0: 0, elo1: 10, alpha: 0.05, beta: 0.05},
      });
      expect(h0.status).toBe('H0');
      expect(h0.llr).toBeLessThanOrEqual(h0.lowerBound);

      const inc = computeLogisticSprt({
        wins: 10,
        draws: 12,
        losses: 10,
        config: {elo0: 0, elo1: 10, alpha: 0.05, beta: 0.05},
      });
      expect(inc.status).toBe('inconclusive');

      const small = computeLogisticSprt({
        wins: 3,
        draws: 1,
        losses: 0,
        config: {elo0: 0, elo1: 10, alpha: 0.05, beta: 0.05},
      });
      expect(small.status).toBe('insufficient_data');
    });
  });

  describe('Controlled match harness, failures & PGN integrity', () => {
    it('enforces minimum 10 games unless explicitly overridden for testing', () => {
      const cfg: BenchmarkMatchConfig = {
        name: 'Too Small',
        mode: 'self_play',
        sideA: makeSide('a', 'FB-A', {maxDepth: 1}),
        sideB: makeSide('b', 'FB-B', {maxDepth: 1}),
        gameCount: 4,
        alternateColors: true,
        pairOpenings: true,
        openingSuite: BALANCED_OPENING_SUITE.slice(0, 2),
        masterSeed: 123,
        openingBookMode: 'book_off',
        openingBookConfig: null,
        maxPlies: 40,
        timeControl: {kind: 'none'},
      };
      expect(validateBenchmarkMatchConfig(cfg).ok).toBe(false);
      expect(validateBenchmarkMatchConfig({...cfg, gameCount: MIN_BENCHMARK_MATCH_GAMES}).ok).toBe(true);
      expect(validateBenchmarkMatchConfig({...cfg, allowSmallSampleForTesting: true}).ok).toBe(true);
    });

    it('runs a controlled colour-reversed match with full valid PGNs', async () => {
      const run = await runBenchmarkMatch({
        config: {
          name: 'Smoke Self-Play',
          mode: 'config_vs_config',
          sideA: makeSide('a', 'FB-TT-On', {maxDepth: 1, useTranspositionTable: true}),
          sideB: makeSide('b', 'FB-TT-Off', {maxDepth: 1, useTranspositionTable: false}),
          gameCount: 2,
          allowSmallSampleForTesting: true,
          alternateColors: true,
          pairOpenings: true,
          openingSuite: [BALANCED_OPENING_SUITE[0]],
          masterSeed: 777,
          openingBookMode: 'book_off',
          openingBookConfig: null,
          maxPlies: 20,
          timeControl: {kind: 'none'},
          sprt: {elo0: 0, elo1: 10, alpha: 0.05, beta: 0.05},
        },
      });

      expect(run.matchResult).not.toBeNull();
      expect(run.matchResult!.games.length).toBe(2);
      expect(run.matchResult!.games[0].whiteSide).toBe('A');
      expect(run.matchResult!.games[1].whiteSide).toBe('B');
      expect(run.matchResult!.games[0].openingId).toBe(run.matchResult!.games[1].openingId);
      expect(run.matchResult!.stats.countedGames).toBe(2);
      expect(run.matchResult!.stats.failedGames).toBe(0);

      const parsedPgn = parseMultiPgn(run.matchResult!.combinedPgn);
      expect(parsedPgn.errorCount).toBe(0);
      expect(parsedPgn.validCount).toBe(2);
    }, 15_000);

    it('records external UCI engine failures honestly without counting them as chess losses', async () => {
      const failingUciFactory = (): ArenaEngineInstance => ({
        identity: {
          id: 'ext-fail',
          name: 'Broken UCI',
          author: 'Test',
          version: '0.1',
          kind: 'uci_external',
          protocol: 'uci',
        },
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
          maxSafeDepth: 64,
        },
        async initialize() {},
        async notifyNewGame() {},
        async search(req) {
          return {
            ok: false,
            requestId: req.requestId,
            failureKind: 'protocol_error',
            errorMessage: 'Simulated UCI crash',
          };
        },
        async stop() {},
        async dispose() {},
      });

      const run = await runBenchmarkMatch({
        config: {
          name: 'Failure Handling Match',
          mode: 'firebrand_vs_uci',
          sideA: makeSide('fb', 'FIREBRAND', {maxDepth: 1}),
          sideB: {
            participantId: 'ext',
            label: 'Broken UCI',
            engineId: 'ext-fail',
            engineName: 'Broken UCI',
            engineVersion: '0.1',
            buildId: null,
            protocol: 'uci_external',
            searchConfig: {maxDepth: 1},
          },
          gameCount: 2,
          allowSmallSampleForTesting: true,
          alternateColors: true,
          pairOpenings: true,
          openingSuite: [BALANCED_OPENING_SUITE[0]],
          masterSeed: 101,
          openingBookMode: 'book_off',
          openingBookConfig: null,
          maxPlies: 20,
          timeControl: {kind: 'none'},
        },
        createSideBInstance: failingUciFactory,
      });

      const stats = run.matchResult!.stats;
      expect(stats.failedGames).toBe(2);
      expect(stats.countedGames).toBe(0);
      expect(stats.winsA).toBe(0);
      expect(stats.lossesA).toBe(0);
      expect(stats.eloEstimate.available).toBe(false);
      expect(run.matchResult!.games[0].failureKind).toBe('protocol_error');
      expect(run.matchResult!.games[0].outcomeKind).toBe('failed');
    });
  });

  describe('Comparison reports, export & persistence', () => {
    it('compares runs with strictly separated efficiency, behaviour, and strength sections and exports JSON/CSV', () => {
      const positions = DEFAULT_BENCHMARK_POSITIONS.slice(0, 3);
      const base = runPositionBenchmark({
        label: 'Base D2',
        positions,
        maxDepth: 2,
        useTranspositionTable: true,
        nowMs: createDeterministicClock(),
      });
      const cand = runPositionBenchmark({
        label: 'Cand D3',
        positions,
        maxDepth: 3,
        useTranspositionTable: true,
        nowMs: createDeterministicClock(),
      });

      const cmp = compareBenchmarkRuns(base, cand);
      expect(cmp.searchEfficiency.comparable).toBe(false);
      expect(cmp.searchEfficiency.comparabilityWarning).not.toBeNull();
      expect(cmp.playingStrength.hasMatchData).toBe(false);
      expect(cmp.evaluationBehaviour.sharedPositions).toBe(3);

      const json = exportBenchmarkRunToJson(base);
      const parsed = parseBenchmarkRunJson(json);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(parsed.run.runId).toBe(base.runId);
      expect(parseBenchmarkRunJson('{broken').ok).toBe(false);
      expect(exportComparisonToJson(cmp)).toContain('"searchEfficiency"');

      const csv = exportPositionRecordsToCsv(base);
      expect(csv.split('\n')[0]).toContain('positionId,positionLabel,fen');
      expect(exportSuiteResultsToCsv(base).split('\n')[0]).toContain('entryId,category');
      expect(exportMatchGamesToCsv(base).split('\n')[0]).toContain('outcomeKind,result');
    });

    it('persists and recovers cleanly from malformed localStorage payloads', () => {
      const store = new Map<string, string>();
      const prevWindow = (globalThis as {window?: unknown}).window;
      (globalThis as {window?: unknown}).window = {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => {
            store.set(key, value);
          },
          removeItem: (key: string) => {
            store.delete(key);
          },
          clear: () => store.clear(),
        },
      };

      try {
        const run = runPositionBenchmark({
          runId: 'persist-test-1',
          label: 'Persist Test',
          positions: DEFAULT_BENCHMARK_POSITIONS.slice(0, 1),
          maxDepth: 2,
        });

        saveBenchmarkRun(run);
        const loaded = loadSavedBenchmarkRuns();
        expect(loaded.some((r) => r.runId === 'persist-test-1')).toBe(true);

        // Corrupt storage and verify graceful recovery
        store.set(BENCHMARK_RUNS_STORAGE_KEY, 'not-valid-json');
        expect(loadSavedBenchmarkRuns()).toEqual([]);

        // Restore valid record and delete
        saveBenchmarkRun(run);
        expect(deleteSavedBenchmarkRun('persist-test-1')).toEqual([]);
      } finally {
        if (prevWindow === undefined) {
          delete (globalThis as {window?: unknown}).window;
        } else {
          (globalThis as {window?: unknown}).window = prevWindow;
        }
      }
    });
  });
});
