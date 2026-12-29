import {describe, expect, it} from 'vitest';
import {
  ALL_SQUARES_0X88,
  BOARD_SIZE_0X88,
  CORE_STARTING_FEN,
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  EnginePosition,
  FirebrandCore,
  MOVE_FLAG_CAPTURE,
  MOVE_FLAG_PROMOTION,
  NO_SQUARE,
  PIECE_BK,
  PIECE_WP,
  SQ_A1,
  SQ_A8,
  SQ_E1,
  SQ_H1,
  SQ_H8,
  algebraicToSquare,
  decodeMove,
  encodeMove,
  encodePiece,
  getPieceColor,
  getPieceType,
  isOnBoard,
  makeSquare,
  oppositeColor,
  squareFile,
  squareRank,
  squareToAlgebraic,
} from '../../src/chess/engine/core';

describe('0x88 board representation, squares, and encoding', () => {
  it('maps all 64 valid squares unambiguously and rejects off-board indices', () => {
    expect(BOARD_SIZE_0X88).toBe(128);
    expect(ALL_SQUARES_0X88).toHaveLength(64);

    const seen = new Set<string>();
    for (const sq of ALL_SQUARES_0X88) {
      expect(isOnBoard(sq)).toBe(true);
      const alg = squareToAlgebraic(sq);
      expect(algebraicToSquare(alg)).toBe(sq);
      expect(makeSquare(squareRank(sq), squareFile(sq))).toBe(sq);
      seen.add(alg);
    }
    expect(seen.size).toBe(64);

    expect(SQ_A1).toBe(0x00);
    expect(SQ_H1).toBe(0x07);
    expect(SQ_A8).toBe(0x70);
    expect(SQ_H8).toBe(0x77);

    // Off-board sentinel checks (file overflow, negative, rank overflow)
    expect(isOnBoard(0x08)).toBe(false);
    expect(isOnBoard(0x1f)).toBe(false);
    expect(isOnBoard(0x80)).toBe(false);
    expect(isOnBoard(-1)).toBe(false);
    expect(isOnBoard(-16)).toBe(false);
    expect(algebraicToSquare('i1')).toBe(NO_SQUARE);
    expect(algebraicToSquare('a9')).toBe(NO_SQUARE);
    expect(algebraicToSquare('e0')).toBe(NO_SQUARE);
    expect(algebraicToSquare('')).toBe(NO_SQUARE);
    expect(algebraicToSquare('e44')).toBe(NO_SQUARE);
    expect(() => squareToAlgebraic(0x08)).toThrow(RangeError);
  });

  it('encodes and decodes piece colors and types cleanly', () => {
    expect(EMPTY_SQUARE).toBe(0);
    expect(encodePiece(CoreColor.White, CorePieceType.None)).toBe(EMPTY_SQUARE);
    expect(encodePiece(CoreColor.White, CorePieceType.Pawn)).toBe(PIECE_WP);
    expect(encodePiece(CoreColor.Black, CorePieceType.King)).toBe(PIECE_BK);

    for (const color of [CoreColor.White, CoreColor.Black]) {
      for (const type of [
        CorePieceType.Pawn,
        CorePieceType.Knight,
        CorePieceType.Bishop,
        CorePieceType.Rook,
        CorePieceType.Queen,
        CorePieceType.King,
      ]) {
        const code = encodePiece(color, type);
        expect(code).toBeGreaterThan(0);
        expect(getPieceColor(code)).toBe(color);
        expect(getPieceType(code)).toBe(type);
      }
    }

    expect(oppositeColor(CoreColor.White)).toBe(CoreColor.Black);
    expect(oppositeColor(CoreColor.Black)).toBe(CoreColor.White);
  });

  it('packs and decodes 29-bit positive integer moves faithfully', () => {
    const move = encodeMove(
      algebraicToSquare('e7'),
      algebraicToSquare('d8'),
      CorePieceType.Pawn,
      CorePieceType.Queen,
      CorePieceType.Knight,
      MOVE_FLAG_CAPTURE | MOVE_FLAG_PROMOTION,
    );
    expect(move).toBeGreaterThan(0);

    const decoded = decodeMove(move);
    expect(decoded.fromAlgebraic).toBe('e7');
    expect(decoded.toAlgebraic).toBe('d8');
    expect(decoded.uci).toBe('e7d8n');
    expect(decoded.piece).toBe(CorePieceType.Pawn);
    expect(decoded.captured).toBe(CorePieceType.Queen);
    expect(decoded.promotion).toBe(CorePieceType.Knight);
    expect(decoded.isCapture).toBe(true);
    expect(decoded.isPromotion).toBe(true);
    expect(decoded.isEnPassant).toBe(false);
    expect(decoded.isCastleKingside).toBe(false);
    expect(decoded.isCastleQueenside).toBe(false);
    expect(decoded.isDoublePush).toBe(false);
  });

  it('keeps clones and snapshots strictly isolated from subsequent mutations', () => {
    const core = FirebrandCore.fromStartPosition();
    const cloned = core.clone();
    const snapBefore = core.snapshot();

    expect(core.makeUciMove('e2e4')).not.toBeNull();
    expect(core.toFen()).not.toBe(cloned.toFen());
    expect(cloned.toFen()).toBe(CORE_STARTING_FEN);
    expect(EnginePosition.snapshotsEqual(snapBefore, cloned.snapshot())).toBe(true);
    expect(EnginePosition.snapshotsEqual(snapBefore, core.snapshot())).toBe(false);
    expect(core.getKingSquare(CoreColor.White)).toBe(SQ_E1);
  });
});
