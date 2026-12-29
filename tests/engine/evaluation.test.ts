import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  EnginePosition,
  createPositionFromFen,
  evaluate,
  evaluateBreakdown,
  MATERIAL_EG,
  MATERIAL_MG,
  MAX_GAME_PHASE,
  CorePieceType,
} from '../../src/chess/engine';

/** Helper: vertically mirror and colour-swap a FEN string (preserving counters). */
function flipColorsFen(fen: string): string {
  const [placement, active, castling, ep, half, full] = fen.split(' ');
  const flippedRanks = placement
    .split('/')
    .reverse()
    .map((rank) =>
      rank
        .split('')
        .map((ch) => {
          if (ch >= 'a' && ch <= 'z') return ch.toUpperCase();
          if (ch >= 'A' && ch <= 'Z') return ch.toLowerCase();
          return ch;
        })
        .join(''),
    )
    .join('/');
  const flippedActive = active === 'w' ? 'b' : 'w';
  const flippedCastle =
    castling === '-'
      ? '-'
      : castling
          .split('')
          .map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()))
          .sort((a, b) => 'KQkq'.indexOf(a) - 'KQkq'.indexOf(b))
          .join('');
  const flippedEp =
    ep === '-' ? '-' : `${ep[0]}${9 - Number.parseInt(ep[1], 10)}`;
  return `${flippedRanks} ${flippedActive} ${flippedCastle} ${flippedEp} ${half} ${full}`;
}

/** Helper: horizontally mirror a FEN string (files a<->h). */
function mirrorHorizontalFen(fen: string): string {
  const [placement, active, castling, ep, half, full] = fen.split(' ');
  const mirroredRanks = placement
    .split('/')
    .map((rank) => rank.split('').reverse().join(''))
    .join('/');
  const mirroredEp =
    ep === '-'
      ? '-'
      : `${String.fromCharCode(104 - (ep.charCodeAt(0) - 97))}${ep[1]}`;
  return `${mirroredRanks} ${active} ${castling} ${mirroredEp} ${half} ${full}`;
}

describe('Static position evaluation and component breakdown', () => {
  it('evaluates material balance accurately and excludes kings from material', () => {
    const start = createPositionFromFen(CORE_STARTING_FEN);
    const startBd = evaluateBreakdown(start);
    expect(startBd.material.mg).toBe(0);
    expect(startBd.material.eg).toBe(0);
    expect(startBd.material.tapered).toBe(0);
    expect(startBd.phase).toBe(MAX_GAME_PHASE);

    // Extra White pawn
    const extraPawn = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'),
    );
    expect(extraPawn.material.mg).toBe(MATERIAL_MG[CorePieceType.Pawn]);
    expect(extraPawn.material.eg).toBe(MATERIAL_EG[CorePieceType.Pawn]);
    expect(extraPawn.phase).toBe(0);

    // Extra Black rook
    const extraBlackRook = evaluateBreakdown(
      createPositionFromFen('4k2r/8/8/8/8/8/8/4K3 w - - 0 1'),
    );
    expect(extraBlackRook.material.mg).toBe(-MATERIAL_MG[CorePieceType.Rook]);
    expect(extraBlackRook.material.eg).toBe(-MATERIAL_EG[CorePieceType.Rook]);

    // Extra White queen
    const extraWhiteQueen = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/3Q4/8/8/4K3 w - - 0 1'),
    );
    expect(extraWhiteQueen.material.mg).toBe(MATERIAL_MG[CorePieceType.Queen]);
    expect(extraWhiteQueen.material.eg).toBe(MATERIAL_EG[CorePieceType.Queen]);
  });

  it('maintains exact colour-swap symmetry and horizontal mirror symmetry', () => {
    const testPositions = [
      CORE_STARTING_FEN,
      'r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
      'r2q1rk1/pp2ppbp/2np1np1/8/3NP3/2N1BP2/PPPQ2PP/2KR1B1R w - - 2 10',
      '4k3/pp3p2/2p5/4P3/3P4/8/PPP5/4K3 w - - 0 20',
    ];

    for (const fen of testPositions) {
      const a = createPositionFromFen(fen);
      const b = createPositionFromFen(flipColorsFen(fen));
      const bdA = evaluateBreakdown(a);
      const bdB = evaluateBreakdown(b);

      const neg = (v: number) => (v === 0 ? 0 : -v);
      expect(bdA.phase).toBe(bdB.phase);
      expect(bdA.totalSideToMove).toBe(bdB.totalSideToMove);
      expect(bdA.totalWhitePerspective).toBe(neg(bdB.totalWhitePerspective));
      expect(bdA.material.tapered).toBe(neg(bdB.material.tapered));
      expect(bdA.pawnStructure.tapered).toBe(neg(bdB.pawnStructure.tapered));
      expect(bdA.mobility.tapered).toBe(neg(bdB.mobility.tapered));
      expect(bdA.kingSafety.tapered).toBe(neg(bdB.kingSafety.tapered));
    }

    // Horizontal mirror symmetry (no castling flags)
    const asymFen = '4k3/1p3p2/8/2B5/4N3/8/P4P2/4K3 w - - 0 20';
    const orig = evaluateBreakdown(createPositionFromFen(asymFen));
    const mirrored = evaluateBreakdown(
      createPositionFromFen(mirrorHorizontalFen(asymFen)),
    );
    expect(orig.totalWhitePerspective).toBe(mirrored.totalWhitePerspective);
    expect(orig.pieceSquare.tapered).toBe(mirrored.pieceSquare.tapered);
    expect(orig.pawnStructure.tapered).toBe(mirrored.pawnStructure.tapered);
  });

  it('rewards central knights, passed/connected pawns, and penalizes doubled/isolated pawns', () => {
    const centralKnight = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/4N3/8/8/4K3 w - - 0 1'),
    );
    const rimKnight = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/7N/8/8/4K3 w - - 0 1'),
    );
    expect(centralKnight.pieceSquare.tapered).toBeGreaterThan(
      rimKnight.pieceSquare.tapered,
    );
    expect(centralKnight.mobility.tapered).toBeGreaterThan(
      rimKnight.mobility.tapered,
    );

    const healthyPawns = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/8/8/2PP4/4K3 w - - 0 1'),
    );
    const doubledPawns = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/8/2P5/2P5/4K3 w - - 0 1'),
    );
    expect(healthyPawns.pawnStructure.tapered).toBeGreaterThan(
      doubledPawns.pawnStructure.tapered,
    );

    // Connected passed pawns on the 6th rank > isolated pawn on 2nd
    const connectedPassed = evaluateBreakdown(
      createPositionFromFen('4k3/8/3PP3/8/8/8/8/4K3 w - - 0 1'),
    );
    const unadvancedPawns = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/8/8/P6P/4K3 w - - 0 1'),
    );
    expect(connectedPassed.pawnStructure.tapered).toBeGreaterThan(
      unadvancedPawns.pawnStructure.tapered,
    );
  });

  it('rewards bishop pair, open-file rooks, and seventh-rank rook penetration', () => {
    const pair = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/8/8/8/2B1KB2 w - - 0 1'),
    );
    const single = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/8/8/8/2B1K3 w - - 0 1'),
    );
    expect(pair.bishopPair.tapered).toBeGreaterThan(single.bishopPair.tapered);

    const openRook = evaluateBreakdown(
      createPositionFromFen('4k3/p7/8/8/8/8/P7/3RK3 w - - 0 1'),
    );
    const closedRook = evaluateBreakdown(
      createPositionFromFen('4k3/3p4/8/8/8/8/3P4/3RK3 w - - 0 1'),
    );
    expect(openRook.rookActivity.tapered).toBeGreaterThan(
      closedRook.rookActivity.tapered,
    );

    const rook7th = evaluateBreakdown(
      createPositionFromFen('4k3/3R4/8/8/8/8/8/4K3 w - - 0 1'),
    );
    const rook3rd = evaluateBreakdown(
      createPositionFromFen('4k3/8/8/8/8/3R4/8/4K3 w - - 0 1'),
    );
    expect(rook7th.rookActivity.tapered).toBeGreaterThan(
      rook3rd.rookActivity.tapered,
    );
  });

  it('evaluates king safety in middlegame and king centralization in pure endgame', () => {
    // Intact castled king pawn shield vs exposed king in middlegame (with queens/rooks present)
    const shielded = evaluateBreakdown(
      createPositionFromFen('r4rk1/ppp2ppp/8/8/8/8/PPP2PPP/R4RK1 w - - 0 1'),
    );
    const exposed = evaluateBreakdown(
      createPositionFromFen('r4rk1/ppp2ppp/8/8/8/8/PPP5/R4RK1 w - - 0 1'),
    );
    expect(shielded.kingSafety.mg).toBeGreaterThan(exposed.kingSafety.mg);

    // Pure king-and-pawn endgame: centralized king beats corner king, kingSafety fades to 0
    const activeKingEg = evaluateBreakdown(
      createPositionFromFen('7k/8/8/8/3K4/8/4P3/8 w - - 0 1'),
    );
    const passiveKingEg = evaluateBreakdown(
      createPositionFromFen('7k/8/8/8/8/8/4P3/K7 w - - 0 1'),
    );
    expect(activeKingEg.phase).toBe(0);
    expect(activeKingEg.kingSafety.tapered).toBe(0);
    expect(activeKingEg.pieceSquare.eg).toBeGreaterThan(
      passiveKingEg.pieceSquare.eg,
    );
  });

  it('never mutates the supplied position and matches evaluate() with breakdown totalSideToMove', () => {
    const pos = createPositionFromFen(
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
    );
    const before = pos.snapshot();
    const score = evaluate(pos);
    const bd = evaluateBreakdown(pos);
    expect(score).toBe(bd.totalSideToMove);
    expect(EnginePosition.snapshotsEqual(before, pos.snapshot())).toBe(true);
  });
});
