import {describe, expect, it} from 'vitest';
import {
  BoundType,
  CORE_STARTING_FEN,
  CoreColor,
  CorePieceType,
  MoveOrderingTables,
  SCORE_MATE,
  TranspositionTable,
  computeZobristKey,
  createPositionFromFen,
  decodeMateScoreFromTT,
  encodeMateScoreForTT,
  encodeMove,
  generateLegalMoves,
  makeMove,
  moveToUci,
  pickBestMove,
  scoreMvvLva,
  zobristKeyToHex,
  zobristKeysEqual,
  algebraicToSquare,
  MOVE_FLAG_CAPTURE,
  MOVE_FLAG_PROMOTION,
} from '../../src/chess/engine';

describe('Zobrist hashing and transposition table', () => {
  it('computes deterministic, order-independent keys and distinguishes all position fields', () => {
    const p1 = createPositionFromFen(CORE_STARTING_FEN);
    const p2 = createPositionFromFen(CORE_STARTING_FEN);
    const k1 = computeZobristKey(p1);
    const k2 = computeZobristKey(p2);
    expect(zobristKeysEqual(k1, k2)).toBe(true);
    expect(zobristKeyToHex(k1)).toHaveLength(16);

    // Side to move difference
    const diffSide = createPositionFromFen(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1',
    );
    expect(zobristKeysEqual(k1, computeZobristKey(diffSide))).toBe(false);

    // Castling rights difference
    const diffCastle = createPositionFromFen(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQ - 0 1',
    );
    expect(zobristKeysEqual(k1, computeZobristKey(diffCastle))).toBe(false);

    // En passant file difference
    const epE6 = createPositionFromFen('4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 2');
    const epNone = createPositionFromFen('4k3/8/8/3Pp3/8/8/8/4K3 w - - 0 2');
    expect(
      zobristKeysEqual(computeZobristKey(epE6), computeZobristKey(epNone)),
    ).toBe(false);

    // Transposition invariance: 1. e4 e5 2. Nf3 Nc6 === 1. Nf3 Nc6 2. e4 e5
    const a = createPositionFromFen(CORE_STARTING_FEN);
    const b = createPositionFromFen(CORE_STARTING_FEN);
    const play = (pos: ReturnType<typeof createPositionFromFen>, ucis: string[]) => {
      for (const uci of ucis) {
        const match = generateLegalMoves(pos).find((m) => moveToUci(m) === uci);
        expect(match).toBeDefined();
        makeMove(pos, match!);
      }
    };
    play(a, ['e2e4', 'e7e5', 'g1f3', 'b8c6']);
    play(b, ['g1f3', 'b8c6', 'e2e4', 'e7e5']);
    expect(zobristKeysEqual(computeZobristKey(a), computeZobristKey(b))).toBe(true);
  });

  it('verifies full 64-bit key on collisions and tracks generations', () => {
    const tt = new TranspositionTable(4); // 16 slots -> easy forced collision on same index
    const sampleMove = encodeMove(
      algebraicToSquare('e2'),
      algebraicToSquare('e4'),
      CorePieceType.Pawn,
    );

    // Two distinct 64-bit keys sharing the exact same index (lo & 0x0f === 5)
    tt.store(0x11111111, 0x00000005, 4, 42, BoundType.Exact, sampleMove, 0);

    // Matching key hits!
    const hit = tt.probe(0x11111111, 0x00000005, 0);
    expect(hit.hit).toBe(true);
    expect(hit.score).toBe(42);
    expect(hit.depth).toBe(4);
    expect(hit.bestMove).toBe(sampleMove);

    // Same bucket index, DIFFERENT hi half -> MUST reject collision!
    const missHi = tt.probe(0x22222222, 0x00000005, 0);
    expect(missHi.hit).toBe(false);
    expect(missHi.keyMatch).toBe(false);

    // Same bucket index, DIFFERENT upper bits of lo -> MUST reject collision!
    const missLo = tt.probe(0x11111111, 0x00000015, 0);
    expect(missLo.hit).toBe(false);

    // Shallower entry in same generation should NOT overwrite deeper entry
    tt.store(0x11111111, 0x00000005, 2, -99, BoundType.Upper, 0, 0);
    expect(tt.probe(0x11111111, 0x00000005, 0).depth).toBe(4);
    expect(tt.probe(0x11111111, 0x00000005, 0).score).toBe(42);

    // Newer generation MAY replace shallower stale entry
    tt.nextGeneration();
    tt.store(0x33333333, 0x00000005, 2, 17, BoundType.Lower, 0, 0);
    const replaced = tt.probe(0x33333333, 0x00000005, 0);
    expect(replaced.hit).toBe(true);
    expect(replaced.score).toBe(17);
    expect(tt.collisions).toBeGreaterThan(0);
  });

  it('normalizes mate scores properly across different search plies', () => {
    const winningMateAtPly4 = SCORE_MATE - 7;
    const storedWin = encodeMateScoreForTT(winningMateAtPly4, 4);
    expect(decodeMateScoreFromTT(storedWin, 4)).toBe(winningMateAtPly4);
    expect(decodeMateScoreFromTT(storedWin, 2)).toBe(SCORE_MATE - 5);

    const losingMateAtPly3 = -SCORE_MATE + 6;
    const storedLoss = encodeMateScoreForTT(losingMateAtPly3, 3);
    expect(decodeMateScoreFromTT(storedLoss, 3)).toBe(losingMateAtPly3);
    expect(decodeMateScoreFromTT(storedLoss, 1)).toBe(-SCORE_MATE + 4);

    // Regular centipawn score is unchanged
    expect(encodeMateScoreForTT(135, 5)).toBe(135);
    expect(decodeMateScoreFromTT(135, 2)).toBe(135);
  });

  it('orders moves by PV > TT > Promotion > MVV-LVA capture > Killer > History > Quiet', () => {
    const tables = new MoveOrderingTables();

    const quietMove = encodeMove(
      algebraicToSquare('a2'),
      algebraicToSquare('a3'),
      CorePieceType.Pawn,
    );
    const killerMove = encodeMove(
      algebraicToSquare('b1'),
      algebraicToSquare('c3'),
      CorePieceType.Knight,
    );
    const historyMove = encodeMove(
      algebraicToSquare('g1'),
      algebraicToSquare('f3'),
      CorePieceType.Knight,
    );
    const goodCapture = encodeMove(
      algebraicToSquare('e4'),
      algebraicToSquare('d5'),
      CorePieceType.Pawn,
      CorePieceType.Queen,
      CorePieceType.None,
      MOVE_FLAG_CAPTURE,
    );
    const badCapture = encodeMove(
      algebraicToSquare('d1'),
      algebraicToSquare('d5'),
      CorePieceType.Queen,
      CorePieceType.Pawn,
      CorePieceType.None,
      MOVE_FLAG_CAPTURE,
    );
    const promoMove = encodeMove(
      algebraicToSquare('a7'),
      algebraicToSquare('a8'),
      CorePieceType.Pawn,
      CorePieceType.None,
      CorePieceType.Queen,
      MOVE_FLAG_PROMOTION,
    );
    const ttMove = encodeMove(
      algebraicToSquare('c2'),
      algebraicToSquare('c4'),
      CorePieceType.Pawn,
    );
    const pvMove = encodeMove(
      algebraicToSquare('e2'),
      algebraicToSquare('e4'),
      CorePieceType.Pawn,
    );

    expect(
      scoreMvvLva(CorePieceType.Queen, CorePieceType.Pawn),
    ).toBeGreaterThan(scoreMvvLva(CorePieceType.Pawn, CorePieceType.Queen));

    tables.recordBetaCutoff(CoreColor.White, 2, killerMove, 3);
    tables.recordBetaCutoff(CoreColor.White, 4, historyMove, 4);

    const moves = [
      quietMove,
      historyMove,
      badCapture,
      killerMove,
      goodCapture,
      promoMove,
      ttMove,
      pvMove,
    ];
    const scores = new Int32Array(moves.length);
    tables.scoreMovesInto(moves, scores, moves.length, CoreColor.White, 2, pvMove, ttMove);

    const pickedOrder: number[] = [];
    for (let i = 0; i < moves.length; i += 1) {
      pickedOrder.push(pickBestMove(moves, scores, i, moves.length));
    }

    expect(pickedOrder).toEqual([
      pvMove,
      ttMove,
      promoMove,
      goodCapture,
      badCapture,
      killerMove,
      historyMove,
      quietMove,
    ]);
  });
});
