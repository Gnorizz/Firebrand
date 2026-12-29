import {afterEach, describe, expect, it, vi} from 'vitest';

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

afterEach(() => {
  vi.unstubAllGlobals();
});
import {
  ANALYSIS_SESSIONS_KEY,
  AnalysisStudioController,
  CURRENT_ANALYSIS_SESSION_SCHEMA_VERSION,
  FIREBRAND_MULTI_PV_CAPABILITY,
  buildAnalysisExportJson,
  computeEvaluationSwings,
  deleteSavedAnalysisSession,
  exportAnalysisAnnotatedPgn,
  formatPvMoves,
  formatVariationMovesText,
  loadSavedAnalysisSessions,
  persistSavedAnalysisSessions,
  sanitizeAnalysisSessionRecord,
  upsertSavedAnalysisSession,
  type AnalyzedPlyRecord,
  type GameAnalysisSessionRecord,
} from '../../src/chess/analysis';
import {
  EngineSearchSession,
  createPositionIdentity,
  type FirebrandWorkerCommand,
  type FirebrandWorkerEvent,
  type IntegrationSearchResult,
  type WorkerLike,
} from '../../src/chess/engine/integration';
import {GameController} from '../../src/chess/game/GameController';
import {HumanVsEngineController} from '../../src/chess/game/humanVsEngine';
import {STARTING_FEN} from '../../src/chess/notation/FenService';
import {createDefaultMetadata} from '../../src/chess/notation/PgnService';
import type {SavedGameRecord} from '../../src/chess/types/chess.types';

class ControlledStudioWorker implements WorkerLike {
  public readonly commands: FirebrandWorkerCommand[] = [];
  public terminated = false;
  private messageListeners = new Set<(event: {data: FirebrandWorkerEvent}) => void>();
  private errorListeners = new Set<(event: {message?: string}) => void>();

  public postMessage(message: FirebrandWorkerCommand): void {
    this.commands.push(message);
    if (message.type === 'init') {
      queueMicrotask(() => {
        if (!this.terminated) {
          this.emitMessage({
            type: 'ready',
            info: {
              id: 'firebrand',
              name: 'FIREBRAND',
              author: 'FIREBRAND Project',
              version: '0.4.0-alpha',
            },
          });
        }
      });
    }
  }

  public terminate(): void {
    this.terminated = true;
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
      this.messageListeners.delete(listener as (event: {data: FirebrandWorkerEvent}) => void);
    } else {
      this.errorListeners.delete(listener as (event: {message?: string}) => void);
    }
  }

  public lastSearchCommand(): Extract<FirebrandWorkerCommand, {type: 'search'}> | undefined {
    for (let i = this.commands.length - 1; i >= 0; i -= 1) {
      const cmd = this.commands[i];
      if (cmd.type === 'search') return cmd;
    }
    return undefined;
  }

  public emitMessage(event: FirebrandWorkerEvent): void {
    for (const listener of this.messageListeners) {
      listener({data: event});
    }
  }

  public emitError(message: string): void {
    for (const listener of this.errorListeners) {
      listener({message});
    }
  }
}

function makeStudioSearchResult(params: {
  requestId: string;
  position: ReturnType<typeof createPositionIdentity>;
  bestMoveUci: string | null;
  pvUci: string[];
  depth: number;
  score:
    | {kind: 'centipawns'; value: number; perspective: 'side_to_move'}
    | {kind: 'mate'; moves: number; perspective: 'side_to_move'};
  isTerminal?: boolean;
}): IntegrationSearchResult {
  return {
    ok: true,
    requestId: params.requestId,
    position: params.position,
    bestMoveUci: params.bestMoveUci,
    diagnostics: {
      completedDepth: params.depth,
      nodes: 1500,
      qNodes: 350,
      totalNodes: 1850,
      elapsedMs: 25,
      nodesPerSecond: 74000,
      ttStats: {hits: 40, cutoffs: 18, stores: 95, collisions: 0},
      betaCutoffs: 32,
      score: params.score,
      pvUci: params.pvUci,
      status: params.isTerminal ? 'forced_mate' : 'depth_limit',
      stoppedReason: params.isTerminal ? 'forced_mate' : 'depth_limit',
      isTerminal: Boolean(params.isTerminal),
      isAutomaticDraw: false,
      claimableDraws: [],
      terminalKind: params.isTerminal ? 'checkmate' : 'none',
    },
  };
}

describe('FIREBRAND Stage 6 — Analysis Studio Suite', () => {
  it('enforces Multi-PV = 1 capability disclosure honestly without faking simultaneous lines', () => {
    expect(FIREBRAND_MULTI_PV_CAPABILITY.supported).toBe(false);
    expect(FIREBRAND_MULTI_PV_CAPABILITY.activePvCount).toBe(1);
    expect(FIREBRAND_MULTI_PV_CAPABILITY.title).toContain('Multi-PV: Single Line Active');
    expect(FIREBRAND_MULTI_PV_CAPABILITY.detail).toContain('single principal variation');
    expect(FIREBRAND_MULTI_PV_CAPABILITY.technicalProposal).toContain('excluded-moves set');
  });

  it('formats UCI principal variations to SAN accurately and falls back safely on invalid moves', () => {
    const formatted = formatPvMoves(STARTING_FEN, ['e2e4', 'e7e5', 'g1f3'], 3);
    expect(formatted.usedFallback).toBe(false);
    expect(formatted.bestMove?.san).toBe('e4');
    expect(formatted.bestMove?.movePrefix).toBe('1.');
    expect(formatted.continuation.map((m) => m.san)).toEqual(['e5', 'Nf3']);

    // Fallback when move is illegal in starting position
    const fallback = formatPvMoves(STARTING_FEN, ['e7e5', 'e2e4'], 2);
    expect(fallback.usedFallback).toBe(true);
    expect(fallback.bestMove?.uci).toBe('e7e5');
    expect(fallback.bestMove?.san).toBeNull();
  });

  it('loads saved games into Analysis Studio without mutating the original SavedGameRecord', () => {
    const originalRecord: SavedGameRecord = {
      id: 'saved-game-123',
      savedAt: '2026-12-26T10:00:00.000Z',
      schemaVersion: 2,
      title: 'Tal vs Botvinnik',
      startingFen: STARTING_FEN,
      finalFen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
      pgn: '1. e4 e5 *',
      metadata: createDefaultMetadata(),
      result: '*',
      plyCount: 2,
      movesSan: ['e4', 'e5'],
      gameMode: 'human_vs_engine',
    };

    const frozenCopy = JSON.parse(JSON.stringify(originalRecord));
    let workerRef: ControlledStudioWorker | null = null;
    const controller = new AnalysisStudioController({
      createSession: () => {
        workerRef = new ControlledStudioWorker();
        return new EngineSearchSession({createWorker: () => workerRef!});
      },
    });

    const loadRes = controller.loadSavedGame(originalRecord, 1);
    expect(loadRes.success).toBe(true);

    const state = controller.getState();
    expect(state.source.sourceKind).toBe('library_game');
    expect(state.source.sourceGameId).toBe('saved-game-123');
    expect(state.source.title).toBe('Tal vs Botvinnik');
    expect(state.moves.length).toBe(2);
    expect(state.currentMainPly).toBe(1);
    expect(state.plies.length).toBe(3); // Ply 0, 1, 2

    // Original SavedGameRecord must remain 100% identical and unmutated
    expect(originalRecord).toEqual(frozenCopy);
    controller.dispose();
  });

  it('explores alternative variation lines on isolated scratchpad without altering main game moves', () => {
    let workerRef: ControlledStudioWorker | null = null;
    const controller = new AnalysisStudioController({
      createSession: () => {
        workerRef = new ControlledStudioWorker();
        return new EngineSearchSession({createWorker: () => workerRef!});
      },
    });

    controller.loadFromTimelineSnapshot({
      title: 'Test Game',
      startingFen: STARTING_FEN,
      movesSan: ['e4', 'e5'],
      metadata: createDefaultMetadata(),
      result: '*',
      initialPly: 1, // At White's move 1: 1. e4
    });

    expect(controller.getState().moves.map((m) => m.san)).toEqual(['e4', 'e5']);
    expect(controller.getState().currentMainPly).toBe(1);

    // Play alternative move 1... c5 (Sicilian) instead of 1... e5
    const moveOk = controller.attemptVariationMove('c7', 'c5');
    expect(moveOk).toBe(true);

    const stateAfterVar = controller.getState();
    expect(stateAfterVar.isViewingVariation).toBe(true);
    expect(stateAfterVar.activeVariation?.moves.map((m) => m.san)).toEqual(['c5']);
    expect(stateAfterVar.activeVariation?.anchorPly).toBe(1);

    // Main game moves and plies MUST remain completely unchanged
    expect(stateAfterVar.moves.map((m) => m.san)).toEqual(['e4', 'e5']);
    expect(stateAfterVar.plies.length).toBe(3);
    expect(stateAfterVar.plies[2].moveSanPlayed).toBe('e5');

    // Add move to variation: 2. Nf3
    const secondOk = controller.attemptVariationMove('g1', 'f3');
    expect(secondOk).toBe(true);
    expect(controller.getState().activeVariation?.moves.map((m) => m.san)).toEqual(['c5', 'Nf3']);
    expect(formatVariationMovesText(controller.getState().activeVariation!.moves)).toBe('1...c5 2.Nf3');

    // Save variation for comparison
    const saved = controller.saveActiveVariationComparison('Sicilian candidate');
    expect(saved).not.toBeNull();
    expect(controller.getState().savedVariations.length).toBe(1);
    expect(controller.getState().savedVariations[0].label).toBe('Sicilian candidate');

    // Returning to main line restores position at Ply 1 cleanly
    controller.returnToMainLine();
    expect(controller.getState().isViewingVariation).toBe(false);
    expect(controller.getState().activeVariation).toBeNull();
    expect(controller.getState().currentMainPly).toBe(1);
    expect(controller.getState().moves.map((m) => m.san)).toEqual(['e4', 'e5']);

    controller.dispose();
  });

  it('previews engine PV from current position and allows jumping along PV steps', async () => {
    let workerRef: ControlledStudioWorker | null = null;
    const controller = new AnalysisStudioController({
      createSession: () => {
        workerRef = new ControlledStudioWorker();
        return new EngineSearchSession({createWorker: () => workerRef!});
      },
    });
    await controller.initialize();

    // Start single analysis
    const analyzePromise = controller.analyzeCurrentBoardPosition();
    const searchCmd = workerRef!.lastSearchCommand()!;
    expect(searchCmd).toBeDefined();

    // Worker returns PV with 3 moves
    workerRef!.emitMessage({
      type: 'result',
      result: makeStudioSearchResult({
        requestId: searchCmd.request.requestId,
        position: searchCmd.request.position,
        bestMoveUci: 'e2e4',
        pvUci: ['e2e4', 'e7e5', 'g1f3'],
        depth: 4,
        score: {kind: 'centipawns', value: 35, perspective: 'side_to_move'},
      }),
    });
    await analyzePromise;

    expect(controller.getState().plies[0].status).toBe('analyzed');
    expect(controller.getState().plies[0].snapshot?.pvUci).toEqual(['e2e4', 'e7e5', 'g1f3']);

    // Preview PV on board
    const previewOk = controller.previewPvFromCurrentPosition(2);
    expect(previewOk).toBe(true);
    expect(controller.getState().isViewingVariation).toBe(true);
    expect(controller.getState().activeVariation?.cursorIndex).toBe(2);
    expect(controller.getState().activeVariation?.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3']);

    controller.dispose();
  });

  it('computes consecutive-ply evaluation deltas and detects moderate and major swings', () => {
    const plies: AnalyzedPlyRecord[] = [
      {
        ply: 0,
        moveNumber: 1,
        sideToMove: 'w',
        fen: STARTING_FEN,
        positionKey: STARTING_FEN.split(' ').slice(0, 4).join(' '),
        moveSanPlayed: null,
        moveUciPlayed: null,
        status: 'analyzed',
        snapshot: {
          fen: STARTING_FEN,
          positionKey: STARTING_FEN.split(' ').slice(0, 4).join(' '),
          ply: 0,
          moveNumber: 1,
          sideToMove: 'w',
          depth: 4,
          nodes: 1000,
          qNodes: 200,
          totalNodes: 1200,
          elapsedMs: 20,
          nodesPerSecond: 60000,
          ttHits: 10,
          ttCutoffs: 5,
          ttStores: 50,
          ttCollisions: 0,
          betaCutoffs: 12,
          score: {kind: 'centipawns', value: 20, perspective: 'side_to_move'},
          whiteEval: {
            kind: 'centipawns',
            whiteCp: 20,
            whiteMateIn: null,
            winnerColor: null,
            label: '+0.20',
            barLabel: '+0.2',
            summary: 'White +0.20',
            favoredColor: 'w',
          },
          pvUci: ['e2e4'],
          status: 'depth_limit',
          stoppedReason: null,
          isComplete: true,
          isTerminal: false,
          source: 'analysis',
          requestId: 'req-0',
        },
        errorMessage: null,
        analyzedAt: new Date().toISOString(),
      },
      {
        ply: 1,
        moveNumber: 1,
        sideToMove: 'b',
        fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
        positionKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3',
        moveSanPlayed: 'e4',
        moveUciPlayed: 'e2e4',
        status: 'analyzed',
        snapshot: {
          fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
          positionKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3',
          ply: 1,
          moveNumber: 1,
          sideToMove: 'b',
          depth: 4,
          nodes: 1000,
          qNodes: 200,
          totalNodes: 1200,
          elapsedMs: 20,
          nodesPerSecond: 60000,
          ttHits: 10,
          ttCutoffs: 5,
          ttStores: 50,
          ttCollisions: 0,
          betaCutoffs: 12,
          // Black perspective: Black score is -150 -> White perspective is +150
          score: {kind: 'centipawns', value: -150, perspective: 'side_to_move'},
          whiteEval: {
            kind: 'centipawns',
            whiteCp: 150,
            whiteMateIn: null,
            winnerColor: null,
            label: '+1.50',
            barLabel: '+1.5',
            summary: 'White +1.50',
            favoredColor: 'w',
          },
          pvUci: ['e7e5'],
          status: 'depth_limit',
          stoppedReason: null,
          isComplete: true,
          isTerminal: false,
          source: 'analysis',
          requestId: 'req-1',
        },
        errorMessage: null,
        analyzedAt: new Date().toISOString(),
      },
      {
        ply: 2,
        moveNumber: 2,
        sideToMove: 'w',
        fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
        positionKey: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -',
        moveSanPlayed: 'e5',
        moveUciPlayed: 'e7e5',
        status: 'analyzed',
        snapshot: {
          fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
          positionKey: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -',
          ply: 2,
          moveNumber: 2,
          sideToMove: 'w',
          depth: 4,
          nodes: 1000,
          qNodes: 200,
          totalNodes: 1200,
          elapsedMs: 20,
          nodesPerSecond: 60000,
          ttHits: 10,
          ttCutoffs: 5,
          ttStores: 50,
          ttCollisions: 0,
          betaCutoffs: 12,
          // Blunder: White score drops to -100 (Black +1.00) -> swing from +150 to -100 is delta -250 cp
          score: {kind: 'centipawns', value: -100, perspective: 'side_to_move'},
          whiteEval: {
            kind: 'centipawns',
            whiteCp: -100,
            whiteMateIn: null,
            winnerColor: null,
            label: '-1.00',
            barLabel: '-1.0',
            summary: 'Black +1.00',
            favoredColor: 'b',
          },
          pvUci: ['g1f3'],
          status: 'depth_limit',
          stoppedReason: null,
          isComplete: true,
          isTerminal: false,
          source: 'analysis',
          requestId: 'req-2',
        },
        errorMessage: null,
        analyzedAt: new Date().toISOString(),
      },
    ];

    const swings = computeEvaluationSwings(plies);
    expect(swings.length).toBe(2);

    // Swing 1: ply 0 -> ply 1: White cp changed from 20 to 150 (delta +130 cp, moderate shift)
    expect(swings[0].kind).toBe('moderate_shift');
    expect(swings[0].absCpDelta).toBe(130);
    expect(swings[0].whiteCpDelta).toBe(130);
    expect(swings[0].moveSan).toBe('e4');

    // Swing 2: ply 1 -> ply 2: White cp changed from 150 to -100 (delta -250 cp, major swing >= 200)
    expect(swings[1].kind).toBe('major_swing');
    expect(swings[1].absCpDelta).toBe(250);
    expect(swings[1].whiteCpDelta).toBe(-250);
    expect(swings[1].moveSan).toBe('e5');
  });

  it('runs full-game analysis sequentially with pause, stop, and resume capabilities', async () => {
    let workerRef: ControlledStudioWorker | null = null;
    const controller = new AnalysisStudioController({
      createSession: () => {
        workerRef = new ControlledStudioWorker();
        return new EngineSearchSession({createWorker: () => workerRef!});
      },
    });
    await controller.initialize();

    controller.loadFromTimelineSnapshot({
      title: 'Short Game',
      startingFen: STARTING_FEN,
      movesSan: ['e4', 'e5'],
      metadata: createDefaultMetadata(),
      result: '*',
      initialPly: 0,
    });

    expect(controller.getState().plies.length).toBe(3); // Ply 0, 1, 2
    expect(controller.getState().batchStatus).toBe('not_started');

    // Start full-game analysis
    const batchPromise = controller.startFullGameAnalysis({resume: false});
    expect(controller.getState().isAnalyzingGame).toBe(true);

    // Fulfill Ply 0
    const cmd0 = workerRef!.lastSearchCommand()!;
    expect(cmd0.request.position.fen).toBe(STARTING_FEN);
    workerRef!.emitMessage({
      type: 'result',
      result: makeStudioSearchResult({
        requestId: cmd0.request.requestId,
        position: cmd0.request.position,
        bestMoveUci: 'e2e4',
        pvUci: ['e2e4'],
        depth: 3,
        score: {kind: 'centipawns', value: 25, perspective: 'side_to_move'},
      }),
    });

    // Allow queue to step to Ply 1
    await new Promise((r) => setTimeout(r, 10));

    // Stop analysis before Ply 1 resolves
    controller.stopAnalysis();
    await batchPromise;

    const stateInterrupted = controller.getState();
    expect(stateInterrupted.isAnalyzingGame).toBe(false);
    expect(stateInterrupted.batchStatus).toBe('interrupted');
    expect(stateInterrupted.plies[0].status).toBe('analyzed');
    expect(stateInterrupted.plies[1].status).toBe('interrupted');
    expect(stateInterrupted.plies[2].status).toBe('not_analyzed');

    // Resume full-game analysis -> must continue from interrupted ply (Ply 1)
    const resumePromise = controller.startFullGameAnalysis({resume: true});
    expect(controller.getState().isAnalyzingGame).toBe(true);

    // Verify next search requested is Ply 1
    const cmd1 = workerRef!.lastSearchCommand()!;
    expect(cmd1.request.position.fen).toContain('4P3');
    workerRef!.emitMessage({
      type: 'result',
      result: makeStudioSearchResult({
        requestId: cmd1.request.requestId,
        position: cmd1.request.position,
        bestMoveUci: 'e7e5',
        pvUci: ['e7e5'],
        depth: 3,
        score: {kind: 'centipawns', value: -25, perspective: 'side_to_move'},
      }),
    });

    await new Promise((r) => setTimeout(r, 10));

    // Fulfill Ply 2
    const cmd2 = workerRef!.lastSearchCommand()!;
    workerRef!.emitMessage({
      type: 'result',
      result: makeStudioSearchResult({
        requestId: cmd2.request.requestId,
        position: cmd2.request.position,
        bestMoveUci: 'g1f3',
        pvUci: ['g1f3'],
        depth: 3,
        score: {kind: 'centipawns', value: 30, perspective: 'side_to_move'},
      }),
    });

    await resumePromise;

    const stateCompleted = controller.getState();
    expect(stateCompleted.isAnalyzingGame).toBe(false);
    expect(stateCompleted.batchStatus).toBe('completed');
    expect(stateCompleted.plies.every((p) => p.status === 'analyzed')).toBe(true);

    controller.dispose();
  });

  it('handles worker failure gracefully during game analysis and preserves already analyzed plies', async () => {
    let workerRef: ControlledStudioWorker | null = null;
    const controller = new AnalysisStudioController({
      createSession: () => {
        workerRef = new ControlledStudioWorker();
        return new EngineSearchSession({createWorker: () => workerRef!});
      },
    });
    await controller.initialize();

    controller.loadFromTimelineSnapshot({
      title: 'Failure Test',
      startingFen: STARTING_FEN,
      movesSan: ['e4', 'e5'],
      metadata: createDefaultMetadata(),
      result: '*',
      initialPly: 0,
    });

    const batchPromise = controller.startFullGameAnalysis({resume: false});

    // Fulfill Ply 0
    const cmd0 = workerRef!.lastSearchCommand()!;
    workerRef!.emitMessage({
      type: 'result',
      result: makeStudioSearchResult({
        requestId: cmd0.request.requestId,
        position: cmd0.request.position,
        bestMoveUci: 'e2e4',
        pvUci: ['e2e4'],
        depth: 3,
        score: {kind: 'centipawns', value: 20, perspective: 'side_to_move'},
      }),
    });

    await new Promise((r) => setTimeout(r, 10));

    // Simulate worker error on Ply 1
    const cmd1 = workerRef!.lastSearchCommand()!;
    workerRef!.emitMessage({
      type: 'error',
      requestId: cmd1.request.requestId,
      message: 'Simulated memory fault in worker',
    });

    await batchPromise;

    const state = controller.getState();
    expect(state.isAnalyzingGame).toBe(false);
    expect(state.singleStatus).toBe('error');
    expect(state.lastError).toContain('Simulated memory fault in worker');
    expect(state.plies[0].status).toBe('analyzed');
    expect(state.plies[1].status).toBe('failed');
    expect(state.plies[2].status).toBe('not_analyzed');
    expect(state.batchStatus).toBe('partial');

    controller.dispose();
  });

  it('persists, sanitizes, and deletes analysis sessions in dedicated storage without touching saved games', () => {
    const mockStorage = createMemoryLocalStorage();
    vi.stubGlobal('window', {localStorage: mockStorage});

    const sampleSession: GameAnalysisSessionRecord = {
      sessionId: 'session-persist-1',
      schemaVersion: CURRENT_ANALYSIS_SESSION_SCHEMA_VERSION,
      savedAt: '2026-12-26T12:00:00.000Z',
      updatedAt: '2026-12-26T12:05:00.000Z',
      source: {
        sourceKind: 'library_game',
        sourceGameId: 'game-456',
        title: 'Kasparov vs Deep Blue',
        startingFen: STARTING_FEN,
        result: '1-0',
        metadata: createDefaultMetadata(),
      },
      movesSan: ['e4'],
      searchConfig: {maxDepth: 4, maxTimeMs: 1800, maxNodes: 250000},
      completionStatus: 'completed',
      evaluationPerspective: 'white',
      analyzedPlyCount: 2,
      totalPositions: 2,
      plies: [
        {
          ply: 0,
          moveNumber: 1,
          sideToMove: 'w',
          fen: STARTING_FEN,
          positionKey: STARTING_FEN.split(' ').slice(0, 4).join(' '),
          moveSanPlayed: null,
          moveUciPlayed: null,
          status: 'analyzed',
          snapshot: {
            fen: STARTING_FEN,
            positionKey: STARTING_FEN.split(' ').slice(0, 4).join(' '),
            ply: 0,
            moveNumber: 1,
            sideToMove: 'w',
            depth: 4,
            nodes: 1200,
            qNodes: 300,
            totalNodes: 1500,
            elapsedMs: 20,
            nodesPerSecond: 75000,
            ttHits: 12,
            ttCutoffs: 6,
            ttStores: 60,
            ttCollisions: 0,
            betaCutoffs: 14,
            score: {kind: 'centipawns', value: 25, perspective: 'side_to_move'},
            whiteEval: {
              kind: 'centipawns',
              whiteCp: 25,
              whiteMateIn: null,
              winnerColor: null,
              label: '+0.25',
              barLabel: '+0.2',
              summary: 'White +0.25',
              favoredColor: 'w',
            },
            pvUci: ['e2e4'],
            status: 'depth_limit',
            stoppedReason: null,
            isComplete: true,
            isTerminal: false,
            source: 'analysis',
            requestId: 'req-persist-0',
          },
          errorMessage: null,
          analyzedAt: '2026-12-26T12:01:00.000Z',
        },
        {
          ply: 1,
          moveNumber: 1,
          sideToMove: 'b',
          fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
          positionKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3',
          moveSanPlayed: 'e4',
          moveUciPlayed: 'e2e4',
          status: 'analyzed',
          snapshot: {
            fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
            positionKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3',
            ply: 1,
            moveNumber: 1,
            sideToMove: 'b',
            depth: 4,
            nodes: 1200,
            qNodes: 300,
            totalNodes: 1500,
            elapsedMs: 20,
            nodesPerSecond: 75000,
            ttHits: 12,
            ttCutoffs: 6,
            ttStores: 60,
            ttCollisions: 0,
            betaCutoffs: 14,
            score: {kind: 'centipawns', value: -30, perspective: 'side_to_move'},
            whiteEval: {
              kind: 'centipawns',
              whiteCp: 30,
              whiteMateIn: null,
              winnerColor: null,
              label: '+0.30',
              barLabel: '+0.3',
              summary: 'White +0.30',
              favoredColor: 'w',
            },
            pvUci: ['c7c5'],
            status: 'depth_limit',
            stoppedReason: null,
            isComplete: true,
            isTerminal: false,
            source: 'analysis',
            requestId: 'req-persist-1',
          },
          errorMessage: null,
          analyzedAt: '2026-12-26T12:02:00.000Z',
        },
      ],
      savedVariations: [],
    };

    // Save and load
    const updated = upsertSavedAnalysisSession([], sampleSession);
    persistSavedAnalysisSessions(updated);

    const loaded = loadSavedAnalysisSessions();
    expect(loaded.length).toBe(1);
    expect(loaded[0].sessionId).toBe('session-persist-1');
    expect(loaded[0].source.title).toBe('Kasparov vs Deep Blue');
    expect(loaded[0].completionStatus).toBe('completed');
    expect(loaded[0].analyzedPlyCount).toBe(2);

    // Delete session
    const deleted = deleteSavedAnalysisSession(loaded, 'session-persist-1');
    persistSavedAnalysisSessions(deleted);
    expect(loadSavedAnalysisSessions().length).toBe(0);

    // Test sanitization of corrupted / interrupted data
    const corruptedRaw = {
      sessionId: 'bad-session',
      source: {startingFen: 'invalid fen string'},
      plies: [],
    };
    expect(sanitizeAnalysisSessionRecord(corruptedRaw)).toBeNull();
  });

  it('exports analysis to JSON and annotated PGN honestly without win probability or accuracy % claims', () => {
    const session: GameAnalysisSessionRecord = {
      sessionId: 'session-export-test',
      schemaVersion: CURRENT_ANALYSIS_SESSION_SCHEMA_VERSION,
      savedAt: '2026-12-26T12:00:00.000Z',
      updatedAt: '2026-12-26T12:00:00.000Z',
      source: {
        sourceKind: 'library_game',
        sourceGameId: null,
        title: 'Morphy vs Duke Karl',
        startingFen: STARTING_FEN,
        result: '1-0',
        metadata: {
          ...createDefaultMetadata(),
          white: 'Morphy',
          black: 'Duke Karl',
        },
      },
      movesSan: ['e4'],
      searchConfig: {maxDepth: 4, maxTimeMs: 1800, maxNodes: 250000},
      completionStatus: 'completed',
      evaluationPerspective: 'white',
      analyzedPlyCount: 2,
      totalPositions: 2,
      plies: [
        {
          ply: 0,
          moveNumber: 1,
          sideToMove: 'w',
          fen: STARTING_FEN,
          positionKey: STARTING_FEN.split(' ').slice(0, 4).join(' '),
          moveSanPlayed: null,
          moveUciPlayed: null,
          status: 'analyzed',
          snapshot: {
            fen: STARTING_FEN,
            positionKey: STARTING_FEN.split(' ').slice(0, 4).join(' '),
            ply: 0,
            moveNumber: 1,
            sideToMove: 'w',
            depth: 4,
            nodes: 1000,
            qNodes: 200,
            totalNodes: 1200,
            elapsedMs: 15,
            nodesPerSecond: 80000,
            ttHits: 10,
            ttCutoffs: 5,
            ttStores: 40,
            ttCollisions: 0,
            betaCutoffs: 10,
            score: {kind: 'centipawns', value: 20, perspective: 'side_to_move'},
            whiteEval: {
              kind: 'centipawns',
              whiteCp: 20,
              whiteMateIn: null,
              winnerColor: null,
              label: '+0.20',
              barLabel: '+0.2',
              summary: 'White +0.20',
              favoredColor: 'w',
            },
            pvUci: ['e2e4'],
            status: 'depth_limit',
            stoppedReason: null,
            isComplete: true,
            isTerminal: false,
            source: 'analysis',
            requestId: 'req-0',
          },
          errorMessage: null,
          analyzedAt: '2026-12-26T12:00:00.000Z',
        },
        {
          ply: 1,
          moveNumber: 1,
          sideToMove: 'b',
          fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
          positionKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3',
          moveSanPlayed: 'e4',
          moveUciPlayed: 'e2e4',
          status: 'analyzed',
          snapshot: {
            fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
            positionKey: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3',
            ply: 1,
            moveNumber: 1,
            sideToMove: 'b',
            depth: 4,
            nodes: 1000,
            qNodes: 200,
            totalNodes: 1200,
            elapsedMs: 15,
            nodesPerSecond: 80000,
            ttHits: 10,
            ttCutoffs: 5,
            ttStores: 40,
            ttCollisions: 0,
            betaCutoffs: 10,
            score: {kind: 'centipawns', value: -20, perspective: 'side_to_move'},
            whiteEval: {
              kind: 'centipawns',
              whiteCp: 20,
              whiteMateIn: null,
              winnerColor: null,
              label: '+0.20',
              barLabel: '+0.2',
              summary: 'White +0.20',
              favoredColor: 'w',
            },
            pvUci: ['e7e5'],
            status: 'depth_limit',
            stoppedReason: null,
            isComplete: true,
            isTerminal: false,
            source: 'analysis',
            requestId: 'req-1',
          },
          errorMessage: null,
          analyzedAt: '2026-12-26T12:00:00.000Z',
        },
      ],
      savedVariations: [],
    };

    // JSON export
    const jsonStr = buildAnalysisExportJson(session);
    const parsed = JSON.parse(jsonStr);
    expect(parsed.format).toBe('firebrand.analysis.export.v1');
    expect(parsed.honestyNotice).toContain('No win probability or accuracy % is claimed');
    expect(parsed.coverage.analyzedPositions).toBe(2);
    expect(parsed.plies[1].evaluation.label).toBe('+0.20');
    expect(parsed.plies[1].evaluation.whiteCp).toBe(20);

    // Annotated PGN export
    const pgn = exportAnalysisAnnotatedPgn(session);
    expect(pgn).toContain('[Annotator "FIREBRAND Analysis Studio (Stage 6)"]');
    expect(pgn).toContain('[AnalysisStatus "completed"]');
    expect(pgn).toContain('{Eval +0.20 (Depth 4; PV e7e5)}');
  });

  it('verifies strict isolation from HumanVsEngineController and GameController gameplay', () => {
    const gameController = new GameController();
    const playController = new HumanVsEngineController({
      gameController,
      initialMode: 'human_vs_engine',
    });

    const studioController = new AnalysisStudioController();
    studioController.loadFromTimelineSnapshot({
      title: 'Snapshot',
      startingFen: gameController.getSnapshot().startingFen,
      movesSan: [],
      metadata: gameController.getSnapshot().metadata,
      result: '*',
      initialPly: 0,
    });

    // Make exploratory variation moves in Analysis Studio
    studioController.attemptVariationMove('e2', 'e4');
    studioController.attemptVariationMove('e7', 'e5');

    // Analysis Studio has 2 variation moves
    expect(studioController.getState().isViewingVariation).toBe(true);
    expect(studioController.getState().activeVariation?.moves.length).toBe(2);

    // GameController and PlayController MUST be untouched (0 plies, initial position)
    expect(gameController.getSnapshot().totalPlies).toBe(0);
    expect(gameController.getSnapshot().moves.length).toBe(0);
    expect(playController.getState().isEngineThinking).toBe(false);

    studioController.dispose();
    playController.dispose();
  });
});
