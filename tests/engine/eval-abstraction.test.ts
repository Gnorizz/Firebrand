import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  CorePieceType,
  DEFAULT_ENDGAME_WEIGHTS,
  DEFAULT_EVAL_WEIGHTS,
  EnginePosition,
  FirebrandSearchEngine,
  HandcraftedEvaluator,
  MATERIAL_EG,
  MATERIAL_MG,
  MAX_GAME_PHASE,
  PHASE_WEIGHTS,
  PST_BISHOP_EG,
  PST_BISHOP_MG,
  PST_KING_EG,
  PST_KING_MG,
  PST_KNIGHT_EG,
  PST_KNIGHT_MG,
  PST_PAWN_EG,
  PST_PAWN_MG,
  PST_QUEEN_EG,
  PST_QUEEN_MG,
  PST_ROOK_EG,
  PST_ROOK_MG,
  TEMPO_BONUS_EG,
  TEMPO_BONUS_MG,
  cloneEvalWeights,
  createHandcraftedEvaluator,
  createPositionFromFen,
  defaultEvaluator,
  evaluate,
  evaluateBreakdown,
  searchPosition,
  type Evaluator,
} from '../../src/chess/engine';

const SAMPLE_FENS = [
  CORE_STARTING_FEN,
  'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
  'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
  'r2q1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/2KR1B1R w - - 2 10',
  '4k3/pp3p2/2p5/4P3/3P4/8/PPP5/4K3 w - - 0 20',
  '4k3/8/8/8/3N4/4N3/8/4K3 w - - 0 1',
  '7k/8/8/8/8/5B2/7P/6K1 b - - 0 1',
  '4k3/8/8/8/8/8/4p3/3NK3 w - - 0 1',
];

describe('Evaluation abstraction & EvalWeights foundation', () => {
  it('preserves exact baseline numeric values in DEFAULT_EVAL_WEIGHTS', () => {
    expect(DEFAULT_EVAL_WEIGHTS.maxGamePhase).toBe(MAX_GAME_PHASE);
    expect(DEFAULT_EVAL_WEIGHTS.phaseWeights).toEqual(PHASE_WEIGHTS);
    expect(DEFAULT_EVAL_WEIGHTS.materialMg).toEqual(MATERIAL_MG);
    expect(DEFAULT_EVAL_WEIGHTS.materialEg).toEqual(MATERIAL_EG);
    expect(DEFAULT_EVAL_WEIGHTS.tempo.mg).toBe(TEMPO_BONUS_MG);
    expect(DEFAULT_EVAL_WEIGHTS.tempo.eg).toBe(TEMPO_BONUS_EG);

    expect(DEFAULT_EVAL_WEIGHTS.pst.pawnMg).toBe(PST_PAWN_MG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.pawnEg).toBe(PST_PAWN_EG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.knightMg).toBe(PST_KNIGHT_MG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.knightEg).toBe(PST_KNIGHT_EG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.bishopMg).toBe(PST_BISHOP_MG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.bishopEg).toBe(PST_BISHOP_EG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.rookMg).toBe(PST_ROOK_MG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.rookEg).toBe(PST_ROOK_EG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.queenMg).toBe(PST_QUEEN_MG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.queenEg).toBe(PST_QUEEN_EG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.kingMg).toBe(PST_KING_MG);
    expect(DEFAULT_EVAL_WEIGHTS.pst.kingEg).toBe(PST_KING_EG);

    expect(DEFAULT_EVAL_WEIGHTS.bishopPair).toEqual({mg: 35, eg: 50});
    expect(DEFAULT_EVAL_WEIGHTS.pawn.passedMg).toEqual([0, 6, 12, 22, 40, 68, 110, 0]);
    expect(DEFAULT_EVAL_WEIGHTS.pawn.passedEg).toEqual([0, 12, 22, 38, 66, 110, 175, 0]);
    expect(DEFAULT_EVAL_WEIGHTS.mobility).toEqual({
      knightMg: 4,
      knightEg: 4,
      knightOffset: 4,
      knightCenterMg: 1,
      bishopMg: 4,
      bishopEg: 5,
      bishopOffset: 6,
      rookMg: 2,
      rookEg: 4,
      rookOffset: 7,
      queenMg: 1,
      queenEg: 2,
      queenOffset: 12,
    });
    expect(DEFAULT_EVAL_WEIGHTS.endgame).toBe(DEFAULT_ENDGAME_WEIGHTS);
  });

  it('clones EvalWeights cleanly with isolated typed arrays', () => {
    const copy = cloneEvalWeights(DEFAULT_EVAL_WEIGHTS);
    expect(copy.pst.knightMg).not.toBe(DEFAULT_EVAL_WEIGHTS.pst.knightMg);
    expect(Array.from(copy.pst.knightMg)).toEqual(
      Array.from(DEFAULT_EVAL_WEIGHTS.pst.knightMg),
    );
    expect(copy.pawn.passedMg).not.toBe(DEFAULT_EVAL_WEIGHTS.pawn.passedMg);

    // Mutate cloned underlying buffer to prove isolation
    (copy.pst.knightMg as Int16Array)[0] = 999;
    expect(DEFAULT_EVAL_WEIGHTS.pst.knightMg[0]).toBe(-45);
    expect(defaultEvaluator.weights.pst.knightMg[0]).toBe(-45);
  });

  it('keeps HandcraftedEvaluator unified and identical to top-level evaluate/evaluateBreakdown', () => {
    const customBaseline = new HandcraftedEvaluator(DEFAULT_EVAL_WEIGHTS);
    for (const fen of SAMPLE_FENS) {
      const pos = createPositionFromFen(fen);
      const before = pos.snapshot();
      const topFast = evaluate(pos);
      const topBd = evaluateBreakdown(pos);
      const instFast = customBaseline.evaluate(pos);
      const instBd = customBaseline.evaluateBreakdown(pos);

      expect(topFast).toBe(topBd.totalSideToMove);
      expect(instFast).toBe(topFast);
      expect(instBd).toEqual(topBd);
      expect(EnginePosition.snapshotsEqual(before, pos.snapshot())).toBe(true);
    }
  });

  it('supports isolated custom EvalWeights without affecting baseline defaults', () => {
    const base = cloneEvalWeights();
    const zeroTempo = createHandcraftedEvaluator({
      ...base,
      id: 'test-zero-tempo',
      tempo: {mg: 0, eg: 0},
    });
    const start = createPositionFromFen(CORE_STARTING_FEN);
    expect(defaultEvaluator.evaluate(start)).toBe(10);
    expect(zeroTempo.evaluate(start)).toBe(0);
    expect(zeroTempo.evaluateBreakdown(start).tempo).toEqual({mg: 0, eg: 0, tapered: 0});
    expect(defaultEvaluator.evaluate(start)).toBe(10);
  });

  it('supports pluggable Evaluator injection in searchPosition and FirebrandSearchEngine', () => {
    let calls = 0;
    const spyEvaluator: Evaluator = {
      id: 'spy-baseline',
      evaluate(pos) {
        calls += 1;
        return defaultEvaluator.evaluate(pos);
      },
      evaluateBreakdown(pos) {
        return defaultEvaluator.evaluateBreakdown(pos);
      },
    };

    const pos = createPositionFromFen(
      'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
    );
    const baselineRes = searchPosition(pos, {
      limits: {maxDepth: 4},
      nowMs: () => 0,
    });
    const injectedRes = searchPosition(pos, {
      limits: {maxDepth: 4},
      evaluator: spyEvaluator,
      nowMs: () => 0,
    });

    expect(calls).toBeGreaterThan(0);
    expect(injectedRes.bestMoveUci).toBe(baselineRes.bestMoveUci);
    expect(injectedRes.scoreCp).toBe(baselineRes.scoreCp);
    expect(injectedRes.pvUci).toEqual(baselineRes.pvUci);
    expect(injectedRes.stats.nodes).toBe(baselineRes.stats.nodes);
    expect(injectedRes.stats.qNodes).toBe(baselineRes.stats.qNodes);

    const engineCallsStart = calls;
    const engine = new FirebrandSearchEngine(17, spyEvaluator);
    expect(engine.getEvaluator()).toBe(spyEvaluator);
    const engineRes = engine.searchPosition(pos, {
      limits: {maxDepth: 4},
      clearTable: true,
      nowMs: () => 0,
    });
    expect(calls).toBeGreaterThan(engineCallsStart);
    expect(engineRes.bestMoveUci).toBe(baselineRes.bestMoveUci);
    expect(engineRes.stats.totalNodes).toBe(baselineRes.stats.totalNodes);
  });

  it('propagates custom EvalWeights through material evaluation cleanly', () => {
    const base = cloneEvalWeights();
    const modifiedMaterial = createHandcraftedEvaluator({
      ...base,
      id: 'test-pawn-200',
      materialMg: {...base.materialMg, [CorePieceType.Pawn]: 200},
      materialEg: {...base.materialEg, [CorePieceType.Pawn]: 200},
    });
    const extraPawn = createPositionFromFen('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');
    const bd = modifiedMaterial.evaluateBreakdown(extraPawn);
    expect(bd.material.mg).toBe(200);
    expect(bd.material.eg).toBe(200);
    expect(bd.material.tapered).toBe(200);
  });
});
