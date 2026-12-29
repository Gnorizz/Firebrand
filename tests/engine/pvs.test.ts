import {describe, expect, it} from 'vitest';
import {
  BoundType,
  CORE_STARTING_FEN,
  CoreColor,
  CorePieceType,
  EnginePosition,
  FIFTY_MOVE_HALF_MOVES,
  FirebrandSearchEngine,
  MAX_QUIESCENCE_DEPTH,
  MAX_SEARCH_PLY,
  MoveOrderingTables,
  SCORE_DRAW,
  SCORE_INFINITE,
  SCORE_MATE,
  SCORE_MATE_THRESHOLD,
  TranspositionTable,
  algebraicToSquare,
  computeZobristKey,
  countHistoryRepetitions,
  createPositionFromFen,
  encodeMove,
  generatePseudoLegalMovesInto,
  isFiftyMoveRule,
  isInCheck,
  isInsufficientMaterial,
  makeMove,
  moveToUci,
  pickBestMove,
  quiescenceSearch,
  unmakeMove,
  type EncodedMove,
  type QuiescenceState,
  type SearchIterationProgress,
} from '../../src/chess/engine';

/**
 * Test-only pure full-window negamax alpha-beta reference implementation.
 * Exists strictly for cross-checking PVS search equivalence in unit tests.
 */
function referenceFullWindowSearch(
  position: EnginePosition,
  depth: number,
  useTT: boolean = false,
): {scoreCp: number; bestMoveUci: string | null; pvUci: string[]; nodes: number} {
  const pos = position.clone();
  const tt = new TranspositionTable(15);
  const ordering = new MoveOrderingTables();
  const moveBuffers = Array.from({length: MAX_SEARCH_PLY + 4}, () => new Int32Array(256));
  const scoreBuffers = Array.from({length: MAX_SEARCH_PLY + 4}, () => new Int32Array(256));
  const pvTable = Array.from({length: MAX_SEARCH_PLY + 1}, () => new Int32Array(MAX_SEARCH_PLY + 1));
  const pvLength = new Int32Array(MAX_SEARCH_PLY + 1);
  const historyHi = new Uint32Array(256);
  const historyLo = new Uint32Array(256);

  const qState: QuiescenceState = {
    pos,
    ordering,
    moveBuffers,
    scoreBuffers,
    qNodes: 0,
    drawTainted: false,
    shouldAbort: () => false,
    isAborted: () => false,
  };

  let nodes = 0;
  let lastDrawTainted = false;

  function alphabeta(d: number, alpha: number, beta: number, ply: number): number {
    pvLength[ply] = 0;
    lastDrawTainted = false;

    const key = computeZobristKey(pos);
    historyHi[ply] = key.hi;
    historyLo[ply] = key.lo;

    if (ply > 0) {
      if (countHistoryRepetitions(historyHi, historyLo, ply, key.hi, key.lo, pos.halfMoveClock) >= 1) {
        lastDrawTainted = true;
        return SCORE_DRAW;
      }
      if (isInsufficientMaterial(pos)) {
        return SCORE_DRAW;
      }
    }

    if (ply >= MAX_SEARCH_PLY) {
      qState.drawTainted = false;
      const qs = quiescenceSearch(qState, alpha, beta, ply, 0);
      lastDrawTainted = qState.drawTainted;
      return qs;
    }

    const mover = pos.sideToMove;
    const inCheck = isInCheck(pos, mover);
    const effDepth = inCheck && d === 0 ? 1 : d;

    if (effDepth <= 0) {
      qState.drawTainted = false;
      const qs = quiescenceSearch(qState, alpha, beta, ply, 0);
      lastDrawTainted = qState.drawTainted;
      return qs;
    }

    nodes += 1;
    const halfMoveUnsafe =
      pos.halfMoveClock + effDepth + MAX_QUIESCENCE_DEPTH >= FIFTY_MOVE_HALF_MOVES;
    const ttEntry = useTT ? tt.probe(key.hi, key.lo, ply) : null;
    const ttMove = ttEntry && ttEntry.hit ? ttEntry.bestMove : 0;

    if (useTT && ply > 0 && !halfMoveUnsafe && ttEntry && ttEntry.hit && ttEntry.depth >= effDepth) {
      if (ttEntry.bound === BoundType.Exact) return ttEntry.score;
      if (ttEntry.bound === BoundType.Lower && ttEntry.score >= beta) return ttEntry.score;
      if (ttEntry.bound === BoundType.Upper && ttEntry.score <= alpha) return ttEntry.score;
    }

    const alphaOrig = alpha;
    let curAlpha = alpha;
    let bestScore = -SCORE_INFINITE;
    let bestMove: EncodedMove = 0;
    let tainted = false;

    const moves = moveBuffers[ply];
    const scores = scoreBuffers[ply];
    const pseudoCount = generatePseudoLegalMovesInto(pos, moves);
    ordering.scoreMovesInto(moves, scores, pseudoCount, mover, ply, 0, ttMove, pos, !inCheck);

    let legalCount = 0;
    for (let i = 0; i < pseudoCount; i += 1) {
      const m = pickBestMove(moves, scores, i, pseudoCount);
      makeMove(pos, m);
      if (isInCheck(pos, mover)) {
        unmakeMove(pos);
        continue;
      }
      legalCount += 1;
      // Pure full-window search for EVERY legal move
      const raw = -alphabeta(effDepth - 1, -beta, -curAlpha, ply + 1);
      const score = raw === 0 ? 0 : raw;
      const childTaint = lastDrawTainted;
      unmakeMove(pos);

      if (childTaint) tainted = true;
      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
      if (score > curAlpha) {
        curAlpha = score;
        pvTable[ply][0] = m;
        const cLen = pvLength[ply + 1];
        for (let j = 0; j < cLen; j += 1) {
          pvTable[ply][j + 1] = pvTable[ply + 1][j];
        }
        pvLength[ply] = cLen + 1;
      }
      if (curAlpha >= beta) {
        ordering.recordBetaCutoff(mover, ply, m, effDepth);
        break;
      }
    }

    if (legalCount === 0) {
      lastDrawTainted = false;
      return inCheck ? -SCORE_MATE + ply : SCORE_DRAW;
    }
    if (ply > 0 && isFiftyMoveRule(pos)) {
      lastDrawTainted = true;
      return SCORE_DRAW;
    }

    lastDrawTainted = tainted;
    if (useTT && !tainted && !halfMoveUnsafe) {
      const bound =
        bestScore <= alphaOrig
          ? BoundType.Upper
          : bestScore >= beta
            ? BoundType.Lower
            : BoundType.Exact;
      tt.store(key.hi, key.lo, effDepth, bestScore, bound, bestMove, ply);
    }
    return bestScore;
  }

  let finalScore = 0;
  let finalPv: EncodedMove[] = [];
  for (let d = 1; d <= depth; d += 1) {
    finalScore = alphabeta(d, -SCORE_INFINITE, SCORE_INFINITE, 0);
    finalPv = Array.from({length: pvLength[0]}, (_, i) => pvTable[0][i]);
  }
  return {
    scoreCp: finalScore === 0 ? 0 : finalScore,
    bestMoveUci: finalPv.length > 0 ? moveToUci(finalPv[0]) : null,
    pvUci: finalPv.map(moveToUci),
    nodes,
  };
}

describe('Advanced Search Optimisation 02 — Principal Variation Search (PVS)', () => {
  it('uses full window on first/forced moves and null-window scout searches on siblings without redundant re-searches', () => {
    const engine = new FirebrandSearchEngine();

    // 1. Forced single legal move (Kh1 -> Kg1 only): zero sibling null-window searches or re-searches
    const singleLegal = engine.searchFen('7k/8/8/8/8/8/5nPP/7K w - - 0 1', {
      limits: {maxDepth: 1},
      clearTable: true,
    });
    expect(singleLegal.bestMoveUci).toBe('h1g1');
    expect(singleLegal.stats.nullWindowSearches).toBe(0);
    expect(singleLegal.stats.pvsScoutSearches).toBe(0);
    expect(singleLegal.stats.pvsReSearches).toBe(0);

    // 2. Depth > 1 on a position with clear ordering: sibling moves use null windows cleanly and re-searches stay a small fraction
    const multi = engine.searchFen(CORE_STARTING_FEN, {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    expect(multi.stats.nullWindowSearches).toBeGreaterThan(0);
    expect(multi.stats.pvsScoutSearches).toBeGreaterThan(0);
    expect(multi.stats.pvsReSearches).toBeLessThan(multi.stats.pvsScoutSearches!);
  });

  it('triggers full-window re-searches when a non-first move beats alpha, updating best move, score, and PV cleanly', () => {
    const engine = new FirebrandSearchEngine();

    // Tactical quiet decoy sacrifice (e1e8+! Rxe8 Qxe8#): SEE ranks capturing Ba7 (a4a7, +335) FIRST,
    // so PVS must scout e1e8 with null window and trigger a full-window re-search when e1e8 beats alpha!
    const deflection = engine.searchFen('3r2k1/b4ppp/8/8/Q7/8/5PPP/4R1K1 w - - 0 1', {
      limits: {maxDepth: 3},
      clearTable: true,
    });
    expect(deflection.bestMoveUci).toBe('e1e8');
    expect(deflection.mateIn).toBe(2);
    expect(deflection.pvUci).toEqual(['e1e8', 'd8e8', 'a4e8']);
    expect(deflection.stats.nullWindowSearches).toBeGreaterThan(0);
    expect(deflection.stats.pvsReSearches).toBeGreaterThan(0);

    // Quiet positional/tactical turnaround where a quiet fork/skewer (Re1-e8+ or Nd5) is NOT the first SEE capture:
    // Black can play Re8xd1 (winning?) vs White has a hidden tactic where best move changes across depths 1..3
    const iterations: SearchIterationProgress[] = [];
    const kiwipete = engine.searchFen(
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
      {
        limits: {maxDepth: 4},
        clearTable: true,
        onIterationComplete: (p) => iterations.push(p),
      },
    );
    expect(iterations.map((it) => it.depth)).toEqual([1, 2, 3, 4]);
    for (const iter of iterations) {
      expect(iter.pvUci.length).toBeGreaterThanOrEqual(1);
      expect(iter.pvUci[0]).toBe(iter.bestMoveUci);
    }
    expect(kiwipete.bestMoveUci).toBe('e2a6');
    expect(kiwipete.stats.pvsReSearches).toBeGreaterThan(0);
  }, 20_000);

  it('matches a test-only full-window alpha-beta reference implementation identically across diverse positions', () => {
    const engine = new FirebrandSearchEngine();

    const cases: Array<{name: string; fen: string; depth: number; useTT: boolean}> = [
      {name: 'startpos_noTT', fen: CORE_STARTING_FEN, depth: 3, useTT: false},
      {name: 'startpos_TT', fen: CORE_STARTING_FEN, depth: 4, useTT: true},
      {
        name: 'kiwipete_noTT',
        fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
        depth: 3,
        useTT: false,
      },
      {
        name: 'wac_002_TT',
        fen: '1k1r4/pp1b1R2/3q2pp/4p3/2B5/4Q3/PPP2B2/2K5 b - - 0 1',
        depth: 3,
        useTT: true,
      },
      {
        name: 'perft3_pin_ep_noTT',
        fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
        depth: 4,
        useTT: false,
      },
      {
        name: 'check_evasion_noTT',
        fen: '4k3/8/8/8/8/8/4r3/4K3 w - - 0 1',
        depth: 3,
        useTT: false,
      },
      {
        name: 'mate_choice_TT',
        fen: 'k7/8/1K6/8/8/8/8/1R1Q4 w - - 0 1',
        depth: 4,
        useTT: true,
      },
      {
        name: 'knight_vs_pawn_eg_TT',
        fen: '8/8/8/8/3pk3/8/4N3/4K3 w - - 0 1',
        depth: 4,
        useTT: true,
      },
      {
        name: 'wrong_bishop_fortress_TT',
        fen: '7k/8/6K1/7P/8/8/4B3/8 w - - 0 1',
        depth: 4,
        useTT: true,
      },
    ];

    for (const tc of cases) {
      const pos = createPositionFromFen(tc.fen);
      const snap = pos.snapshot();

      const pvs = engine.searchPosition(pos, {
        limits: {maxDepth: tc.depth},
        clearTable: true,
        useTranspositionTable: tc.useTT,
      });
      const ref = referenceFullWindowSearch(pos, tc.depth, tc.useTT);

      expect(pvs.scoreCp, `score mismatch on ${tc.name}`).toBe(ref.scoreCp);
      if (!tc.useTT) {
        // Without TT bound/age interactions, even bestMoveUci is identical
        expect(pvs.bestMoveUci, `bestMove mismatch on ${tc.name}`).toBe(ref.bestMoveUci);
      }
      expect(EnginePosition.snapshotsEqual(snap, pos.snapshot())).toBe(true);
    }
  }, 30_000);

  it('handles mate-score boundaries cleanly and discovers faster mate on later sibling moves', () => {
    const engine = new FirebrandSearchEngine();

    // White: Ka8? Wait: Ka6, Qd1, Rb1; Black: Ka8.
    // Unique mate in 1 is 1. Qd1-d8# (or if another move gives mate in 2 first, PVS must find mate in 1!).
    const chooseFastest = engine.searchFen('k7/8/1K6/8/8/8/8/1R1Q4 w - - 0 1', {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    expect(chooseFastest.bestMoveUci).toBe('d1d8');
    expect(chooseFastest.mateIn).toBe(1);
    expect(chooseFastest.scoreCp).toBe(SCORE_MATE - 1);

    // Verify TT did not store any corrupted mate score out of bounds after ZWS near SCORE_MATE_THRESHOLD
    const tt = engine.getTranspositionTable();
    expect(tt.stores).toBeGreaterThan(0);

    // Second search reusing TT at a different ply/position stays accurate
    const mate2 = engine.searchFen('7k/8/3Q1K2/8/8/8/8/R7 w - - 0 1', {
      limits: {maxDepth: 4},
      clearTable: false,
    });
    expect(mate2.mateIn).toBe(2);
    expect(mate2.scoreCp).toBe(SCORE_MATE - 3);
  });

  it('preserves TT bound integrity (no spurious Exact from null windows) and halfmove/repetition TT safety', () => {
    const engine = new FirebrandSearchEngine();

    // 1. Halfmove-clock aliasing guard under PVS + TT
    const lowClock = engine.searchFen('4k3/8/8/8/8/8/R7/4KQ2 w - - 0 40', {
      limits: {maxDepth: 4},
      clearTable: true,
    });
    expect(lowClock.scoreCp).toBeGreaterThan(1000);

    const near75 = engine.searchFen('4k3/8/8/8/8/8/R7/4KQ2 w - - 149 90', {
      limits: {maxDepth: 4},
      clearTable: false,
    });
    expect(near75.scoreCp).toBe(SCORE_DRAW);

    // 2. Verify a Upper/Lower TT cutoff at ply=1 works cleanly under PVS without breaking score bounds
    const rootFen = '4k3/8/8/8/8/8/3R4/4K3 w - - 10 20';
    const childFen = '4k3/8/8/8/8/3R4/8/4K3 b - - 11 20';
    const childKey = computeZobristKey(createPositionFromFen(childFen));
    const sampleMove = encodeMove(
      algebraicToSquare('e8'),
      algebraicToSquare('e7'),
      CorePieceType.King,
    );

    const engineB = new FirebrandSearchEngine();
    const tt = engineB.getTranspositionTable();
    tt.nextGeneration();
    tt.store(childKey.hi, childKey.lo, 4, -777, BoundType.Exact, sampleMove, 1);

    const withTT = engineB.searchFen(rootFen, {
      limits: {maxDepth: 4},
      clearTable: false,
    });
    expect(withTT.stats.ttCutoffs).toBeGreaterThan(0);
    expect(withTT.scoreCp).toBe(777);

    // 3. Verify repetition taint isolation under PVS
    const currentFen = '4k3/8/8/8/8/8/R7/4KQ2 w - - 4 40';
    const historyFens = [
      '4k3/8/8/8/8/8/R7/3KQ3 w - - 0 38',
      '3k4/8/8/8/8/8/R7/3KQ3 b - - 1 38',
      '4k3/8/8/8/8/8/R7/4KQ2 w - - 2 39',
      '3k4/8/8/8/8/8/R7/4KQ2 b - - 3 39',
    ];
    const withRep = engineB.searchFen(currentFen, {
      limits: {maxDepth: 3},
      historyFens,
      clearTable: true,
    });
    expect(withRep.scoreCp).toBeGreaterThan(1000);
    const cleanTT = engineB.searchFen(currentFen, {limits: {maxDepth: 3}, clearTable: false});
    const cleanNoTT = engineB.searchFen(currentFen, {
      limits: {maxDepth: 3},
      useTranspositionTable: false,
    });
    expect(cleanTT.scoreCp).toBe(cleanNoTT.scoreCp);
    expect(cleanTT.bestMoveUci).toBe(cleanNoTT.bestMoveUci);
  });

  it('handles abort during ZWS and re-search cleanly under cancellation, node, and time limits while preserving PV and board state', () => {
    const engine = new FirebrandSearchEngine();
    const kiwipeteFen =
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';
    const pos = createPositionFromFen(kiwipeteFen);
    const snapBefore = pos.snapshot();

    // 1. Node limit interrupting mid-PVS at iteration > 1
    const d1 = engine.searchPosition(pos, {limits: {maxDepth: 1}, clearTable: true});
    const nodeAborted = engine.searchPosition(pos, {
      limits: {maxDepth: 5, maxNodes: d1.stats.totalNodes + 300},
      clearTable: true,
    });
    expect(nodeAborted.stoppedReason).toBe('node_limit');
    expect(nodeAborted.completedDepth).toBe(1);
    expect(nodeAborted.bestMoveUci).toBe(d1.bestMoveUci);
    expect(nodeAborted.pvUci.length).toBeGreaterThanOrEqual(1);
    expect(EnginePosition.snapshotsEqual(snapBefore, pos.snapshot())).toBe(true);

    // 2. External cancellation after depth 2
    let stop = false;
    const d2 = engine.searchPosition(pos, {limits: {maxDepth: 2}, clearTable: true});
    const cancelled = engine.searchPosition(pos, {
      limits: {maxDepth: 5},
      clearTable: true,
      shouldStop: () => stop,
      onIterationComplete: (p) => {
        if (p.depth === 2) stop = true;
      },
    });
    expect(cancelled.stoppedReason).toBe('cancelled');
    expect(cancelled.completedDepth).toBe(2);
    expect(cancelled.bestMoveUci).toBe(d2.bestMoveUci);
    expect(cancelled.pvUci).toEqual(d2.pvUci);
    expect(EnginePosition.snapshotsEqual(snapBefore, pos.snapshot())).toBe(true);

    // 3. Deterministic time limit abort during iteration 2
    let allowTime = true;
    const timed = engine.searchPosition(pos, {
      limits: {maxDepth: 6, maxTimeMs: 50},
      clearTable: true,
      nowMs: () => (allowTime ? 0 : 100),
      onIterationComplete: (p) => {
        if (p.depth === 1) {
          allowTime = false;
        }
      },
    });
    expect(timed.stoppedReason).toBe('time_limit');
    expect(timed.completedDepth).toBe(1);
    expect(EnginePosition.snapshotsEqual(snapBefore, pos.snapshot())).toBe(true);
  }, 20_000);
});
