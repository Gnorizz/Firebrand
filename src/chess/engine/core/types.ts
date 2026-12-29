/**
 * FIREBRAND Independent Engine Core — Foundational Types & Move Encoding.
 *
 * Pure TypeScript with zero DOM, browser, React, or chess.js dependencies.
 */

export enum CoreColor {
  White = 0,
  Black = 1,
}

export enum CorePieceType {
  None = 0,
  Pawn = 1,
  Knight = 2,
  Bishop = 3,
  Rook = 4,
  Queen = 5,
  King = 6,
}

/**
 * Piece encoding for 0x88 Int8Array board:
 *   0       = EMPTY
 *   1 .. 6  = White Pawn, Knight, Bishop, Rook, Queen, King
 *   9 .. 14 = Black Pawn, Knight, Bishop, Rook, Queen, King
 *
 *   pieceType  = code & 7
 *   pieceColor = (code >> 3) & 1   (valid only when code !== 0)
 *   encode     = (color << 3) | type
 */
export const EMPTY_SQUARE = 0;

export const PIECE_WP = 1;
export const PIECE_WN = 2;
export const PIECE_WB = 3;
export const PIECE_WR = 4;
export const PIECE_WQ = 5;
export const PIECE_WK = 6;

export const PIECE_BP = 9;
export const PIECE_BN = 10;
export const PIECE_BB = 11;
export const PIECE_BR = 12;
export const PIECE_BQ = 13;
export const PIECE_BK = 14;

/** Castling rights bitmask. */
export const CASTLE_NONE = 0;
export const CASTLE_WK = 1; // White kingside  (K)
export const CASTLE_WQ = 2; // White queenside (Q)
export const CASTLE_BK = 4; // Black kingside  (k)
export const CASTLE_BQ = 8; // Black queenside (q)
export const CASTLE_ALL = CASTLE_WK | CASTLE_WQ | CASTLE_BK | CASTLE_BQ;

/** Invalid / absent 0x88 square sentinel. */
export const NO_SQUARE = -1;

/**
 * Packed 29-bit positive signed 32-bit integer move representation:
 *   bits  0..6  (7 bits): from square (0..127)
 *   bits  7..13 (7 bits): to square (0..127)
 *   bits 14..16 (3 bits): promotion piece type (0 = none, 2..5 = N,B,R,Q)
 *   bits 17..19 (3 bits): captured piece type (0 = none, 1..6)
 *   bits 20..22 (3 bits): moving piece type (1..6)
 *   bits 23..28 (6 bits): move flags
 */
export type EncodedMove = number;

export const MOVE_FLAG_NONE = 0;
export const MOVE_FLAG_CAPTURE = 1;
export const MOVE_FLAG_DOUBLE_PUSH = 2;
export const MOVE_FLAG_EN_PASSANT = 4;
export const MOVE_FLAG_CASTLE_KING = 8;
export const MOVE_FLAG_CASTLE_QUEEN = 16;
export const MOVE_FLAG_PROMOTION = 32;

const FROM_MASK = 0x7f;
const TO_SHIFT = 7;
const TO_MASK = 0x7f;
const PROMO_SHIFT = 14;
const PROMO_MASK = 0x7;
const CAPTURED_SHIFT = 17;
const CAPTURED_MASK = 0x7;
const PIECE_SHIFT = 20;
const PIECE_MASK = 0x7;
const FLAGS_SHIFT = 23;
const FLAGS_MASK = 0x3f;

export function encodePiece(color: CoreColor, type: CorePieceType): number {
  if (type === CorePieceType.None) return EMPTY_SQUARE;
  return (color << 3) | type;
}

export function getPieceType(pieceCode: number): CorePieceType {
  return (pieceCode & 0x7) as CorePieceType;
}

export function getPieceColor(pieceCode: number): CoreColor {
  return ((pieceCode >> 3) & 0x1) as CoreColor;
}

export function oppositeColor(color: CoreColor): CoreColor {
  return (color ^ 1) as CoreColor;
}

export function encodeMove(
  from: number,
  to: number,
  piece: CorePieceType,
  captured: CorePieceType = CorePieceType.None,
  promotion: CorePieceType = CorePieceType.None,
  flags: number = MOVE_FLAG_NONE,
): EncodedMove {
  return (
    (from & FROM_MASK) |
    ((to & TO_MASK) << TO_SHIFT) |
    ((promotion & PROMO_MASK) << PROMO_SHIFT) |
    ((captured & CAPTURED_MASK) << CAPTURED_SHIFT) |
    ((piece & PIECE_MASK) << PIECE_SHIFT) |
    ((flags & FLAGS_MASK) << FLAGS_SHIFT)
  );
}

export function moveFrom(move: EncodedMove): number {
  return move & FROM_MASK;
}

export function moveTo(move: EncodedMove): number {
  return (move >> TO_SHIFT) & TO_MASK;
}

export function movePromotion(move: EncodedMove): CorePieceType {
  return ((move >> PROMO_SHIFT) & PROMO_MASK) as CorePieceType;
}

export function moveCaptured(move: EncodedMove): CorePieceType {
  return ((move >> CAPTURED_SHIFT) & CAPTURED_MASK) as CorePieceType;
}

export function movePiece(move: EncodedMove): CorePieceType {
  return ((move >> PIECE_SHIFT) & PIECE_MASK) as CorePieceType;
}

export function moveFlags(move: EncodedMove): number {
  return (move >> FLAGS_SHIFT) & FLAGS_MASK;
}

export function isCaptureMove(move: EncodedMove): boolean {
  return (moveFlags(move) & MOVE_FLAG_CAPTURE) !== 0;
}

export function isEnPassantMove(move: EncodedMove): boolean {
  return (moveFlags(move) & MOVE_FLAG_EN_PASSANT) !== 0;
}

export function isCastleKingsideMove(move: EncodedMove): boolean {
  return (moveFlags(move) & MOVE_FLAG_CASTLE_KING) !== 0;
}

export function isCastleQueensideMove(move: EncodedMove): boolean {
  return (moveFlags(move) & MOVE_FLAG_CASTLE_QUEEN) !== 0;
}

export function isDoublePushMove(move: EncodedMove): boolean {
  return (moveFlags(move) & MOVE_FLAG_DOUBLE_PUSH) !== 0;
}

export function isPromotionMove(move: EncodedMove): boolean {
  return (moveFlags(move) & MOVE_FLAG_PROMOTION) !== 0;
}

export interface DecodedMove {
  readonly encoded: EncodedMove;
  readonly from: number;
  readonly to: number;
  readonly fromAlgebraic: string;
  readonly toAlgebraic: string;
  readonly uci: string;
  readonly piece: CorePieceType;
  readonly captured: CorePieceType;
  readonly promotion: CorePieceType;
  readonly isCapture: boolean;
  readonly isEnPassant: boolean;
  readonly isCastleKingside: boolean;
  readonly isCastleQueenside: boolean;
  readonly isDoublePush: boolean;
  readonly isPromotion: boolean;
}

export interface UndoState {
  readonly move: EncodedMove;
  readonly capturedPieceCode: number;
  readonly castlingRights: number;
  readonly enPassantSq: number;
  readonly halfMoveClock: number;
  readonly fullMoveNumber: number;
  readonly sideToMove: CoreColor;
  readonly whiteKingSq: number;
  readonly blackKingSq: number;
}

export interface CorePieceSnapshot {
  readonly square: string;
  readonly squareIndex: number;
  readonly color: CoreColor;
  readonly type: CorePieceType;
  readonly code: number;
}

export interface PositionSnapshot {
  readonly board: readonly number[];
  readonly sideToMove: CoreColor;
  readonly castlingRights: number;
  readonly enPassantSq: number;
  readonly halfMoveClock: number;
  readonly fullMoveNumber: number;
  readonly whiteKingSq: number;
  readonly blackKingSq: number;
}

export interface FenParseResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly errorKind?: 'syntax' | 'legality';
}

export interface DivideEntry {
  readonly move: EncodedMove;
  readonly uci: string;
  readonly nodes: number;
}

export interface PerftResult {
  readonly depth: number;
  readonly nodes: number;
  readonly elapsedMs: number;
}

export interface DivideResult {
  readonly depth: number;
  readonly totalNodes: number;
  readonly entries: readonly DivideEntry[];
  readonly elapsedMs: number;
}
