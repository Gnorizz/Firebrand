/**
 * FIREBRAND Independent Chess Engine Core — Public Facade (Stage 2).
 *
 * Pure TypeScript API independent of React, browser APIs, DOM, and chess.js.
 * Exposes safe, explicit operations over the internal 0x88 EnginePosition.
 *
 * Stage 2 intentionally excludes search, evaluation, playing styles, opening
 * books, transposition tables, and UCI protocol handling.
 */

import {getAttackers, isDoubleCheck, isInCheck, isSquareAttacked} from './attacks';
import {
  CORE_STARTING_FEN,
  loadFenIntoPosition,
  serializePositionToFen,
  type LoadFenOptions,
} from './fen';
import {makeMove, unmakeMove} from './makeMove';
import {decodeMove, generateLegalMoves} from './movegen';
import {dividePerft, perft} from './perft';
import {EnginePosition} from './position';
import {algebraicToSquare} from './squares';
import {
  CoreColor,
  NO_SQUARE,
  type CorePieceSnapshot,
  type DecodedMove,
  type DivideResult,
  type EncodedMove,
  type FenParseResult,
  type PerftResult,
  type PositionSnapshot,
  type UndoState,
} from './types';

export class FirebrandCore {
  private readonly position: EnginePosition;

  private constructor(position: EnginePosition) {
    this.position = position;
  }

  /** Create a new independent core initialized to the standard starting position. */
  public static fromStartPosition(): FirebrandCore {
    const pos = new EnginePosition();
    const res = loadFenIntoPosition(pos, CORE_STARTING_FEN);
    if (!res.ok) {
      throw new Error(`Internal error loading starting FEN: ${res.error}`);
    }
    return new FirebrandCore(pos);
  }

  /** Create a new independent core loaded from a FEN string (throws on invalid FEN). */
  public static fromFen(fen: string, options?: LoadFenOptions): FirebrandCore {
    const pos = new EnginePosition();
    const res = loadFenIntoPosition(pos, fen, options);
    if (!res.ok) {
      throw new Error(res.error ?? 'Invalid FEN string.');
    }
    return new FirebrandCore(pos);
  }

  /** Load a FEN string into this instance atomically without corrupting state on error. */
  public loadFen(fen: string, options?: LoadFenOptions): FenParseResult {
    return loadFenIntoPosition(this.position, fen, options);
  }

  /** Serialise the current position to a canonical 6-field FEN string. */
  public toFen(): string {
    return serializePositionToFen(this.position);
  }

  public getSideToMove(): CoreColor {
    return this.position.sideToMove;
  }

  public getCastlingRights(): number {
    return this.position.castlingRights;
  }

  public getEnPassantSquare(): number {
    return this.position.enPassantSq;
  }

  public getHalfMoveClock(): number {
    return this.position.halfMoveClock;
  }

  public getFullMoveNumber(): number {
    return this.position.fullMoveNumber;
  }

  public getKingSquare(color: CoreColor): number {
    return this.position.getKingSquare(color);
  }

  public getPieceAt(square: number | string): number {
    const sq = typeof square === 'string' ? algebraicToSquare(square) : square;
    if (sq === NO_SQUARE) return 0;
    return this.position.getPieceAt(sq);
  }

  public getPieces(): CorePieceSnapshot[] {
    return this.position.getPieces();
  }

  /** Return an immutable full-position snapshot (safe for equality checks). */
  public snapshot(): PositionSnapshot {
    return this.position.snapshot();
  }

  /** Generate all strictly legal encoded moves for the side to move. */
  public getLegalMoves(): EncodedMove[] {
    return generateLegalMoves(this.position);
  }

  /** Generate all strictly legal decoded moves with UCI strings and flags. */
  public getDecodedLegalMoves(): DecodedMove[] {
    return generateLegalMoves(this.position).map(decodeMove);
  }

  /** Generate legal moves sorted deterministically by UCI notation. */
  public getLegalMovesUci(): string[] {
    return generateLegalMoves(this.position)
      .map((m) => decodeMove(m).uci)
      .sort();
  }

  /** Check whether a square (0x88 index or algebraic) is attacked by `byColor`. */
  public isSquareAttacked(square: number | string, byColor: CoreColor): boolean {
    const sq = typeof square === 'string' ? algebraicToSquare(square) : square;
    if (sq === NO_SQUARE) return false;
    return isSquareAttacked(this.position, sq, byColor);
  }

  /** Return all attacker 0x88 square indices attacking `square` from `byColor`. */
  public getAttackers(square: number | string, byColor: CoreColor): number[] {
    const sq = typeof square === 'string' ? algebraicToSquare(square) : square;
    if (sq === NO_SQUARE) return [];
    return getAttackers(this.position, sq, byColor);
  }

  /** Check whether `color` (defaults to side to move) is currently in check. */
  public isInCheck(color: CoreColor = this.position.sideToMove): boolean {
    return isInCheck(this.position, color);
  }

  /** Check whether `color` (defaults to side to move) is in double check. */
  public isDoubleCheck(color: CoreColor = this.position.sideToMove): boolean {
    return isDoubleCheck(this.position, color);
  }

  /** Apply an encoded move and return its UndoState. */
  public makeMove(move: EncodedMove): UndoState {
    return makeMove(this.position, move);
  }

  /**
   * Look up and apply a strictly legal move by UCI string (e.g. "e2e4", "a7a8q").
   * Returns the applied EncodedMove, or null if the move is not legal.
   */
  public makeUciMove(uci: string): EncodedMove | null {
    const normalized = uci.trim().toLowerCase();
    const legal = generateLegalMoves(this.position);
    for (let i = 0; i < legal.length; i += 1) {
      const decoded = decodeMove(legal[i]);
      if (decoded.uci === normalized) {
        makeMove(this.position, legal[i]);
        return legal[i];
      }
    }
    return null;
  }

  /** Revert the most recent move and restore exact prior state. */
  public unmakeMove(): EncodedMove | null {
    return unmakeMove(this.position);
  }

  public getUndoDepth(): number {
    return this.position.undoStack.length;
  }

  /** Run recursive perft node count at `depth` legal plies. */
  public perft(depth: number): PerftResult {
    return perft(this.position, depth);
  }

  /** Run divide-perft broken down by root legal move. */
  public dividePerft(depth: number): DivideResult {
    return dividePerft(this.position, depth);
  }

  /** Create an independent clone sharing no mutable state. */
  public clone(): FirebrandCore {
    return new FirebrandCore(this.position.clone());
  }
}
