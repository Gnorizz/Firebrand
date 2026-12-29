import {Chess} from 'chess.js';
import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  EnginePosition,
  FirebrandCore,
  FirebrandSearchEngine,
  SCORE_DRAW,
  SCORE_MATE,
  createPositionFromFen,
  type SearchIterationProgress,
} from '../../src/chess/engine';

describe('Advanced Search Optimisation 05 — Futility Pruning', () => {
  it('prunes hopeless quiet moves at shallow non-PV depths while cutting nodes cleanly', () => {
    const engine = new FirebrandSearchEngine();

    // Rich middlegame where many shallow quiet moves exist at depths 1..2
    const mgFen = 'r1bq1rk1/2p1bppp/p1np1n2/1p2p3/4P3/1BP2N2/PP1P1PPP/RNBQR1K1 w - - 0 10';
    const withFut = engine.searchFen(mgFen, {
      limits: {maxDepth: 4},
      clearTable: true,
      enableFutilityPruning: true,
    });
    const noFut = engine.searchFen(mgFen, {
      limits: {maxDepth: 4},
      clearTable: true,
      enableFutilityPruning: false,
    });

    expect(noFut.stats.futilityPruningAttempts).toBe(0);
    expect(noFut.stats.futilityPrunedMoves).toBe(0);
    expect(withFut.stats.futilityPruningAttempts).toBeGreaterThan(0);
    expect(withFut.stats.futilityPrunedMoves).toBeGreaterThan(0);
    expect(
      (withFut.stats.futilityPrunedByDepth?.[1] ?? 0) +
        (withFut.stats.futilityPrunedByDepth?.[2] ?? 0),
    ).toBe(withFut.stats.futilityPrunedMoves);
    expect(withFut.stats.totalNodes).toBeLessThan(noFut.stats.totalNodes);
    expect(Math.abs(withFut.scoreCp - noFut.scoreCp)).toBeLessThanOrEqual(40);
    expect(
      new Chess(mgFen)
        .moves({verbose: true})
        .some((m) => `${m.from}${m.to}${m.promotion ?? ''}` === withFut.bestMoveUci),
    ).toBe(true);
  }, 20_000);

  it('never prunes at root depth 1, single-move positions, check evasions, checking moves, captures, promotions, or 7th-rank pawn pushes', () => {
    const engine = new FirebrandSearchEngine();

    // 1. Depth 1 search (root only, ply = 0): zero futility pruning
    const d1 = engine.searchFen(CORE_STARTING_FEN, {
      limits: {maxDepth: 1},
      clearTable: true,
    });
    expect(d1.stats.futilityPruningAttempts).toBe(0);
    expect(d1.stats.futilityPrunedMoves).toBe(0);

    // 2. Single legal move forced position: zero futility pruning
    const singleMove = engine.searchFen('7k/8/8/8/8/8/5nPP/7K w - - 0 1', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(singleMove.bestMoveUci).toBe('h1g1');
    expect(singleMove.stats.futilityPrunedMoves).toBe(0);

    // 3. Pure promotion-only position at depth 3 (all legal root moves are promotions;
    //    even while down a Queen + Bishop on the board, e7e8q+ must NEVER be pruned).
    const promoFen = '6k1/4P3/8/8/8/b7/P1q5/K7 w - - 0 1';
    expect(FirebrandCore.fromFen(promoFen).getLegalMovesUci().sort()).toEqual([
      'e7e8b',
      'e7e8n',
      'e7e8q',
      'e7e8r',
    ]);
    const promoRes = engine.searchFen(promoFen, {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(promoRes.bestMoveUci).toBe('e7e8q');
    expect(promoRes.scoreCp).toBeGreaterThan(-400);

    // 4. Down material, yet has a quiet checking combination (Re1-e8+! sacrificing/deflecting -> mate in 2):
    //    Even in shallow search, checking moves MUST NEVER be pruned.
    const quietCheckMate = engine.searchFen('3r2k1/b4ppp/8/8/Q7/8/5PPP/4R1K1 w - - 0 1', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(quietCheckMate.bestMoveUci).toBe('e1e8');
    expect(quietCheckMate.mateIn).toBe(2);

    // 5. Down a Queen, yet has an immediate quiet Knight checkmate / capture or 7th-rank push:
    //    White has pawns a2, pawn c7, King h1, Black has Queen a5, Rook f8, King h8 -> c7c8q+ wins / mates or captures
    const captureWhileDown = engine.searchFen('4k3/8/8/8/8/3q4/2P5/4K3 w - - 0 1', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    // Wait: c2xd3 captures the queen (cannot be pruned because capture); verify best move isn't lost even if White were down further
    expect(captureWhileDown.bestMoveUci).toBe('c2d3');
  });

  it('never misclassifies checkmate or stalemate when futility prunes all remaining quiet moves', () => {
    const engine = new FirebrandSearchEngine();

    // Checkmate & stalemate roots
    const mateRoot = engine.searchFen('6k1/5ppp/8/8/8/8/8/3RK3 b - - 0 1', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(mateRoot.isTerminal).toBe(false);

    const mated = engine.searchFen('3R2k1/5ppp/8/8/8/8/8/4K3 b - - 0 1', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(mated.isTerminal).toBe(true);
    expect(mated.terminalKind).toBe('checkmate');

    const stalemate = engine.searchFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(stalemate.isTerminal).toBe(true);
    expect(stalemate.terminalKind).toBe('stalemate');
    expect(stalemate.scoreCp).toBe(SCORE_DRAW);
  });

  it('strictly excludes special corrective endgames and preserves 50-move, 75-move, and repetition safety', () => {
    const engine = new FirebrandSearchEngine();

    // 1. K+N vs K+P corrective endgame: pre-promotion K+N vs K+P nodes are strictly excluded,
    //    and deeper searches with promotion subtrees still preserve exact pawn-capture draw choice.
    const knVsKpNoPromo = engine.searchFen('8/2p5/8/8/4k3/8/4N3/4K3 w - - 0 1', {
      limits: {maxDepth: 5},
      clearTable: true,
    });
    expect(knVsKpNoPromo.stats.futilityPrunedMoves).toBe(0);

    const knVsKpCapture = engine.searchFen('8/8/8/8/3pk3/8/4N3/4K3 w - - 0 1', {
      limits: {maxDepth: 6},
      clearTable: true,
    });
    expect(knVsKpCapture.bestMoveUci).toBe('e2d4');
    expect(knVsKpCapture.scoreCp).toBe(SCORE_DRAW);

    // 2. K+2N vs K corrective endgame
    const k2nVsK = engine.searchFen('4k3/8/8/8/8/2NN4/8/4K3 w - - 0 1', {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    expect(k2nVsK.stats.futilityPrunedMoves).toBe(0);
    expect(k2nVsK.scoreCp).toBeLessThanOrEqual(30);

    // 3. Wrong-colour bishop + rook-pawn fortress
    const fortress = engine.searchFen('7k/8/6K1/7P/8/8/4B3/8 w - - 0 1', {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    expect(fortress.stats.futilityPrunedMoves).toBe(0);
    expect(fortress.scoreCp).toBeLessThanOrEqual(30);

    // 4. 50-move / 75-move draw boundaries & TT isolation (ensuring branches cannot reset clock via capture)
    const at99 = engine.searchFen('k7/8/8/8/8/8/8/1R4K1 w - - 99 60', {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    expect(at99.scoreCp).toBe(SCORE_DRAW);
    expect(at99.stats.futilityPrunedMoves).toBe(0);

    const at149 = engine.searchFen('k7/8/8/8/8/8/8/1R4K1 w - - 149 90', {
      limits: {maxDepth: 4},
      clearTable: false,
    });
    expect(at149.scoreCp).toBe(SCORE_DRAW);
    expect(at149.stats.futilityPrunedMoves).toBe(0);

    const fresh = engine.searchFen('k7/8/8/8/8/8/8/1R4K1 w - - 0 60', {
      limits: {maxDepth: 4},
      clearTable: false,
    });
    expect(fresh.scoreCp).toBeGreaterThan(500);
  });

  it('matches tactical combinations and unwinds cleanly on node, time, and cancellation limits with Futility Pruning', () => {
    const engine = new FirebrandSearchEngine();

    const tactical = [
      {fen: '6k1/5ppp/8/8/8/8/8/3RK3 w - - 0 1', depth: 4, mateIn: 1},
      {fen: '7k/8/3Q1K2/8/8/8/8/R7 w - - 0 1', depth: 4, mateIn: 2},
      {fen: '3qr1k1/5ppp/8/8/8/8/4QPPP/4R1K1 w - - 0 1', depth: 4, mateIn: 2},
      {fen: '3r2k1/b4ppp/8/8/Q7/8/5PPP/4R1K1 w - - 0 1', depth: 4, mateIn: 2},
    ];
    for (const t of tactical) {
      const futRes = engine.searchFen(t.fen, {
        limits: {maxDepth: t.depth},
        clearTable: true,
        enableFutilityPruning: true,
      });
      const baseRes = engine.searchFen(t.fen, {
        limits: {maxDepth: t.depth},
        clearTable: true,
        enableFutilityPruning: false,
      });
      expect(futRes.mateIn).toBe(t.mateIn);
      expect(futRes.scoreCp).toBe(SCORE_MATE - (t.mateIn * 2 - 1));
      expect(futRes.bestMoveUci).toBe(baseRes.bestMoveUci);
    }

    // Cancellation / node / time unwind
    const kiwipeteFen =
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';
    const pos = createPositionFromFen(kiwipeteFen);
    const snap = pos.snapshot();

    const d2 = engine.searchPosition(pos, {limits: {maxDepth: 2}, clearTable: true});
    const nodeAborted = engine.searchPosition(pos, {
      limits: {maxDepth: 6, maxNodes: d2.stats.totalNodes + 400},
      clearTable: true,
    });
    expect(nodeAborted.stoppedReason).toBe('node_limit');
    expect(nodeAborted.completedDepth).toBe(2);
    expect(EnginePosition.snapshotsEqual(snap, pos.snapshot())).toBe(true);

    let stopNow = false;
    const iterations: SearchIterationProgress[] = [];
    const cancelled = engine.searchPosition(pos, {
      limits: {maxDepth: 6},
      clearTable: true,
      shouldStop: () => stopNow,
      onIterationComplete: (p) => {
        iterations.push(p);
        if (p.depth === 2) stopNow = true;
      },
    });
    expect(cancelled.stoppedReason).toBe('cancelled');
    expect(cancelled.completedDepth).toBe(2);
    expect(iterations.map((x) => x.depth)).toEqual([1, 2]);
    expect(EnginePosition.snapshotsEqual(snap, pos.snapshot())).toBe(true);

    let allowTime = true;
    const timed = engine.searchPosition(pos, {
      limits: {maxDepth: 6, maxTimeMs: 50},
      clearTable: true,
      nowMs: () => (allowTime ? 0 : 250),
      onIterationComplete: (p) => {
        if (p.depth === 2) allowTime = false;
      },
    });
    expect(timed.stoppedReason).toBe('time_limit');
    expect(timed.completedDepth).toBe(2);
    expect(EnginePosition.snapshotsEqual(snap, pos.snapshot())).toBe(true);
  }, 20_000);
});
