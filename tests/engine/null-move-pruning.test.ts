import {Chess} from 'chess.js';
import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  EnginePosition,
  FirebrandCore,
  FirebrandSearchEngine,
  SCORE_DRAW,
  SCORE_MATE,
  computeZobristKey,
  createPositionFromFen,
  makeNullMove,
  unmakeNullMove,
  zobristKeysEqual,
  type SearchIterationProgress,
} from '../../src/chess/engine';

describe('Advanced Search Optimisation 04 — Null-Move Pruning (NMP)', () => {
  it('makes and unmakes null moves reversibly without corrupting board, clocks, en passant, or Zobrist keys', () => {
    // Position with active en passant target, castling rights, and non-zero clocks
    const fen = 'r3k2r/ppp1pppp/8/3pP3/8/8/PPPP1PPP/R3K2R w KQkq d6 14 23';
    const pos = createPositionFromFen(fen);
    const snapBefore = pos.snapshot();
    const keyBefore = computeZobristKey(pos);

    expect(unmakeNullMove(pos)).toBe(false); // Nothing on undo stack yet

    makeNullMove(pos);
    expect(pos.sideToMove).not.toBe(snapBefore.sideToMove);
    expect(pos.enPassantSq).toBe(-1); // EP MUST be cleared on pass
    expect(pos.halfMoveClock).toBe(14); // Synthetic pass must NOT alter halfmove clock
    expect(pos.fullMoveNumber).toBe(23);
    expect(pos.castlingRights).toBe(snapBefore.castlingRights);
    const keyNull = computeZobristKey(pos);
    expect(zobristKeysEqual(keyBefore, keyNull)).toBe(false);

    expect(unmakeNullMove(pos)).toBe(true);
    expect(EnginePosition.snapshotsEqual(snapBefore, pos.snapshot())).toBe(true);
    expect(pos.undoStack.length).toBe(0);
    expect(zobristKeysEqual(keyBefore, computeZobristKey(pos))).toBe(true);
  });

  it('produces real attempts, cutoffs, and verification searches in eligible middlegames and low-phase positions', () => {
    const engine = new FirebrandSearchEngine();

    // Rich middlegame at depth 5: verifies NMP attempts, cutoffs, node savings, and score stability
    const mgFen = 'r1bq1rk1/2p1bppp/p1np1n2/1p2p3/4P3/1BP2N2/PP1P1PPP/RNBQR1K1 w - - 0 10';
    const withNmp = engine.searchFen(mgFen, {
      limits: {maxDepth: 5},
      clearTable: true,
      enableNullMovePruning: true,
    });
    const noNmp = engine.searchFen(mgFen, {
      limits: {maxDepth: 5},
      clearTable: true,
      enableNullMovePruning: false,
    });

    expect(noNmp.stats.nullMoveAttempts).toBe(0);
    expect(noNmp.stats.nullMoveCutoffs).toBe(0);
    expect(withNmp.stats.nullMoveAttempts).toBeGreaterThan(0);
    expect(withNmp.stats.nullMoveCutoffs).toBeGreaterThan(0);
    expect(withNmp.stats.totalNodes).toBeLessThan(noNmp.stats.totalNodes);
    expect(Math.abs(withNmp.scoreCp - noNmp.scoreCp)).toBeLessThanOrEqual(40);
    expect(new Chess(mgFen).moves({verbose: true}).some((m) => `${m.from}${m.to}${m.promotion ?? ''}` === withNmp.bestMoveUci)).toBe(true);

    // Verification search triggers at non-PV nodes with effectiveDepth >= 5 (e.g. root depth 6)
    // and in reduced-material positions (totalPhase <= 6, e.g. K+Q vs K+R)
    const verifyEndgameFen = '3rk3/5ppp/8/8/8/3Q4/5PPP/4K3 w - - 0 1';
    const verifyEndgame = engine.searchFen(verifyEndgameFen, {
      limits: {maxDepth: 5},
      clearTable: true,
      enableNullMovePruning: true,
    });
    expect(verifyEndgame.stats.nullMoveAttempts).toBeGreaterThan(0);
    expect(verifyEndgame.stats.nullMoveVerificationSearches).toBeGreaterThan(0);

    const verifyDepth6 = engine.searchFen('2rr2k1/5ppp/4p3/8/8/4P3/5PPP/2RR2K1 w - - 0 1', {
      limits: {maxDepth: 6},
      clearTable: true,
      enableNullMovePruning: true,
    });
    expect(verifyDepth6.stats.nullMoveCutoffs).toBeGreaterThan(0);
    expect(verifyDepth6.stats.nullMoveVerificationSearches).toBeGreaterThan(0);
  }, 20_000);

  it('does not falsely cut off when passing allows a strong tactical refutation, checkmate threat, or zugzwang', () => {
    const engine = new FirebrandSearchEngine();

    // 1. White is ahead (+100/+200? Or threatening mate), Black cannot safely pass turn because White threatens immediate back-rank mate Rd1-d8#!
    const threatAvoid = engine.searchFen('6k1/5ppp/8/8/8/8/8/3R2K1 b - - 0 1', {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    const after = FirebrandCore.fromFen('6k1/5ppp/8/8/8/8/8/3R2K1 b - - 0 1');
    expect(after.makeUciMove(threatAvoid.bestMoveUci!)).not.toBeNull();
    const reply = engine.searchCore(after, {limits: {maxDepth: 2}});
    expect(reply.mateIn).not.toBe(1);

    // 2. Classic mutual/low-material zugzwang position (K+R+P vs K+R):
    // Trébuchet / mutual pawn zugzwang is excluded or caught cleanly by verification search.
    // Standard zugzwang with minor + rook where verification search catches passing-turn mirage:
    // White: Kg1, Qf3, pawn h2; Black: Kg8, Qf6? Better: White up a pawn in K+Q vs K+Q / K+R vs K+R where moving loses.
    const krZugzwang = engine.searchFen('6k1/6p1/6P1/8/8/8/5R2/6K1 w - - 0 1', {
      limits: {maxDepth: 5},
      clearTable: true,
    });
    const krNoNmp = engine.searchFen('6k1/6p1/6P1/8/8/8/5R2/6K1 w - - 0 1', {
      limits: {maxDepth: 5},
      clearTable: true,
      enableNullMovePruning: false,
    });
    expect(krZugzwang.bestMoveUci).toBe(krNoNmp.bestMoveUci);
    expect(Math.abs(krZugzwang.scoreCp - krNoNmp.scoreCp)).toBeLessThanOrEqual(20);
  });

  it('strictly excludes check positions, single-move roots, pawn-only endings, K+N vs K, K+N vs K+P, K+2N vs K, and wrong-bishop fortresses', () => {
    const engine = new FirebrandSearchEngine();

    // 1. Check position at depth 3: only 3 legal evasions -> child depth = 2 < 3 -> 0 NMP attempts
    const inCheck = engine.searchFen('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(inCheck.stats.nullMoveAttempts).toBe(0);

    // 2. Single legal move forced position at shallow depth -> 0 NMP attempts
    const singleMove = engine.searchFen('7k/8/8/8/8/8/5nPP/7K w - - 0 1', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(singleMove.bestMoveUci).toBe('h1g1');
    expect(singleMove.stats.nullMoveAttempts).toBe(0);

    // 3. Pawn-only ending (high zugzwang sensitivity!) -> 0 NMP attempts even at depth 6
    const pawnOnly = engine.searchFen('4k3/pp3p2/2p5/3PP3/3P4/8/PPP5/4K3 w - - 0 20', {
      limits: {maxDepth: 6},
      clearTable: true,
    });
    expect(pawnOnly.stats.nullMoveAttempts).toBe(0);

    // 4. K+N vs K (automatic insufficient material draw) -> 0 attempts, SCORE_DRAW
    const knVsK = engine.searchFen('4k3/8/8/8/8/8/4N3/4K3 w - - 0 1', {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    expect(knVsK.isTerminal).toBe(true);
    expect(knVsK.scoreCp).toBe(SCORE_DRAW);
    expect(knVsK.stats.nullMoveAttempts).toBe(0);

    // 5. K+N vs K+P -> 0 NMP attempts, safe pawn-capture evaluation intact
    const knVsKp = engine.searchFen('8/8/8/8/3pk3/8/4N3/4K3 w - - 0 1', {
      limits: {maxDepth: 6},
      clearTable: true,
    });
    expect(knVsKp.stats.nullMoveAttempts).toBe(0);

    // 6. K+2N vs K -> 0 NMP attempts, drawish evaluation intact
    const k2nVsK = engine.searchFen('4k3/8/8/8/8/2NN4/8/4K3 w - - 0 1', {
      limits: {maxDepth: 5},
      clearTable: true,
    });
    expect(k2nVsK.stats.nullMoveAttempts).toBe(0);
    expect(k2nVsK.scoreCp).toBeLessThanOrEqual(30);

    // 7. Wrong-colour bishop + rook-pawn fortress -> 0 NMP attempts, fortress score intact
    const fortress = engine.searchFen('7k/8/6K1/7P/8/8/4B3/8 w - - 0 1', {
      limits: {maxDepth: 5},
      clearTable: true,
    });
    expect(fortress.stats.nullMoveAttempts).toBe(0);
    expect(fortress.scoreCp).toBeLessThanOrEqual(30);
  });

  it('preserves 50-move, 75-move, threefold/fivefold repetition safety, and TT draw-context isolation', () => {
    const engine = new FirebrandSearchEngine();

    // 1. Fifty-move & 75-move boundary: NMP must NEVER generate false cutoffs or bypass draw horizons
    const at99 = engine.searchFen('4k3/8/8/8/8/8/R7/4KQ2 w - - 99 60', {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    expect(at99.scoreCp).toBe(SCORE_DRAW);
    expect(at99.stats.nullMoveAttempts).toBe(0);

    const at149 = engine.searchFen('4k3/8/8/8/8/8/R7/4KQ2 w - - 149 90', {
      limits: {maxDepth: 4},
      clearTable: false,
    });
    expect(at149.scoreCp).toBe(SCORE_DRAW);
    expect(at149.stats.nullMoveAttempts).toBe(0);

    // Reuse TT at fresh clock -> must still find winning score cleanly (no TT aliasing!)
    const fresh = engine.searchFen('4k3/8/8/8/8/8/R7/4KQ2 w - - 0 60', {
      limits: {maxDepth: 4},
      clearTable: false,
    });
    expect(fresh.scoreCp).toBeGreaterThan(1000);

    // 2. Threefold / fivefold repetition contexts:
    // Verify a winning side avoids a known game-history cycle and synthetic null moves
    // do not create false repetition draws or taint fresh TT lookups.
    const currentFen = '4k3/8/8/8/8/8/R7/4KQ2 w - - 4 40';
    const historyFens = [
      '4k3/8/8/8/8/8/R7/3KQ3 w - - 0 38',
      '3k4/8/8/8/8/8/R7/3KQ3 b - - 1 38',
      '4k3/8/8/8/8/8/R7/4KQ2 w - - 2 39',
      '3k4/8/8/8/8/8/R7/4KQ2 b - - 3 39',
    ];
    const withRepHistory = engine.searchFen(currentFen, {
      limits: {maxDepth: 4},
      historyFens,
      clearTable: true,
    });
    expect(withRepHistory.scoreCp).toBeGreaterThan(1000);

    const cleanTT = engine.searchFen(currentFen, {
      limits: {maxDepth: 4},
      clearTable: false,
      useTranspositionTable: true,
    });
    const cleanNoTT = engine.searchFen(currentFen, {
      limits: {maxDepth: 4},
      useTranspositionTable: false,
    });
    expect(cleanTT.scoreCp).toBe(cleanNoTT.scoreCp);

    // Fivefold automatic root remains unaffected
    const fivefoldRoot = engine.searchFen(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 16 9',
      {
        limits: {maxDepth: 4},
        historyFens: [
          CORE_STARTING_FEN,
          'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1',
          CORE_STARTING_FEN,
          'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 3 2',
          CORE_STARTING_FEN,
          'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 5 3',
          CORE_STARTING_FEN,
          'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 7 4',
        ],
      },
    );
    expect(fivefoldRoot.isTerminal).toBe(true);
    expect(fivefoldRoot.terminalKind).toBe('draw_fivefold');
  });

  it('matches tactical combinations and unwinds cleanly on node, time, and cancellation limits during NMP', () => {
    const engine = new FirebrandSearchEngine();

    // Tactical check against enableNullMovePruning: false
    const tactical = [
      {fen: '6k1/5ppp/8/8/8/8/8/3RK3 w - - 0 1', depth: 4, mateIn: 1},
      {fen: '7k/8/3Q1K2/8/8/8/8/R7 w - - 0 1', depth: 4, mateIn: 2},
      {fen: '3qr1k1/5ppp/8/8/8/8/4QPPP/4R1K1 w - - 0 1', depth: 4, mateIn: 2},
      {fen: '3r2k1/b4ppp/8/8/Q7/8/5PPP/4R1K1 w - - 0 1', depth: 4, mateIn: 2},
    ];
    for (const t of tactical) {
      const nmpRes = engine.searchFen(t.fen, {
        limits: {maxDepth: t.depth},
        clearTable: true,
        enableNullMovePruning: true,
      });
      const baseRes = engine.searchFen(t.fen, {
        limits: {maxDepth: t.depth},
        clearTable: true,
        enableNullMovePruning: false,
      });
      expect(nmpRes.mateIn).toBe(t.mateIn);
      expect(nmpRes.scoreCp).toBe(SCORE_MATE - (t.mateIn * 2 - 1));
      expect(nmpRes.bestMoveUci).toBe(baseRes.bestMoveUci);
    }

    // Cancellation / node / time unwind during NMP
    const kiwipeteFen =
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';
    const pos = createPositionFromFen(kiwipeteFen);
    const snap = pos.snapshot();

    const d2 = engine.searchPosition(pos, {limits: {maxDepth: 2}, clearTable: true});
    const nodeAborted = engine.searchPosition(pos, {
      limits: {maxDepth: 6, maxNodes: d2.stats.totalNodes + 500},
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
  }, 25_000);
});
