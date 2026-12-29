import {describe, expect, it} from 'vitest';
import {
  CoreColor,
  EnginePosition,
  FirebrandCore,
  algebraicToSquare,
  squareToAlgebraic,
} from '../../src/chess/engine/core';

describe('Attack detection, check detection, and legal move generation', () => {
  it('identifies attacks from all six piece types accurately', () => {
    // Pawns
    const wp = FirebrandCore.fromFen('4k3/8/8/8/3P4/8/8/4K3 w - - 0 1');
    expect(wp.isSquareAttacked('c5', CoreColor.White)).toBe(true);
    expect(wp.isSquareAttacked('e5', CoreColor.White)).toBe(true);
    expect(wp.isSquareAttacked('d5', CoreColor.White)).toBe(false);

    const bp = FirebrandCore.fromFen('4k3/8/8/3p4/8/8/8/4K3 w - - 0 1');
    expect(bp.isSquareAttacked('c4', CoreColor.Black)).toBe(true);
    expect(bp.isSquareAttacked('e4', CoreColor.Black)).toBe(true);
    expect(bp.isSquareAttacked('d4', CoreColor.Black)).toBe(false);

    // Knight
    const n = FirebrandCore.fromFen('4k3/8/8/8/3N4/8/8/4K3 w - - 0 1');
    for (const sq of ['b3', 'b5', 'c2', 'c6', 'e2', 'e6', 'f3', 'f5']) {
      expect(n.isSquareAttacked(sq, CoreColor.White)).toBe(true);
    }
    expect(n.isSquareAttacked('d5', CoreColor.White)).toBe(false);

    // Bishop & blocking
    const b = FirebrandCore.fromFen('4k3/8/5p2/8/3B4/8/8/4K3 w - - 0 1');
    expect(b.isSquareAttacked('f6', CoreColor.White)).toBe(true);
    expect(b.isSquareAttacked('g7', CoreColor.White)).toBe(false);

    // Rook & blocking
    const r = FirebrandCore.fromFen('4k3/8/8/8/3R1p2/8/8/4K3 w - - 0 1');
    expect(r.isSquareAttacked('f4', CoreColor.White)).toBe(true);
    expect(r.isSquareAttacked('g4', CoreColor.White)).toBe(false);

    // Queen & King
    const qk = FirebrandCore.fromFen('4k3/8/8/8/3Q4/8/8/4K3 w - - 0 1');
    expect(qk.isSquareAttacked('h8', CoreColor.White)).toBe(true);
    expect(qk.isSquareAttacked('d8', CoreColor.White)).toBe(true);
    expect(qk.isSquareAttacked('f2', CoreColor.White)).toBe(true);
  });

  it('distinguishes attacks from legal moves (pinned piece still attacks)', () => {
    // White rook on e2 is pinned to e1 king by Black rook on e8.
    // It CANNOT legally move to d2, yet it STILL attacks d2!
    const core = FirebrandCore.fromFen('4r2k/8/8/8/8/8/4R3/4K3 w - - 0 1');
    expect(core.isSquareAttacked('d2', CoreColor.White)).toBe(true);
    const moves = core.getLegalMovesUci();
    expect(moves).not.toContain('e2d2');
    expect(moves).toContain('e2e4');
    expect(moves).toContain('e2e8');
  });

  it('detects discovered check and double check', () => {
    // White bishop on d4 blocks White rook on d1 from Black king on d8.
    // Moving bishop to f6 discovers check AND gives direct bishop check -> DOUBLE CHECK!
    const core = FirebrandCore.fromFen('3k4/8/8/8/3B4/8/8/3RK3 w - - 0 1');
    expect(core.isInCheck(CoreColor.Black)).toBe(false);
    expect(core.makeUciMove('d4f6')).not.toBeNull();
    expect(core.isInCheck(CoreColor.Black)).toBe(true);
    expect(core.isDoubleCheck(CoreColor.Black)).toBe(true);

    const attackers = core
      .getAttackers('d8', CoreColor.White)
      .map(squareToAlgebraic)
      .sort();
    expect(attackers).toEqual(['d1', 'f6']);

    // Under double check, only king moves are legal (no blocking or single capture)
    const evasions = core.getDecodedLegalMoves();
    expect(evasions.length).toBeGreaterThan(0);
    for (const move of evasions) {
      expect(move.fromAlgebraic).toBe('d8');
    }
  });

  it('enforces all castling rules including allowing b1/b8 attacked on queenside castle', () => {
    // Black rook attacking b1 does NOT forbid White queenside castling (e1,d1,c1 are safe)
    const b1Attacked = FirebrandCore.fromFen('1r2k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(b1Attacked.getLegalMovesUci()).toContain('e1c1');

    // Black rook attacking c1 forbids White queenside castling
    const c1Attacked = FirebrandCore.fromFen('2r1k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(c1Attacked.getLegalMovesUci()).not.toContain('e1c1');

    // Black rook attacking f1 forbids White kingside castling
    const f1Attacked = FirebrandCore.fromFen('4k2r/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    const f1Blocked = FirebrandCore.fromFen('5r2/6k1/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(f1Attacked.getLegalMovesUci()).toContain('e1g1');
    expect(f1Blocked.getLegalMovesUci()).not.toContain('e1g1');
    expect(f1Blocked.getLegalMovesUci()).toContain('e1c1');

    // Castling out of check is forbidden
    const inCheck = FirebrandCore.fromFen('4r3/6k1/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(inCheck.getLegalMovesUci()).not.toContain('e1g1');
    expect(inCheck.getLegalMovesUci()).not.toContain('e1c1');
  });

  it('prevents en passant that exposes the king to a horizontal discovered check', () => {
    // White king a5, White pawn d5, Black pawn e5 just pushed from e7, Black rook h5
    const core = FirebrandCore.fromFen('4k3/8/8/K2Pp2r/8/8/8/8 w - e6 0 2');
    expect(core.getLegalMovesUci()).not.toContain('d5e6');
  });

  it('generates all four promotion pieces for pushes and captures', () => {
    const core = FirebrandCore.fromFen('1r5k/P7/8/8/8/8/8/4K3 w - - 0 1');
    const moves = core.getLegalMovesUci();
    expect(moves).toContain('a7a8q');
    expect(moves).toContain('a7a8r');
    expect(moves).toContain('a7a8b');
    expect(moves).toContain('a7a8n');
    expect(moves).toContain('a7b8q');
    expect(moves).toContain('a7b8r');
    expect(moves).toContain('a7b8b');
    expect(moves).toContain('a7b8n');
  });
});

describe('Exact reversible makeMove / unmakeMove restoration', () => {
  const restorationCases: Array<{name: string; fen: string; uci?: string}> = [
    {
      name: 'ordinary quiet move and fullmove/halfmove clock updates',
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 3 7',
      uci: 'g8f6',
    },
    {
      name: 'capture resetting halfmove clock',
      fen: '4k3/8/8/3p4/4P3/8/8/4K3 w - - 12 20',
      uci: 'e4d5',
    },
    {
      name: 'White kingside castling',
      fen: 'r3k2r/8/8/8/3ppp2/8/8/R3K2R w KQkq - 4 10',
      uci: 'e1g1',
    },
    {
      name: 'White queenside castling',
      fen: 'r3k2r/8/8/8/3ppp2/8/8/R3K2R w KQkq - 4 10',
      uci: 'e1c1',
    },
    {
      name: 'Black kingside castling',
      fen: 'r3k2r/8/8/8/3PPP2/8/8/R3K2R b KQkq - 4 10',
      uci: 'e8g8',
    },
    {
      name: 'Black queenside castling',
      fen: 'r3k2r/8/8/8/3PPP2/8/8/R3K2R b KQkq - 4 10',
      uci: 'e8c8',
    },
    {
      name: 'White en passant capture',
      fen: '4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 15',
      uci: 'd5e6',
    },
    {
      name: 'Black en passant capture',
      fen: '4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 15',
      uci: 'd4e3',
    },
    {
      name: 'double pawn push setting en passant square',
      fen: '4k3/8/8/8/8/8/4P3/4K3 w - - 5 3',
      uci: 'e2e4',
    },
    {
      name: 'rook capture on home square revoking enemy castling rights',
      fen: 'r3k2r/8/8/8/8/8/7R/4K3 w kq - 9 11',
      uci: 'h2h8',
    },
    {
      name: 'promotion to knight',
      fen: '7k/P7/8/8/8/8/8/4K3 w - - 3 25',
      uci: 'a7a8n',
    },
    {
      name: 'capture-promotion to queen',
      fen: '1r5k/P7/8/8/8/8/8/4K3 w - - 3 25',
      uci: 'a7b8q',
    },
  ];

  for (const tc of restorationCases) {
    it(`restores complete state for ${tc.name}`, () => {
      const core = FirebrandCore.fromFen(tc.fen);
      const beforeSnap = core.snapshot();
      const beforeFen = core.toFen();

      const applied = core.makeUciMove(tc.uci!);
      expect(applied).not.toBeNull();
      expect(core.getUndoDepth()).toBe(1);
      expect(core.toFen()).not.toBe(beforeFen);

      const undone = core.unmakeMove();
      expect(undone).toBe(applied);
      expect(core.getUndoDepth()).toBe(0);
      expect(core.toFen()).toBe(beforeFen);
      expect(EnginePosition.snapshotsEqual(beforeSnap, core.snapshot())).toBe(true);
    });
  }

  it('returns null safely when unmakeMove is called on an empty undo stack', () => {
    const core = FirebrandCore.fromStartPosition();
    expect(core.unmakeMove()).toBeNull();
    expect(core.getPieceAt(algebraicToSquare('e1'))).toBeGreaterThan(0);
  });
});
