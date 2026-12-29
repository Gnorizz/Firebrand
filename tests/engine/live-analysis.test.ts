import {describe, expect, it} from 'vitest';
import {
  PositionAnalysisController,
  computeEvaluationBarWhiteFraction,
  describeOrientationAdvantage,
  formatPvMoves,
  toWhiteRelativeEvaluation,
  upsertEvaluationHistoryEntry,
  type EvaluationHistoryEntry,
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

class ControlledAnalysisWorker implements WorkerLike {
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

function makeDiagResult(params: {
  requestId: string;
  position: ReturnType<typeof createPositionIdentity>;
  bestMoveUci: string | null;
  pvUci: string[];
  depth: number;
  score:
    | {kind: 'centipawns'; value: number; perspective: 'side_to_move'}
    | {kind: 'mate'; moves: number; perspective: 'side_to_move'};
  isTerminal?: boolean;
  status?: IntegrationSearchResult extends {ok: true}
    ? IntegrationSearchResult['diagnostics']['status']
    : never;
}): IntegrationSearchResult {
  return {
    ok: true,
    requestId: params.requestId,
    position: params.position,
    bestMoveUci: params.bestMoveUci,
    diagnostics: {
      completedDepth: params.depth,
      nodes: 1200,
      qNodes: 340,
      totalNodes: 1540,
      elapsedMs: 18,
      nodesPerSecond: 85555,
      score: params.score,
      pvUci: params.pvUci,
      ttStats: {hits: 42, cutoffs: 19, stores: 310, collisions: 0},
      betaCutoffs: 112,
      stoppedReason: params.isTerminal ? 'no_legal_moves' : 'depth_limit',
      status: params.status ?? (params.isTerminal ? 'no_legal_moves' : 'depth_limit'),
      isTerminal: params.isTerminal ?? false,
      isAutomaticDraw: false,
      claimableDraws: [],
      terminalKind: params.isTerminal ? 'checkmate' : 'none',
    },
  };
}

describe('FIREBRAND Stage 4C — Live Analysis & Evaluation System', () => {
  it('converts White and Black side-to-move centipawn scores consistently to White perspective', () => {
    const whiteEval = toWhiteRelativeEvaluation(
      {kind: 'centipawns', value: 135, perspective: 'side_to_move'},
      'w',
    );
    expect(whiteEval.whiteCp).toBe(135);
    expect(whiteEval.label).toBe('+1.35');
    expect(whiteEval.favoredColor).toBe('w');

    // Black side-to-move at -135 cp also means White +1.35
    const blackEval = toWhiteRelativeEvaluation(
      {kind: 'centipawns', value: -135, perspective: 'side_to_move'},
      'b',
    );
    expect(blackEval.whiteCp).toBe(135);
    expect(blackEval.label).toBe('+1.35');
    expect(blackEval.favoredColor).toBe('w');

    // Black side-to-move at +220 cp means Black +2.20 (-2.20 White-relative)
    const blackAhead = toWhiteRelativeEvaluation(
      {kind: 'centipawns', value: 220, perspective: 'side_to_move'},
      'b',
    );
    expect(blackAhead.whiteCp).toBe(-220);
    expect(blackAhead.label).toBe('-2.20');
    expect(blackAhead.summary).toBe('Black +2.20');
    expect(blackAhead.favoredColor).toBe('b');
  });

  it('handles neutral evaluations, mate scores, checkmate, extreme centipawns, and board orientation', () => {
    const neutral = toWhiteRelativeEvaluation(
      {kind: 'centipawns', value: 0, perspective: 'side_to_move'},
      'b',
    );
    expect(neutral.whiteCp).toBe(0);
    expect(neutral.label).toBe('0.00');
    expect(neutral.summary).toBe('Equal (0.00)');
    expect(computeEvaluationBarWhiteFraction(neutral)).toBe(0.5);
    expect(describeOrientationAdvantage(neutral, 'white')).toBe('equal');

    // Black to move getting mated in 2 -> White mates in 2 (+M2)
    const mateForWhite = toWhiteRelativeEvaluation(
      {kind: 'mate', moves: -2, perspective: 'side_to_move'},
      'b',
    );
    expect(mateForWhite.label).toBe('+M2');
    expect(mateForWhite.barLabel).toBe('M2');
    expect(mateForWhite.summary).toBe('White mates in 2');
    expect(computeEvaluationBarWhiteFraction(mateForWhite)).toBe(1);
    expect(describeOrientationAdvantage(mateForWhite, 'white')).toBe('bottom');
    expect(describeOrientationAdvantage(mateForWhite, 'black')).toBe('top');

    // White checkmated (moves = 0 while White to move)
    const whiteMated = toWhiteRelativeEvaluation(
      {kind: 'mate', moves: 0, perspective: 'side_to_move'},
      'w',
    );
    expect(whiteMated.label).toBe('0-1');
    expect(computeEvaluationBarWhiteFraction(whiteMated)).toBe(0);

    // Extreme centipawn values stay strictly bounded in [0.04, 0.96] (distinct from mate)
    const hugeWhite = toWhiteRelativeEvaluation(
      {kind: 'centipawns', value: 25000, perspective: 'side_to_move'},
      'w',
    );
    const hugeBlack = toWhiteRelativeEvaluation(
      {kind: 'centipawns', value: -25000, perspective: 'side_to_move'},
      'w',
    );
    expect(computeEvaluationBarWhiteFraction(hugeWhite)).toBeLessThan(1);
    expect(computeEvaluationBarWhiteFraction(hugeWhite)).toBeCloseTo(0.96, 5);
    expect(computeEvaluationBarWhiteFraction(hugeBlack)).toBeGreaterThan(0);
    expect(computeEvaluationBarWhiteFraction(hugeBlack)).toBeCloseTo(0.04, 5);

    // Unsearched null stays neutral 0.5
    expect(computeEvaluationBarWhiteFraction(null)).toBe(0.5);
  });

  it('converts UCI principal variations to readable SAN and falls back cleanly on invalid moves', () => {
    const pv = formatPvMoves(
      STARTING_FEN,
      ['e2e4', 'e7e5', 'g1f3', 'b8c6'],
      4,
    );
    expect(pv.usedFallback).toBe(false);
    expect(pv.bestMove?.san).toBe('e4');
    expect(pv.bestMove?.movePrefix).toBe('1.');
    expect(pv.continuation.map((m) => `${m.movePrefix}${m.notation}`)).toEqual([
      'e5',
      '2.Nf3',
      'Nc6',
    ]);

    // When Black is to move, first move gets "1..." prefix
    const afterE4 = new GameController();
    afterE4.makeMove({from: 'e2', to: 'e4'});
    const blackPv = formatPvMoves(afterE4.exportFen(), ['c7c5', 'g1f3'], 3);
    expect(blackPv.bestMove?.movePrefix).toBe('1...');
    expect(blackPv.bestMove?.san).toBe('c5');
    expect(blackPv.continuation[0].san).toBe('Nf3');

    // Corrupted / illegal tail falls back to raw UCI safely
    const fallbackPv = formatPvMoves(STARTING_FEN, ['e2e4', 'e1e8'], 2);
    expect(fallbackPv.usedFallback).toBe(true);
    expect(fallbackPv.bestMove?.san).toBe('e4');
    expect(fallbackPv.continuation[0].isFallback).toBe(true);
    expect(fallbackPv.continuation[0].notation).toBe('e1e8');
  });

  it('deduplicates evaluation history updates and avoids re-render duplicates', () => {
    const score = {kind: 'centipawns', value: 25, perspective: 'side_to_move'} as const;
    const whiteEval = toWhiteRelativeEvaluation(score, 'w');
    const base: EvaluationHistoryEntry = {
      id: '0:pos0',
      fen: STARTING_FEN,
      positionKey: 'pos0',
      ply: 0,
      moveNumber: 1,
      sideToMove: 'w',
      score,
      whiteEval,
      depth: 3,
      source: 'analysis',
      requestId: 'req-1',
    };

    const h1 = upsertEvaluationHistoryEntry([], base);
    expect(h1).toHaveLength(1);

    // Exact duplicate -> identical array reference (no unnecessary state churn)
    const h2 = upsertEvaluationHistoryEntry(h1, {...base});
    expect(h2).toBe(h1);

    // Deeper iteration for same ply replaces shallower point cleanly without adding a second point
    const deeper: EvaluationHistoryEntry = {
      ...base,
      depth: 4,
      score: {kind: 'centipawns', value: 32, perspective: 'side_to_move'},
      whiteEval: toWhiteRelativeEvaluation(
        {kind: 'centipawns', value: 32, perspective: 'side_to_move'},
        'w',
      ),
    };
    const h3 = upsertEvaluationHistoryEntry(h1, deeper);
    expect(h3).toHaveLength(1);
    expect(h3[0].depth).toBe(4);
    expect(h3[0].whiteEval.whiteCp).toBe(32);
  });

  it('analyzes historical positions without mutating game state, triggering gameplay replies, or corrupting history', async () => {
    const game = new GameController();
    game.makeMove({from: 'e2', to: 'e4'});
    game.makeMove({from: 'e7', to: 'e5'});
    game.makeMove({from: 'g1', to: 'f3'});

    const workers: ControlledAnalysisWorker[] = [];
    const analysis = new PositionAnalysisController({
      gameController: game,
      createSession: () =>
        new EngineSearchSession({
          createWorker: () => {
            const w = new ControlledAnalysisWorker();
            workers.push(w);
            return w;
          },
        }),
    });
    await analysis.initialize();

    // Navigate back to ply 1 (historical position after 1. e4)
    expect(game.goToPly(1)).toBe(true);
    const historicalFen = game.exportFen();

    const promise = analysis.analyzeCurrentPosition();
    expect(analysis.getState().isAnalyzing).toBe(true);

    const searchCmd = workers[0].lastSearchCommand()!;
    expect(searchCmd.request.position.fen).toBe(historicalFen);

    // Live completed iteration 2 updates evaluation bar & PV
    workers[0].emitMessage({
      type: 'progress',
      event: {
        requestId: searchCmd.request.requestId,
        position: searchCmd.request.position,
        depth: 2,
        bestMoveUci: 'c7c5',
        score: {kind: 'centipawns', value: -20, perspective: 'side_to_move'},
        pvUci: ['c7c5', 'g1f3'],
        nodes: 300,
        qNodes: 80,
        totalNodes: 380,
        elapsedMs: 6,
        nodesPerSecond: 63000,
        ttStats: {hits: 5, cutoffs: 2, stores: 90, collisions: 0},
        betaCutoffs: 18,
      },
    });

    expect(analysis.getState().currentPositionSnapshot?.depth).toBe(2);
    expect(analysis.getState().barEvaluation?.label).toBe('+0.20');

    // Final search result
    workers[0].emitMessage({
      type: 'result',
      result: makeDiagResult({
        requestId: searchCmd.request.requestId,
        position: searchCmd.request.position,
        bestMoveUci: 'e7e5',
        pvUci: ['e7e5', 'g1f3', 'b8c6'],
        depth: 4,
        score: {kind: 'centipawns', value: -15, perspective: 'side_to_move'},
      }),
    });
    await promise;

    const afterState = analysis.getState();
    expect(afterState.isAnalyzing).toBe(false);
    expect(afterState.currentPositionSnapshot?.depth).toBe(4);
    expect(afterState.currentPositionSnapshot?.ttHits).toBe(42);
    expect(afterState.currentPositionSnapshot?.ttCutoffs).toBe(19);
    expect(afterState.currentPositionSnapshot?.ttStores).toBe(310);
    expect(afterState.history).toHaveLength(1);
    expect(afterState.history[0].ply).toBe(1);

    // Authoritative GameController was NEVER mutated by analysis
    expect(game.getSnapshot().totalPlies).toBe(3);
    expect(game.getSnapshot().currentPly).toBe(1);
    expect(game.getSnapshot().moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3']);

    // Returning to latest position clears stale historical PV (shows unsearched for ply 3)
    game.goToEnd();
    expect(analysis.getState().currentPositionSnapshot).toBeNull();
    // Navigating back to ply 1 restores its genuine recorded analysis
    game.goToPly(1);
    expect(analysis.getState().currentPositionSnapshot?.depth).toBe(4);

    analysis.dispose();
  });

  it('cancels active analysis cleanly on stop, position change, and rejects stale results without polluting newer state', async () => {
    const game = new GameController();
    const workers: ControlledAnalysisWorker[] = [];
    const analysis = new PositionAnalysisController({
      gameController: game,
      createSession: () =>
        new EngineSearchSession({
          createWorker: () => {
            const w = new ControlledAnalysisWorker();
            workers.push(w);
            return w;
          },
        }),
    });
    await analysis.initialize();

    // 1) Explicit stop terminates worker cleanly
    const p1 = analysis.analyzeCurrentPosition();
    expect(analysis.getState().canStopAnalysis).toBe(true);
    analysis.stopAnalysis();
    await p1;
    expect(workers[0].terminated).toBe(true);
    expect(analysis.getState().isAnalyzing).toBe(false);
    expect(analysis.getState().status).toBe('stopped');

    // 2) Position change cancels active search & rejects late messages
    const p2 = analysis.analyzeCurrentPosition();
    const cmd2 = workers[1].lastSearchCommand()!;
    game.makeMove({from: 'd2', to: 'd4'});
    await p2;
    expect(workers[1].terminated).toBe(true);
    expect(analysis.getState().isAnalyzing).toBe(false);

    // Inject late message from obsolete search -> must NOT affect ply 1 or history
    workers[1].emitMessage({
      type: 'result',
      result: makeDiagResult({
        requestId: cmd2.request.requestId,
        position: cmd2.request.position,
        bestMoveUci: 'e2e4',
        pvUci: ['e2e4'],
        depth: 4,
        score: {kind: 'centipawns', value: 99, perspective: 'side_to_move'},
      }),
    });
    expect(analysis.getState().currentPositionSnapshot).toBeNull();
    expect(analysis.getState().history).toHaveLength(0);

    analysis.dispose();
  });

  it('keeps gameplay and analysis worker lifecycles isolated and handles worker failure cleanly', async () => {
    const game = new GameController();
    const gameplayWorkers: ControlledAnalysisWorker[] = [];
    const analysisWorkers: ControlledAnalysisWorker[] = [];

    const analysis = new PositionAnalysisController({
      gameController: game,
      createSession: () =>
        new EngineSearchSession({
          createWorker: () => {
            const w = new ControlledAnalysisWorker();
            analysisWorkers.push(w);
            return w;
          },
        }),
    });

    const match = new HumanVsEngineController({
      gameController: game,
      initialHumanColor: 'w',
      createSession: () =>
        new EngineSearchSession({
          createWorker: () => {
            const w = new ControlledAnalysisWorker();
            gameplayWorkers.push(w);
            return w;
          },
        }),
      onSearchIteration: (info) => analysis.ingestGameplayIteration(info),
      onSearchComplete: (info) => analysis.ingestGameplayDiagnostics(info),
    });

    await analysis.initialize();
    await match.initialize();

    // Human plays 1. e4 -> gameplay worker starts searching ply 1
    expect(match.attemptHumanMove('e2', 'e4')).toBe(true);
    expect(match.getState().isEngineThinking).toBe(true);

    // Switching mode / starting/stopping analysis during Free Play or failure recovery
    const gpCmd = gameplayWorkers[0].lastSearchCommand()!;
    gameplayWorkers[0].emitMessage({
      type: 'result',
      result: makeDiagResult({
        requestId: gpCmd.request.requestId,
        position: gpCmd.request.position,
        bestMoveUci: 'e7e5',
        pvUci: ['e7e5', 'g1f3'],
        depth: 4,
        score: {kind: 'centipawns', value: -25, perspective: 'side_to_move'},
      }),
    });
    await new Promise((r) => setTimeout(r, 15));

    // Gameplay search recorded ply 1 into shared eval history & bar
    expect(game.getSnapshot().totalPlies).toBe(2);
    expect(analysis.getState().history).toHaveLength(1);
    expect(analysis.getState().barEvaluation?.label).toBe('+0.25');

    // Now simulate analysis worker crash on ply 2 -> gameplay state stays intact and analysis recovers
    const errPromise = analysis.analyzeCurrentPosition();
    analysisWorkers[0].emitError('Simulated analysis worker failure');
    await errPromise;

    expect(analysis.getState().status).toBe('error');
    expect(analysis.getState().lastError).toContain('Simulated analysis worker failure');
    expect(match.getState().isHumanTurn).toBe(true);

    // Retry analysis spawns fresh worker and succeeds without harming match
    const retryPromise = analysis.analyzeCurrentPosition();
    const retryCmd = analysisWorkers[1].lastSearchCommand()!;
    analysisWorkers[1].emitMessage({
      type: 'result',
      result: makeDiagResult({
        requestId: retryCmd.request.requestId,
        position: retryCmd.request.position,
        bestMoveUci: 'g1f3',
        pvUci: ['g1f3', 'b8c6'],
        depth: 4,
        score: {kind: 'centipawns', value: 30, perspective: 'side_to_move'},
      }),
    });
    await retryPromise;
    expect(analysis.getState().status).toBe('ready');
    expect(analysis.getState().history).toHaveLength(2);
    expect(game.getSnapshot().totalPlies).toBe(2);

    // Switching mode cancels any in-flight analysis cleanly
    match.switchMode('local');
    analysis.notifyModeSwitch();
    expect(match.getState().mode).toBe('local');
    expect(analysis.getState().isAnalyzing).toBe(false);

    match.dispose();
    analysis.dispose();
  });
});
