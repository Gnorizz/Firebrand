import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  CoreColor,
  CorePieceType,
  EnginePosition,
  FirebrandSearchEngine,
  MOVE_FLAG_CAPTURE,
  MOVE_FLAG_EN_PASSANT,
  MoveOrderingTables,
  SEE_ILLEGAL_CAPTURE,
  SEE_PIECE_VALUES,
  algebraicToSquare,
  createPositionFromFen,
  encodeMove,
  generatePseudoLegalMoves,
  moveToUci,
  staticExchangeEvaluation,
  staticExchangeSign,
  type EncodedMove,
} from '../../src/chess/engine';

function findPseudoMove(pos: EnginePosition, uci: string): EncodedMove {
  const moves = generatePseudoLegalMoves(pos);
  const found = moves.find((m) => moveToUci(m) === uci);
  if (!found) {
    throw new Error(
      `Pseudo-legal move ${uci} not found in position; available: ${moves.map(moveToUci).join(', ')}`,
    );
  }
  return found;
}

describe('Advanced Search Optimisation 01 — Static Exchange Evaluation (SEE)', () => {
  it('evaluates undefended captures and equal/winning/losing defended exchanges accurately', () => {
    // 1. Undefended captures gain full material value of captured piece
    const undefended = createPositionFromFen(
      '4k3/8/8/2r5/3n4/2P5/4P3/4K2R w - - 0 1',
    );
    const snap = undefended.snapshot();

    // Pawn takes undefended knight: +320
    expect(staticExchangeEvaluation(undefended, findPseudoMove(undefended, 'c3d4'))).toBe(
      SEE_PIECE_VALUES[CorePieceType.Knight],
    );
    // Verify non-mutation
    expect(EnginePosition.snapshotsEqual(snap, undefended.snapshot())).toBe(true);

    // 2. Defended equal exchange: PxP defended by pawn -> 0
    const pxp = createPositionFromFen(
      '4k3/8/3p4/4p3/3P4/8/8/4K3 w - - 0 1',
    );
    expect(staticExchangeEvaluation(pxp, findPseudoMove(pxp, 'd4e5'))).toBe(0);
    expect(staticExchangeSign(pxp, findPseudoMove(pxp, 'd4e5'), 0)).toBe(true);
    expect(staticExchangeSign(pxp, findPseudoMove(pxp, 'd4e5'), 1)).toBe(false);

    // 3. Winning capture against higher-value piece: PxR defended by R -> 500 - 100 = +400
    const pxr = createPositionFromFen(
      '3rk3/8/8/3r4/4P3/8/8/4K3 w - - 0 1',
    );
    expect(staticExchangeEvaluation(pxr, findPseudoMove(pxr, 'e4d5'))).toBe(
      SEE_PIECE_VALUES[CorePieceType.Rook] - SEE_PIECE_VALUES[CorePieceType.Pawn],
    );

    // 4. Losing capture: RxP defended by P -> 100 - 500 = -400
    const rxp = createPositionFromFen(
      '4k3/8/3p4/4p3/8/8/4R3/4K3 w - - 0 1',
    );
    expect(staticExchangeEvaluation(rxp, findPseudoMove(rxp, 'e2e5'))).toBe(
      SEE_PIECE_VALUES[CorePieceType.Pawn] - SEE_PIECE_VALUES[CorePieceType.Rook],
    );
    expect(staticExchangeSign(rxp, findPseudoMove(rxp, 'e2e5'), 0)).toBe(false);

    // 5. Losing heavy capture: QxN defended by P -> 320 - 940 = -620
    const qxn = createPositionFromFen(
      '4k3/8/3p4/4n3/8/8/4Q3/4K3 w - - 0 1',
    );
    expect(staticExchangeEvaluation(qxn, findPseudoMove(qxn, 'e2e5'))).toBe(
      SEE_PIECE_VALUES[CorePieceType.Knight] - SEE_PIECE_VALUES[CorePieceType.Queen],
    );

    // 6. Multi-step exchange: Nc4xe5 (+320), d6xe5 (0), Bc3xe5 (+100), Re8xe5 (-235)
    // Black avoids Re8xe5 (White would win +265 with Re1xe5), so Black settles for White +100.
    const multiSwap = createPositionFromFen(
      '4r1k1/8/3p4/4n3/2N5/2B5/8/4R1K1 w - - 0 1',
    );
    expect(staticExchangeEvaluation(multiSwap, findPseudoMove(multiSwap, 'c4e5'))).toBe(100);
  });

  it('handles revealed sliding x-rays (orthogonal batteries and diagonal rays behind pawns)', () => {
    // 1. Orthogonal battery: Qd1 + Rd2 attacking d8 (Black Rook on d8 defended by Re8)
    // Rxd8 (+500), Rxd8 (0), Qxd8 (+500) -> +500
    const battery = createPositionFromFen(
      '3rr1k1/8/8/8/8/8/3R4/3Q2K1 w - - 0 1',
    );
    expect(staticExchangeEvaluation(battery, findPseudoMove(battery, 'd2d8'))).toBe(500);

    // Same battery when Black has TWO rooks (Re8, Rf8): White stops after 0 -> 0
    const batteryDoubleDef = createPositionFromFen(
      '3rrr1k/8/8/8/8/8/3R4/3Q2K1 w - - 0 1',
    );
    expect(
      staticExchangeEvaluation(batteryDoubleDef, findPseudoMove(batteryDoubleDef, 'd2d8')),
    ).toBe(0);

    // 2. Diagonal x-ray behind pawn:
    // Without Bb2: d4xe5 (+100), Nc6xe5 (0) -> 0
    const withoutBishopXray = createPositionFromFen(
      '6k1/8/2n5/4p3/3P4/8/8/4K3 w - - 0 1',
    );
    expect(
      staticExchangeEvaluation(withoutBishopXray, findPseudoMove(withoutBishopXray, 'd4e5')),
    ).toBe(0);

    // With Bb2 behind d4 pawn: d4xe5 clears d4 so Bb2 defends e5 -> Nc6xe5 loses to Bb2xe5, so SEE = +100!
    const withBishopXray = createPositionFromFen(
      '6k1/8/2n5/4p3/3P4/8/1B6/4K3 w - - 0 1',
    );
    expect(
      staticExchangeEvaluation(withBishopXray, findPseudoMove(withBishopXray, 'd4e5')),
    ).toBe(100);
  });

  it('respects absolute pins (skips off-ray pinned attackers, allows on-ray & pinner captures)', () => {
    // 1. White Ke1, White Ne2 pinned by Black Re8; White pawn on d4 is taken by Black Nc6xd4.
    // Ne2 CANNOT recapture on d4 because it is pinned along the e-file -> +100.
    const pinnedDefender = createPositionFromFen(
      '4r1k1/8/2n5/8/3P4/8/4N3/4K3 b - - 0 1',
    );
    expect(staticExchangeEvaluation(pinnedDefender, findPseudoMove(pinnedDefender, 'c6d4'))).toBe(
      100,
    );

    // 2. Pseudo-legal off-ray capture by pinned piece returns SEE_ILLEGAL_CAPTURE
    const pinnedWhiteMover = createPositionFromFen(
      '4r1k1/8/8/8/3p4/8/4N3/4K3 w - - 0 1',
    );
    const illegalPinnedCap = encodeMove(
      algebraicToSquare('e2'),
      algebraicToSquare('d4'),
      CorePieceType.Knight,
      CorePieceType.Pawn,
      CorePieceType.None,
      MOVE_FLAG_CAPTURE,
    );
    expect(staticExchangeEvaluation(pinnedWhiteMover, illegalPinnedCap)).toBe(
      SEE_ILLEGAL_CAPTURE,
    );
    // Also check assumeMoverNotInCheck fast path detects the same illegal pin
    expect(staticExchangeEvaluation(pinnedWhiteMover, illegalPinnedCap, true)).toBe(
      SEE_ILLEGAL_CAPTURE,
    );

    // 3. Capturing ALONG the pin ray (capturing the pinner Re8 with pinned Re2) IS legal!
    const pinnedRookCapPinner = createPositionFromFen(
      '4r1k1/8/8/8/8/8/4R3/4K3 w - - 0 1',
    );
    expect(
      staticExchangeEvaluation(pinnedRookCapPinner, findPseudoMove(pinnedRookCapPinner, 'e2e8')),
    ).toBe(500);

    // 4. Dynamic pin exposed during swap:
    // White Re1, White Ne4 (blocking White Re1 -> Black Ke8); White plays Ne4xd6 capturing Black pawn d6.
    // Leaving e4 exposes a pin on Black pawn e7 -> e7 CANNOT recapture on d6 -> +100!
    const dynamicPin = createPositionFromFen(
      '4k3/4p3/3p4/8/4N3/8/8/4R1K1 w - - 0 1',
    );
    expect(staticExchangeEvaluation(dynamicPin, findPseudoMove(dynamicPin, 'e4d6'))).toBe(100);
  });

  it('handles king captures safely (legal undefended, illegal defended, pinned defender still guards, retreat x-rays)', () => {
    // 1. Legal undefended king capture -> +500
    const legalKingCap = createPositionFromFen('4k3/8/8/8/8/8/4r3/4K3 w - - 0 1');
    expect(staticExchangeEvaluation(legalKingCap, findPseudoMove(legalKingCap, 'e1e2'))).toBe(500);

    // 2. Illegal king capture onto defended square -> SEE_ILLEGAL_CAPTURE
    const illegalKingCapPos = createPositionFromFen('4k3/8/8/8/3p4/4r3/4K3/8 w - - 0 1');
    const illegalKingCap = encodeMove(
      algebraicToSquare('e2'),
      algebraicToSquare('e3'),
      CorePieceType.King,
      CorePieceType.Rook,
      CorePieceType.None,
      MOVE_FLAG_CAPTURE,
    );
    expect(staticExchangeEvaluation(illegalKingCapPos, illegalKingCap)).toBe(
      SEE_ILLEGAL_CAPTURE,
    );

    // 3. Mid-swap: Black king cannot recapture when White still defends target square
    // White Rf1 takes Black Nf5; Black Kg6 + White Be4 defending f5 -> Rxf5 is +320 because Kg6xf5 is illegal!
    const kingBlockedMidSwap = createPositionFromFen(
      '8/8/6k1/5n2/4B3/8/8/5RK1 w - - 0 1',
    );
    expect(
      staticExchangeEvaluation(kingBlockedMidSwap, findPseudoMove(kingBlockedMidSwap, 'f1f5')),
    ).toBe(320);

    // 4. Pinned enemy piece STILL guards square against King capture!
    // Black Re7 pinned on e-file by White Re1 still defends Black Nd7 against White Kd6xd7!
    const pinnedGuard = createPositionFromFen(
      '4k3/3nr3/3K4/8/8/8/8/4R3 w - - 0 1',
    );
    const kd7Illegal = encodeMove(
      algebraicToSquare('d6'),
      algebraicToSquare('d7'),
      CorePieceType.King,
      CorePieceType.Knight,
      CorePieceType.None,
      MOVE_FLAG_CAPTURE,
    );
    expect(staticExchangeEvaluation(pinnedGuard, kd7Illegal)).toBe(SEE_ILLEGAL_CAPTURE);

    // 5. King retreat x-ray: Ra4 - Ke4 - nf4. White Ke4 captures nf4, exposing itself to Ra4 -> ILLEGAL!
    const retreatXrayBlack = createPositionFromFen(
      '4k3/8/8/8/r3Kn2/8/8/8 w - - 0 1',
    );
    const kxf4Illegal = encodeMove(
      algebraicToSquare('e4'),
      algebraicToSquare('f4'),
      CorePieceType.King,
      CorePieceType.Knight,
      CorePieceType.None,
      MOVE_FLAG_CAPTURE,
    );
    expect(staticExchangeEvaluation(retreatXrayBlack, kxf4Illegal)).toBe(SEE_ILLEGAL_CAPTURE);
  });

  it('handles en passant captures including horizontal pin illegality and vertical x-ray reveal', () => {
    // 1. Undefended en passant: White Pe5 captures Black pd5 en passant on d6 -> +100
    const epClean = createPositionFromFen(
      '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1',
    );
    expect(staticExchangeEvaluation(epClean, findPseudoMove(epClean, 'e5d6'))).toBe(100);

    // 2. Defended en passant: Black Pe7 defends d6 -> e5xd6 (+100), e7xd6 (0) -> 0
    const epDefended = createPositionFromFen(
      '4k3/4p3/8/3pP3/8/8/8/4K3 w - d6 0 1',
    );
    expect(staticExchangeEvaluation(epDefended, findPseudoMove(epDefended, 'e5d6'))).toBe(0);

    // 3. Horizontal en passant pin (Ka5 - Pb5 - pc5 - Rh5): b5xc6 removes BOTH b5 and c5 -> ILLEGAL!
    const epHorizPin = createPositionFromFen(
      '4k3/8/8/KPp4r/8/8/8/8 w - c6 0 1',
    );
    const illegalEp = encodeMove(
      algebraicToSquare('b5'),
      algebraicToSquare('c6'),
      CorePieceType.Pawn,
      CorePieceType.Pawn,
      CorePieceType.None,
      MOVE_FLAG_CAPTURE | MOVE_FLAG_EN_PASSANT,
    );
    expect(staticExchangeEvaluation(epHorizPin, illegalEp)).toBe(SEE_ILLEGAL_CAPTURE);
    expect(staticExchangeEvaluation(epHorizPin, illegalEp, true)).toBe(SEE_ILLEGAL_CAPTURE);

    // 4. En passant removes captured pawn c5, uncovering Black Rc1's vertical attack on c6!
    // b5xc6 (+100), Rc1xc6 (0) -> 0
    const epVerticalXray = createPositionFromFen(
      '4k3/8/8/1Pp5/8/8/6K1/2r5 w - c6 0 1',
    );
    expect(
      staticExchangeEvaluation(epVerticalXray, findPseudoMove(epVerticalXray, 'b5c6')),
    ).toBe(0);
  });

  it('handles quiet promotions, capturing promotions, underpromotions, and back-rank swap promotions', () => {
    // 1. Quiet promotion undefended: c7-c8=Q -> +840
    const quietPromo = createPositionFromFen('4k3/2P5/8/8/8/8/8/4K3 w - - 0 1');
    expect(staticExchangeEvaluation(quietPromo, findPseudoMove(quietPromo, 'c7c8q'))).toBe(
      SEE_PIECE_VALUES[CorePieceType.Queen] - SEE_PIECE_VALUES[CorePieceType.Pawn],
    );
    // Quiet underpromotion to Knight: c7-c8=N -> +220
    expect(staticExchangeEvaluation(quietPromo, findPseudoMove(quietPromo, 'c7c8n'))).toBe(
      SEE_PIECE_VALUES[CorePieceType.Knight] - SEE_PIECE_VALUES[CorePieceType.Pawn],
    );

    // 2. Quiet promotion defended by Rook (Ra8): +840 - 940 = -100
    const quietPromoDef = createPositionFromFen('r3k3/2P5/8/8/8/8/8/4K3 w - - 0 1');
    expect(staticExchangeEvaluation(quietPromoDef, findPseudoMove(quietPromoDef, 'c7c8q'))).toBe(
      -100,
    );

    // 3. Capturing promotion on d8 taking Rook(500), defended by Ra8:
    // c7xd8=Q (+500 + 840 = +1340), Ra8xd8 (-940) -> +400
    const capPromoDef = createPositionFromFen('r2rk3/2P5/8/8/8/8/8/4K3 w - - 0 1');
    expect(staticExchangeEvaluation(capPromoDef, findPseudoMove(capPromoDef, 'c7d8q'))).toBe(400);

    // 4. Multi-step back-rank swap where a second White pawn promotes mid-exchange!
    const multiPromoSwap = createPositionFromFen('r2n3k/2P1P3/5b2/8/8/8/8/4K3 w - - 0 1');
    expect(staticExchangeEvaluation(multiPromoSwap, findPseudoMove(multiPromoSwap, 'c7d8q'))).toBe(
      620,
    );
  });

  it('orders PV, TT, Promotions, Good/Equal Captures, Minor Trades, Killers, History, Quiet, Unfavourable Captures, and Illegal Captures properly', () => {
    const pos = createPositionFromFen(
      '3q2kr/1pP5/2n3p1/1B1nB2p/3Pp3/2N5/8/3Q1K2 w - - 0 1',
    );
    const ordering = new MoveOrderingTables();

    const pvMove = findPseudoMove(pos, 'f1g2');
    const ttMove = findPseudoMove(pos, 'f1e1');
    const killer1 = findPseudoMove(pos, 'c3b1');
    const killer2 = findPseudoMove(pos, 'd1d2');
    const histQuiet = findPseudoMove(pos, 'd1c1');
    const plainQuiet = findPseudoMove(pos, 'c3a4');

    ordering.recordBetaCutoff(CoreColor.White, 0, killer2, 3);
    ordering.recordBetaCutoff(CoreColor.White, 0, killer1, 3);
    ordering.recordBetaCutoff(CoreColor.White, 2, histQuiet, 4);

    const promoGood = findPseudoMove(pos, 'c7d8q'); // capturing promotion (+1780)
    const winCap = findPseudoMove(pos, 'e5h8'); // BxR defended by Kg8 (+165)
    const equalCap = findPseudoMove(pos, 'c3d5'); // NxN defended by Qd8 (0)
    const minorTrade = findPseudoMove(pos, 'b5c6'); // BxN defended by b7 (-15)
    const badQueenCap = findPseudoMove(pos, 'd1h5'); // QxP defended by g6 (-840)

    expect(staticExchangeEvaluation(pos, winCap)).toBe(
      SEE_PIECE_VALUES[CorePieceType.Rook] - SEE_PIECE_VALUES[CorePieceType.Bishop],
    );
    expect(staticExchangeEvaluation(pos, equalCap)).toBe(0);
    expect(staticExchangeEvaluation(pos, minorTrade)).toBe(-15);
    expect(staticExchangeEvaluation(pos, badQueenCap)).toBe(
      SEE_PIECE_VALUES[CorePieceType.Pawn] - SEE_PIECE_VALUES[CorePieceType.Queen],
    );

    const score = (m: EncodedMove) =>
      ordering.scoreMove(m, CoreColor.White, 0, pvMove, ttMove, pos, true);

    expect(score(pvMove)).toBeGreaterThan(score(ttMove));
    expect(score(ttMove)).toBeGreaterThan(score(promoGood));
    expect(score(promoGood)).toBeGreaterThan(score(winCap));
    expect(score(winCap)).toBeGreaterThan(score(equalCap));
    expect(score(equalCap)).toBeGreaterThan(score(minorTrade));
    expect(score(minorTrade)).toBeGreaterThan(score(killer1));
    expect(score(killer1)).toBeGreaterThan(score(killer2));
    expect(score(killer2)).toBeGreaterThan(score(histQuiet));
    expect(score(histQuiet)).toBeGreaterThan(score(plainQuiet));
    expect(score(plainQuiet)).toBeGreaterThan(score(badQueenCap));

    // Also verify illegal pseudo-legal capture is ordered strictly below bad legal captures
    const pinnedPos = createPositionFromFen('4r1k1/8/8/8/3p4/8/4N3/4K3 w - - 0 1');
    const illegalCap = encodeMove(
      algebraicToSquare('e2'),
      algebraicToSquare('d4'),
      CorePieceType.Knight,
      CorePieceType.Pawn,
      CorePieceType.None,
      MOVE_FLAG_CAPTURE,
    );
    expect(
      ordering.scoreMove(illegalCap, CoreColor.White, 0, 0, 0, pinnedPos, true),
    ).toBeLessThan(score(badQueenCap));

    // Verify quiet non-capture returns SEE = 0
    expect(staticExchangeEvaluation(pos, plainQuiet)).toBe(0);
    const startPos = createPositionFromFen(CORE_STARTING_FEN);
    expect(staticExchangeEvaluation(startPos, findPseudoMove(startPos, 'e2e4'))).toBe(0);
  });

  it('preserves forcing negative-SEE tactical sacrifices in search while maintaining search integrity', () => {
    const engine = new FirebrandSearchEngine();

    // Queen deflection sacrifice (negative SEE) leading to forced back-rank mate:
    // 1. Qxe8+! Rxe8 2. Rxe8# (mate in 2)
    const deflection = engine.searchFen(
      '3qr1k1/5ppp/8/8/8/8/4QPPP/4R1K1 w - - 0 1',
      {limits: {maxDepth: 4}, clearTable: true},
    );
    expect(deflection.bestMoveUci).toBe('e2e8');
    expect(deflection.mateIn).toBe(2);
  });
});
