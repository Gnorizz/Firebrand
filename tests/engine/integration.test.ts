import {describe, expect, it} from 'vitest';
import {
  EngineSearchSession,
  FIREBRAND_ENGINE_INFO,
  FirebrandEngineAdapter,
  createEngineWorkerHost,
  createPositionIdentity,
  isSamePositionIdentity,
  parseUciMove,
  validateEngineResult,
  validateEngineResultForController,
  validateSearchConfig,
  verifyMoveAgainstChessJs,
  type FirebrandWorkerCommand,
  type FirebrandWorkerEvent,
  type IntegrationProgressEvent,
  type IntegrationSearchResult,
  type WorkerLike,
} from '../../src/chess/engine/integration';
import {MAX_SEARCH_DEPTH} from '../../src/chess/engine/search';
import {GameController} from '../../src/chess/game/GameController';
import {STARTING_FEN} from '../../src/chess/notation/FenService';

/**
 * Deterministic in-process WorkerLike double used strictly to test session
 * transport semantics (terminate, out-of-order messages, stale revision
 * rejection, worker errors, dispose) in Node/Vitest where real browser Web
 * Workers are unavailable.
 */
class SimulatedWorker implements WorkerLike {
  public readonly commands: FirebrandWorkerCommand[] = [];
  public terminated = false;

  private readonly messageListeners = new Set<
    (event: {data: FirebrandWorkerEvent}) => void
  >();
  private readonly errorListeners = new Set<
    (event: {message?: string}) => void
  >();

  public postMessage(message: FirebrandWorkerCommand): void {
    if (this.terminated) {
      throw new Error('Cannot postMessage to a terminated worker.');
    }
    this.commands.push(message);
  }

  public terminate(): void {
    this.terminated = true;
  }

  public addEventListener(
    type: 'message' | 'error',
    listener:
      | ((event: {data: FirebrandWorkerEvent}) => void)
      | ((event: {message?: string}) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.add(
        listener as (event: {data: FirebrandWorkerEvent}) => void,
      );
    } else {
      this.errorListeners.add(listener as (event: {message?: string}) => void);
    }
  }

  public removeEventListener(
    type: 'message' | 'error',
    listener:
      | ((event: {data: FirebrandWorkerEvent}) => void)
      | ((event: {message?: string}) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.delete(
        listener as (event: {data: FirebrandWorkerEvent}) => void,
      );
    } else {
      this.errorListeners.delete(
        listener as (event: {message?: string}) => void,
      );
    }
  }

  public emitMessage(event: FirebrandWorkerEvent): void {
    for (const listener of [...this.messageListeners]) {
      listener({data: event});
    }
  }

  public emitError(message: string): void {
    for (const listener of [...this.errorListeners]) {
      listener({message});
    }
  }
}

describe('FIREBRAND Stage 4A — Engine Integration Foundation', () => {
  describe('FirebrandEngineAdapter — Valid FENs, Terminal States, and Diagnostics', () => {
    it('searches the starting position and produces a chess.js-legal move with consistent diagnostics', () => {
      const adapter = new FirebrandEngineAdapter();
      const position = createPositionIdentity(STARTING_FEN, 'sess-1', 1);

      const result = adapter.search({
        requestId: 'req-start',
        position,
        config: {maxDepth: 2, clearTable: true},
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.bestMoveUci).not.toBeNull();
      expect(result.requestId).toBe('req-start');
      expect(isSamePositionIdentity(position, result.position)).toBe(true);

      const acceptance = validateEngineResult(result, position);
      expect(acceptance.accepted).toBe(true);
      if (acceptance.accepted) {
        expect(acceptance.moveUci).toBe(result.bestMoveUci);
      }

      const d = result.diagnostics;
      expect(d.completedDepth).toBe(2);
      expect(d.totalNodes).toBe(d.nodes + d.qNodes);
      expect(d.totalNodes).toBeGreaterThan(0);
      expect(d.elapsedMs).toBeGreaterThanOrEqual(0);
      expect(d.nodesPerSecond).toBeGreaterThanOrEqual(0);
      expect(d.score.perspective).toBe('side_to_move');
      expect(d.pvUci.length).toBeGreaterThan(0);
      expect(d.pvUci[0]).toBe(result.bestMoveUci);
      expect(d.status).toBe('depth_limit');
      expect(d.isTerminal).toBe(false);
      expect(d.ttStats.hits).toBeGreaterThanOrEqual(0);
      expect(d.ttStats.cutoffs).toBeGreaterThanOrEqual(0);
      expect(d.ttStats.stores).toBeGreaterThanOrEqual(0);
      expect(d.ttStats.collisions).toBeGreaterThanOrEqual(0);

      // Ensure unsupported metrics are NOT fabricated
      expect('selectiveDepth' in d).toBe(false);
      expect('hashFullPerMille' in d).toBe(false);
      expect('tablebaseHits' in d).toBe(false);
    });

    it('returns chess.js-legal moves for middlegame, endgame, castling, and en passant FENs', {timeout: 20_000}, () => {
      const adapter = new FirebrandEngineAdapter();
      const positions = [
        {
          name: 'Kiwipete (castling & tactics)',
          fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
        },
        {
          name: 'Rook endgame',
          fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
        },
        {
          name: 'En passant available',
          fen: 'rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3',
        },
        {
          name: 'Black to move castling position',
          fen: 'r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1',
        },
      ];

      for (let i = 0; i < positions.length; i += 1) {
        const entry = positions[i];
        const position = createPositionIdentity(entry.fen, 'sess-fen', i + 1);
        const result = adapter.search({
          requestId: `req-fen-${i}`,
          position,
          config: {maxDepth: 2, clearTable: true},
        });

        expect(result.ok, entry.name).toBe(true);
        if (!result.ok) continue;

        expect(result.bestMoveUci, entry.name).not.toBeNull();
        const check = validateEngineResult(result, position);
        expect(check.accepted, `${entry.name}: ${result.bestMoveUci}`).toBe(true);
      }
    });

    it('handles pawn promotion moves and rejects omitted promotion suffix in chess.js verification', () => {
      const promoFen = '4k3/P7/8/8/8/8/8/4K3 w - - 0 1';
      const adapter = new FirebrandEngineAdapter();
      const position = createPositionIdentity(promoFen, 'sess-promo', 1);

      const result = adapter.search({
        requestId: 'req-promo',
        position,
        // At depth 1 the immediate promotion wins over quiet king moves; at depth 2
        // quiescence sees the promotion after e1d2 too.
        config: {maxDepth: 1, clearTable: true},
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;

      expect(result.bestMoveUci).not.toBeNull();
      expect(result.bestMoveUci).toMatch(/^a7a8[qrbn]$/);

      const parsed = parseUciMove(result.bestMoveUci!);
      expect(parsed).not.toBeNull();
      expect(parsed?.from).toBe('a7');
      expect(parsed?.to).toBe('a8');
      expect(parsed?.promotion).toBeDefined();

      expect(verifyMoveAgainstChessJs(promoFen, result.bestMoveUci!).accepted).toBe(
        true,
      );

      // Omitting the promotion piece suffix must be rejected by chess.js verification
      const missingSuffix = verifyMoveAgainstChessJs(promoFen, 'a7a8');
      expect(missingSuffix.accepted).toBe(false);
      if (!missingSuffix.accepted) {
        expect(missingSuffix.reason).toBe('illegal_move');
      }
    });

    it('handles checkmated and stalemate terminal positions cleanly', () => {
      const adapter = new FirebrandEngineAdapter();

      // Fool's mate: White is checkmated
      const checkmatedFen =
        'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
      const matePos = createPositionIdentity(checkmatedFen, 'sess-term', 1);
      const mateRes = adapter.search({
        requestId: 'req-checkmated',
        position: matePos,
        config: {maxDepth: 2},
      });

      expect(mateRes.ok).toBe(true);
      if (mateRes.ok) {
        expect(mateRes.bestMoveUci).toBeNull();
        expect(mateRes.diagnostics.isTerminal).toBe(true);
        expect(mateRes.diagnostics.terminalKind).toBe('checkmate');
        expect(mateRes.diagnostics.status).toBe('no_legal_moves');
        expect(mateRes.diagnostics.score).toEqual({
          kind: 'mate',
          moves: 0,
          perspective: 'side_to_move',
        });
        expect(validateEngineResult(mateRes, matePos)).toEqual({
          accepted: true,
          moveUci: null,
          parsedMove: null,
        });
      }

      // Stalemate: Black king has no legal moves and is not in check
      const stalemateFen = '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1';
      const stalePos = createPositionIdentity(stalemateFen, 'sess-term', 2);
      const staleRes = adapter.search({
        requestId: 'req-stalemate',
        position: stalePos,
        config: {maxDepth: 2},
      });

      expect(staleRes.ok).toBe(true);
      if (staleRes.ok) {
        expect(staleRes.bestMoveUci).toBeNull();
        expect(staleRes.diagnostics.isTerminal).toBe(true);
        expect(staleRes.diagnostics.terminalKind).toBe('stalemate');
        expect(staleRes.diagnostics.status).toBe('no_legal_moves');
        expect(staleRes.diagnostics.score).toEqual({
          kind: 'centipawns',
          value: 0,
          perspective: 'side_to_move',
        });
      }
    });

    it('reports positive mate-in-1 score from side_to_move perspective', () => {
      const adapter = new FirebrandEngineAdapter();
      const mateInOneFen = '6k1/2Q5/6K1/8/8/8/8/8 w - - 0 1';
      const position = createPositionIdentity(mateInOneFen, 'sess-m1', 1);

      const res = adapter.search({
        requestId: 'req-m1',
        position,
        config: {maxDepth: 2, clearTable: true},
      });

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      expect(res.diagnostics.score.kind).toBe('mate');
      if (res.diagnostics.score.kind === 'mate') {
        expect(res.diagnostics.score.moves).toBe(1);
        expect(res.diagnostics.score.perspective).toBe('side_to_move');
      }
      expect(res.diagnostics.status).toBe('forced_mate');
      expect(validateEngineResult(res, position).accepted).toBe(true);
    });
  });

  describe('Input Validation and Error Handling', () => {
    it('rejects invalid FEN strings cleanly without throwing', () => {
      const adapter = new FirebrandEngineAdapter();
      const badPos = createPositionIdentity('not a valid fen', 'sess-err', 1);
      const result = adapter.search({
        requestId: 'req-bad-fen',
        position: badPos,
        config: {maxDepth: 2},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errorCode).toBe('invalid_fen');
        expect(result.errorMessage.length).toBeGreaterThan(0);
      }
    });

    it('rejects invalid search configuration values', () => {
      const invalidConfigs = [
        {maxDepth: 0},
        {maxDepth: -1},
        {maxDepth: 1.5},
        {maxDepth: MAX_SEARCH_DEPTH + 1},
        {maxDepth: Number.NaN},
        {maxTimeMs: -5},
        {maxTimeMs: Number.POSITIVE_INFINITY},
        {maxNodes: 0},
        {maxNodes: -10},
        {maxNodes: 3.7},
      ];

      for (const cfg of invalidConfigs) {
        const validated = validateSearchConfig(cfg);
        expect(validated.ok, JSON.stringify(cfg)).toBe(false);
      }

      const adapter = new FirebrandEngineAdapter();
      const pos = createPositionIdentity(STARTING_FEN, 'sess-cfg', 1);
      const res = adapter.search({
        requestId: 'req-bad-cfg',
        position: pos,
        config: {maxDepth: 99},
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errorCode).toBe('invalid_config');
      }
    });

    it('surfaces unexpected runtime search exceptions as search_failed and sets session error state', async () => {
      const session = new EngineSearchSession({
        adapterOptions: {
          searchRunner: () => {
            throw new Error('Synthetic engine crash');
          },
        },
      });

      await session.initialize();
      expect(session.getState()).toBe('ready');

      const result = await session.startSearch({
        fen: STARTING_FEN,
        config: {maxDepth: 2},
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errorCode).toBe('search_failed');
        expect(result.errorMessage).toContain('Synthetic engine crash');
      }
      expect(session.getState()).toBe('error');
    });
  });

  describe('Authoritative chess.js and Stale-Result Protection', () => {
    it('rejects illegal and malformed UCI moves via verifyMoveAgainstChessJs and validateEngineResult', () => {
      const pos = createPositionIdentity(STARTING_FEN, 'sess-val', 1);

      const illegal = verifyMoveAgainstChessJs(STARTING_FEN, 'e2e5');
      expect(illegal.accepted).toBe(false);
      if (!illegal.accepted) {
        expect(illegal.reason).toBe('illegal_move');
      }

      const malformed = verifyMoveAgainstChessJs(STARTING_FEN, 'invalid');
      expect(malformed.accepted).toBe(false);
      if (!malformed.accepted) {
        expect(malformed.reason).toBe('illegal_move');
      }

      const forgedResult: IntegrationSearchResult = {
        ok: true,
        requestId: 'req-forged',
        position: pos,
        bestMoveUci: 'e2e5',
        diagnostics: {
          completedDepth: 1,
          nodes: 1,
          qNodes: 0,
          totalNodes: 1,
          elapsedMs: 0,
          nodesPerSecond: 0,
          score: {kind: 'centipawns', value: 0, perspective: 'side_to_move'},
          pvUci: ['e2e5'],
          ttStats: {hits: 0, cutoffs: 0, stores: 0, collisions: 0},
          betaCutoffs: 0,
          stoppedReason: 'depth_limit',
          status: 'depth_limit',
          isTerminal: false,
          isAutomaticDraw: false,
          claimableDraws: [],
          terminalKind: 'none',
        },
      };

      const check = validateEngineResult(forgedResult, pos);
      expect(check.accepted).toBe(false);
      if (!check.accepted) {
        expect(check.reason).toBe('illegal_move');
      }
    });

    it('rejects a result from an earlier revision even if the board returns to the exact same FEN', async () => {
      const session = new EngineSearchSession();
      await session.initialize();

      const resultA = await session.startSearch({
        fen: STARTING_FEN,
        config: {maxDepth: 2},
      });
      expect(resultA.ok).toBe(true);
      expect(session.validateResultForCurrentPosition(resultA).accepted).toBe(true);

      // Move away and return to the exact same starting FEN
      const afterMoveFen =
        'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
      session.notifyPositionChanged(afterMoveFen);
      const returnedIdentity = session.notifyPositionChanged(STARTING_FEN);

      expect(returnedIdentity.fen).toBe(resultA.position.fen);
      expect(returnedIdentity.revision).toBeGreaterThan(resultA.position.revision);

      const staleCheck = session.validateResultForCurrentPosition(resultA);
      expect(staleCheck.accepted).toBe(false);
      if (!staleCheck.accepted) {
        expect(staleCheck.reason).toBe('stale_result');
      }
    });

    it('validateEngineResultForController rejects stale results when GameController has moved on', () => {
      const controller = new GameController();
      const adapter = new FirebrandEngineAdapter();
      const initialPos = createPositionIdentity(
        controller.exportFen(),
        'sess-ctrl',
        1,
      );

      const result = adapter.search({
        requestId: 'req-ctrl',
        position: initialPos,
        config: {maxDepth: 2},
      });
      expect(result.ok).toBe(true);

      // Valid before moving
      expect(
        validateEngineResultForController(result, controller, initialPos).accepted,
      ).toBe(true);

      // Move the authoritative controller forward
      const move = controller.makeMove({from: 'e2', to: 'e4'});
      expect(move.success).toBe(true);

      const afterMoveCheck = validateEngineResultForController(
        result,
        controller,
        initialPos,
      );
      expect(afterMoveCheck.accepted).toBe(false);
      if (!afterMoveCheck.accepted) {
        expect(afterMoveCheck.reason).toBe('stale_result');
      }
    });
  });

  describe('Search Lifecycle, Cancellation, and Worker Protocol', () => {
    it('supports cooperative stopSearch() on direct session and refuses partial acceptance', async () => {
      const session = new EngineSearchSession();
      await session.initialize();

      const progressEvents: IntegrationProgressEvent[] = [];
      const result = await session.startSearch({
        fen: STARTING_FEN,
        config: {maxDepth: 5, clearTable: true},
        onProgress: (ev) => {
          progressEvents.push(ev);
          if (ev.depth >= 1) {
            session.stopSearch();
          }
        },
      });

      expect(progressEvents.length).toBeGreaterThanOrEqual(1);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errorCode).toBe('cancelled');
      }
      expect(session.getState()).toBe('stopped');
    });

    it('hard-terminates the worker on stopSearch, notifyPositionChanged, notifyNewGame, and dispose', async () => {
      const workers: SimulatedWorker[] = [];
      const session = new EngineSearchSession({
        createWorker: () => {
          const w = new SimulatedWorker();
          workers.push(w);
          return w;
        },
      });

      await session.initialize();
      expect(workers).toHaveLength(1);
      expect(workers[0].commands[0]).toEqual({type: 'init'});

      // 1) stopSearch terminates busy worker
      const p1 = session.startSearch({fen: STARTING_FEN, config: {maxDepth: 4}});
      expect(session.getState()).toBe('searching');
      session.stopSearch();
      const r1 = await p1;
      expect(r1.ok).toBe(false);
      if (!r1.ok) expect(r1.errorCode).toBe('cancelled');
      expect(workers[0].terminated).toBe(true);

      // 2) notifyPositionChanged spawns fresh worker on next search and terminates on change
      const p2 = session.startSearch({fen: STARTING_FEN, config: {maxDepth: 4}});
      expect(workers).toHaveLength(2);
      session.notifyPositionChanged(
        'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      );
      const r2 = await p2;
      expect(r2.ok).toBe(false);
      if (!r2.ok) expect(r2.errorCode).toBe('stale_result');
      expect(workers[1].terminated).toBe(true);

      // 3) notifyNewGame terminates active worker, rotates sessionId, resets revision
      const oldSessionId = session.getSessionId();
      const p3 = session.startSearch({fen: STARTING_FEN, config: {maxDepth: 4}});
      expect(workers).toHaveLength(3);
      const newPos = session.notifyNewGame(STARTING_FEN);
      const r3 = await p3;
      expect(r3.ok).toBe(false);
      if (!r3.ok) expect(r3.errorCode).toBe('cancelled');
      expect(workers[2].terminated).toBe(true);
      expect(newPos.sessionId).not.toBe(oldSessionId);
      expect(newPos.revision).toBe(0);
      expect(session.getState()).toBe('ready');

      // 4) dispose terminates worker and rejects subsequent startSearch
      const p4 = session.startSearch({fen: STARTING_FEN, config: {maxDepth: 4}});
      expect(workers).toHaveLength(4);
      session.dispose();
      const r4 = await p4;
      expect(r4.ok).toBe(false);
      if (!r4.ok) expect(r4.errorCode).toBe('cancelled');
      expect(workers[3].terminated).toBe(true);

      const afterDispose = await session.startSearch({
        fen: STARTING_FEN,
        config: {maxDepth: 2},
      });
      expect(afterDispose.ok).toBe(false);
      if (!afterDispose.ok) expect(afterDispose.errorCode).toBe('disposed');
    });

    it('ignores out-of-order / wrong-requestId worker responses and surfaces worker errors', async () => {
      const workers: SimulatedWorker[] = [];
      const session = new EngineSearchSession({
        createWorker: () => {
          const w = new SimulatedWorker();
          workers.push(w);
          return w;
        },
      });

      await session.initialize();
      const promise = session.startSearch({
        fen: STARTING_FEN,
        config: {maxDepth: 2},
      });

      const activeWorker = workers[0];
      const searchCmd = activeWorker.commands.find((c) => c.type === 'search');
      expect(searchCmd).toBeDefined();
      if (!searchCmd || searchCmd.type !== 'search') return;

      const req = searchCmd.request;

      // Inject stale response with wrong requestId — must be ignored
      activeWorker.emitMessage({
        type: 'result',
        result: {
          ok: true,
          requestId: 'stale-req-999',
          position: req.position,
          bestMoveUci: 'e2e4',
          diagnostics: {
            completedDepth: 1,
            nodes: 10,
            qNodes: 0,
            totalNodes: 10,
            elapsedMs: 1,
            nodesPerSecond: 1000,
            score: {kind: 'centipawns', value: 10, perspective: 'side_to_move'},
            pvUci: ['e2e4'],
            ttStats: {hits: 0, cutoffs: 0, stores: 0, collisions: 0},
            betaCutoffs: 0,
            stoppedReason: 'depth_limit',
            status: 'depth_limit',
            isTerminal: false,
            isAutomaticDraw: false,
            claimableDraws: [],
            terminalKind: 'none',
          },
        },
      });

      // Inject stale response with wrong revision — must also be ignored
      activeWorker.emitMessage({
        type: 'result',
        result: {
          ok: true,
          requestId: req.requestId,
          position: createPositionIdentity(
            req.position.fen,
            req.position.sessionId,
            req.position.revision + 5,
          ),
          bestMoveUci: 'd2d4',
          diagnostics: {
            completedDepth: 1,
            nodes: 10,
            qNodes: 0,
            totalNodes: 10,
            elapsedMs: 1,
            nodesPerSecond: 1000,
            score: {kind: 'centipawns', value: 10, perspective: 'side_to_move'},
            pvUci: ['d2d4'],
            ttStats: {hits: 0, cutoffs: 0, stores: 0, collisions: 0},
            betaCutoffs: 0,
            stoppedReason: 'depth_limit',
            status: 'depth_limit',
            isTerminal: false,
            isAutomaticDraw: false,
            claimableDraws: [],
            terminalKind: 'none',
          },
        },
      });

      expect(session.getState()).toBe('searching');

      // Now deliver a worker error and verify structured failure + termination
      activeWorker.emitError('Worker crashed unexpectedly');
      const result = await promise;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errorCode).toBe('worker_error');
        expect(result.errorMessage).toContain('Worker crashed unexpectedly');
      }
      expect(session.getState()).toBe('error');
      expect(activeWorker.terminated).toBe(true);
    });

    it('runs the full typed worker protocol lifecycle via createEngineWorkerHost', () => {
      const events: FirebrandWorkerEvent[] = [];
      const host = createEngineWorkerHost((event) => events.push(event));

      expect(host.getState()).toBe('uninitialized');

      host.handleCommand({type: 'init'});
      expect(host.getState()).toBe('ready');
      expect(events[0]).toEqual({type: 'state', state: 'ready'});
      expect(events[1]).toEqual({type: 'ready', info: FIREBRAND_ENGINE_INFO});

      const pos = createPositionIdentity(STARTING_FEN, 'host-sess', 1);
      host.handleCommand({
        type: 'search',
        request: {
          requestId: 'host-req-1',
          position: pos,
          config: {maxDepth: 2, clearTable: true},
        },
      });

      const searchingEvt = events.find(
        (e) => e.type === 'state' && e.state === 'searching',
      );
      const progressEvts = events.filter((e) => e.type === 'progress');
      const resultEvt = events.find((e) => e.type === 'result');

      expect(searchingEvt).toBeDefined();
      expect(progressEvts.length).toBeGreaterThanOrEqual(1);
      expect(resultEvt).toBeDefined();
      expect(host.getState()).toBe('ready');

      if (resultEvt && resultEvt.type === 'result') {
        expect(resultEvt.result.ok).toBe(true);
        if (resultEvt.result.ok) {
          expect(validateEngineResult(resultEvt.result, pos).accepted).toBe(true);
        }
      }

      host.handleCommand({type: 'reset'});
      expect(host.getState()).toBe('ready');

      host.handleCommand({type: 'dispose'});
      expect(host.getState()).toBe('stopped');
    });
  });
});
