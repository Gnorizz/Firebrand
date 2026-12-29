import {describe, expect, it} from 'vitest';
import {
  EngineSearchSession,
  type FirebrandWorkerCommand,
  type FirebrandWorkerEvent,
  type WorkerLike,
} from '../../src/chess/engine/integration';
import {GameController} from '../../src/chess/game/GameController';
import {
  HumanVsEngineController,
  SEARCH_LIMIT_PRESETS,
  formatEvaluationForOrientation,
  validateUiSearchConfig,
} from '../../src/chess/game/humanVsEngine';
import {STARTING_FEN} from '../../src/chess/notation/FenService';
import {upsertSavedGame} from '../../src/chess/storage/localStorageService';

class ControlledWorker implements WorkerLike {
  public readonly commands: FirebrandWorkerCommand[] = [];
  public terminated = false;
  private readonly msgListeners = new Set<(e: {data: FirebrandWorkerEvent}) => void>();
  private readonly errListeners = new Set<(e: {message?: string}) => void>();

  public postMessage(msg: FirebrandWorkerCommand): void {
    this.commands.push(msg);
  }
  public terminate(): void {
    this.terminated = true;
  }
  public addEventListener(
    type: 'message' | 'error',
    listener: ((e: {data: FirebrandWorkerEvent}) => void) | ((e: {message?: string}) => void),
  ): void {
    if (type === 'message') {
      this.msgListeners.add(listener as (e: {data: FirebrandWorkerEvent}) => void);
    } else {
      this.errListeners.add(listener as (e: {message?: string}) => void);
    }
  }
  public removeEventListener(
    type: 'message' | 'error',
    listener: ((e: {data: FirebrandWorkerEvent}) => void) | ((e: {message?: string}) => void),
  ): void {
    if (type === 'message') {
      this.msgListeners.delete(listener as (e: {data: FirebrandWorkerEvent}) => void);
    } else {
      this.errListeners.delete(listener as (e: {message?: string}) => void);
    }
  }
  public getLastSearchRequest() {
    for (let i = this.commands.length - 1; i >= 0; i -= 1) {
      const cmd = this.commands[i];
      if (cmd.type === 'search') return cmd.request;
    }
    return null;
  }
  public emitMove(moveUci: string, scoreCp = 25, depth = 2): void {
    const req = this.getLastSearchRequest();
    if (!req) throw new Error('No pending search command.');
    const event: FirebrandWorkerEvent = {
      type: 'result',
      result: {
        ok: true,
        requestId: req.requestId,
        position: req.position,
        bestMoveUci: moveUci,
        diagnostics: {
          completedDepth: depth,
          nodes: 40,
          qNodes: 10,
          totalNodes: 50,
          elapsedMs: 12,
          nodesPerSecond: 4166,
          score: {kind: 'centipawns', value: scoreCp, perspective: 'side_to_move'},
          pvUci: [moveUci],
          ttStats: {hits: 1, cutoffs: 0, stores: 8, collisions: 0},
          betaCutoffs: 2,
          stoppedReason: 'depth_limit',
          status: 'depth_limit',
          isTerminal: false,
          isAutomaticDraw: false,
          claimableDraws: [],
          terminalKind: 'none',
        },
      },
    };
    for (const l of [...this.msgListeners]) l({data: event});
  }
  public emitError(message: string): void {
    for (const l of [...this.errListeners]) l({message});
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('FIREBRAND Stage 4B — Human vs FIREBRAND Gameplay', () => {
  it('supports Human White vs FIREBRAND using the real engine adapter and prevents double engine moves', async () => {
    const gc = new GameController();
    const match = new HumanVsEngineController({
      gameController: gc,
      createSession: () => new EngineSearchSession(),
      initialMode: 'human_vs_engine',
      initialHumanColor: 'w',
      initialConfig: {maxDepth: 2, maxTimeMs: 500, maxNodes: 20_000},
    });

    await match.initialize();
    expect(gc.getSnapshot().totalPlies).toBe(0);
    expect(match.getState().isHumanTurn).toBe(true);
    expect(match.getState().engineStatus).toBe('ready');

    // Human plays 1. e4
    expect(match.attemptHumanMove('e2', 'e4')).toBe(true);
    await flushMicrotasks();

    const afterReply = gc.getSnapshot();
    expect(afterReply.totalPlies).toBe(2);
    expect(afterReply.moves[0].uci).toBe('e2e4');
    expect(afterReply.moves[1].color).toBe('b');
    expect(afterReply.sideToMove).toBe('w');
    expect(match.getState().isHumanTurn).toBe(true);
    expect(match.getState().isEngineThinking).toBe(false);
    const telem = match.getState().telemetry;
    expect(telem).not.toBeNull();
    if (telem?.source === 'book') {
      expect(telem.bookInfo?.bookId).toBeTruthy();
      expect(telem.bookInfo?.weight).toBeGreaterThan(0);
    } else {
      expect(telem?.totalNodes).toBeGreaterThan(0);
    }

    // Human cannot make another move with Black's pieces / engine turn stays enforced
    match.retryEngineMove();
    await flushMicrotasks();
    expect(gc.getSnapshot().totalPlies).toBe(2);

    match.dispose();
  });

  it('has FIREBRAND automatically make the opening move when human plays Black', async () => {
    const gc = new GameController();
    const match = new HumanVsEngineController({
      gameController: gc,
      createSession: () => new EngineSearchSession(),
      initialMode: 'human_vs_engine',
      initialHumanColor: 'b',
      initialConfig: {maxDepth: 2, maxTimeMs: 500, maxNodes: 20_000},
    });

    await match.initialize();
    await flushMicrotasks();

    const snap = gc.getSnapshot();
    expect(snap.totalPlies).toBe(1);
    expect(snap.moves[0].color).toBe('w');
    expect(snap.sideToMove).toBe('b');
    expect(snap.orientation).toBe('white'); // default until startNewMatch or setHumanColor
    expect(match.getState().isHumanTurn).toBe(true);
    expect(match.getState().isEngineThinking).toBe(false);

    // Calling retryEngineMove on human's turn must NOT cause a double engine move
    match.retryEngineMove();
    await flushMicrotasks();
    expect(gc.getSnapshot().totalPlies).toBe(1);

    // Human replies legally as Black
    expect(match.attemptHumanMove('e7', 'e5')).toBe(true);
    await flushMicrotasks();
    expect(gc.getSnapshot().totalPlies).toBe(3);
    expect(gc.getSnapshot().sideToMove).toBe('b');

    match.dispose();
  });

  it('handles cancellation, new game during search, stale rejection, and worker failure recovery', async () => {
    const workers: ControlledWorker[] = [];
    const gc = new GameController();
    const match = new HumanVsEngineController({
      gameController: gc,
      createSession: () =>
        new EngineSearchSession({
          createWorker: () => {
            const w = new ControlledWorker();
            workers.push(w);
            return w;
          },
        }),
      initialMode: 'human_vs_engine',
      initialHumanColor: 'w',
      initialConfig: {maxDepth: 2, maxTimeMs: 500, maxNodes: 20_000},
    });

    await match.initialize();
    expect(match.attemptHumanMove('e2', 'e4')).toBe(true);
    expect(match.getState().isEngineThinking).toBe(true);

    // Human cannot move while FIREBRAND is thinking
    expect(match.attemptHumanMove('e7', 'e5')).toBe(false);

    // 1) Cancel search
    const firstWorker = workers[workers.length - 1];
    match.stopEngineSearch();
    await flushMicrotasks();
    expect(firstWorker.terminated).toBe(true);
    expect(match.getState().isEngineThinking).toBe(false);
    expect(match.getState().engineStatus).toBe('stopped');
    expect(gc.getSnapshot().totalPlies).toBe(1);

    // 2) Retry triggers fresh worker -> simulate worker error -> verify clean recovery
    match.retryEngineMove();
    const errWorker = workers[workers.length - 1];
    expect(errWorker).not.toBe(firstWorker);
    errWorker.emitError('Simulated worker crash');
    await flushMicrotasks();
    expect(match.getState().isEngineThinking).toBe(false);
    expect(match.getState().engineStatus).toBe('error');
    expect(match.getState().lastError).toContain('Simulated worker crash');
    expect(errWorker.terminated).toBe(true);

    // 3) Retry again -> fresh worker returns valid move cleanly
    match.retryEngineMove();
    const goodWorker = workers[workers.length - 1];
    goodWorker.emitMove('e7e5', -10, 2);
    await flushMicrotasks();
    expect(gc.getSnapshot().totalPlies).toBe(2);
    expect(gc.getSnapshot().moves[1].uci).toBe('e7e5');
    expect(match.getState().engineStatus).toBe('ready');

    // 4) Start a new game mid-search (as Black) -> old worker terminated & stale result rejected
    expect(match.attemptHumanMove('g1', 'f3')).toBe(true);
    const obsoleteWorker = workers[workers.length - 1];
    const startRes = match.startNewMatch({humanColor: 'b'});
    expect(startRes.ok).toBe(true);
    expect(obsoleteWorker.terminated).toBe(true);

    // Deliver opening move for the new game
    const newGameWorker = workers[workers.length - 1];
    newGameWorker.emitMove('d2d4', 20, 2);
    await flushMicrotasks();
    expect(gc.getSnapshot().totalPlies).toBe(1);
    expect(gc.getSnapshot().moves[0].uci).toBe('d2d4');
    expect(gc.getSnapshot().orientation).toBe('black');

    match.dispose();
  });

  it('rejects illegal moves returned by a faulty worker', async () => {
    const workers: ControlledWorker[] = [];
    const gc = new GameController();
    const match = new HumanVsEngineController({
      gameController: gc,
      createSession: () =>
        new EngineSearchSession({
          createWorker: () => {
            const w = new ControlledWorker();
            workers.push(w);
            return w;
          },
        }),
      initialMode: 'human_vs_engine',
      initialHumanColor: 'w',
    });

    await match.initialize();
    expect(match.attemptHumanMove('e2', 'e4')).toBe(true);
    workers[workers.length - 1].emitMove('e7e4', 0, 1); // Illegal pawn move
    await flushMicrotasks();

    expect(gc.getSnapshot().totalPlies).toBe(1);
    expect(match.getState().engineStatus).toBe('error');
    expect(match.getState().isEngineThinking).toBe(false);
    expect(match.getState().lastError).toMatch(/illegal/i);

    match.dispose();
  });

  it('preserves promotion for human and engine moves', async () => {
    const gc = new GameController({
      startingFen: '4k3/P7/8/8/8/8/8/4K3 w - - 0 1',
    });
    const workers: ControlledWorker[] = [];
    const match = new HumanVsEngineController({
      gameController: gc,
      createSession: () =>
        new EngineSearchSession({
          createWorker: () => {
            const w = new ControlledWorker();
            workers.push(w);
            return w;
          },
        }),
      initialMode: 'human_vs_engine',
      initialHumanColor: 'w',
    });

    await match.initialize();
    expect(match.attemptHumanMove('a7', 'a8', 'q')).toBe(true);
    expect(gc.getSnapshot().moves[0].uci).toBe('a7a8q');
    expect(gc.getPiece('a8')?.type).toBe('q');
    expect(gc.getSnapshot().sideToMove).toBe('b');

    workers[workers.length - 1].emitMove('e8d7', -900, 2);
    await flushMicrotasks();
    expect(gc.getSnapshot().totalPlies).toBe(2);

    match.dispose();
  });

  it('handles checkmate, stalemate, automatic draws, and separates claimable draws honestly', async () => {
    // 1) Checkmate records 1-0 and calls onGameFinished
    const finishedResults: string[] = [];
    const mateGc = new GameController();
    const mateMatch = new HumanVsEngineController({
      gameController: mateGc,
      createSession: () => new EngineSearchSession({createWorker: () => new ControlledWorker()}),
      initialMode: 'local',
      onGameFinished: (snap) => finishedResults.push(snap.status.result),
    });
    await mateMatch.initialize();
    for (const [f, t] of [
      ['e2', 'e4'],
      ['e7', 'e5'],
      ['d1', 'h5'],
      ['b8', 'c6'],
      ['f1', 'c4'],
      ['g8', 'f6'],
      ['h5', 'f7'],
    ] as const) {
      expect(mateMatch.attemptHumanMove(f, t)).toBe(true);
    }
    expect(mateMatch.getState().isEffectiveGameOver).toBe(true);
    expect(mateGc.getSnapshot().status.kind).toBe('checkmate');
    expect(mateGc.exportPgn()).toContain('[Result "1-0"]');
    expect(finishedResults).toEqual(['1-0']);
    mateMatch.dispose();

    // 2) Stalemate is an automatic draw
    const staleGc = new GameController({
      startingFen: '7k/5K2/6Q1/8/8/8/8/8 b - - 0 1',
    });
    const staleMatch = new HumanVsEngineController({
      gameController: staleGc,
      createSession: () => new EngineSearchSession({createWorker: () => new ControlledWorker()}),
      initialMode: 'human_vs_engine',
      initialHumanColor: 'b',
    });
    expect(staleMatch.getState().isEffectiveGameOver).toBe(true);
    expect(staleMatch.getState().drawClassification.automaticReason).toBe('stalemate');
    staleMatch.dispose();

    // 3) Threefold repetition is CLAIMABLE (NOT automatic) in Human vs FIREBRAND
    const repGc = new GameController();
    const repMatch = new HumanVsEngineController({
      gameController: repGc,
      createSession: () => new EngineSearchSession({createWorker: () => new ControlledWorker()}),
      initialMode: 'human_vs_engine',
      initialHumanColor: 'w',
    });
    // Build threefold repetition via local-free moves
    repMatch.switchMode('local');
    for (const [f, t] of [
      ['g1', 'f3'],
      ['g8', 'f6'],
      ['f3', 'g1'],
      ['f6', 'g8'],
      ['g1', 'f3'],
      ['g8', 'f6'],
      ['f3', 'g1'],
      ['f6', 'g8'],
    ] as const) {
      repGc.makeMove({from: f, to: t});
    }
    repMatch.switchMode('human_vs_engine');
    expect(repMatch.getState().isEffectiveGameOver).toBe(false);
    expect(repMatch.getState().canClaimDraw).toBe(true);
    expect(repMatch.getState().drawClassification.claimableReasons).toContain('threefold');

    // offerDraw tells the user it is claimable (does NOT silently agree)
    expect(repMatch.offerDraw().outcome).toBe('claimable');
    expect(repMatch.getState().isEffectiveGameOver).toBe(false);

    // Explicit claimDraw ends the game with 1/2-1/2 and Termination header
    const claimRes = repMatch.claimDraw('threefold');
    expect(claimRes.success).toBe(true);
    expect(repMatch.getState().isEffectiveGameOver).toBe(true);
    expect(repGc.getSnapshot().status.result).toBe('1/2-1/2');
    expect(repGc.exportPgn()).toContain('[Termination "threefold repetition"]');
    repMatch.dispose();
  });

  it('handles draw offers honestly, resignation, agreed draw, and PGN export', async () => {
    const gc = new GameController();
    const match = new HumanVsEngineController({
      gameController: gc,
      createSession: () => new EngineSearchSession({createWorker: () => new ControlledWorker()}),
      initialMode: 'human_vs_engine',
      initialHumanColor: 'w',
    });
    await match.initialize();

    // Normal Human vs FIREBRAND draw offer is honestly declined
    const offer = match.offerDraw();
    expect(offer.outcome).toBe('declined');
    expect(match.getState().isEffectiveGameOver).toBe(false);

    // Resignation ends game immediately with 0-1
    expect(match.attemptHumanMove('e2', 'e4')).toBe(true);
    expect(match.resign()).toBe(true);
    expect(match.getState().isEffectiveGameOver).toBe(true);
    expect(gc.getSnapshot().status.result).toBe('0-1');
    expect(gc.exportPgn()).toContain('[Result "0-1"]');
    expect(gc.exportPgn()).toContain('[Termination "resignation"]');

    // Free Play draw offer requires mutual agreement confirmation
    match.startNewMatch({mode: 'local'});
    expect(match.offerDraw().outcome).toBe('mutual_confirmation_required');
    expect(match.getState().isEffectiveGameOver).toBe(false);
    expect(match.agreeDraw()).toBe(true);
    expect(gc.getSnapshot().status.result).toBe('1/2-1/2');
    expect(gc.exportPgn()).toContain('[Termination "agreed draw"]');

    // Restart clears outcome cleanly without corrupting mode
    match.restartMatch();
    expect(match.getState().isEffectiveGameOver).toBe(false);
    expect(gc.getSnapshot().totalPlies).toBe(0);
    expect(gc.getSnapshot().fen).toBe(STARTING_FEN);

    match.dispose();
  });

  it('validates search configs, formats evaluation perspective on board flip, and deduplicates saved games', () => {
    expect(SEARCH_LIMIT_PRESETS.length).toBeGreaterThanOrEqual(3);
    expect(validateUiSearchConfig({maxDepth: 0}).ok).toBe(false);
    expect(validateUiSearchConfig({maxTimeMs: -10}).ok).toBe(false);
    expect(validateUiSearchConfig({maxNodes: 0}).ok).toBe(false);
    expect(validateUiSearchConfig({maxTimeMs: 70_000}).ok).toBe(false);
    expect(validateUiSearchConfig({maxDepth: 4, maxTimeMs: 1500, maxNodes: 100_000}).ok).toBe(true);

    // Black to move with +150 cp means Black is ahead by 1.50 pawns (-1.50 White-relative)
    const evalWhiteBottom = formatEvaluationForOrientation(
      {kind: 'centipawns', value: 150, perspective: 'side_to_move'},
      'b',
      'white',
    );
    expect(evalWhiteBottom.whiteRelativeLabel).toBe('-1.50');
    expect(evalWhiteBottom.favorsOrientation).toBe('top');

    const evalBlackBottom = formatEvaluationForOrientation(
      {kind: 'centipawns', value: 150, perspective: 'side_to_move'},
      'b',
      'black',
    );
    expect(evalBlackBottom.whiteRelativeLabel).toBe('-1.50');
    expect(evalBlackBottom.favorsOrientation).toBe('bottom');

    // Duplicate-safe saved game persistence
    const gc = new GameController();
    gc.updateMetadata({white: 'Human', black: 'FIREBRAND'});
    gc.makeSanMove('e4');
    const rec1 = gc.createSavedGameRecord();
    const rec2 = gc.createSavedGameRecord();

    const first = upsertSavedGame([], rec1);
    expect(first.duplicate).toBe(false);
    expect(first.games).toHaveLength(1);

    const second = upsertSavedGame(first.games, rec2);
    expect(second.duplicate).toBe(true);
    expect(second.games).toHaveLength(1);
  });
});
