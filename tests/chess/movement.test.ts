import {describe, expect, it} from 'vitest';
import {
  getDisplayFiles,
  getDisplayRanks,
  getOrderedBoardSquares,
  indicesToSquare,
  isLightSquare,
  squareToBoardIndices,
} from '../../src/chess/game/boardCoordinates';
import {ChessGame} from '../../src/chess/game/ChessGame';

describe('Basic piece movement', () => {
  it('allows valid starting position pawn single and double pushes', () => {
    const game = new ChessGame();
    const e2Moves = game.getLegalMoves('e2').map((m) => m.to).sort();
    expect(e2Moves).toEqual(['e3', 'e4']);

    const push = game.makeMove({from: 'e2', to: 'e4'});
    expect(push.success).toBe(true);
    expect(push.move?.san).toBe('e4');
    expect(game.getPiece('e4')).toEqual({square: 'e4', type: 'p', color: 'w'});
    expect(game.getPiece('e2')).toBeNull();
  });

  it('prevents pawns from moving forward onto occupied squares or moving two squares after leaving home rank', () => {
    const game = new ChessGame('4k3/8/8/8/4p3/4P3/8/4K3 w - - 0 1');
    expect(game.getLegalMoves('e3')).toHaveLength(0);
    expect(game.makeMove({from: 'e3', to: 'e4'}).success).toBe(false);

    const doublePushTest = new ChessGame('4k3/8/8/8/8/4P3/8/4K3 w - - 0 1');
    expect(doublePushTest.makeMove({from: 'e3', to: 'e5'}).success).toBe(false);
    expect(doublePushTest.makeMove({from: 'e3', to: 'e4'}).success).toBe(true);
  });

  it('handles diagonal pawn captures accurately', () => {
    const game = new ChessGame('4k3/8/8/3p1p2/4P3/8/8/4K3 w - - 0 1');
    const destinations = game.getLegalMoves('e4').map((m) => m.to).sort();
    expect(destinations).toEqual(['d5', 'e5', 'f5']);

    const capture = game.makeMove({from: 'e4', to: 'd5'});
    expect(capture.success).toBe(true);
    expect(capture.move?.isCapture).toBe(true);
    expect(capture.move?.captured).toBe('p');
  });

  it('handles knight L-shaped movement and jumping over intervening pieces', () => {
    const game = new ChessGame();
    const g1Moves = game.getLegalMoves('g1').map((m) => m.to).sort();
    expect(g1Moves).toEqual(['f3', 'h3']);

    const jump = game.makeMove({from: 'g1', to: 'f3'});
    expect(jump.success).toBe(true);
    expect(jump.move?.san).toBe('Nf3');
    expect(game.makeMove({from: 'b8', to: 'c6'}).success).toBe(true);
    expect(game.makeMove({from: 'f3', to: 'f4'}).success).toBe(false);
  });

  it('handles bishop diagonal movement and respects blocking pieces', () => {
    const game = new ChessGame('4k3/8/5p2/8/3B4/8/1P6/4K3 w - - 0 1');
    const targets = game.getLegalMoves('d4').map((m) => m.to).sort();
    expect(targets).toEqual([
      'a7',
      'b6',
      'c3',
      'c5',
      'e3',
      'e5',
      'f2',
      'f6',
      'g1',
    ]);
    // Blocked past f6 capture square
    expect(game.makeMove({from: 'd4', to: 'g7'}).success).toBe(false);
    // Cannot capture own pawn on b2
    expect(game.makeMove({from: 'd4', to: 'b2'}).success).toBe(false);
    // Can capture enemy pawn on f6
    expect(game.makeMove({from: 'd4', to: 'f6'}).success).toBe(true);
  });

  it('handles rook orthogonal movement and respects blocking pieces', () => {
    const game = new ChessGame('4k3/3p4/8/8/3R1P2/8/8/4K3 w - - 0 1');
    const targets = game.getLegalMoves('d4').map((m) => m.to).sort();
    expect(targets).toEqual([
      'a4',
      'b4',
      'c4',
      'd1',
      'd2',
      'd3',
      'd5',
      'd6',
      'd7',
      'e4',
    ]);
    expect(game.makeMove({from: 'd4', to: 'd8'}).success).toBe(false);
    expect(game.makeMove({from: 'd4', to: 'g4'}).success).toBe(false);
    expect(game.makeMove({from: 'd4', to: 'e4'}).success).toBe(true);
  });

  it('handles queen combined rank, file, and diagonal movement', () => {
    const game = new ChessGame('4k3/8/8/8/3Q4/8/8/4K3 w - - 0 1');
    const targets = game.getLegalMoves('d4').map((m) => m.to);
    expect(targets).toHaveLength(27);
    expect(game.makeMove({from: 'd4', to: 'h8'}).success).toBe(true);
  });

  it('handles king single-square movement in all directions', () => {
    const game = new ChessGame('7k/8/8/8/3K4/8/8/8 w - - 0 1');
    const targets = game.getLegalMoves('d4').map((m) => m.to).sort();
    expect(targets).toEqual([
      'c3',
      'c4',
      'c5',
      'd3',
      'd5',
      'e3',
      'e4',
      'e5',
    ]);
    expect(game.makeMove({from: 'd4', to: 'd6'}).success).toBe(false);
    expect(game.makeMove({from: 'd4', to: 'e5'}).success).toBe(true);
  });

  it('prevents moving opponent pieces out of turn', () => {
    const game = new ChessGame();
    expect(game.getTurn()).toBe('w');
    const attempt = game.makeMove({from: 'e7', to: 'e5'});
    expect(attempt.success).toBe(false);
    expect(game.getTurn()).toBe('w');
  });
});

describe('Board coordinate mapping and orientation reversal', () => {
  it('places White at bottom when unflipped and Black at bottom when flipped', () => {
    const whiteCells = getOrderedBoardSquares('white');
    expect(whiteCells[0].square).toBe('a8');
    expect(whiteCells[7].square).toBe('h8');
    expect(whiteCells[56].square).toBe('a1');
    expect(whiteCells[63].square).toBe('h1');

    const blackCells = getOrderedBoardSquares('black');
    expect(blackCells[0].square).toBe('h1');
    expect(blackCells[7].square).toBe('a1');
    expect(blackCells[56].square).toBe('h8');
    expect(blackCells[63].square).toBe('a8');

    expect(getDisplayFiles('white').join('')).toBe('abcdefgh');
    expect(getDisplayFiles('black').join('')).toBe('hgfedcba');
    expect(getDisplayRanks('white').join('')).toBe('87654321');
    expect(getDisplayRanks('black').join('')).toBe('12345678');
  });

  it('keeps square colors and board array indices consistent under flipping', () => {
    expect(isLightSquare('a1')).toBe(false);
    expect(isLightSquare('h1')).toBe(true);
    expect(isLightSquare('a8')).toBe(true);
    expect(isLightSquare('h8')).toBe(false);

    const blackCells = getOrderedBoardSquares('black');
    const e4 = blackCells.find((c) => c.square === 'e4')!;
    expect(e4.displayRow).toBe(3);
    expect(e4.displayCol).toBe(3);
    expect(e4.boardRow).toBe(4);
    expect(e4.boardCol).toBe(4);
    expect(indicesToSquare(e4.boardRow, e4.boardCol)).toBe('e4');
    expect(squareToBoardIndices('e4')).toEqual({row: 4, col: 4});
  });
});
