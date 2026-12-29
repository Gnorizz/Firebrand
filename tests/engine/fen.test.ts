import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  FirebrandCore,
  validateFenSyntax,
} from '../../src/chess/engine/core';

describe('Independent FEN parsing, validation, and serialisation', () => {
  it('round-trips standard and complex FEN positions verbatim', () => {
    const fens = [
      CORE_STARTING_FEN,
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
      '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
      'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1',
      '4k3/8/8/3Pp3/8/8/8/4K3 w - e6 0 15',
      '4k3/8/8/8/3pP3/8/8/4K3 b - e3 7 42',
    ];
    for (const fen of fens) {
      const core = FirebrandCore.fromFen(fen);
      expect(core.toFen()).toBe(fen);
    }
  });

  it('rejects syntactic FEN errors cleanly', () => {
    const invalidSyntax = [
      '',
      '   ',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -', // 5 fields
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1', // 7 ranks
      'rnbqkbnr/pppppppp/9/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', // invalid digit 9
      'rnbqkbnr/pppppppp/44/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', // adjacent digits
      'rnbqkbnr/ppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', // rank sum 7
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1', // invalid turn
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KK - 0 1', // duplicate castling
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w qK - 0 1', // non-canonical castling
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e4 0 1', // EP on rank 4
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - -1 1', // negative halfmove
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 0', // fullmove < 1
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1.5', // decimal fullmove
    ];

    for (const fen of invalidSyntax) {
      const res = validateFenSyntax(fen);
      expect(res.ok, `Expected syntax error for: ${fen}`).toBe(false);
      expect(res.errorKind).toBe('syntax');
    }
  });

  it('distinguishes syntactic validity from static chess legality', () => {
    const illegalButSyntactic = [
      '8/8/8/8/8/8/8/8 w - - 0 1', // missing kings
      '4k3/8/8/8/8/8/8/4K2K w - - 0 1', // two white kings
      '4k3/P7/8/8/8/8/8/4K3 w - - 0 1', // pawn on 7th ok? Wait rank 8:
      '4k3/8/8/8/8/8/8/4K3 w K - 0 1', // K castling without rook on h1
      '4k3/8/8/8/8/8/8/4K3 w - e6 0 1', // EP target with no pawn behind
      '4k3/8/8/8/8/8/4R3/4K3 w - - 0 1', // Black king already in check while White to move
      '4k3/8/8/8/8/8/8/4K3 b - e6 0 1', // EP rank mismatch for Black to move
    ];
    illegalButSyntactic[2] = 'P3k3/8/8/8/8/8/8/4K3 w - - 0 1'; // pawn on rank 8

    for (const fen of illegalButSyntactic) {
      expect(validateFenSyntax(fen).ok, `Expected valid syntax for: ${fen}`).toBe(true);
      const core = FirebrandCore.fromStartPosition();
      const loaded = core.loadFen(fen, {strict: true});
      expect(loaded.ok, `Expected legality error for: ${fen}`).toBe(false);
      expect(loaded.errorKind).toBe('legality');
      // Active position must remain untouched on error!
      expect(core.toFen()).toBe(CORE_STARTING_FEN);
    }
  });
});
