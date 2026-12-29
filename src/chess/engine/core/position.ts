/**
 * Explicit 0x88 chess position state container.
 * Holds zero UI, React, or chess.js dependencies.
 */

import {
  ALL_SQUARES_0X88,
  BOARD_SIZE_0X88,
  isOnBoard,
  squareToAlgebraic,
} from './squares';
import {
  CASTLE_NONE,
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  NO_SQUARE,
  getPieceColor,
  getPieceType,
  type CorePieceSnapshot,
  type PositionSnapshot,
  type UndoState,
} from './types';

export class EnginePosition {
  /** 0x88 mailbox board. Index with (rank << 4) | file. Off-board indices remain 0. */
  public readonly board = new Int8Array(BOARD_SIZE_0X88);
  public sideToMove: CoreColor = CoreColor.White;
  public castlingRights: number = CASTLE_NONE;
  public enPassantSq: number = NO_SQUARE;
  public halfMoveClock = 0;
  public fullMoveNumber = 1;
  public whiteKingSq: number = NO_SQUARE;
  public blackKingSq: number = NO_SQUARE;

  /** Explicit undo stack for reversible makeMove / unmakeMove operations. */
  public readonly undoStack: UndoState[] = [];

  public clear(): void {
    this.board.fill(EMPTY_SQUARE);
    this.sideToMove = CoreColor.White;
    this.castlingRights = CASTLE_NONE;
    this.enPassantSq = NO_SQUARE;
    this.halfMoveClock = 0;
    this.fullMoveNumber = 1;
    this.whiteKingSq = NO_SQUARE;
    this.blackKingSq = NO_SQUARE;
    this.undoStack.length = 0;
  }

  public getPieceAt(sq: number): number {
    if (!isOnBoard(sq)) return EMPTY_SQUARE;
    return this.board[sq];
  }

  public getKingSquare(color: CoreColor): number {
    return color === CoreColor.White ? this.whiteKingSq : this.blackKingSq;
  }

  public setKingSquare(color: CoreColor, sq: number): void {
    if (color === CoreColor.White) {
      this.whiteKingSq = sq;
    } else {
      this.blackKingSq = sq;
    }
  }

  /** Return an immutable snapshot of all pieces currently on the board. */
  public getPieces(): CorePieceSnapshot[] {
    const pieces: CorePieceSnapshot[] = [];
    for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
      const sq = ALL_SQUARES_0X88[i];
      const code = this.board[sq];
      if (code === EMPTY_SQUARE) continue;
      pieces.push({
        square: squareToAlgebraic(sq),
        squareIndex: sq,
        color: getPieceColor(code),
        type: getPieceType(code),
        code,
      });
    }
    return pieces;
  }

  /** Capture a deep immutable snapshot of the complete position state. */
  public snapshot(): PositionSnapshot {
    return {
      board: Array.from(this.board),
      sideToMove: this.sideToMove,
      castlingRights: this.castlingRights,
      enPassantSq: this.enPassantSq,
      halfMoveClock: this.halfMoveClock,
      fullMoveNumber: this.fullMoveNumber,
      whiteKingSq: this.whiteKingSq,
      blackKingSq: this.blackKingSq,
    };
  }

  /** Exact deep equality check comparing every field of two position snapshots. */
  public static snapshotsEqual(a: PositionSnapshot, b: PositionSnapshot): boolean {
    if (
      a.sideToMove !== b.sideToMove ||
      a.castlingRights !== b.castlingRights ||
      a.enPassantSq !== b.enPassantSq ||
      a.halfMoveClock !== b.halfMoveClock ||
      a.fullMoveNumber !== b.fullMoveNumber ||
      a.whiteKingSq !== b.whiteKingSq ||
      a.blackKingSq !== b.blackKingSq ||
      a.board.length !== b.board.length
    ) {
      return false;
    }
    for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
      const sq = ALL_SQUARES_0X88[i];
      if (a.board[sq] !== b.board[sq]) {
        return false;
      }
    }
    return true;
  }

  /** Return an independent deep clone (without copying undo history). */
  public clone(): EnginePosition {
    const copy = new EnginePosition();
    copy.board.set(this.board);
    copy.sideToMove = this.sideToMove;
    copy.castlingRights = this.castlingRights;
    copy.enPassantSq = this.enPassantSq;
    copy.halfMoveClock = this.halfMoveClock;
    copy.fullMoveNumber = this.fullMoveNumber;
    copy.whiteKingSq = this.whiteKingSq;
    copy.blackKingSq = this.blackKingSq;
    return copy;
  }

  /** Helper returning count of pieces matching a specific color and type. */
  public countPieces(color: CoreColor, type: CorePieceType): number {
    let count = 0;
    const target = (color << 3) | type;
    for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
      if (this.board[ALL_SQUARES_0X88[i]] === target) {
        count += 1;
      }
    }
    return count;
  }
}
