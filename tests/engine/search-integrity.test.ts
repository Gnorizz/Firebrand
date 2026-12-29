import {Chess} from 'chess.js';
import {describe, expect, it} from 'vitest';
import {
  BoundType,
  CORE_STARTING_FEN,
  CorePieceType,
  EnginePosition,
  FirebrandSearchEngine,
  MoveOrderingTables,
  SCORE_DRAW,
  SCORE_INFINITE,
  SCORE_MATE,
  algebraicToSquare,
  classifyRepetition,
  computeZobristKey,
  createPositionFromFen,
  encodeMove,
  evaluate,
  evaluateBreakdown,
  quiescenceSearch,
  type QuiescenceState,
} from '../../src/chess/engine';

function makeQState(
  pos: EnginePosition,
  overrides: Partial<QuiescenceState> = {},
): QuiescenceState {
  return {
    pos,
    ordering: new MoveOrderingTables(),
    moveBuffers: Array.from({length: 68}, () => new Int32Array(256)),
    scoreBuffers: Array.from({length: 68}, () => new Int32Array(256)),
    qNodes: 0,
    drawTainted: false,
    shouldAbort: () => false,
    isAborted: () => false,
    ...overrides,
  };
}

describe('Stage 3.1 search integrity audit tests', () => {
  it('prevents TT aliasing between identical boards with different halfmove clocks', () => {
    const engine = new FirebrandSearchEngine();

    // Direction A: store winning result at halfMoveClock = 0, then search SAME board at halfMoveClock = 148
    const winningLowClock = engine.searchFen('4k3/8/8/8/8/8/R7/4KQ2 w - - 0 40', {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    expect(winningLowClock.scoreCp).toBeGreaterThan(1000);

    // At halfMoveClock = 149 (one reversible move from 75-move auto draw), no pawn/capture exists,
    // so every non-mating move reaches 150 and is drawn (only mate-in-1 could win).
    const near75 = engine.searchFen('4k3/8/8/8/8/8/R7/4KQ2 w - - 149 90', {
      limits: {maxDepth: 4},
      clearTable: false, // intentionally reuse populated TT!
    });
    expect(near75.scoreCp).toBe(SCORE_DRAW);

    // Direction B: search at halfMoveClock = 99 (where depth >= 2 hits 100-move draw), then SAME board at 0
    const engineB = new FirebrandSearchEngine();
    const near50 = engineB.searchFen('4k3/8/8/8/8/8/R7/4KQ2 w - - 99 60', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(near50.scoreCp).toBe(SCORE_DRAW);

    const freshClock = engineB.searchFen('4k3/8/8/8/8/8/R7/4KQ2 w - - 0 60', {
      limits: {maxDepth: 3},
      clearTable: false, // intentionally reuse TT!
    });
    expect(freshClock.scoreCp).toBeGreaterThan(1000);
  });

  it('prevents repetition-tainted scores from contaminating unrelated searches via TT', () => {
    const engine = new FirebrandSearchEngine();

    // Force a search-path cycle inside the tree when searching a winning K+Q+R vs K position
    const currentFen = '4k3/8/8/8/8/8/R7/4KQ2 w - - 4 40';
    const historyFens = [
      '4k3/8/8/8/8/8/R7/3KQ3 w - - 0 38',
      '3k4/8/8/8/8/8/R7/3KQ3 b - - 1 38',
      '4k3/8/8/8/8/8/R7/4KQ2 w - - 2 39',
      '3k4/8/8/8/8/8/R7/4KQ2 b - - 3 39',
    ];

    const withHistory = engine.searchFen(currentFen, {
      limits: {maxDepth: 3},
      historyFens,
      clearTable: true,
    });
    expect(withHistory.bestMoveUci).not.toBeNull();
    expect(withHistory.scoreCp).toBeGreaterThan(1000);

    // Search the same position cleanly with TT enabled (reusing table) vs TT disabled
    const reuseTT = engine.searchFen(currentFen, {
      limits: {maxDepth: 3},
      clearTable: false,
      useTranspositionTable: true,
    });
    const noTT = engine.searchFen(currentFen, {
      limits: {maxDepth: 3},
      useTranspositionTable: false,
    });
    expect(reuseTT.scoreCp).toBe(noTT.scoreCp);
    expect(reuseTT.bestMoveUci).toBe(noTT.bestMoveUci);

    // Also verify a position that was FORCED to repeat (losing side holding a drawish cycle)
    // does NOT taint a fresh TT-enabled search without that history.
    const posForced = '4k3/8/8/8/8/8/3R4/4K3 w - - 2 30';
    const cycleHist = [
      '4k3/8/8/8/8/8/3R4/4K3 w - - 0 29',
      '3k4/8/8/8/8/8/3R4/4K3 b - - 1 29',
    ];
    engine.searchFen(posForced, {
      limits: {maxDepth: 3},
      historyFens: cycleHist,
      clearTable: true,
    });
    const cleanWithTT = engine.searchFen(posForced, {
      limits: {maxDepth: 3},
      clearTable: false,
      useTranspositionTable: true,
    });
    const cleanWithoutTT = engine.searchFen(posForced, {
      limits: {maxDepth: 3},
      useTranspositionTable: false,
    });
    expect(cleanWithTT.scoreCp).toBe(cleanWithoutTT.scoreCp);
  });

  it('matches scores and legality between TT enabled and TT disabled on tactical positions', () => {
    const engineTT = new FirebrandSearchEngine();
    const engineNoTT = new FirebrandSearchEngine();

    const tacticalPositions = [
      {fen: '6k1/5ppp/8/8/8/8/8/3RK3 w - - 0 1', depth: 3}, // M1
      {fen: '7k/8/3Q1K2/8/8/8/8/R7 w - - 0 1', depth: 4}, // M2
      {fen: '4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1', depth: 3}, // free queen
      {fen: 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', depth: 3},
    ];

    for (const tc of tacticalPositions) {
      const on = engineTT.searchFen(tc.fen, {
        limits: {maxDepth: tc.depth},
        clearTable: true,
        useTranspositionTable: true,
      });
      const off = engineNoTT.searchFen(tc.fen, {
        limits: {maxDepth: tc.depth},
        clearTable: true,
        useTranspositionTable: false,
      });

      expect(on.scoreCp).toBe(off.scoreCp);
      expect(on.mateIn).toBe(off.mateIn);
      expect(on.stats.ttCutoffs).toBeGreaterThanOrEqual(0);
      expect(off.stats.ttCutoffs).toBe(0);
      expect(off.stats.ttStores).toBe(0);

      // Verify returned move is legal according to independent chess.js oracle
      const oracle = new Chess(tc.fen);
      const legalUcis = oracle
        .moves({verbose: true})
        .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`);
      expect(legalUcis).toContain(on.bestMoveUci);
      expect(legalUcis).toContain(off.bestMoveUci);
    }
  }, 20_000);

  it('separates twofold search-path cycles from official claimable threefold repetition (and handles trailing root FEN)', () => {
    expect(classifyRepetition(0)).toBe('none');
    expect(classifyRepetition(1)).toBe('twofold_cycle');
    expect(classifyRepetition(2)).toBe('threefold_claimable');
    expect(classifyRepetition(3)).toBe('threefold_claimable');

    const engine = new FirebrandSearchEngine();
    const startFen = CORE_STARTING_FEN;
    // Only 2nd occurrence total (1 prior occurrence) -> NOT official threefold!
    const twofoldHistory = [
      startFen,
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1',
      'rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 2 2',
      'rnbqkb1r/pppppppp/5n2/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 3 2',
    ];
    const twofoldRoot = engine.searchFen(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 4 3',
      {limits: {maxDepth: 2}, historyFens: twofoldHistory},
    );
    expect(twofoldRoot.isTerminal).toBe(false);
    expect(twofoldRoot.isAutomaticDraw).toBe(false);
    expect(twofoldRoot.claimableDraws).not.toContain('threefold_repetition');
    expect(twofoldRoot.bestMoveUci).not.toBeNull();

    // 3rd occurrence total (2 prior occurrences) WITH trailing current FEN included in historyFens!
    const currentThirdFen =
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 8 5';
    const fullThreefoldWithRoot = [
      startFen,
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1',
      'rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 2 2',
      'rnbqkb1r/pppppppp/5n2/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 3 2',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 4 3',
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 5 3',
      'rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 6 4',
      'rnbqkb1r/pppppppp/5n2/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 7 4',
      currentThirdFen, // trailing current position should NOT misalign parity
    ];
    const threefoldWithRoot = engine.searchFen(currentThirdFen, {
      limits: {maxDepth: 2},
      historyFens: fullThreefoldWithRoot,
    });
    expect(threefoldWithRoot.isTerminal).toBe(false);
    expect(threefoldWithRoot.isAutomaticDraw).toBe(false);
    expect(threefoldWithRoot.claimableDraws).toContain('threefold_repetition');
    expect(threefoldWithRoot.bestMoveUci).not.toBeNull();
  });

  it('gives checkmate precedence over both 50-move and 75-move thresholds', () => {
    const engine = new FirebrandSearchEngine();

    // Checkmated root at halfMoveClock = 100 and 150
    for (const clock of [100, 150]) {
      const fen = `rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - ${clock} 60`;
      const oracle = new Chess(fen);
      expect(oracle.isCheckmate()).toBe(true);

      const res = engine.searchFen(fen, {limits: {maxDepth: 2}});
      expect(res.isTerminal).toBe(true);
      expect(res.isAutomaticDraw).toBe(false);
      expect(res.terminalKind).toBe('checkmate');
      expect(res.scoreCp).toBe(-SCORE_MATE);
      expect(res.claimableDraws).toEqual([]);
    }

    // Mate-in-1 available at halfMoveClock = 100: White must find Rd8# instead of settling for draw!
    const mateAt100 = engine.searchFen('6k1/5ppp/8/8/8/8/8/3RK3 w - - 100 60', {
      limits: {maxDepth: 2},
    });
    expect(mateAt100.isTerminal).toBe(false);
    expect(mateAt100.claimableDraws).toContain('fifty_move');
    expect(mateAt100.bestMoveUci).toBe('d1d8');
    expect(mateAt100.mateIn).toBe(1);
    expect(mateAt100.scoreCp).toBe(SCORE_MATE - 1);

    // At halfMoveClock = 149, White STILL wins if mate-in-1 delivers checkmate on move 150!
    const mateOn150 = engine.searchFen('6k1/5ppp/8/8/8/8/8/3RK3 w - - 149 85', {
      limits: {maxDepth: 2},
    });
    expect(mateOn150.isTerminal).toBe(false);
    expect(mateOn150.bestMoveUci).toBe('d1d8');
    expect(mateOn150.mateIn).toBe(1);
    expect(mateOn150.scoreCp).toBe(SCORE_MATE - 1);

    // At halfMoveClock = 150 (already drawn before White moves), it IS an automatic 75-move draw
    const autoAt150 = engine.searchFen('6k1/5ppp/8/8/8/8/8/3RK3 w - - 150 86', {
      limits: {maxDepth: 2},
    });
    expect(autoAt150.isTerminal).toBe(true);
    expect(autoAt150.isAutomaticDraw).toBe(true);
    expect(autoAt150.terminalKind).toBe('draw_seventy_five_move');
    expect(autoAt150.bestMove).toBeNull();
  });

  it('handles quiescence strictly in check (no stand-pat, checkmate detection, clock/checkmate precedence)', () => {
    // 1. Checkmated position inside quiescence -> MUST return exact -SCORE_MATE + ply (never stand-pat!)
    const matedPos = createPositionFromFen(
      'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 150 80',
    );
    const matedScore = quiescenceSearch(
      makeQState(matedPos),
      -SCORE_INFINITE,
      SCORE_INFINITE,
      3,
      0,
    );
    expect(matedScore).toBe(-SCORE_MATE + 3);

    // 2. White in check with winning capture evasion vs losing position: stand-pat forbidden
    const checkPos = createPositionFromFen('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1');
    const qState = makeQState(checkPos);
    const score = quiescenceSearch(qState, -SCORE_INFINITE, SCORE_INFINITE, 2, 0);
    // Stand-pat would be around -500; with legal king capture Kxe2? No, e2 undefended -> White wins rook!
    expect(score).toBeGreaterThan(-50);
    expect(qState.qNodes).toBeGreaterThan(1);

    // 3. In-check position at halfMoveClock = 100 with legal evasion -> drawTainted + SCORE_DRAW
    const checkAt100 = createPositionFromFen('4k3/8/8/8/8/8/4r3/4K3 w - - 100 60');
    const q100 = makeQState(checkAt100);
    expect(quiescenceSearch(q100, -SCORE_INFINITE, SCORE_INFINITE, 1, 0)).toBe(
      SCORE_DRAW,
    );
    expect(q100.drawTainted).toBe(true);
  });

  it('restores board state and preserves last completed iteration when aborted during quiescence', () => {
    const engine = new FirebrandSearchEngine();
    const kiwipeteFen =
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';
    const pos = createPositionFromFen(kiwipeteFen);
    const snapshotBefore = pos.snapshot();

    // Measure depth 1 node count, then force node abort inside quiescence of iteration 2
    const d1 = engine.searchPosition(pos, {
      limits: {maxDepth: 1},
      clearTable: true,
    });
    const nodeRes = engine.searchPosition(pos, {
      limits: {maxDepth: 5, maxNodes: d1.stats.totalNodes + 250},
      clearTable: true,
    });
    expect(nodeRes.stoppedReason).toBe('node_limit');
    expect(nodeRes.completedDepth).toBeGreaterThanOrEqual(1);
    expect(nodeRes.stats.qNodes).toBeGreaterThan(0);
    expect(nodeRes.bestMoveUci).not.toBeNull();
    expect(EnginePosition.snapshotsEqual(snapshotBefore, pos.snapshot())).toBe(true);

    // Abort via external cancellation callback inside quiescence on depth 2
    let cancelNow = false;
    const cancelRes = engine.searchPosition(pos, {
      limits: {maxDepth: 5},
      shouldStop: () => cancelNow,
      onIterationComplete: (p) => {
        if (p.depth === 1) {
          cancelNow = true;
        }
      },
      clearTable: true,
    });
    expect(cancelRes.stoppedReason).toBe('cancelled');
    expect(cancelRes.completedDepth).toBe(1);
    expect(cancelRes.bestMoveUci).not.toBeNull();
    expect(EnginePosition.snapshotsEqual(snapshotBefore, pos.snapshot())).toBe(true);

    // Abort via deterministic injectable clock during iteration 2 quiescence
    let allowTime = true;
    const timeRes = engine.searchPosition(pos, {
      limits: {maxDepth: 5, maxTimeMs: 50},
      nowMs: () => (allowTime ? 0 : 100),
      onIterationComplete: (p) => {
        if (p.depth === 1) {
          allowTime = false;
        }
      },
      clearTable: true,
    });
    expect(timeRes.stoppedReason).toBe('time_limit');
    expect(timeRes.completedDepth).toBe(1);
    expect(timeRes.bestMoveUci).not.toBeNull();
    expect(EnginePosition.snapshotsEqual(snapshotBefore, pos.snapshot())).toBe(true);

    // Verify board restoration directly inside quiescenceSearch on mid-recursion abort
    let calls = 0;
    const qPos = createPositionFromFen(kiwipeteFen);
    const qBefore = qPos.snapshot();
    quiescenceSearch(
      makeQState(qPos, {
        shouldAbort: () => {
          calls += 1;
          return calls >= 25;
        },
        isAborted: () => calls >= 25,
      }),
      -SCORE_INFINITE,
      SCORE_INFINITE,
      0,
      0,
    );
    expect(EnginePosition.snapshotsEqual(qBefore, qPos.snapshot())).toBe(true);
  }, 20_000);

  it('keeps zero-allocation scalar evaluate() bit-for-bit identical to evaluateBreakdown()', () => {
    const fens = [
      CORE_STARTING_FEN,
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
      'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 b - - 0 10',
      '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
      '4k3/pp3p2/2p5/3PP3/3P4/8/PPP5/4K3 b - - 0 20',
      'r2q1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/2KR1B1R w - - 2 10',
    ];
    for (const fen of fens) {
      const pos = createPositionFromFen(fen);
      expect(evaluate(pos)).toBe(evaluateBreakdown(pos).totalSideToMove);
    }
  });

  it('rejects deeper TT entry cutoffs when stored horizon reaches 50-move threshold (Stage 3.2)', () => {
    const rootFen69 = '4k3/8/8/8/8/8/3R4/4K3 w - - 69 50';
    const childFen70 = '4k3/8/8/8/8/3R4/8/4K3 b - - 70 50';
    const childKey = computeZobristKey(createPositionFromFen(childFen70));
    const sampleBlackMove = encodeMove(
      algebraicToSquare('e8'),
      algebraicToSquare('e7'),
      CorePieceType.King,
    );

    // 1. Deep non-mate entry (depth = 30, as if stored at halfMoveClock = 0 where 0+30+16 < 100)
    //    probed at halfMoveClock = 70, effectiveDepth = 4 (70+30+16 = 116 >= 100 -> MUST reject cutoff!).
    const engineDeep = new FirebrandSearchEngine();
    const ttDeep = engineDeep.getTranspositionTable();
    ttDeep.nextGeneration();
    ttDeep.store(childKey.hi, childKey.lo, 30, -999, BoundType.Exact, sampleBlackMove, 1);

    const withDeepTT = engineDeep.searchFen(rootFen69, {
      limits: {maxDepth: 5},
      clearTable: false,
      useTranspositionTable: true,
    });
    const withoutTT = engineDeep.searchFen(rootFen69, {
      limits: {maxDepth: 5},
      useTranspositionTable: false,
    });
    expect(withDeepTT.scoreCp).toBe(withoutTT.scoreCp);
    expect(withDeepTT.bestMoveUci).toBe(withoutTT.bestMoveUci);
    expect(withDeepTT.scoreCp).not.toBe(999);
    // Ordering hint (ttMove) remained accessible without poisoning the score
    expect(withDeepTT.stats.ttHits).toBeGreaterThan(0);

    // 2. Mate score whose remaining plies extend beyond nominal TT depth (e.g. check extension):
    //    stored depth = 6, mate in 31 plies from node -> 70 + 31 + 16 = 117 >= 100 -> MUST reject!
    const engineMate = new FirebrandSearchEngine();
    const ttMate = engineMate.getTranspositionTable();
    ttMate.nextGeneration();
    ttMate.store(
      childKey.hi,
      childKey.lo,
      6,
      -(SCORE_MATE - 32), // at ply=1 -> remainingMatePlies = 31
      BoundType.Exact,
      sampleBlackMove,
      1,
    );
    const withMateTT = engineMate.searchFen(rootFen69, {
      limits: {maxDepth: 5},
      clearTable: false,
      useTranspositionTable: true,
    });
    expect(withMateTT.mateIn).toBeNull();
    expect(withMateTT.scoreCp).toBe(withoutTT.scoreCp);

    // 3. Shallow TT entry at halfMoveClock = 70, depth = 4 (70 + 4 + 16 = 90 < 100) -> cutoff ALLOWED!
    const engineShallow = new FirebrandSearchEngine();
    const ttShallow = engineShallow.getTranspositionTable();
    ttShallow.nextGeneration();
    ttShallow.store(childKey.hi, childKey.lo, 4, -777, BoundType.Exact, sampleBlackMove, 1);
    const withShallowTT = engineShallow.searchFen(rootFen69, {
      limits: {maxDepth: 5},
      clearTable: false,
      useTranspositionTable: true,
    });
    expect(withShallowTT.stats.ttCutoffs).toBeGreaterThan(0);
    expect(withShallowTT.scoreCp).toBe(777);

    // 4. Same shallow depth = 4 entry probed at near-threshold halfMoveClock = 80 (80 + 4 + 16 = 100 >= 100) -> MUST reject!
    const rootFen79 = '4k3/8/8/8/8/8/3R4/4K3 w - - 79 55';
    const withNearThreshTT = engineShallow.searchFen(rootFen79, {
      limits: {maxDepth: 5},
      clearTable: false,
      useTranspositionTable: true,
    });
    const withoutNearThreshTT = engineShallow.searchFen(rootFen79, {
      limits: {maxDepth: 5},
      useTranspositionTable: false,
    });
    expect(withNearThreshTT.scoreCp).toBe(withoutNearThreshTT.scoreCp);
    expect(withNearThreshTT.scoreCp).not.toBe(777);
  });
});
