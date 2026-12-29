/**
 * Reversible makeMove / unmakeMove transitions on the 0x88 EnginePosition.
 *
 * Uses an explicit UndoState stack so every field of position state is restored
 * verbatim without attempting to reconstruct lost castling, en passant, or clock data.
 */

import {
  CASTLING_MASK,
  SQ_A1,
  SQ_A8,
  SQ_D1,
  SQ_D8,
  SQ_F1,
  SQ_F8,
  SQ_H1,
  SQ_H8,
} from './squares';
import {
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  MOVE_FLAG_CAPTURE,
  MOVE_FLAG_CASTLE_KING,
  MOVE_FLAG_CASTLE_QUEEN,
  MOVE_FLAG_DOUBLE_PUSH,
  MOVE_FLAG_EN_PASSANT,
  MOVE_FLAG_PROMOTION,
  NO_SQUARE,
  encodePiece,
  moveFlags,
  moveFrom,
  movePiece,
  movePromotion,
  moveTo,
  oppositeColor,
  type EncodedMove,
  type UndoState,
} from './types';
import type {EnginePosition} from './position';

/**
 * Apply an encoded move to `pos` and push a complete UndoState onto `pos.undoStack`.
 * Caller is responsible for ensuring the move is pseudo-legal or legal.
 */
export function makeMove(pos: EnginePosition, move: EncodedMove): UndoState {
  const board = pos.board;
  const from = moveFrom(move);
  const to = moveTo(move);
  const flags = moveFlags(move);
  const movingType = movePiece(move);
  const movingColor = pos.sideToMove;
  const movingPieceCode = board[from];

  let capturedPieceCode = EMPTY_SQUARE;
  if ((flags & MOVE_FLAG_EN_PASSANT) !== 0) {
    const capSq = movingColor === CoreColor.White ? to - 16 : to + 16;
    capturedPieceCode = board[capSq];
  } else if ((flags & MOVE_FLAG_CAPTURE) !== 0) {
    capturedPieceCode = board[to];
  }

  const undo: UndoState = {
    move,
    capturedPieceCode,
    castlingRights: pos.castlingRights,
    enPassantSq: pos.enPassantSq,
    halfMoveClock: pos.halfMoveClock,
    fullMoveNumber: pos.fullMoveNumber,
    sideToMove: movingColor,
    whiteKingSq: pos.whiteKingSq,
    blackKingSq: pos.blackKingSq,
  };
  pos.undoStack.push(undo);

  // Move piece off origin
  board[from] = EMPTY_SQUARE;

  // Handle en passant captured pawn removal
  if ((flags & MOVE_FLAG_EN_PASSANT) !== 0) {
    const capSq = movingColor === CoreColor.White ? to - 16 : to + 16;
    board[capSq] = EMPTY_SQUARE;
  }

  // Place moving or promoted piece on destination
  if ((flags & MOVE_FLAG_PROMOTION) !== 0) {
    board[to] = encodePiece(movingColor, movePromotion(move));
  } else {
    board[to] = movingPieceCode;
  }

  // Handle castling rook move
  if ((flags & MOVE_FLAG_CASTLE_KING) !== 0) {
    if (movingColor === CoreColor.White) {
      board[SQ_F1] = board[SQ_H1];
      board[SQ_H1] = EMPTY_SQUARE;
    } else {
      board[SQ_F8] = board[SQ_H8];
      board[SQ_H8] = EMPTY_SQUARE;
    }
  } else if ((flags & MOVE_FLAG_CASTLE_QUEEN) !== 0) {
    if (movingColor === CoreColor.White) {
      board[SQ_D1] = board[SQ_A1];
      board[SQ_A1] = EMPTY_SQUARE;
    } else {
      board[SQ_D8] = board[SQ_A8];
      board[SQ_A8] = EMPTY_SQUARE;
    }
  }

  // Update king square tracker
  if (movingType === CorePieceType.King) {
    pos.setKingSquare(movingColor, to);
  }

  // Update castling rights (handles king move, rook move, and rook capture on home square)
  pos.castlingRights &= CASTLING_MASK[from] & CASTLING_MASK[to];

  // Update en passant square
  if ((flags & MOVE_FLAG_DOUBLE_PUSH) !== 0) {
    pos.enPassantSq = movingColor === CoreColor.White ? from + 16 : from - 16;
  } else {
    pos.enPassantSq = NO_SQUARE;
  }

  // Update halfmove clock
  if (
    movingType === CorePieceType.Pawn ||
    (flags & MOVE_FLAG_CAPTURE) !== 0
  ) {
    pos.halfMoveClock = 0;
  } else {
    pos.halfMoveClock += 1;
  }

  // Update fullmove number (increments after Black moves)
  if (movingColor === CoreColor.Black) {
    pos.fullMoveNumber += 1;
  }

  // Flip side to move
  pos.sideToMove = oppositeColor(movingColor);

  return undo;
}

export const NULL_MOVE: EncodedMove = 0;

/**
 * Apply a synthetic null move (pass turn) to `pos` while pushing a complete
 * reversible UndoState onto `pos.undoStack`. Preserves `board`, `castlingRights`,
 * `halfMoveClock`, `fullMoveNumber`, and king squares; clears `enPassantSq` and
 * flips `sideToMove`.
 */
export function makeNullMove(pos: EnginePosition): UndoState {
  const undo: UndoState = {
    move: NULL_MOVE,
    capturedPieceCode: EMPTY_SQUARE,
    castlingRights: pos.castlingRights,
    enPassantSq: pos.enPassantSq,
    halfMoveClock: pos.halfMoveClock,
    fullMoveNumber: pos.fullMoveNumber,
    sideToMove: pos.sideToMove,
    whiteKingSq: pos.whiteKingSq,
    blackKingSq: pos.blackKingSq,
  };
  pos.undoStack.push(undo);
  pos.enPassantSq = NO_SQUARE;
  pos.sideToMove = oppositeColor(pos.sideToMove);
  return undo;
}

/**
 * Undo a synthetic null move previously applied with `makeNullMove`.
 * Restores all prior position state verbatim. Returns `false` if top of stack is not NULL_MOVE.
 */
export function unmakeNullMove(pos: EnginePosition): boolean {
  const top = pos.undoStack[pos.undoStack.length - 1];
  if (!top || top.move !== NULL_MOVE) {
    return false;
  }
  pos.undoStack.pop();
  pos.castlingRights = top.castlingRights;
  pos.enPassantSq = top.enPassantSq;
  pos.halfMoveClock = top.halfMoveClock;
  pos.fullMoveNumber = top.fullMoveNumber;
  pos.sideToMove = top.sideToMove;
  pos.whiteKingSq = top.whiteKingSq;
  pos.blackKingSq = top.blackKingSq;
  return true;
}

/**
 * Undo the most recently applied move and restore the exact prior position state.
 * Returns the undone move, or null if the undo stack is empty.
 */
export function unmakeMove(pos: EnginePosition): EncodedMove | null {
  const undo = pos.undoStack.pop();
  if (!undo) {
    return null;
  }

  if (undo.move === NULL_MOVE) {
    pos.castlingRights = undo.castlingRights;
    pos.enPassantSq = undo.enPassantSq;
    pos.halfMoveClock = undo.halfMoveClock;
    pos.fullMoveNumber = undo.fullMoveNumber;
    pos.sideToMove = undo.sideToMove;
    pos.whiteKingSq = undo.whiteKingSq;
    pos.blackKingSq = undo.blackKingSq;
    return NULL_MOVE;
  }

  const board = pos.board;
  const move = undo.move;
  const from = moveFrom(move);
  const to = moveTo(move);
  const flags = moveFlags(move);
  const movingColor = undo.sideToMove;
  const movingType = movePiece(move);

  // Restore origin piece (demote if move was a promotion)
  board[from] = encodePiece(movingColor, movingType);

  // Restore destination and en passant captured square
  if ((flags & MOVE_FLAG_EN_PASSANT) !== 0) {
    board[to] = EMPTY_SQUARE;
    const capSq = movingColor === CoreColor.White ? to - 16 : to + 16;
    board[capSq] = undo.capturedPieceCode;
  } else {
    board[to] = undo.capturedPieceCode;
  }

  // Restore castling rook
  if ((flags & MOVE_FLAG_CASTLE_KING) !== 0) {
    if (movingColor === CoreColor.White) {
      board[SQ_H1] = board[SQ_F1];
      board[SQ_F1] = EMPTY_SQUARE;
    } else {
      board[SQ_H8] = board[SQ_F8];
      board[SQ_F8] = EMPTY_SQUARE;
    }
  } else if ((flags & MOVE_FLAG_CASTLE_QUEEN) !== 0) {
    if (movingColor === CoreColor.White) {
      board[SQ_A1] = board[SQ_D1];
      board[SQ_D1] = EMPTY_SQUARE;
    } else {
      board[SQ_A8] = board[SQ_D8];
      board[SQ_D8] = EMPTY_SQUARE;
    }
  }

  // Restore all state fields verbatim
  pos.castlingRights = undo.castlingRights;
  pos.enPassantSq = undo.enPassantSq;
  pos.halfMoveClock = undo.halfMoveClock;
  pos.fullMoveNumber = undo.fullMoveNumber;
  pos.sideToMove = movingColor;
  pos.whiteKingSq = undo.whiteKingSq;
  pos.blackKingSq = undo.blackKingSq;

  return move;
}
