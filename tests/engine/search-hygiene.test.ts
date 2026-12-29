import {describe, expect, it} from 'vitest';
import {
  BoundType,
  CORE_STARTING_FEN,
  CorePieceType,
  STATIC_EVAL_NONE,
  TranspositionTable,
  algebraicToSquare,
  cloneEvalWeights,
  computeZobristKey,
  createHandcraftedEvaluator,
  createPositionFromFen,
  defaultEvaluator,
  encodeMove,
  generateLegalMoves,
  getEffectiveEnPassantFile,
  isInCheck,
  makeMove,
  makeNullMove,
  searchPosition,
  unmakeMove,
  unmakeNullMove,
  updateZobristAfterMoveInto,
  updateZobristAfterNullMoveInto,
  type MutableZobristKey,
} from '../../src/chess/engine';

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= (state << 13) >>> 0;
    state ^= state >>> 17;
    state ^= (state << 5) >>> 0;
    return (state >>> 0) / 0x100000000;
  };
}

describe('Search performance hygiene — incremental Zobrist & TT static eval cache', () => {
  it('matches full computeZobristKey oracle across thousands of moves, special moves, null moves, and unmakes', () => {
    const startFens = [
      CORE_STARTING_FEN,
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', // Kiwipete (castling/captures/EP)
      '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', // En passant edge cases
      'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', // Promotions & captures
      '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', // Active EP square
      '4k3/8/8/8/4p3/8/3P4/4K3 w - - 0 1', // Double push creating EP opportunity
      '4k3/8/8/8/8/8/P7/R3K2R w KQ - 0 1', // Castling
      'r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1', // Black castling
    ];

    const rng = makeRng(0x5eed1234);
    const out: MutableZobristKey = {hi: 0, lo: 0};
    let totalChecked = 0;
    let nullChecked = 0;

    // 1. Exhaustive 1-ply + 2-ply legal walk on every special-move seed
    for (const fen of startFens) {
      const pos = createPositionFromFen(fen);
      const rootKey = computeZobristKey(pos);
      const moves1 = generateLegalMoves(pos);

      for (const m1 of moves1) {
        const ep1 = getEffectiveEnPassantFile(pos);
        const undo1 = makeMove(pos, m1);
        updateZobristAfterMoveInto(out, rootKey.hi, rootKey.lo, pos, undo1, ep1);
        const key1Hi = out.hi;
        const key1Lo = out.lo;
        const oracle1 = computeZobristKey(pos);
        expect(key1Hi).toBe(oracle1.hi);
        expect(key1Lo).toBe(oracle1.lo);
        totalChecked += 1;

        // Test null move transition from child when not in check
        if (!isInCheck(pos, pos.sideToMove)) {
          const nullEp = getEffectiveEnPassantFile(pos);
          makeNullMove(pos);
          updateZobristAfterNullMoveInto(out, key1Hi, key1Lo, nullEp);
          const nullOracle = computeZobristKey(pos);
          expect(out.hi).toBe(nullOracle.hi);
          expect(out.lo).toBe(nullOracle.lo);
          unmakeNullMove(pos);
          const restored = computeZobristKey(pos);
          expect(key1Hi).toBe(restored.hi);
          expect(key1Lo).toBe(restored.lo);
          nullChecked += 1;
        }

        // Sample second ply
        const moves2 = generateLegalMoves(pos);
        const sampleCount = Math.min(moves2.length, 6);
        for (let i = 0; i < sampleCount; i += 1) {
          const m2 = moves2[(i * 7) % moves2.length];
          const ep2 = getEffectiveEnPassantFile(pos);
          const undo2 = makeMove(pos, m2);
          updateZobristAfterMoveInto(out, key1Hi, key1Lo, pos, undo2, ep2);
          const oracle2 = computeZobristKey(pos);
          expect(out.hi).toBe(oracle2.hi);
          expect(out.lo).toBe(oracle2.lo);
          totalChecked += 1;
          unmakeMove(pos);
        }

        unmakeMove(pos);
        const afterUnmake = computeZobristKey(pos);
        expect(afterUnmake.hi).toBe(rootKey.hi);
        expect(afterUnmake.lo).toBe(rootKey.lo);
      }
    }

    // 2. 40 seeded random games x up to 70 plies each (plus full unwind verification)
    for (let g = 0; g < 40; g += 1) {
      const startFen = startFens[g % startFens.length];
      const pos = createPositionFromFen(startFen);
      const keyStackHi: number[] = [];
      const keyStackLo: number[] = [];
      let curKey = computeZobristKey(pos);
      keyStackHi.push(curKey.hi);
      keyStackLo.push(curKey.lo);

      for (let ply = 0; ply < 70; ply += 1) {
        const moves = generateLegalMoves(pos);
        if (moves.length === 0) break;
        const move = moves[Math.floor(rng() * moves.length)];
        const prevEp = getEffectiveEnPassantFile(pos);
        const undo = makeMove(pos, move);
        updateZobristAfterMoveInto(
          out,
          keyStackHi[keyStackHi.length - 1],
          keyStackLo[keyStackLo.length - 1],
          pos,
          undo,
          prevEp,
        );
        const oracle = computeZobristKey(pos);
        expect(out.hi).toBe(oracle.hi);
        expect(out.lo).toBe(oracle.lo);
        keyStackHi.push(out.hi);
        keyStackLo.push(out.lo);
        totalChecked += 1;
      }

      // Unwind entire game and verify every restored key matches oracle
      while (pos.undoStack.length > 0) {
        unmakeMove(pos);
        keyStackHi.pop();
        keyStackLo.pop();
        const oracle = computeZobristKey(pos);
        expect(keyStackHi[keyStackHi.length - 1]).toBe(oracle.hi);
        expect(keyStackLo[keyStackLo.length - 1]).toBe(oracle.lo);
      }
    }

    expect(totalChecked).toBeGreaterThan(2500);
    expect(nullChecked).toBeGreaterThan(100);
  });

  it('enforces safety invariants for TT static evaluation caching', () => {
    const tt = new TranspositionTable(4); // 16 slots
    const evalA = createHandcraftedEvaluator(cloneEvalWeights());
    const evalB = createHandcraftedEvaluator({
      ...cloneEvalWeights(),
      id: evalA.id, // Intentionally identical id string, different object ref!
      tempo: {mg: 99, eg: 99},
    });
    const sampleMove = encodeMove(
      algebraicToSquare('e2'),
      algebraicToSquare('e4'),
      CorePieceType.Pawn,
    );

    // Bind owner A
    tt.bindStaticEvalOwner(evalA);

    // Eval-only slot in empty bucket must NOT return a bound hit or best move
    tt.storeStaticEval(0x11111111, 0x00000003, 123);
    expect(tt.probeStaticEval(0x11111111, 0x00000003)).toBe(123);
    expect(tt.probeStaticEval(0x22222222, 0x00000003)).toBe(STATIC_EVAL_NONE);
    expect(tt.probeStaticEval(0x11111111, 0x00000013)).toBe(STATIC_EVAL_NONE);
    expect(tt.probe(0x11111111, 0x00000003, 0).hit).toBe(false);

    // Storing a search entry for the same key preserves static eval
    tt.store(0x11111111, 0x00000003, 4, 45, BoundType.Exact, sampleMove, 0);
    expect(tt.probe(0x11111111, 0x00000003, 0).hit).toBe(true);
    expect(tt.probe(0x11111111, 0x00000003, 0).score).toBe(45);
    expect(tt.probeStaticEval(0x11111111, 0x00000003)).toBe(123);

    // storeStaticEval for a colliding DIFFERENT key MUST NOT evict the bound entry
    tt.storeStaticEval(0x99999999, 0x00000003, -456);
    expect(tt.probe(0x11111111, 0x00000003, 0).hit).toBe(true);
    expect(tt.probe(0x11111111, 0x00000003, 0).score).toBe(45);
    expect(tt.probeStaticEval(0x11111111, 0x00000003)).toBe(123);
    expect(tt.probeStaticEval(0x99999999, 0x00000003)).toBe(STATIC_EVAL_NONE);

    // Replacing a slot with a different key in store() clears stale static eval
    tt.store(0x99999999, 0x00000003, 5, -77, BoundType.Lower, 0, 0);
    expect(tt.probe(0x99999999, 0x00000003, 0).hit).toBe(true);
    expect(tt.probeStaticEval(0x99999999, 0x00000003)).toBe(STATIC_EVAL_NONE);
    expect(tt.probeStaticEval(0x11111111, 0x00000003)).toBe(STATIC_EVAL_NONE);

    // Eval-only slot replaced by different key must NOT inflate collision count
    const collisionsBefore = tt.collisions;
    tt.storeStaticEval(0xaaaa0000, 0x00000007, 50);
    tt.store(0xbbbb0000, 0x00000007, 1, 10, BoundType.Exact, 0, 0);
    expect(tt.collisions).toBe(collisionsBefore);
    expect(tt.probeStaticEval(0xbbbb0000, 0x00000007)).toBe(STATIC_EVAL_NONE);

    // Non-integer and sentinel values are safely ignored
    tt.storeStaticEval(0xbbbb0000, 0x00000007, 12.5);
    expect(tt.probeStaticEval(0xbbbb0000, 0x00000007)).toBe(STATIC_EVAL_NONE);
    tt.storeStaticEval(0xbbbb0000, 0x00000007, STATIC_EVAL_NONE);
    expect(tt.probeStaticEval(0xbbbb0000, 0x00000007)).toBe(STATIC_EVAL_NONE);

    // Switching evaluator instance (even with identical id!) clears ONLY static evals
    tt.storeStaticEval(0xbbbb0000, 0x00000007, 33);
    expect(tt.probeStaticEval(0xbbbb0000, 0x00000007)).toBe(33);
    tt.bindStaticEvalOwner(evalB);
    expect(tt.probeStaticEval(0xbbbb0000, 0x00000007)).toBe(STATIC_EVAL_NONE);
    // Search bound remains intact!
    expect(tt.probe(0xbbbb0000, 0x00000007, 0).hit).toBe(true);
    expect(tt.probe(0xbbbb0000, 0x00000007, 0).score).toBe(10);

    // clear() wipes both static evals and owner
    tt.clear();
    expect(tt.getStaticEvalOwner()).toBeNull();
    expect(tt.probeStaticEval(0xbbbb0000, 0x00000007)).toBe(STATIC_EVAL_NONE);
  });

  it('reuses static evals safely in search with TT enabled and skips cache when TT is disabled', () => {
    const pos = createPositionFromFen(
      'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
    );
    const ttOn = searchPosition(pos, {
      limits: {maxDepth: 4},
      useTranspositionTable: true,
      evaluator: defaultEvaluator,
      nowMs: () => 0,
    });
    expect(ttOn.stats.zobristRecomputations).toBe(1);
    expect(ttOn.stats.evalCacheHits).toBeGreaterThan(0);
    expect(ttOn.stats.evalCalls).toBeGreaterThan(0);

    const ttOff = searchPosition(pos, {
      limits: {maxDepth: 4},
      useTranspositionTable: false,
      evaluator: defaultEvaluator,
      nowMs: () => 0,
    });
    expect(ttOff.stats.zobristRecomputations).toBe(1);
    expect(ttOff.stats.evalCacheHits).toBe(0);
    expect(ttOff.stats.evalCalls).toBeGreaterThan(0);
  });
});
