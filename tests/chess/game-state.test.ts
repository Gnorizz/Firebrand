import {describe, expect, it} from 'vitest';
import {ChessGame} from '../../src/chess/game/ChessGame';
import {GameController} from '../../src/chess/game/GameController';

describe('Legal game state and terminal detection', () => {
  it('prevents moving a pinned piece or stepping the king into check', () => {
    const pinnedGame = new ChessGame('4r2k/8/8/8/8/8/4R3/4K3 w - - 0 1');
    // Rook pinned to king on e-file cannot move horizontally
    expect(pinnedGame.makeMove({from: 'e2', to: 'd2'}).success).toBe(false);
    // Can move along the pin file
    expect(pinnedGame.makeMove({from: 'e2', to: 'e4'}).success).toBe(true);

    const kingCheckTest = new ChessGame('4r2k/8/8/8/8/8/8/3K4 w - - 0 1');
    expect(kingCheckTest.makeMove({from: 'd1', to: 'e1'}).success).toBe(false);
    expect(kingCheckTest.makeMove({from: 'd1', to: 'c1'}).success).toBe(true);
  });

  it('detects check and identifies the exact checked king square', () => {
    const game = new ChessGame('4k3/8/8/8/8/8/4R3/4K3 b - - 0 1');
    const status = game.getStatus();
    expect(status.kind).toBe('check');
    expect(status.isCheck).toBe(true);
    expect(status.isCheckmate).toBe(false);
    expect(status.isGameOver).toBe(false);
    expect(game.getCheckedKingSquare()).toBe('e8');
  });

  it("detects Fool's Mate checkmate accurately", () => {
    const game = new ChessGame();
    expect(game.makeSanMove('f3').success).toBe(true);
    expect(game.makeSanMove('e5').success).toBe(true);
    expect(game.makeSanMove('g4').success).toBe(true);
    const mateMove = game.makeSanMove('Qh4#');
    expect(mateMove.success).toBe(true);
    expect(mateMove.move?.isCheckmate).toBe(true);

    const status = game.getStatus();
    expect(status.kind).toBe('checkmate');
    expect(status.isGameOver).toBe(true);
    expect(status.isCheckmate).toBe(true);
    expect(status.winner).toBe('b');
    expect(status.result).toBe('0-1');
    expect(game.getCheckedKingSquare()).toBe('e1');
    expect(game.getLegalMoves()).toHaveLength(0);
  });

  it("detects Scholar's Mate checkmate for White", () => {
    const controller = new GameController();
    for (const san of ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']) {
      expect(controller.makeSanMove(san).success).toBe(true);
    }
    const snap = controller.getSnapshot();
    expect(snap.status.kind).toBe('checkmate');
    expect(snap.status.winner).toBe('w');
    expect(snap.status.result).toBe('1-0');
    expect(snap.checkedKingSquare).toBe('e8');
    expect(snap.legalMoveCount).toBe(0);
  });

  it('detects stalemate accurately', () => {
    // Classic stalemate: Black king on h8, White queen on g6, White king on f7
    const game = new ChessGame('7k/5K2/6Q1/8/8/8/8/8 b - - 0 1');
    const status = game.getStatus();
    expect(status.kind).toBe('stalemate');
    expect(status.isStalemate).toBe(true);
    expect(status.isDraw).toBe(true);
    expect(status.isCheck).toBe(false);
    expect(status.isGameOver).toBe(true);
    expect(status.result).toBe('1/2-1/2');
    expect(game.getLegalMoves()).toHaveLength(0);
  });

  it('detects draw by insufficient material', () => {
    const positions = [
      '4k3/8/8/8/8/8/8/4K3 w - - 0 1', // K vs K
      '4k3/8/8/8/8/8/4B3/4K3 w - - 0 1', // K+B vs K
      '4k3/8/8/8/8/8/4N3/4K3 w - - 0 1', // K+N vs K
    ];
    for (const fen of positions) {
      const game = new ChessGame(fen);
      const status = game.getStatus();
      expect(status.kind).toBe('draw_insufficient');
      expect(status.isDraw).toBe(true);
      expect(status.result).toBe('1/2-1/2');
    }
  });

  it('detects draw by threefold repetition', () => {
    const game = new ChessGame();
    const cycle = [
      'Nf3',
      'Nf6',
      'Ng1',
      'Ng8',
      'Nf3',
      'Nf6',
      'Ng1',
      'Ng8',
    ];
    for (const san of cycle) {
      expect(game.makeSanMove(san).success).toBe(true);
    }
    const status = game.getStatus();
    expect(status.kind).toBe('draw_threefold');
    expect(status.isDraw).toBe(true);
    expect(status.isGameOver).toBe(true);
    expect(status.result).toBe('1/2-1/2');
  });

  it('detects draw by the fifty-move rule', () => {
    const game = new ChessGame('4k3/8/8/8/8/8/4R3/4K3 w - - 100 75');
    const status = game.getStatus();
    expect(status.kind).toBe('draw_fifty_move');
    expect(status.isDraw).toBe(true);
    expect(status.isGameOver).toBe(true);
    expect(status.result).toBe('1/2-1/2');
  });
});

describe('GameController undo, redo, restart, branching, and orientation', () => {
  it('restores complete chess position (including castling rights and en passant) across undo and redo', () => {
    const controller = new GameController();
    controller.loadFen('r3k2r/3p4/8/4P3/8/8/8/R3K2R b KQkq - 0 1');
    const fenStart = controller.exportFen();

    expect(controller.makeMove({from: 'd7', to: 'd5'}).success).toBe(true);
    const fenAfterDoublePush = controller.exportFen();
    expect(fenAfterDoublePush).toContain(' d6 ');

    expect(controller.makeMove({from: 'e5', to: 'd6'}).success).toBe(true);
    const fenAfterEnPassant = controller.exportFen();
    expect(controller.getPiece('d5')).toBeNull();

    expect(controller.undo()).toBe(true);
    expect(controller.exportFen()).toBe(fenAfterDoublePush);
    expect(controller.getPiece('d5')?.type).toBe('p');
    expect(controller.getSnapshot().canRedo).toBe(true);

    expect(controller.undo()).toBe(true);
    expect(controller.exportFen()).toBe(fenStart);
    expect(controller.getSnapshot().canUndo).toBe(false);

    // Repeated undo at ply 0 is safe and returns false
    expect(controller.undo()).toBe(false);
    expect(controller.undo()).toBe(false);

    expect(controller.redo()).toBe(true);
    expect(controller.exportFen()).toBe(fenAfterDoublePush);
    expect(controller.redo()).toBe(true);
    expect(controller.exportFen()).toBe(fenAfterEnPassant);
    expect(controller.getSnapshot().canRedo).toBe(false);

    // Repeated redo at end is safe and returns false
    expect(controller.redo()).toBe(false);
  });

  it('truncates future redo branch when a new move is played from an earlier ply', () => {
    const controller = new GameController();
    controller.makeSanMove('e4');
    controller.makeSanMove('e5');
    controller.makeSanMove('Nf3');
    expect(controller.getSnapshot().totalPlies).toBe(3);

    controller.undo();
    controller.undo();
    expect(controller.getSnapshot().currentPly).toBe(1);

    const branch = controller.makeSanMove('c5');
    expect(branch.success).toBe(true);
    const snap = controller.getSnapshot();
    expect(snap.totalPlies).toBe(2);
    expect(snap.currentPly).toBe(2);
    expect(snap.canRedo).toBe(false);
    expect(snap.moves.map((m) => m.san)).toEqual(['e4', 'c5']);
  });

  it('restarts back to starting position (custom or standard) and supports new game reset', () => {
    const customFen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
    const controller = new GameController();
    controller.updateMetadata({white: 'Alice', black: 'Bob'});
    expect(controller.loadFen(customFen).success).toBe(true);
    expect(controller.makeSanMove('e4').success).toBe(true);

    controller.restartGame();
    let snap = controller.getSnapshot();
    expect(snap.fen).toBe(customFen);
    expect(snap.totalPlies).toBe(0);
    expect(snap.metadata.white).toBe('Alice');

    controller.newGame();
    snap = controller.getSnapshot();
    expect(snap.isCustomStart).toBe(false);
    expect(snap.metadata.white).toBe('White');
    expect(snap.totalPlies).toBe(0);
  });

  it('flips board orientation without corrupting position or turn state', () => {
    const controller = new GameController();
    controller.makeSanMove('d4');
    const fenBefore = controller.exportFen();
    expect(controller.getSnapshot().orientation).toBe('white');

    controller.flipBoard();
    expect(controller.getSnapshot().orientation).toBe('black');
    expect(controller.exportFen()).toBe(fenBefore);
    expect(controller.getSnapshot().sideToMove).toBe('b');

    controller.flipBoard();
    expect(controller.getSnapshot().orientation).toBe('white');
  });

  it('tracks captured pieces and pure material balance accurately', () => {
    const controller = new GameController();
    for (const san of ['e4', 'd5', 'exd5', 'Qxd5', 'Nc3', 'Qxd2+', 'Qxd2']) {
      expect(controller.makeSanMove(san).success).toBe(true);
    }
    const {captured} = controller.getSnapshot();
    expect(captured.whiteCaptured).toContain('q');
    expect(captured.whiteCaptured).toContain('p');
    expect(captured.blackCaptured).toContain('p');
    expect(captured.materialDelta).toBe(8);
  });
});
