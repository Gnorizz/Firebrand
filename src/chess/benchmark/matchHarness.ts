/**
 * FIREBRAND — Controlled Playing-Strength Match Harness.
 *
 * Reuses `ArenaGameRunner`, `ArenaEngineInstance`, `bookPolicy.ts`, and
 * `PgnService.ts` so there is zero duplication of move verification, draw
 * adjudication, PGN formatting, or opening book logic.
 *
 * Supports:
 * 1. FIREBRAND version A vs version B (via injectable instance factories).
 * 2. FIREBRAND configuration A vs configuration B (evaluator, TT, pruning flags, limits).
 * 3. FIREBRAND self-play.
 * 4. FIREBRAND vs compatible external UCI engine registered via Engine Manager.
 *
 * Guarantees:
 * - Minimum match size 10 games (unless `allowSmallSampleForTesting: true`).
 * - Paired colour-reversed balanced openings with deterministic seeds.
 * - Strict engine/TT isolation between games and sides.
 * - Explicit outcome classification (`completed`, `drawn`, `abandoned`, `failed`,
 *   `unfinished`) — engine crashes/timeouts never become silent chess losses.
 */

import {
  ArenaGameRunner,
  type ArenaEngineInstance,
  type ArenaEngineInstanceFactory,
  type ArenaGameState,
  type EngineCapability,
  type EngineProfileConfig,
  type OpeningPositionSpec,
} from '../arena';
import {MAX_ARENA_GAME_PLIES} from '../arena/engineRegistry';
import {deriveSeed, normalizeSeed} from '../book/bookPolicy';
import {
  FIREBRAND_ENGINE_INFO,
  mapSearchResultToDiagnostics,
  validateSearchConfig,
  type OpeningBookSearchConfig,
} from '../engine/integration';
import {CoreColor, FirebrandCore} from '../engine/core';
import {
  DEFAULT_TT_SIZE_BITS,
  FirebrandSearchEngine,
  MAX_SEARCH_DEPTH,
  defaultEvaluator,
  type Evaluator,
} from '../engine/search';
import {exportMultiGamePgn} from '../notation/PgnService';
import {buildMatchSchedule, validateOpeningSuite} from './openings';
import {captureRuntimeContext, createBenchmarkRunId} from './runner';
import {computeMatchStatistics} from './stats';
import {
  BENCHMARK_SCHEMA_VERSION,
  type BenchmarkMatchConfig,
  type BenchmarkMatchGameRecord,
  type BenchmarkMatchResult,
  type BenchmarkSideConfig,
  type BenchmarkSuiteRun,
  type MatchOutcomeKind,
} from './types';

export const MIN_BENCHMARK_MATCH_GAMES = 10;

const DIRECT_FIREBRAND_CAPS: EngineCapability = {
  maxDepth: true,
  maxTimeMs: true,
  maxNodes: true,
  timeControls: true,
  transpositionTableToggle: true,
  clearTableOption: true,
  multiThreadControl: false,
  uciOptions: false,
  concurrentInstances: true,
  maxSafeDepth: MAX_SEARCH_DEPTH,
};

/**
 * Lightweight direct (in-process) `ArenaEngineInstance` backed by an isolated
 * `FirebrandSearchEngine`. Enables exact reproducible testing of custom
 * `Evaluator`, `ttSizeBits`, and pruning toggles (`enableLmr`,
 * `enableNullMovePruning`, `enableFutilityPruning`) in Node/Bun/Vitest/browser.
 */
export class DirectFirebrandBenchmarkInstance implements ArenaEngineInstance {
  public readonly identity;
  public readonly capabilities: EngineCapability = DIRECT_FIREBRAND_CAPS;

  private readonly engine: FirebrandSearchEngine;
  private readonly sideConfig: BenchmarkSideConfig;
  private readonly openingBookConfig: OpeningBookSearchConfig | null;
  private readonly baseBookSeed: number;
  private stopRequested = false;
  private disposed = false;

  constructor(options: {
    readonly sideConfig: BenchmarkSideConfig;
    readonly evaluator?: Evaluator;
    readonly openingBookConfig?: OpeningBookSearchConfig | null;
    readonly bookSeed?: number;
  }) {
    this.sideConfig = options.sideConfig;
    this.openingBookConfig = options.openingBookConfig ?? null;
    this.baseBookSeed = options.bookSeed ?? 0x12345678;
    const ttBits = options.sideConfig.searchConfig.ttSizeBits ?? DEFAULT_TT_SIZE_BITS;
    this.engine = new FirebrandSearchEngine(ttBits, options.evaluator ?? defaultEvaluator);
    this.identity = {
      id: options.sideConfig.engineId,
      name: options.sideConfig.engineName,
      author: FIREBRAND_ENGINE_INFO.author,
      version: options.sideConfig.engineVersion,
      kind: 'firebrand' as const,
      protocol: 'internal_worker' as const,
    };
  }

  public async initialize(): Promise<void> {
    if (this.disposed) {
      throw new Error('Cannot initialise a disposed benchmark engine instance.');
    }
  }

  public async notifyNewGame(_startingFen: string): Promise<void> {
    this.engine.clearState();
  }

  public async search(request: Parameters<ArenaEngineInstance['search']>[0]) {
    if (this.disposed) {
      return {
        ok: false as const,
        requestId: request.requestId,
        failureKind: 'cancelled' as const,
        errorMessage: 'Benchmark engine instance disposed.',
      };
    }

    this.stopRequested = false;
    const sideCfg = this.sideConfig.searchConfig;
    const mergedCfg = {
      maxDepth: sideCfg.maxDepth ?? request.config.maxDepth,
      maxNodes: sideCfg.maxNodes ?? request.config.maxNodes,
      maxTimeMs: sideCfg.maxTimeMs ?? request.config.maxTimeMs,
      useTranspositionTable:
        sideCfg.useTranspositionTable ?? request.config.useTranspositionTable ?? true,
      clearTable: sideCfg.clearTable ?? request.config.clearTable ?? false,
    };

    const checked = validateSearchConfig(mergedCfg);
    if (!checked.ok) {
      return {
        ok: false as const,
        requestId: request.requestId,
        failureKind: 'engine_error' as const,
        errorMessage: checked.error,
      };
    }

    let core: FirebrandCore;
    try {
      core = FirebrandCore.fromFen(request.currentFen, {strict: true});
    } catch (error) {
      return {
        ok: false as const,
        requestId: request.requestId,
        failureKind: 'engine_error' as const,
        errorMessage: error instanceof Error ? error.message : 'Invalid FEN in benchmark search.',
      };
    }

    // Optional native Opening Book lookup (reusing shared bookPolicy & PolyglotReader)
    const effectiveBook = sideCfg.openingBook ?? request.config.openingBook ?? this.openingBookConfig;
    if (effectiveBook?.enabled) {
      const bookAttempt = await this.tryBookMove(core, effectiveBook, request.movesUci.length);
      if (bookAttempt) {
        return {
          ok: true as const,
          requestId: request.requestId,
          bestMoveUci: bookAttempt.uci,
          ponderMoveUci: null,
          isTerminal: false,
          isAutomaticDraw: false,
          telemetry: {
            depth: 0,
            nodes: 0,
            qNodes: 0,
            totalNodes: 0,
            elapsedMs: 0,
            nodesPerSecond: 0,
            score: {
              kind: 'centipawns' as const,
              value: bookAttempt.evalCp ?? 0,
              perspective: 'side_to_move' as const,
            },
            pvUci: [bookAttempt.uci],
            status: 'completed',
            ttHits: 0,
            ttCutoffs: 0,
            ttStores: 0,
            ttCollisions: this.engine.getTranspositionTable().collisions,
            source: 'book' as const,
          },
        };
      }
    }

    // Compute clock-aware budget when Fischer clock is supplied
    let effectiveMaxTimeMs = checked.value.maxTimeMs;
    if (request.clock && effectiveMaxTimeMs === undefined) {
      const remaining =
        request.clock.sideToMove === 'w'
          ? request.clock.whiteTimeMs
          : request.clock.blackTimeMs;
      const inc =
        request.clock.sideToMove === 'w'
          ? request.clock.whiteIncrementMs
          : request.clock.blackIncrementMs;
      effectiveMaxTimeMs = Math.max(
        50,
        Math.min(Math.floor(remaining * 0.7), Math.floor(remaining / 20 + inc * 0.75)),
      );
    }

    try {
      const result = this.engine.searchCore(core, {
        limits: {
          maxDepth: checked.value.maxDepth,
          maxNodes: checked.value.maxNodes,
          maxTimeMs: effectiveMaxTimeMs,
        },
        historyFens: request.historyFens,
        useTranspositionTable: checked.value.useTranspositionTable,
        clearTable: checked.value.clearTable,
        enableLmr: sideCfg.enableLmr ?? true,
        enableNullMovePruning: sideCfg.enableNullMovePruning ?? true,
        enableFutilityPruning: sideCfg.enableFutilityPruning ?? true,
        shouldStop: () => this.stopRequested,
      });

      const tt = this.engine.getTranspositionTable();
      const diag = mapSearchResultToDiagnostics(result, tt.collisions);

      return {
        ok: true as const,
        requestId: request.requestId,
        bestMoveUci: result.bestMoveUci,
        ponderMoveUci: null,
        isTerminal: diag.isTerminal,
        isAutomaticDraw: diag.isAutomaticDraw,
        telemetry: {
          depth: diag.completedDepth,
          nodes: diag.nodes,
          qNodes: diag.qNodes,
          totalNodes: diag.totalNodes,
          elapsedMs: diag.elapsedMs,
          nodesPerSecond: diag.nodesPerSecond,
          score: diag.score,
          pvUci: diag.pvUci,
          status: diag.status,
          ttHits: diag.ttStats.hits,
          ttCutoffs: diag.ttStats.cutoffs,
          ttStores: diag.ttStats.stores,
          ttCollisions: diag.ttStats.collisions,
          source: 'search' as const,
        },
      };
    } catch (error) {
      return {
        ok: false as const,
        requestId: request.requestId,
        failureKind: 'engine_error' as const,
        errorMessage: error instanceof Error ? error.message : 'Direct benchmark search error.',
      };
    }
  }

  private async tryBookMove(
    core: FirebrandCore,
    bookCfg: OpeningBookSearchConfig,
    ply: number,
  ): Promise<{uci: string; evalCp?: number} | null> {
    const maxPly = bookCfg.maxPly ?? 16;
    if (ply >= maxPly) return null;

    const {getBundledMasterBookReader} = await import('../book/defaultRepertoire');
    const {createSeededPrng, selectBookMove} = await import('../book/bookPolicy');
    const {verifyBookMoveSafety} = await import('../book/bookSafety');

    const reader = getBundledMasterBookReader();
    const minWeight = bookCfg.minWeight ?? 1;
    const raw = reader.getCandidates(core, 0);
    const candidates = minWeight > 0 ? raw.filter((c) => c.weight >= minWeight) : raw;
    if (candidates.length === 0) return null;

    const seed = bookCfg.seed ?? deriveSeed(this.baseBookSeed, core.getSideToMove() === CoreColor.White ? 'w' : 'b', ply);
    const prng = createSeededPrng(seed);
    const legal = core.getLegalMovesUci();
    const remaining = [...candidates];
    const safetyCheck = bookCfg.safetyCheck ?? true;

    while (remaining.length > 0) {
      const picked = selectBookMove(
        remaining,
        bookCfg.policy ?? 'weighted',
        prng.next,
        bookCfg.variety ?? 3,
      );
      if (!picked) break;
      if (!legal.includes(picked.uci)) {
        remaining.splice(remaining.indexOf(picked), 1);
        continue;
      }
      if (safetyCheck) {
        const check = verifyBookMoveSafety(core, picked.uci, {
          maxDepth: 2,
          maxNodes: 800,
          maxEvalDropCp: 250,
        });
        if (!check.safe) {
          remaining.splice(remaining.indexOf(picked), 1);
          continue;
        }
        return {uci: picked.uci, evalCp: check.evalCp};
      }
      return {uci: picked.uci};
    }

    return null;
  }

  public async stop(): Promise<void> {
    this.stopRequested = true;
  }

  public async dispose(): Promise<void> {
    this.disposed = true;
    this.stopRequested = true;
    this.engine.clearState();
  }
}

export function validateBenchmarkMatchConfig(
  config: BenchmarkMatchConfig,
): {readonly ok: true} | {readonly ok: false; readonly error: string} {
  if (!config.name.trim()) {
    return {ok: false, error: 'Match name is required.'};
  }
  const minGames = config.allowSmallSampleForTesting ? 1 : MIN_BENCHMARK_MATCH_GAMES;
  if (!Number.isInteger(config.gameCount) || config.gameCount < minGames) {
    return {
      ok: false,
      error: `Match game count must be an integer >= ${minGames}.`,
    };
  }
  const suiteCheck = validateOpeningSuite(config.openingSuite);
  if (!suiteCheck.ok) {
    return suiteCheck;
  }
  if (!Number.isInteger(config.maxPlies) || config.maxPlies < 20) {
    return {ok: false, error: 'maxPlies must be an integer >= 20.'};
  }
  if (config.sprt) {
    if (
      !(config.sprt.elo1 > config.sprt.elo0) ||
      !(config.sprt.alpha > 0 && config.sprt.alpha < 0.5) ||
      !(config.sprt.beta > 0 && config.sprt.beta < 0.5)
    ) {
      return {
        ok: false,
        error: 'SPRT requires elo1 > elo0 and 0 < alpha, beta < 0.5.',
      };
    }
  }
  return {ok: true};
}

function classifyOutcomeKind(state: ArenaGameState): MatchOutcomeKind {
  if (state.status === 'failed') return 'failed';
  if (state.status === 'stopped') return 'abandoned';
  if (state.status !== 'completed') return 'unfinished';
  if (state.gameStatus.result === '1/2-1/2') return 'drawn';
  if (state.gameStatus.result === '1-0' || state.gameStatus.result === '0-1') {
    return 'completed';
  }
  return 'unfinished';
}

function toProfileConfig(side: BenchmarkSideConfig, sideKey: 'A' | 'B'): EngineProfileConfig {
  return {
    profileId: `bench-side-${sideKey.toLowerCase()}-${side.participantId}`,
    label: side.label,
    engineId: side.engineId,
    presetId: 'custom',
    searchConfig: {
      maxDepth: side.searchConfig.maxDepth,
      maxNodes: side.searchConfig.maxNodes,
      maxTimeMs: side.searchConfig.maxTimeMs,
      useTranspositionTable: side.searchConfig.useTranspositionTable,
      clearTable: side.searchConfig.clearTable,
      openingBook: side.searchConfig.openingBook,
    },
  };
}

export interface RunBenchmarkMatchOptions {
  readonly config: BenchmarkMatchConfig;
  readonly evaluatorA?: Evaluator;
  readonly evaluatorB?: Evaluator;
  /** Optional custom factory per side (for version A vs version B or external UCI engines). */
  readonly createSideAInstance?: ArenaEngineInstanceFactory;
  readonly createSideBInstance?: ArenaEngineInstanceFactory;
  readonly shouldStop?: () => boolean;
  readonly onGameComplete?: (
    game: BenchmarkMatchGameRecord,
    completed: number,
    total: number,
  ) => void;
  readonly runId?: string;
}

/**
 * Execute a controlled playing-strength match using isolated `ArenaGameRunner`
 * games, balanced colour-reversed opening pairs, and honest outcome tracking.
 */
export async function runBenchmarkMatch(
  options: RunBenchmarkMatchOptions,
): Promise<BenchmarkSuiteRun> {
  const {config} = options;
  const validation = validateBenchmarkMatchConfig(config);
  if (!validation.ok) {
    throw new Error(`Invalid benchmark match configuration: ${validation.error}`);
  }

  const matchId = config.matchId ?? createBenchmarkRunId('match');
  const masterSeed = normalizeSeed(config.masterSeed);
  const startedAt = new Date().toISOString();

  const schedule = buildMatchSchedule({
    gameCount: config.gameCount,
    openingSuite: config.openingSuite,
    masterSeed,
    alternateColors: config.alternateColors,
    pairOpenings: config.pairOpenings,
    matchId,
  });

  const profileA = toProfileConfig(config.sideA, 'A');
  const profileB = toProfileConfig(config.sideB, 'B');

  const effectiveBookConfig: OpeningBookSearchConfig | undefined =
    config.openingBookMode === 'book_off'
      ? {enabled: false}
      : config.openingBookConfig ?? {enabled: true, policy: 'weighted', maxPly: 12, variety: 3, safetyCheck: true};

  const makeFactory = (
    side: 'A' | 'B',
    gameSeed: number,
  ): ArenaEngineInstanceFactory => {
    const custom = side === 'A' ? options.createSideAInstance : options.createSideBInstance;
    if (custom) return custom;
    const sideCfg = side === 'A' ? config.sideA : config.sideB;
    const evaluator = side === 'A' ? options.evaluatorA : options.evaluatorB;
    return () =>
      new DirectFirebrandBenchmarkInstance({
        sideConfig: sideCfg,
        evaluator,
        openingBookConfig: effectiveBookConfig,
        bookSeed: gameSeed,
      });
  };

  const games: BenchmarkMatchGameRecord[] = [];
  const rawStates: ArenaGameState[] = [];

  for (const item of schedule) {
    if (options.shouldStop?.()) {
      games.push({
        gameId: `${matchId}-g${item.gameIndex}`,
        gameIndex: item.gameIndex,
        pairIndex: item.pairIndex,
        openingId: item.opening.id,
        openingName: item.opening.name,
        openingEco: item.opening.eco,
        startingFen: item.opening.startingFen,
        whiteSide: item.whiteSide,
        blackSide: item.blackSide,
        whiteLabel: item.whiteSide === 'A' ? config.sideA.label : config.sideB.label,
        blackLabel: item.blackSide === 'A' ? config.sideA.label : config.sideB.label,
        outcomeKind: 'unfinished',
        result: '*',
        winnerSide: null,
        termination: 'stopped_before_start',
        failureKind: null,
        failureMessage: null,
        plyCount: 0,
        gameSeed: item.gameSeed,
        whiteBookSeed: deriveSeed(item.gameSeed, 'white', item.gameIndex),
        blackBookSeed: deriveSeed(item.gameSeed, 'black', item.gameIndex),
        whiteMovesCount: 0,
        blackMovesCount: 0,
        whiteTotalNodes: 0,
        blackTotalNodes: 0,
        whiteTotalTimeMs: 0,
        blackTotalTimeMs: 0,
        bookMovesWhite: 0,
        bookMovesBlack: 0,
        pgn: '',
        startedAt: null,
        finishedAt: null,
        lastScoreWhitePov: null,
      });
      continue;
    }

    const whiteProfile = item.whiteSide === 'A' ? profileA : profileB;
    const blackProfile = item.blackSide === 'A' ? profileA : profileB;
    const whiteParticipantId = item.whiteSide === 'A' ? 'side-a' : 'side-b';
    const blackParticipantId = item.blackSide === 'A' ? 'side-a' : 'side-b';

    const whiteFactory = makeFactory(item.whiteSide, item.gameSeed);
    const blackFactory = makeFactory(item.blackSide, item.gameSeed);

    const openingSpec: OpeningPositionSpec = {
      kind: 'curated',
      startingFen: item.opening.startingFen,
      sourceLabel: `${item.opening.eco} ${item.opening.name} (${item.opening.id})`,
    };

    const runner = new ArenaGameRunner({
      gameId: `${matchId}-g${item.gameIndex}`,
      gameIndex: item.gameIndex,
      roundLabel: `Game ${item.gameIndex}/${config.gameCount} · Pair ${item.pairIndex}`,
      eventTitle: config.name,
      whiteParticipantId,
      blackParticipantId,
      whiteProfile,
      blackProfile,
      opening: openingSpec,
      timeControl: config.timeControl,
      maxPlies: config.maxPlies ?? MAX_ARENA_GAME_PLIES,
      gameSeed: item.gameSeed,
      openingBook: effectiveBookConfig,
      createEngineInstance: (prof) =>
        prof.profileId === whiteProfile.profileId
          ? whiteFactory(prof)
          : blackFactory(prof),
    });

    const state = await runner.run();
    await runner.dispose();
    rawStates.push(state);

    const outcomeKind = classifyOutcomeKind(state);
    const winnerSide: BenchmarkMatchGameRecord['winnerSide'] =
      outcomeKind === 'drawn'
        ? 'draw'
        : outcomeKind === 'completed'
          ? state.gameStatus.result === '1-0'
            ? item.whiteSide
            : item.blackSide
          : null;

    let whiteMovesCount = 0;
    let blackMovesCount = 0;
    let whiteTotalNodes = 0;
    let blackTotalNodes = 0;
    let whiteTotalTimeMs = 0;
    let blackTotalTimeMs = 0;
    let bookMovesWhite = 0;
    let bookMovesBlack = 0;
    let lastScoreWhitePov: BenchmarkMatchGameRecord['lastScoreWhitePov'] = null;

    for (const m of state.moveTelemetry) {
      if (m.color === 'w') {
        whiteMovesCount += 1;
        whiteTotalNodes += m.totalNodes;
        whiteTotalTimeMs += m.elapsedMs;
        if (m.source === 'book') bookMovesWhite += 1;
        if (m.score) lastScoreWhitePov = m.score;
      } else {
        blackMovesCount += 1;
        blackTotalNodes += m.totalNodes;
        blackTotalTimeMs += m.elapsedMs;
        if (m.source === 'book') bookMovesBlack += 1;
        if (m.score) {
          lastScoreWhitePov =
            m.score.kind === 'centipawns'
              ? {kind: 'centipawns', value: -m.score.value, perspective: 'side_to_move'}
              : {kind: 'mate', moves: -m.score.moves, perspective: 'side_to_move'};
        }
      }
    }

    const record: BenchmarkMatchGameRecord = {
      gameId: state.gameId,
      gameIndex: item.gameIndex,
      pairIndex: item.pairIndex,
      openingId: item.opening.id,
      openingName: item.opening.name,
      openingEco: item.opening.eco,
      startingFen: item.opening.startingFen,
      whiteSide: item.whiteSide,
      blackSide: item.blackSide,
      whiteLabel: item.whiteSide === 'A' ? config.sideA.label : config.sideB.label,
      blackLabel: item.blackSide === 'A' ? config.sideA.label : config.sideB.label,
      outcomeKind,
      result: state.gameStatus.result,
      winnerSide,
      termination: state.gameStatus.termination ?? (state.failureKind ? `arena_${state.failureKind}` : null),
      failureKind: state.failureKind,
      failureMessage: state.failureMessage,
      plyCount: state.moves.length,
      gameSeed: state.gameSeed ?? item.gameSeed,
      whiteBookSeed: state.whiteBookSeed ?? deriveSeed(item.gameSeed, 'white', item.gameIndex),
      blackBookSeed: state.blackBookSeed ?? deriveSeed(item.gameSeed, 'black', item.gameIndex),
      whiteMovesCount,
      blackMovesCount,
      whiteTotalNodes,
      blackTotalNodes,
      whiteTotalTimeMs,
      blackTotalTimeMs,
      bookMovesWhite,
      bookMovesBlack,
      pgn: state.pgn,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      lastScoreWhitePov,
    };

    games.push(record);
    options.onGameComplete?.(record, games.length, config.gameCount);
  }

  const finishedAt = new Date().toISOString();
  const stats = computeMatchStatistics({
    sideALabel: config.sideA.label,
    sideBLabel: config.sideB.label,
    games,
    sprtConfig: config.sprt,
  });

  const combinedPgn = exportMultiGamePgn(
    rawStates.map((g) => ({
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

  const matchResult: BenchmarkMatchResult = {
    config: {...config, matchId, masterSeed},
    games,
    stats,
    combinedPgn,
    startedAt,
    finishedAt,
    disclaimer:
      'Internal controlled match result. Elo difference estimates from limited sample sizes carry wide uncertainty and are not official FIDE/CCRL ratings.',
  };

  return {
    schemaVersion: BENCHMARK_SCHEMA_VERSION,
    runId: options.runId ?? matchId,
    label: config.name,
    kind: 'match',
    createdAt: finishedAt,
    runtime: captureRuntimeContext({
      buildId: config.sideA.buildId ?? null,
      isWarmRun: false,
    }),
    searchConfig: null,
    positionRecords: [],
    positionSummary: null,
    suiteResults: [],
    suiteSummary: null,
    matchResult,
    notes: config.notes ?? null,
  };
}
