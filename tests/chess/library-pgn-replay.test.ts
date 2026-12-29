import {afterEach, describe, expect, it, vi} from 'vitest';
import {PositionAnalysisController} from '../../src/chess/analysis';
import {
  EngineSearchSession,
  FIREBRAND_ENGINE_INFO,
  type FirebrandWorkerCommand,
  type FirebrandWorkerEvent,
  type WorkerLike,
} from '../../src/chess/engine/integration';
import {GameController} from '../../src/chess/game/GameController';
import {HumanVsEngineController} from '../../src/chess/game/humanVsEngine';
import {
  exportGamePgn,
  exportMultiGamePgn,
  parseMultiPgn,
  parsePgnString,
  splitPgnGames,
  triggerPgnDownload,
} from '../../src/chess/notation/PgnService';
import {filterAndSortSavedGames} from '../../src/chess/storage/libraryQueries';
import {
  batchImportSavedGames,
  createSavedGameRecordFromParsedPgn,
  findMatchingDuplicateGame,
  loadSavedGames,
  persistSavedGames,
  SAVED_GAMES_KEY,
  updateSavedGameMetadata,
  upsertSavedGame,
} from '../../src/chess/storage/localStorageService';
import type {SavedGameRecord} from '../../src/chess/types/chess.types';

/** Lightweight scripted WorkerLike double for Stage 4D replay/analysis tests. */
class ScriptedWorker implements WorkerLike {
  public postCalls: FirebrandWorkerCommand[] = [];
  private messageListeners = new Set<(event: {data: FirebrandWorkerEvent}) => void>();
  private errorListeners = new Set<(event: {message?: string}) => void>();
  private readonly mode: 'respond' | 'fail_if_called';

  constructor(mode: 'respond' | 'fail_if_called' = 'respond') {
    this.mode = mode;
  }

  public addEventListener(
    type: 'message' | 'error',
    listener: ((event: {data: FirebrandWorkerEvent}) => void) | ((event: {message?: string}) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.add(listener as (event: {data: FirebrandWorkerEvent}) => void);
    } else {
      this.errorListeners.add(listener as (event: {message?: string}) => void);
    }
  }

  public removeEventListener(
    type: 'message' | 'error',
    listener: ((event: {data: FirebrandWorkerEvent}) => void) | ((event: {message?: string}) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.delete(
        listener as (event: {data: FirebrandWorkerEvent}) => void,
      );
    } else {
      this.errorListeners.delete(listener as (event: {message?: string}) => void);
    }
  }

  public postMessage(message: FirebrandWorkerCommand): void {
    this.postCalls.push(message);
    if (message.type === 'init') {
      queueMicrotask(() => {
        this.emit({
          type: 'ready',
          info: FIREBRAND_ENGINE_INFO,
        });
      });
      return;
    }
    if (message.type === 'search' && this.mode === 'respond') {
      const {request} = message;
      queueMicrotask(() => {
        this.emit({
          type: 'result',
          result: {
            ok: true,
            requestId: request.requestId,
            position: request.position,
            bestMoveUci: 'g1f3',
            diagnostics: {
              completedDepth: 3,
              nodes: 1200,
              qNodes: 300,
              totalNodes: 1500,
              elapsedMs: 12,
              nodesPerSecond: 125000,
              score: {kind: 'centipawns', value: 28, perspective: 'side_to_move'},
              pvUci: ['g1f3', 'd7d5'],
              ttStats: {
                hits: 10,
                cutoffs: 4,
                stores: 20,
                collisions: 0,
              },
              betaCutoffs: 12,
              stoppedReason: 'depth_limit',
              status: 'depth_limit',
              isTerminal: false,
              isAutomaticDraw: false,
              claimableDraws: [],
              terminalKind: 'none',
            },
          },
        });
      });
    }
  }

  public terminate(): void {
    this.messageListeners.clear();
    this.errorListeners.clear();
  }

  private emit(msg: FirebrandWorkerEvent): void {
    for (const listener of this.messageListeners) {
      listener({data: msg});
    }
  }
}

function createMemoryLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

function makeSampleRecord(overrides: Partial<SavedGameRecord> & {id: string}): SavedGameRecord {
  const gc = new GameController();
  gc.updateMetadata({
    white: overrides.metadata?.white ?? 'Alice',
    black: overrides.metadata?.black ?? 'Bob',
    event: overrides.metadata?.event ?? 'Club Match',
    site: overrides.metadata?.site ?? 'FIREBRAND Studio',
    date: overrides.metadata?.date ?? '2026.12.26',
    round: overrides.metadata?.round ?? '1',
  });
  for (const san of overrides.movesSan ?? ['e4', 'e5', 'Nf3', 'Nc6']) {
    gc.makeSanMove(san);
  }
  const base = gc.createSavedGameRecord(overrides.title, {
    gameMode: overrides.gameMode ?? 'local',
  });
  return {
    ...base,
    ...overrides,
    metadata: {
      ...base.metadata,
      ...overrides.metadata,
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Stage 4D — Library search, filter, sort, metadata edit, and duplicate safety', () => {
  it('filters by search, result, mode, and date (including unknown dates) and sorts accurately', () => {
    const now = new Date(2026, 11, 26); // 2026-12-26
    const g1 = makeSampleRecord({
      id: 'g1',
      savedAt: '2026-12-26T10:00:00.000Z',
      title: 'Zeta vs Alpha',
      result: '1-0',
      gameMode: 'human_vs_engine',
      metadata: {
        white: 'Zeta',
        black: 'Alpha',
        event: 'London Classic',
        site: 'London',
        date: '2026.12.26',
        round: '1',
      },
      extraHeaders: {Opening: 'Ruy Lopez'},
    });
    const g2 = makeSampleRecord({
      id: 'g2',
      savedAt: '2026-12-20T10:00:00.000Z',
      title: 'Carlsen Endgame Study',
      result: '1/2-1/2',
      gameMode: 'imported',
      metadata: {
        white: 'Carlsen',
        black: 'Nakamura',
        event: 'Norway Chess',
        site: 'Stavanger',
        date: '????.??.??',
        round: '3',
      },
    });
    const g3 = makeSampleRecord({
      id: 'g3',
      savedAt: '2026-12-24T10:00:00.000Z',
      title: 'Beta vs Gamma',
      result: '0-1',
      gameMode: 'local',
      metadata: {
        white: 'Beta',
        black: 'Gamma',
        event: 'Local Match',
        site: 'Studio',
        date: '2026.12.22',
        round: '2',
      },
    });

    const all = [g1, g2, g3];

    // Search matches extraHeaders ('Ruy Lopez') and player names
    expect(
      filterAndSortSavedGames(all, {
        search: 'ruy lopez',
        resultFilter: 'all',
        modeFilter: 'all',
        dateFilter: 'all',
        sortBy: 'newest',
        now,
      }).map((g) => g.id),
    ).toEqual(['g1']);

    // Mode + Result filters
    expect(
      filterAndSortSavedGames(all, {
        search: '',
        resultFilter: '1/2-1/2',
        modeFilter: 'imported',
        dateFilter: 'all',
        sortBy: 'newest',
        now,
      }).map((g) => g.id),
    ).toEqual(['g2']);

    // Unknown date filter matches only g2; 'today' matches only g1; 'last_7_days' matches g1 & g3
    expect(
      filterAndSortSavedGames(all, {
        search: '',
        resultFilter: 'all',
        modeFilter: 'all',
        dateFilter: 'unknown',
        sortBy: 'newest',
        now,
      }).map((g) => g.id),
    ).toEqual(['g2']);

    expect(
      filterAndSortSavedGames(all, {
        search: '',
        resultFilter: 'all',
        modeFilter: 'all',
        dateFilter: 'last_7_days',
        sortBy: 'newest',
        now,
      }).map((g) => g.id),
    ).toEqual(['g1', 'g3']);

    // Sorting: newest, oldest, players, result
    expect(
      filterAndSortSavedGames(all, {
        search: '',
        resultFilter: 'all',
        modeFilter: 'all',
        dateFilter: 'all',
        sortBy: 'newest',
        now,
      }).map((g) => g.id),
    ).toEqual(['g1', 'g3', 'g2']);

    expect(
      filterAndSortSavedGames(all, {
        search: '',
        resultFilter: 'all',
        modeFilter: 'all',
        dateFilter: 'all',
        sortBy: 'oldest',
        now,
      }).map((g) => g.id),
    ).toEqual(['g2', 'g3', 'g1']);

    expect(
      filterAndSortSavedGames(all, {
        search: '',
        resultFilter: 'all',
        modeFilter: 'all',
        dateFilter: 'all',
        sortBy: 'players',
        now,
      }).map((g) => g.id),
    ).toEqual(['g3', 'g2', 'g1']); // Beta, Carlsen, Zeta

    expect(
      filterAndSortSavedGames(all, {
        search: '',
        resultFilter: 'all',
        modeFilter: 'all',
        dateFilter: 'all',
        sortBy: 'result',
        now,
      }).map((g) => g.id),
    ).toEqual(['g1', 'g3', 'g2']); // 1-0, 0-1, 1/2-1/2
  });

  it('edits saved metadata and PGN headers without altering chess moves or creating duplicates', () => {
    const original = makeSampleRecord({
      id: 'edit-1',
      movesSan: ['e4', 'c5', 'Nf3', 'd6'],
    });

    const {games, updatedRecord} = updateSavedGameMetadata([original], 'edit-1', {
      title: 'Sicilian Test Review',
      metadata: {
        white: 'Kasparov',
        black: 'Topalov',
        event: 'Wijk aan Zee',
        date: '1999.01.20',
      },
    });

    expect(games).toHaveLength(1);
    expect(updatedRecord).not.toBeNull();
    expect(updatedRecord!.title).toBe('Sicilian Test Review');
    expect(updatedRecord!.movesSan).toEqual(['e4', 'c5', 'Nf3', 'd6']);
    expect(updatedRecord!.finalFen).toBe(original.finalFen);
    expect(updatedRecord!.pgn).toContain('[White "Kasparov"]');
    expect(updatedRecord!.pgn).toContain('[Event "Wijk aan Zee"]');
    expect(updatedRecord!.pgn).toContain('1. e4 c5 2. Nf3 d6');
  });

  it('detects exact duplicates while preserving distinct dates or tournament rounds', () => {
    const g1 = makeSampleRecord({
      id: 'dup-1',
      movesSan: ['e4', 'e5'],
      metadata: {
        white: 'Alice',
        black: 'Bob',
        event: 'Open',
        site: 'City',
        date: '2026.12.01',
        round: '1',
      },
    });

    const exactCopy = makeSampleRecord({
      id: 'dup-2',
      movesSan: ['e4', 'e5'],
      metadata: {...g1.metadata},
    });
    expect(upsertSavedGame([g1], exactCopy).duplicate).toBe(true);
    expect(findMatchingDuplicateGame([g1], exactCopy)).toBeDefined();

    // Same players/moves/result but Round 2 on another date should NOT be treated as duplicate on PGN import
    const round2 = makeSampleRecord({
      id: 'dup-3',
      movesSan: ['e4', 'e5'],
      metadata: {
        ...g1.metadata,
        date: '2026.12.02',
        round: '2',
      },
    });
    expect(findMatchingDuplicateGame([g1], round2)).toBeUndefined();

    const imported = batchImportSavedGames([g1], [exactCopy, round2]);
    expect(imported.added.map((g) => g.id)).toEqual(['dup-3']);
    expect(imported.skippedDuplicates.map((g) => g.id)).toEqual(['dup-2']);
    expect(imported.games).toHaveLength(2);
  });
});

describe('Stage 4D — PGN multi-game import, validation, feature warnings, and export round-trip', () => {
  it('imports single-game PGN preserving headers, Termination, and mainline comments', () => {
    const pgn = `[Event "Match"]
[Site "Studio"]
[Date "2026.12.26"]
[Round "1"]
[White "Fischer"]
[Black "Spassky"]
[Result "1-0"]
[Termination "Resignation"]
[ECO "C95"]

1. e4 {King's pawn opening} e5 2. Nf3 Nc6 3. Bb5 {Ruy Lopez} a6 1-0`;

    const parsed = parsePgnString(pgn);
    expect(parsed.success).toBe(true);
    expect(parsed.result).toBe('1-0');
    expect(parsed.termination).toBe('Resignation');
    expect(parsed.extraHeaders?.ECO).toBe('C95');
    expect(parsed.commentsByPly?.[1]).toBe("King's pawn opening");
    expect(parsed.commentsByPly?.[5]).toBe('Ruy Lopez');
    expect(parsed.warnings).toBeUndefined();

    const exported = exportGamePgn({
      startingFen: parsed.startingFen!,
      movesSan: parsed.movesSan!,
      metadata: parsed.metadata!,
      result: parsed.result!,
      termination: parsed.termination,
      extraHeaders: parsed.extraHeaders,
      commentsByPly: parsed.commentsByPly,
    });
    expect(exported).toContain('[ECO "C95"]');
    expect(exported).toContain('[Termination "Resignation"]');
    expect(exported).toContain("{King's pawn opening}");
    expect(exported).toContain('{Ruy Lopez}');
  });

  it('splits and validates multi-game PGNs, reporting per-game errors without discarding valid games', () => {
    const multiPgn = `[Event "Game One"]
[White "W1"]
[Black "B1"]
[Result "1-0"]

1. f3 e5 2. g4 Qh4# 0-1

[Event "Game Two"]
[White "W2"]
[Black "B2"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 *

[Event "Game Three Invalid"]
[White "W3"]
[Black "B3"]

1. e4 Qz9 *

[Event "Game Four Valid"]
[White "W4"]
[Black "B4"]
[Result "1-0"]

1. d4 d5 1-0`;

    const chunks = splitPgnGames(multiPgn);
    expect(chunks).toHaveLength(4);

    const parsed = parseMultiPgn(multiPgn);
    expect(parsed.totalDetected).toBe(4);
    expect(parsed.validCount).toBe(2);
    expect(parsed.errorCount).toBe(2);

    // Game #1 has mismatched Result header (1-0) vs movetext marker (0-1)
    expect(parsed.games[0].success).toBe(false);
    expect(parsed.games[0].error).toContain('Game #1');
    expect(parsed.games[0].error).toContain('conflicts');

    // Game #2 is valid
    expect(parsed.games[1].success).toBe(true);
    expect(parsed.games[1].movesSan).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);

    // Game #3 has illegal SAN
    expect(parsed.games[2].success).toBe(false);
    expect(parsed.games[2].error).toContain('Game #3');

    // Game #4 is valid
    expect(parsed.games[3].success).toBe(true);
    expect(parsed.games[3].movesSan).toEqual(['d4', 'd5']);
  });

  it('explicitly warns when variations or annotation glyphs are encountered instead of silently stripping them', () => {
    const annotatedPgn = `[Event "Annotated"]
[White "A"]
[Black "B"]
[Result "*"]

1. e4! (1. d4 d5) e5 $1 {Solid reply} *`;

    const parsed = parsePgnString(annotatedPgn);
    expect(parsed.success).toBe(true);
    expect(parsed.movesSan).toEqual(['e4', 'e5']);
    expect(parsed.commentsByPly?.[2]).toBe('Solid reply');
    expect(parsed.warnings).toBeDefined();
    expect(parsed.warnings!.some((w) => w.includes('variation'))).toBe(true);
    expect(parsed.warnings!.some((w) => w.includes('annotation'))).toBe(true);
  });

  it('validates custom starting FENs and rejects missing FEN on SetUp or malformed FEN', () => {
    const noFenWithSetUp = `[Event "Broken Setup"]
[SetUp "1"]

1. e4 *`;
    expect(parsePgnString(noFenWithSetUp).success).toBe(false);

    const badFen = `[Event "Bad FEN"]
[SetUp "1"]
[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]

1. e4 *`;
    const badRes = parsePgnString(badFen);
    expect(badRes.success).toBe(false);
    expect(badRes.error).toContain('Invalid [FEN]');

    const validCustom = `[Event "Endgame"]
[SetUp "1"]
[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]
[Result "*"]

1. e4 Kd7 2. e5 *`;
    const parsedCustom = parsePgnString(validCustom);
    expect(parsedCustom.success).toBe(true);
    expect(parsedCustom.startingFen).toBe('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');

    // Multi-game export + re-import round-trip preserves custom FEN + standard game
    const exportedMulti = exportMultiGamePgn([
      {
        startingFen: parsedCustom.startingFen!,
        movesSan: parsedCustom.movesSan!,
        metadata: parsedCustom.metadata!,
        result: '*',
      },
      {
        startingFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
        movesSan: ['c4', 'e5'],
        metadata: {
          event: 'Game B',
          site: 'Studio',
          date: '2026.12.26',
          round: '2',
          white: 'P1',
          black: 'P2',
        },
        result: '1/2-1/2',
        termination: 'agreed draw',
      },
    ]);

    const reparsed = parseMultiPgn(exportedMulti);
    expect(reparsed.totalDetected).toBe(2);
    expect(reparsed.validCount).toBe(2);
    expect(reparsed.games[0].startingFen).toBe('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');
    expect(reparsed.games[1].termination).toBe('agreed draw');
    expect(reparsed.games[1].result).toBe('1/2-1/2');
  });

  it('reports download unavailability honestly when browser download APIs are absent', () => {
    const result = triggerPgnDownload('[Result "*"]\n\n*', 'test.pgn');
    expect(result.initiated).toBe(false);
    expect(result.error).toBeTruthy();
  });
});

describe('Stage 4D — Read-only replay isolation, Stage 4C analysis compatibility, and storage migration', () => {
  it('replays a saved game without mutating it, starting a match, or triggering an engine reply, while allowing Stage 4C analysis', async () => {
    const saved = makeSampleRecord({
      id: 'replay-1',
      title: 'Saved Match vs FIREBRAND',
      movesSan: ['e4', 'e5', 'Nf3'],
      result: '*',
      gameMode: 'human_vs_engine',
      humanColor: 'w',
      metadata: {
        white: 'Human',
        black: 'FIREBRAND',
        event: 'Human vs FIREBRAND',
        site: 'FIREBRAND Studio',
        date: '2026.12.26',
        round: '-',
      },
    });
    const originalSnapshotJson = JSON.stringify(saved);

    const gc = new GameController();
    const matchWorker = new ScriptedWorker('respond');
    const analysisWorker = new ScriptedWorker('respond');
    const onAutoSave = vi.fn();

    const makeMatchSession = () => new EngineSearchSession({createWorker: () => matchWorker});
    const makeAnalysisSession = () => new EngineSearchSession({createWorker: () => analysisWorker});

    const matchController = new HumanVsEngineController({
      gameController: gc,
      createSession: makeMatchSession,
      initialMode: 'human_vs_engine',
      initialHumanColor: 'w',
      onGameFinished: onAutoSave,
    });
    await matchController.initialize();

    const analysisController = new PositionAnalysisController({
      gameController: gc,
      createSession: makeAnalysisSession,
    });
    await analysisController.initialize();

    // Open saved game in strict read-only review mode (Black/engine is to move at ply 3!)
    const loaded = gc.loadSavedGame(saved);
    expect(loaded.success).toBe(true);
    analysisController.resetForNewGame(saved.startingFen);
    matchController.enterReviewMode();

    await Promise.resolve();
    await Promise.resolve();

    // Crucial: Human vs FIREBRAND worker must NOT have received any gameplay 'search' call
    const gameplaySearchCalls = matchWorker.postCalls.filter(
      (call) => (call as {type: string}).type === 'search',
    );
    expect(gameplaySearchCalls).toHaveLength(0);
    expect(matchController.getState().isReviewMode).toBe(true);
    expect(matchController.getState().isEngineThinking).toBe(false);
    expect(matchController.getState().isHumanTurn).toBe(false);

    // Clicking retry or attempting a human move during review must be rejected cleanly
    matchController.retryEngineMove();
    expect(matchController.attemptHumanMove('d2', 'd4')).toBe(false);
    expect(gc.getSnapshot().totalPlies).toBe(3);

    // Navigate replay controls: Start -> Next -> Jump to ply 2 -> End
    expect(gc.goToStart()).toBe(true);
    expect(gc.getSnapshot().currentPly).toBe(0);
    expect(gc.redo()).toBe(true);
    expect(gc.getSnapshot().currentPly).toBe(1);
    expect(gc.goToPly(2)).toBe(true);
    expect(gc.getSnapshot().currentPly).toBe(2);

    // Run Stage 4C read-only historical position analysis at ply 2
    await analysisController.analyzeCurrentPosition();
    const analysisState = analysisController.getState();
    expect(analysisState.currentPositionSnapshot?.ply).toBe(2);
    expect(analysisState.barEvaluation).not.toBeNull();
    expect(gc.getSnapshot().totalPlies).toBe(3);
    expect(gc.getSnapshot().moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3']);

    expect(gc.goToEnd()).toBe(true);
    expect(gc.getSnapshot().currentPly).toBe(3);
    expect(onAutoSave).not.toHaveBeenCalled();

    // Saved record remained completely unmutated
    expect(JSON.stringify(saved)).toBe(originalSnapshotJson);

    matchController.dispose();
    analysisController.dispose();
  });

  it('migrates legacy v1 localStorage records safely and recovers cleanly from corrupted entries', () => {
    const mockStorage = createMemoryLocalStorage();
    vi.stubGlobal('window', {localStorage: mockStorage});

    const legacyV1Record = {
      id: 'v1-game-1',
      savedAt: '2026-12-20T12:00:00.000Z',
      title: 'Legacy Match',
      startingFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      finalFen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      pgn: `[Event "Legacy Event"]\n[Site "Studio"]\n[Date "2026.12.20"]\n[Round "-"]\n[White "Human"]\n[Black "FIREBRAND"]\n[Result "0-1"]\n[Termination "resignation"]\n\n1. e4 e5 0-1`,
      metadata: {
        event: 'Legacy Event',
        site: 'Studio',
        date: '2026.12.20',
        round: '-',
        white: 'Human',
        black: 'FIREBRAND',
      },
      result: '0-1',
      plyCount: 2,
      movesSan: ['e4', 'e5'],
    };

    const mixedWithCorrupted = [
      legacyV1Record,
      null,
      {broken: true},
      {id: 'corrupt-no-moves', startingFen: 'invalid-fen', pgn: ''},
    ];

    mockStorage.setItem(SAVED_GAMES_KEY, JSON.stringify(mixedWithCorrupted));
    const loaded = loadSavedGames();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe('v1-game-1');
    expect(loaded[0].termination).toBe('resignation');
    expect(loaded[0].movesSan).toEqual(['e4', 'e5']);

    // Delete & persist round-trip
    persistSavedGames([]);
    expect(loadSavedGames()).toEqual([]);

    // Totally malformed JSON string recovers cleanly as []
    mockStorage.setItem(SAVED_GAMES_KEY, '{not-valid-json');
    expect(loadSavedGames()).toEqual([]);

    // Create record from parsed PGN sets imported mode safely
    const parsed = parsePgnString(legacyV1Record.pgn);
    const created = createSavedGameRecordFromParsedPgn({
      startingFen: parsed.startingFen!,
      finalFen: parsed.finalFen,
      movesSan: parsed.movesSan!,
      metadata: parsed.metadata!,
      result: parsed.result!,
      termination: parsed.termination,
    });
    expect(created.gameMode).toBe('imported');
    expect(created.termination).toBe('resignation');
  });
});
