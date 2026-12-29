import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  FirebrandSearchEngine,
  SCORE_DRAW,
  SCORE_MATE,
  classifyRepetition,
  computeZobristKey,
  createPositionFromFen,
  zobristKeysEqual,
} from '../../src/chess/engine';
import {GameController} from '../../src/chess/game/GameController';
import {HumanVsEngineController} from '../../src/chess/game/humanVsEngine';
import {
  EngineSearchSession,
  type WorkerLike,
} from '../../src/chess/engine/integration';

class InertWorker implements WorkerLike {
  public postMessage(): void {}
  public terminate(): void {}
  public addEventListener(): void {}
  public removeEventListener(): void {}
}

function createLocalMatch(startingFen?: string) {
  const gc = new GameController(startingFen ? {startingFen} : undefined);
  const finishedResults: string[] = [];
  const match = new HumanVsEngineController({
    gameController: gc,
    createSession: () =>
      new EngineSearchSession({createWorker: () => new InertWorker()}),
    initialMode: 'local',
    onGameFinished: (snap) => finishedResults.push(snap.status.result),
  });
  return {gc, match, finishedResults};
}

function playMoves(
  match: HumanVsEngineController,
  moves: readonly (readonly [string, string])[],
): void {
  for (const [from, to] of moves) {
    const ok = match.attemptHumanMove(from as never, to as never);
    expect(ok, `Expected move ${from}-${to} to succeed`).toBe(true);
  }
}

const KNIGHT_CYCLE = [
  ['g1', 'f3'],
  ['g8', 'f6'],
  ['f3', 'g1'],
  ['f6', 'g8'],
] as const;

describe('DEF-DRAW-01 — Local Free Play claimable vs automatic draw policy', () => {
  it('keeps threefold repetition claimable in Local Free Play and allows continuing play', () => {
    const {gc, match, finishedResults} = createLocalMatch();

    // Reach 3rd occurrence of starting position (2 cycles = 8 plies)
    playMoves(match, [...KNIGHT_CYCLE, ...KNIGHT_CYCLE]);

    const atThreefold = match.getState();
    expect(atThreefold.drawClassification.repetitionCount).toBe(3);
    expect(atThreefold.drawClassification.isAutomaticDraw).toBe(false);
    expect(atThreefold.drawClassification.claimableReasons).toContain('threefold');
    expect(atThreefold.isEffectiveGameOver).toBe(false);
    expect(atThreefold.isHumanTurn).toBe(true);
    expect(atThreefold.canClaimDraw).toBe(true);
    expect(atThreefold.canOfferDraw).toBe(true);
    expect(atThreefold.canResign).toBe(true);
    expect(finishedResults).toHaveLength(0);

    // Players can continue playing past threefold repetition
    expect(match.attemptHumanMove('e2', 'e4')).toBe(true);
    expect(gc.getSnapshot().totalPlies).toBe(9);
    expect(match.getState().isEffectiveGameOver).toBe(false);
    expect(match.getState().canClaimDraw).toBe(false);

    match.dispose();
  });

  it('allows explicitly claiming threefold repetition in Local Free Play with valid PGN termination', () => {
    const {gc, match, finishedResults} = createLocalMatch();
    playMoves(match, [...KNIGHT_CYCLE, ...KNIGHT_CYCLE]);

    expect(match.offerDraw().outcome).toBe('claimable');
    expect(match.getState().isEffectiveGameOver).toBe(false);

    const claim = match.claimDraw('threefold');
    expect(claim.success).toBe(true);
    expect(claim.reason).toBe('threefold');
    expect(match.getState().isEffectiveGameOver).toBe(true);
    expect(match.getState().canClaimDraw).toBe(false);
    expect(gc.getSnapshot().status.result).toBe('1/2-1/2');
    expect(gc.exportPgn()).toContain('[Termination "threefold repetition"]');
    expect(finishedResults).toEqual(['1/2-1/2']);

    // Further moves blocked once explicitly claimed
    expect(match.attemptHumanMove('e2', 'e4')).toBe(false);
    match.dispose();
  });

  it('keeps the 50-move threshold claimable in Local Free Play and supports continuing or claiming', () => {
    // Play continues past halfMoveClock = 100
    const playOn = createLocalMatch('4k3/8/8/8/8/8/3R4/4K3 w - - 99 75');
    expect(playOn.match.attemptHumanMove('d2', 'd3')).toBe(true); // halfMoveClock = 100

    const state100 = playOn.match.getState();
    expect(state100.drawClassification.halfMoveClock).toBe(100);
    expect(state100.drawClassification.isAutomaticDraw).toBe(false);
    expect(state100.drawClassification.claimableReasons).toContain('fifty_move');
    expect(state100.isEffectiveGameOver).toBe(false);
    expect(state100.canClaimDraw).toBe(true);
    expect(playOn.finishedResults).toHaveLength(0);

    // Players may continue to halfMoveClock = 101
    expect(playOn.match.attemptHumanMove('e8', 'e7')).toBe(true);
    expect(playOn.match.getState().drawClassification.halfMoveClock).toBe(101);
    expect(playOn.match.getState().isEffectiveGameOver).toBe(false);
    expect(playOn.match.getState().canClaimDraw).toBe(true);

    // Explicit claim ends game with 50-move termination header
    const claim = playOn.match.claimDraw('fifty_move');
    expect(claim.success).toBe(true);
    expect(claim.reason).toBe('fifty_move');
    expect(playOn.match.getState().isEffectiveGameOver).toBe(true);
    expect(playOn.gc.getSnapshot().status.result).toBe('1/2-1/2');
    expect(playOn.gc.exportPgn()).toContain('[Termination "fifty-move rule"]');
    expect(playOn.finishedResults).toEqual(['1/2-1/2']);
    expect(playOn.match.attemptHumanMove('d3', 'd4')).toBe(false);

    playOn.match.dispose();
  });

  it('automatically terminates Local Free Play on fivefold repetition', () => {
    const {gc, match, finishedResults} = createLocalMatch();

    // 4 cycles = 16 plies -> 5th occurrence of starting position
    playMoves(match, [
      ...KNIGHT_CYCLE,
      ...KNIGHT_CYCLE,
      ...KNIGHT_CYCLE,
      ...KNIGHT_CYCLE,
    ]);

    const state = match.getState();
    expect(state.drawClassification.repetitionCount).toBe(5);
    expect(state.drawClassification.isAutomaticDraw).toBe(true);
    expect(state.drawClassification.automaticReason).toBe('draw_fivefold');
    expect(state.drawClassification.claimableReasons).toEqual([]);
    expect(state.isEffectiveGameOver).toBe(true);
    expect(state.canClaimDraw).toBe(false);
    expect(state.canOfferDraw).toBe(false);
    expect(gc.getSnapshot().status.result).toBe('1/2-1/2');
    expect(finishedResults).toEqual(['1/2-1/2']);

    // Board locked; cannot play past automatic fivefold draw
    expect(match.attemptHumanMove('e2', 'e4')).toBe(false);
    expect(match.claimDraw('threefold').success).toBe(false);

    match.dispose();
  });

  it('automatically terminates Local Free Play on 75-move rule while giving checkmate precedence', () => {
    // 75-move rule reached without checkmate -> automatic draw
    const draw75 = createLocalMatch('4k3/8/8/8/8/8/3R4/4K3 w - - 149 100');
    expect(draw75.match.attemptHumanMove('d2', 'd3')).toBe(true); // halfMoveClock = 150
    const drawState = draw75.match.getState();
    expect(drawState.drawClassification.halfMoveClock).toBe(150);
    expect(drawState.drawClassification.isAutomaticDraw).toBe(true);
    expect(drawState.drawClassification.automaticReason).toBe('draw_seventy_five_move');
    expect(drawState.isEffectiveGameOver).toBe(true);
    expect(drawState.canClaimDraw).toBe(false);
    expect(draw75.gc.getSnapshot().status.result).toBe('1/2-1/2');
    expect(draw75.finishedResults).toEqual(['1/2-1/2']);
    expect(draw75.match.attemptHumanMove('e8', 'e7')).toBe(false);
    draw75.match.dispose();

    // Checkmate delivered on the 150th half-move -> checkmate takes precedence!
    const mate150 = createLocalMatch('7k/8/5KQ1/8/8/8/8/8 w - - 149 100');
    expect(mate150.match.attemptHumanMove('g6', 'g7')).toBe(true); // 1. Qg7# at halfMoveClock = 150
    const mateState = mate150.match.getState();
    expect(mateState.drawClassification.halfMoveClock).toBe(150);
    expect(mateState.drawClassification.isAutomaticDraw).toBe(false);
    expect(mateState.isEffectiveGameOver).toBe(true);
    expect(mate150.gc.getSnapshot().status.kind).toBe('checkmate');
    expect(mate150.gc.getSnapshot().status.isCheckmate).toBe(true);
    expect(mate150.gc.getSnapshot().status.result).toBe('1-0');
    expect(mate150.finishedResults).toEqual(['1-0']);
    mate150.match.dispose();
  });

  it('automatically terminates Local Free Play on stalemate and insufficient material, and preserves mutual draw agreement', () => {
    const stale = createLocalMatch('7k/5K2/6Q1/8/8/8/8/8 b - - 0 1');
    expect(stale.match.getState().isEffectiveGameOver).toBe(true);
    expect(stale.match.getState().drawClassification.automaticReason).toBe('stalemate');
    stale.match.dispose();

    const insuff = createLocalMatch('4k3/8/8/8/8/8/4B3/4K3 w - - 0 1');
    expect(insuff.match.getState().isEffectiveGameOver).toBe(true);
    expect(insuff.match.getState().drawClassification.automaticReason).toBe('draw_insufficient');
    insuff.match.dispose();

    // Mutual agreement workflow remains intact when no draw is claimable
    const agree = createLocalMatch();
    expect(agree.match.offerDraw().outcome).toBe('mutual_confirmation_required');
    expect(agree.match.agreeDraw()).toBe(true);
    expect(agree.match.getState().isEffectiveGameOver).toBe(true);
    expect(agree.gc.getSnapshot().status.result).toBe('1/2-1/2');
    expect(agree.gc.exportPgn()).toContain('[Termination "agreed draw"]');
    agree.match.dispose();
  });

  it('keeps Local Free Play and Human vs FIREBRAND draw policies aligned', () => {
    const local = createLocalMatch();
    const vsGc = new GameController();
    const vs = new HumanVsEngineController({
      gameController: vsGc,
      createSession: () =>
        new EngineSearchSession({createWorker: () => new InertWorker()}),
      initialMode: 'local',
    });

    // Build 3-fold in both
    playMoves(local.match, [...KNIGHT_CYCLE, ...KNIGHT_CYCLE]);
    playMoves(vs, [...KNIGHT_CYCLE, ...KNIGHT_CYCLE]);
    vs.switchMode('human_vs_engine');

    expect(local.match.getState().isEffectiveGameOver).toBe(
      vs.getState().isEffectiveGameOver,
    );
    expect(local.match.getState().canClaimDraw).toBe(vs.getState().canClaimDraw);
    expect(local.match.getState().drawClassification).toEqual(
      vs.getState().drawClassification,
    );

    local.match.dispose();
    vs.dispose();
  });
});

describe('DEF-DRAW-02 — Independent search engine fivefold repetition termination', () => {
  it('classifies prior occurrences accurately across none, twofold, threefold (3rd & 4th), and fivefold (5th+)', () => {
    expect(classifyRepetition(0)).toBe('none');
    expect(classifyRepetition(1)).toBe('twofold_cycle');
    expect(classifyRepetition(2)).toBe('threefold_claimable');
    expect(classifyRepetition(3)).toBe('threefold_claimable');
    expect(classifyRepetition(4)).toBe('fivefold_automatic');
    expect(classifyRepetition(5)).toBe('fivefold_automatic');
  });

  it('keeps 3rd and 4th occurrences claimable while terminating automatically on the 5th occurrence', () => {
    const engine = new FirebrandSearchEngine();
    const gc = new GameController();

    // 2 cycles -> 3rd occurrence (claimable, NOT terminal)
    for (let c = 0; c < 2; c += 1) {
      for (const [f, t] of KNIGHT_CYCLE) {
        expect(gc.makeMove({from: f as never, to: t as never}).success).toBe(true);
      }
    }
    const hist3WithRoot = gc.getPositionHistoryFens();
    const hist3WithoutRoot = hist3WithRoot.slice(0, -1);
    const fen3 = gc.exportFen();

    for (const hist of [hist3WithoutRoot, hist3WithRoot]) {
      const res3 = engine.searchFen(fen3, {limits: {maxDepth: 2}, historyFens: hist});
      expect(res3.isTerminal).toBe(false);
      expect(res3.isAutomaticDraw).toBe(false);
      expect(res3.terminalKind).toBe('none');
      expect(res3.claimableDraws).toContain('threefold_repetition');
      expect(res3.bestMoveUci).not.toBeNull();
    }

    // 3rd cycle -> 4th occurrence (still claimable, NOT fivefold!)
    for (const [f, t] of KNIGHT_CYCLE) {
      expect(gc.makeMove({from: f as never, to: t as never}).success).toBe(true);
    }
    const hist4WithRoot = gc.getPositionHistoryFens();
    const hist4WithoutRoot = hist4WithRoot.slice(0, -1);
    const fen4 = gc.exportFen();

    for (const hist of [hist4WithoutRoot, hist4WithRoot]) {
      const res4 = engine.searchFen(fen4, {limits: {maxDepth: 2}, historyFens: hist});
      expect(res4.isTerminal).toBe(false);
      expect(res4.isAutomaticDraw).toBe(false);
      expect(res4.terminalKind).toBe('none');
      expect(res4.claimableDraws).toContain('threefold_repetition');
      expect(res4.bestMoveUci).not.toBeNull();
    }

    // 4th cycle -> 5th occurrence (AUTOMATIC terminal draw_fivefold!)
    for (const [f, t] of KNIGHT_CYCLE) {
      expect(gc.makeMove({from: f as never, to: t as never}).success).toBe(true);
    }
    const hist5WithRoot = gc.getPositionHistoryFens();
    const hist5WithoutRoot = hist5WithRoot.slice(0, -1);
    const fen5 = gc.exportFen();

    for (const hist of [hist5WithoutRoot, hist5WithRoot]) {
      for (const useTT of [true, false]) {
        const res5 = engine.searchFen(fen5, {
          limits: {maxDepth: 3},
          historyFens: hist,
          useTranspositionTable: useTT,
          clearTable: true,
        });
        expect(res5.isTerminal).toBe(true);
        expect(res5.isAutomaticDraw).toBe(true);
        expect(res5.terminalKind).toBe('draw_fivefold');
        expect(res5.scoreCp).toBe(SCORE_DRAW);
        expect(res5.mateIn).toBeNull();
        expect(res5.bestMove).toBeNull();
        expect(res5.bestMoveUci).toBeNull();
        expect(res5.pv).toEqual([]);
        expect(res5.pvUci).toEqual([]);
        expect(res5.claimableDraws).toEqual([]);
        expect(res5.completedDepth).toBe(0);
        expect(res5.stoppedReason).toBe('draw');
      }
    }
  });

  it('does not count occurrences beyond halfMoveClock and distinguishes castling & en-passant identity', () => {
    const engine = new FirebrandSearchEngine();

    // Irreversible clock reset: 4 earlier matches exist in history, but root halfMoveClock = 0
    const staleHistory = [
      CORE_STARTING_FEN,
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1',
      CORE_STARTING_FEN,
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1',
      CORE_STARTING_FEN,
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1',
      CORE_STARTING_FEN,
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1',
    ];
    const clockZeroRes = engine.searchFen(CORE_STARTING_FEN, {
      limits: {maxDepth: 2},
      historyFens: staleHistory,
    });
    expect(clockZeroRes.isTerminal).toBe(false);
    expect(clockZeroRes.claimableDraws).not.toContain('threefold_repetition');

    // Castling rights distinction: identical board with lost castling must NOT count as repeat
    const fenWithCastling = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    const fenNoWhiteK = 'r3k2r/8/8/8/8/8/8/R3K2R w Qkq - 12 7';
    const kWith = computeZobristKey(createPositionFromFen(fenWithCastling));
    const kWithout = computeZobristKey(createPositionFromFen(fenNoWhiteK));
    expect(zobristKeysEqual(kWith, kWithout)).toBe(false);

    const filler = 'r3k2r/8/8/8/8/8/8/R4K1R b kq - 1 1';
    const castlingHistory = [
      fenWithCastling, filler,
      fenWithCastling, filler,
      fenWithCastling, filler,
      fenWithCastling, filler,
    ];
    const castlingRes = engine.searchFen(fenNoWhiteK, {
      limits: {maxDepth: 2},
      historyFens: castlingHistory,
    });
    expect(castlingRes.isTerminal).toBe(false);
    expect(castlingRes.terminalKind).toBe('none');
    expect(castlingRes.claimableDraws).not.toContain('threefold_repetition');

    // En-passant distinction: capturable EP differs from no EP; non-capturable EP matches no EP
    const epCapturable = '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2';
    const epGone = '4k3/8/8/3pP3/8/8/8/4K3 w - - 2 3';
    expect(
      zobristKeysEqual(
        computeZobristKey(createPositionFromFen(epCapturable)),
        computeZobristKey(createPositionFromFen(epGone)),
      ),
    ).toBe(false);

    const epNonCapturable = '4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1';
    const epNone = '4k3/8/8/8/4P3/8/8/4K3 b - - 0 1';
    expect(
      zobristKeysEqual(
        computeZobristKey(createPositionFromFen(epNonCapturable)),
        computeZobristKey(createPositionFromFen(epNone)),
      ),
    ).toBe(true);
  });

  it('preserves checkmate precedence over 75-move threshold and fivefold history at the root', () => {
    const engine = new FirebrandSearchEngine();

    // Already checkmated position at halfMoveClock = 150 with 4 prior occurrences in history
    const matedFen = '7k/6Q1/5K2/8/8/8/8/8 b - - 150 100';
    const matedHist = [
      matedFen,
      '7k/8/5KQ1/8/8/8/8/8 w - - 149 100',
      matedFen,
      '7k/8/5KQ1/8/8/8/8/8 w - - 149 100',
      matedFen,
      '7k/8/5KQ1/8/8/8/8/8 w - - 149 100',
      matedFen,
      '7k/8/5KQ1/8/8/8/8/8 w - - 149 100',
    ];
    for (const useTT of [true, false]) {
      const res = engine.searchFen(matedFen, {
        limits: {maxDepth: 2},
        historyFens: matedHist,
        useTranspositionTable: useTT,
        clearTable: true,
      });
      expect(res.isTerminal).toBe(true);
      expect(res.isAutomaticDraw).toBe(false);
      expect(res.terminalKind).toBe('checkmate');
      expect(res.scoreCp).toBe(-SCORE_MATE);
      expect(res.bestMove).toBeNull();
    }
  });

  it('preserves internal twofold search-path cycle avoidance and TT taint protection', () => {
    const engine = new FirebrandSearchEngine();
    const posForced = '4k3/8/8/8/8/8/3R4/4K3 w - - 2 30';
    const cycleHist = [
      '4k3/8/8/8/8/8/3R4/4K3 w - - 0 29',
      '3k4/8/8/8/8/8/3R4/4K3 b - - 1 29',
    ];
    // Only 1 prior occurrence -> NOT threefold/fivefold at root
    const withCycle = engine.searchFen(posForced, {
      limits: {maxDepth: 3},
      historyFens: cycleHist,
      clearTable: true,
    });
    expect(withCycle.isTerminal).toBe(false);
    expect(withCycle.claimableDraws).not.toContain('threefold_repetition');

    // Subsequent clean search reusing TT must match TT-disabled search exactly
    const cleanTTOn = engine.searchFen(posForced, {
      limits: {maxDepth: 3},
      clearTable: false,
      useTranspositionTable: true,
    });
    const cleanTTOff = engine.searchFen(posForced, {
      limits: {maxDepth: 3},
      useTranspositionTable: false,
    });
    expect(cleanTTOn.scoreCp).toBe(cleanTTOff.scoreCp);
    expect(cleanTTOn.bestMoveUci).toBe(cleanTTOff.bestMoveUci);
  });
});
