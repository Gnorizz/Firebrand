import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  EnginePosition,
  FirebrandCore,
  FirebrandSearchEngine,
  SCORE_DRAW,
  SCORE_MATE,
  createPositionFromFen,
  searchPosition,
  type SearchIterationProgress,
} from '../../src/chess/engine';

describe('Negamax search, iterative deepening, tactics, draws, and limits', () => {
  it('finds forced mate in 1 for both White and Black', () => {
    const engine = new FirebrandSearchEngine();

    // Classic back-rank mate in 1: Rd1-d8#
    const whiteMate1 = engine.searchFen(
      '6k1/5ppp/8/8/8/8/8/3RK3 w - - 0 1',
      {limits: {maxDepth: 3}},
    );
    expect(whiteMate1.bestMoveUci).toBe('d1d8');
    expect(whiteMate1.mateIn).toBe(1);
    expect(whiteMate1.scoreCp).toBe(SCORE_MATE - 1);

    // Fool's Mate finish for Black: Qd8-h4#
    const blackMate1 = engine.searchFen(
      'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2',
      {limits: {maxDepth: 3}},
    );
    expect(blackMate1.bestMoveUci).toBe('d8h4');
    expect(blackMate1.mateIn).toBe(1);
    expect(blackMate1.scoreCp).toBe(SCORE_MATE - 1);
  });

  it('finds forced mate in 2', () => {
    const engine = new FirebrandSearchEngine();

    // White: Kf6, Qd6, Ra1; Black: Kh8.
    // No mate in 1 exists; forced mates in 2 include 1. Rh1+ Kg8 2. Qd8# and 1. Qf8+ Kh7 2. Qg7#.
    const mate2 = engine.searchFen('7k/8/3Q1K2/8/8/8/8/R7 w - - 0 1', {
      limits: {maxDepth: 4},
    });
    expect(mate2.mateIn).toBe(2);
    expect(mate2.scoreCp).toBe(SCORE_MATE - 3);
    expect(mate2.bestMoveUci).not.toBeNull();
    const afterWhite1 = FirebrandCore.fromFen('7k/8/3Q1K2/8/8/8/8/R7 w - - 0 1');
    expect(afterWhite1.makeUciMove(mate2.bestMoveUci!)).not.toBeNull();
    const blackReplies = afterWhite1.getLegalMovesUci();
    expect(blackReplies.length).toBeGreaterThan(0);
    for (const reply of blackReplies) {
      const next = afterWhite1.clone();
      expect(next.makeUciMove(reply)).not.toBeNull();
      const white2 = engine.searchCore(next, {limits: {maxDepth: 2}});
      expect(white2.mateIn).toBe(1);
    }
  });

  it('distinguishes mate-in-1 from slower mates and avoids immediate checkmate', () => {
    const engine = new FirebrandSearchEngine();

    // White: Kb6, Qd1, Rb1; Black: Ka8.
    // Unique mate in 1: 1. Qd8# (d1d8). Slower mates exist (e.g. 1. Qd5+ Kb8 2. Qd8#).
    const chooseFastest = engine.searchFen('k7/8/1K6/8/8/8/8/1R1Q4 w - - 0 1', {
      limits: {maxDepth: 4},
    });
    expect(chooseFastest.bestMoveUci).toBe('d1d8');
    expect(chooseFastest.mateIn).toBe(1);
    expect(chooseFastest.scoreCp).toBe(SCORE_MATE - 1);

    // White threatens Rd8#; Black must create luft (e.g. h6/g6/f6) or defend d8.
    const avoidMate = engine.searchFen('6k1/5ppp/8/8/8/8/8/3R2K1 b - - 0 1', {
      limits: {maxDepth: 3},
    });
    expect(avoidMate.bestMoveUci).not.toBeNull();
    const after = FirebrandCore.fromFen('6k1/5ppp/8/8/8/8/8/3R2K1 b - - 0 1');
    expect(after.makeUciMove(avoidMate.bestMoveUci!)).not.toBeNull();
    const reply = engine.searchCore(after, {limits: {maxDepth: 2}});
    expect(reply.mateIn).not.toBe(1);
  });

  it('uses quiescence search to capture winning material and handle checks safely', () => {
    const engine = new FirebrandSearchEngine();

    // Free Black queen on d5 — White must win it decisively
    const freeQueen = engine.searchFen(
      '4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1',
      {limits: {maxDepth: 2}},
    );
    expect(freeQueen.bestMoveUci).toBe('d1d5');
    // White wins the queen and is left up a full rook (~525 cp EG + PST/activity)
    expect(freeQueen.scoreCp).toBeGreaterThan(450);

    // Horizon / recapture trap: White pawn takes hanging rook, or queen captures defended piece.
    // White king is IN CHECK at leaf -> quiescence MUST generate legal evasions (never stand pat!)
    const inCheckSearch = engine.searchFen(
      '4k3/8/8/8/8/8/4r3/4K3 w - - 0 1',
      {limits: {maxDepth: 2}},
    );
    expect(inCheckSearch.bestMoveUci).not.toBeNull();
    const legalUcis = FirebrandCore.fromFen(
      '4k3/8/8/8/8/8/4r3/4K3 w - - 0 1',
    ).getLegalMovesUci();
    expect(legalUcis).toContain(inCheckSearch.bestMoveUci);
  });

  it('detects terminal positions (checkmate, stalemate, insufficient material, 50-move, threefold)', () => {
    const engine = new FirebrandSearchEngine();

    // Checkmated root
    const mated = engine.searchFen(
      'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3',
      {limits: {maxDepth: 3}},
    );
    expect(mated.isTerminal).toBe(true);
    expect(mated.terminalKind).toBe('checkmate');
    expect(mated.bestMove).toBeNull();
    expect(mated.scoreCp).toBe(-SCORE_MATE);
    expect(mated.stoppedReason).toBe('no_legal_moves');

    // Stalemated root
    const stalemate = engine.searchFen('7k/5K2/6Q1/8/8/8/8/8 b - - 0 1', {
      limits: {maxDepth: 3},
    });
    expect(stalemate.isTerminal).toBe(true);
    expect(stalemate.terminalKind).toBe('stalemate');
    expect(stalemate.bestMove).toBeNull();
    expect(stalemate.scoreCp).toBe(SCORE_DRAW);

    // Insufficient material root
    const insuff = engine.searchFen('4k3/8/8/8/8/8/4B3/4K3 w - - 0 1', {
      limits: {maxDepth: 3},
    });
    expect(insuff.isTerminal).toBe(true);
    expect(insuff.terminalKind).toBe('draw_insufficient');
    expect(insuff.scoreCp).toBe(SCORE_DRAW);

    // Claimable 50-move rule root (100 <= halfMoveClock < 150): NOT automatic terminal
    const fifty = engine.searchFen('4k3/8/8/8/8/8/3R4/4K3 w - - 100 75', {
      limits: {maxDepth: 3},
    });
    expect(fifty.isTerminal).toBe(false);
    expect(fifty.isAutomaticDraw).toBe(false);
    expect(fifty.claimableDraws).toContain('fifty_move');
    expect(fifty.bestMoveUci).not.toBeNull();
    expect(fifty.scoreCp).toBe(SCORE_DRAW);

    // Automatic 75-move rule root (halfMoveClock >= 150): terminal automatic draw
    const seventyFive = engine.searchFen('4k3/8/8/8/8/8/3R4/4K3 w - - 150 100', {
      limits: {maxDepth: 3},
    });
    expect(seventyFive.isTerminal).toBe(true);
    expect(seventyFive.isAutomaticDraw).toBe(true);
    expect(seventyFive.terminalKind).toBe('draw_seventy_five_move');
    expect(seventyFive.scoreCp).toBe(SCORE_DRAW);

    // Claimable threefold repetition via supplied game history FENs: NOT automatic terminal
    const startFen = CORE_STARTING_FEN;
    const repeatHistory = [
      startFen,
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1',
      'rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 2 2',
      'rnbqkb1r/pppppppp/5n2/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 3 2',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 4 3', // 2nd occurrence
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 5 3',
      'rnbqkb1r/pppppppp/5n2/8/8/5N2/PPPPPPPP/RNBQKB1R w KQkq - 6 4',
      'rnbqkb1r/pppppppp/5n2/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 7 4',
    ];
    const threefold = engine.searchFen(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 8 5',
      {limits: {maxDepth: 2}, historyFens: repeatHistory},
    );
    expect(threefold.isTerminal).toBe(false);
    expect(threefold.isAutomaticDraw).toBe(false);
    expect(threefold.claimableDraws).toContain('threefold_repetition');
    expect(threefold.bestMoveUci).not.toBeNull();
  });

  it('runs iterative deepening, reports completed iterations, and preserves last valid result on cancel/node/time limits', () => {
    const pos = createPositionFromFen(CORE_STARTING_FEN);
    const before = pos.snapshot();
    const completed: SearchIterationProgress[] = [];

    const result = searchPosition(pos, {
      limits: {maxDepth: 3},
      onIterationComplete: (p) => completed.push(p),
    });

    expect(completed.map((c) => c.depth)).toEqual([1, 2, 3]);
    expect(result.completedDepth).toBe(3);
    expect(result.bestMoveUci).not.toBeNull();
    expect(result.pvUci.length).toBeGreaterThanOrEqual(1);
    expect(result.stats.totalNodes).toBe(result.stats.nodes + result.stats.qNodes);
    expect(result.stoppedReason).toBe('depth_limit');
    // Caller's position must remain untouched
    expect(EnginePosition.snapshotsEqual(before, pos.snapshot())).toBe(true);

    // Abort during iteration 2 via shouldStop -> MUST preserve completed depth 1 result
    let allowSearch = true;
    const cancelled = searchPosition(pos, {
      limits: {maxDepth: 5},
      shouldStop: () => !allowSearch,
      onIterationComplete: (p) => {
        if (p.depth === 1) {
          allowSearch = false;
        }
      },
    });
    expect(cancelled.completedDepth).toBe(1);
    expect(cancelled.bestMoveUci).not.toBeNull();
    expect(cancelled.pvUci.length).toBeGreaterThanOrEqual(1);
    expect(cancelled.stoppedReason).toBe('cancelled');

    // Injectable deterministic clock time limit
    let fakeTime = 0;
    const timed = searchPosition(pos, {
      limits: {maxDepth: 8, maxTimeMs: 100},
      nowMs: () => {
        fakeTime += 40;
        return fakeTime;
      },
    });
    expect(timed.completedDepth).toBeGreaterThanOrEqual(1);
    expect(timed.bestMoveUci).not.toBeNull();
    expect(timed.stoppedReason).toBe('time_limit');

    // Node limit
    const nodeLimited = searchPosition(pos, {
      limits: {maxDepth: 8, maxNodes: 800},
    });
    expect(nodeLimited.bestMoveUci).not.toBeNull();
    expect(nodeLimited.stoppedReason).toBe('node_limit');
  });

  it('avoids drawing by repetition inside the search tree when winning', () => {
    const engine = new FirebrandSearchEngine();
    // White is up a full queen and rook; repeating a prior position would score 0 (draw).
    const currentFen = '4k3/8/8/8/8/8/R7/4KQ2 w - - 4 40';
    const historyFens = [
      '4k3/8/8/8/8/8/R7/3KQ3 w - - 0 38',
      '3k4/8/8/8/8/8/R7/3KQ3 b - - 1 38',
      '4k3/8/8/8/8/8/R7/4KQ2 w - - 2 39', // would repeat if White returns here via search
      '3k4/8/8/8/8/8/R7/4KQ2 b - - 3 39',
    ];
    const res = engine.searchFen(currentFen, {
      limits: {maxDepth: 3},
      historyFens,
    });
    expect(res.bestMoveUci).not.toBeNull();
    expect(res.scoreCp).toBeGreaterThan(500);
  });

  it(
    'produces reproducible benchmark metrics across documented positions',
    () => {
      const engine = new FirebrandSearchEngine();
      const benchmarks: Array<{name: string; fen: string; depth: number}> = [
        {name: 'startpos', fen: CORE_STARTING_FEN, depth: 4},
        {
          name: 'kiwipete',
          fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
          depth: 3,
        },
        {
          name: 'middlegame',
          fen: 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10',
          depth: 3,
        },
      ];

      for (const bench of benchmarks) {
        const res = engine.searchFen(bench.fen, {
          limits: {maxDepth: bench.depth},
          clearTable: true,
        });
        expect(res.completedDepth).toBe(bench.depth);
        expect(res.bestMoveUci).not.toBeNull();
        expect(res.stats.nodes).toBeGreaterThan(0);
        expect(res.stats.ttStores).toBeGreaterThan(0);

        const legal = FirebrandCore.fromFen(bench.fen).getLegalMovesUci();
        expect(legal).toContain(res.bestMoveUci);
      }
    },
    30_000,
  );
});
