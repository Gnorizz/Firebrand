import {describe, expect, it} from 'vitest';
import {ChessGame} from '../../src/chess/game/ChessGame';

describe('Special chess moves', () => {
  describe('Castling', () => {
    it('supports White and Black kingside castling', () => {
      const game = new ChessGame(
        'r3k2r/8/8/8/3ppp2/8/8/R3K2R w KQkq - 0 1',
      );
      const whiteCastle = game.makeMove({from: 'e1', to: 'g1'});
      expect(whiteCastle.success).toBe(true);
      expect(whiteCastle.move?.san).toBe('O-O');
      expect(whiteCastle.move?.isCastleKingside).toBe(true);
      expect(game.getPiece('g1')?.type).toBe('k');
      expect(game.getPiece('f1')?.type).toBe('r');
      expect(game.getPiece('h1')).toBeNull();

      const blackCastle = game.makeMove({from: 'e8', to: 'g8'});
      expect(blackCastle.success).toBe(true);
      expect(blackCastle.move?.san).toBe('O-O');
      expect(blackCastle.move?.isCastleKingside).toBe(true);
      expect(game.getPiece('g8')?.type).toBe('k');
      expect(game.getPiece('f8')?.type).toBe('r');
    });

    it('supports White and Black queenside castling', () => {
      const game = new ChessGame(
        'r3k2r/8/8/8/3ppp2/8/8/R3K2R w KQkq - 0 1',
      );
      const whiteCastle = game.makeMove({from: 'e1', to: 'c1'});
      expect(whiteCastle.success).toBe(true);
      expect(whiteCastle.move?.san).toBe('O-O-O');
      expect(whiteCastle.move?.isCastleQueenside).toBe(true);
      expect(game.getPiece('c1')?.type).toBe('k');
      expect(game.getPiece('d1')?.type).toBe('r');
      expect(game.getPiece('a1')).toBeNull();

      const blackCastle = game.makeMove({from: 'e8', to: 'c8'});
      expect(blackCastle.success).toBe(true);
      expect(blackCastle.move?.san).toBe('O-O-O');
      expect(blackCastle.move?.isCastleQueenside).toBe(true);
      expect(game.getPiece('c8')?.type).toBe('k');
      expect(game.getPiece('d8')?.type).toBe('r');
    });

    it('forbids castling when intervening squares are occupied', () => {
      const game = new ChessGame(
        '4k3/8/8/8/8/8/8/RN2K1BR w KQ - 0 1',
      );
      expect(game.makeMove({from: 'e1', to: 'g1'}).success).toBe(false);
      expect(game.makeMove({from: 'e1', to: 'c1'}).success).toBe(false);
    });

    it('forbids castling after king or rook has moved', () => {
      const game = new ChessGame(
        'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1',
      );
      // Move kingside rook and return it — kingside castling lost, queenside kept
      expect(game.makeMove({from: 'h1', to: 'h2'}).success).toBe(true);
      expect(game.makeMove({from: 'e8', to: 'e7'}).success).toBe(true);
      expect(game.makeMove({from: 'h2', to: 'h1'}).success).toBe(true);
      expect(game.makeMove({from: 'e7', to: 'e8'}).success).toBe(true);

      expect(game.makeMove({from: 'e1', to: 'g1'}).success).toBe(false);
      // Black moved king and returned — cannot castle either side
      expect(game.makeMove({from: 'e1', to: 'c1'}).success).toBe(true);
      expect(game.makeMove({from: 'e8', to: 'g8'}).success).toBe(false);
      expect(game.makeMove({from: 'e8', to: 'c8'}).success).toBe(false);
    });

    it('forbids castling out of check, through check, or into check', () => {
      // Out of check
      const inCheck = new ChessGame('4r2k/8/8/8/8/8/8/R3K2R w KQ - 0 1');
      expect(inCheck.makeMove({from: 'e1', to: 'g1'}).success).toBe(false);
      expect(inCheck.makeMove({from: 'e1', to: 'c1'}).success).toBe(false);

      // Through check on f1
      const throughCheck = new ChessGame('5r1k/8/8/8/8/8/8/R3K2R w KQ - 0 1');
      expect(throughCheck.makeMove({from: 'e1', to: 'g1'}).success).toBe(false);
      expect(throughCheck.makeMove({from: 'e1', to: 'c1'}).success).toBe(true);

      // Into check on g1
      const intoCheck = new ChessGame('6rk/8/8/8/8/8/8/R3K2R w KQ - 0 1');
      expect(intoCheck.makeMove({from: 'e1', to: 'g1'}).success).toBe(false);
    });
  });

  describe('En passant', () => {
    it('allows White en passant capture immediately after Black double pawn push', () => {
      const game = new ChessGame('4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1');
      expect(game.makeMove({from: 'd7', to: 'd5'}).success).toBe(true);

      const ep = game.makeMove({from: 'e5', to: 'd6'});
      expect(ep.success).toBe(true);
      expect(ep.move?.isEnPassant).toBe(true);
      expect(ep.move?.isCapture).toBe(true);
      expect(game.getPiece('d6')).toEqual({square: 'd6', type: 'p', color: 'w'});
      expect(game.getPiece('d5')).toBeNull();
    });

    it('allows Black en passant capture and expires opportunity after one move', () => {
      const game = new ChessGame('4k3/8/8/8/4p3/8/3P4/4K3 w - - 0 1');
      expect(game.makeMove({from: 'd2', to: 'd4'}).success).toBe(true);

      const immediate = game.clone();
      const ep = immediate.makeMove({from: 'e4', to: 'd3'});
      expect(ep.success).toBe(true);
      expect(ep.move?.isEnPassant).toBe(true);
      expect(immediate.getPiece('d4')).toBeNull();

      // Delay by playing unrelated king moves
      expect(game.makeMove({from: 'e8', to: 'd8'}).success).toBe(true);
      expect(game.makeMove({from: 'e1', to: 'd1'}).success).toBe(true);
      expect(game.makeMove({from: 'e4', to: 'd3'}).success).toBe(false);
    });

    it('rejects horizontal-pin en passant that exposes the king to check', () => {
      // White king a5, White pawn d5, Black pawn e5, Black rook h5
      const game = new ChessGame('4k3/4p3/8/K2P3r/8/8/8/8 b - - 0 1');
      expect(game.makeMove({from: 'e7', to: 'e5'}).success).toBe(true);
      expect(game.makeMove({from: 'd5', to: 'e6'}).success).toBe(false);
    });
  });

  describe('Pawn promotion', () => {
    it('detects promotion moves and supports promotion to Queen, Rook, Bishop, and Knight', () => {
      const choices: Array<'q' | 'r' | 'b' | 'n'> = ['q', 'r', 'b', 'n'];
      for (const piece of choices) {
        const game = new ChessGame('7k/P7/8/8/8/8/8/4K3 w - - 0 1');
        expect(game.isPromotionMove('a7', 'a8')).toBe(true);
        const result = game.makeMove({
          from: 'a7',
          to: 'a8',
          promotion: piece,
        });
        expect(result.success).toBe(true);
        expect(result.move?.promotion).toBe(piece);
        expect(game.getPiece('a8')).toEqual({
          square: 'a8',
          type: piece,
          color: 'w',
        });
      }
    });

    it('supports diagonal capture-promotion and rejects non-promotion move detection', () => {
      const game = new ChessGame('1r5k/P7/8/8/8/8/8/4K3 w - - 0 1');
      expect(game.isPromotionMove('a7', 'b8')).toBe(true);
      expect(game.isPromotionMove('e1', 'e2')).toBe(false);

      const res = game.makeMove({from: 'a7', to: 'b8', promotion: 'n'});
      expect(res.success).toBe(true);
      expect(res.move?.san).toBe('axb8=N');
      expect(game.getPiece('b8')).toEqual({square: 'b8', type: 'n', color: 'w'});
    });
  });
});
