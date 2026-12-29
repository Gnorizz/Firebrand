import {Chess, type Move, type PieceSymbol} from 'chess.js';
import type {
  CapturedPiecesSummary,
  ClaimableDrawReason,
  DrawClassification,
  GameStatusInfo,
  LegalMoveOption,
  MoveExecutionResult,
  MoveInput,
  MoveRecord,
  PieceColor,
  PiecePlacement,
  PieceType,
  PromotionPieceType,
  SquareName,
} from '../types/chess.types';
import {STARTING_FEN, validateFenString} from '../notation/FenService';
import {indicesToSquare} from './boardCoordinates';

const PIECE_VALUES: Record<PieceType, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

const STARTING_COUNTS: Record<Exclude<PieceType, 'k'>, number> = {
  q: 1,
  r: 2,
  b: 2,
  n: 2,
  p: 8,
};

const CAPTURE_SORT_ORDER: Exclude<PieceType, 'k'>[] = [
  'q',
  'r',
  'b',
  'n',
  'p',
];

function toMoveRecord(
  move: Move,
  ply: number,
  fullMoveBefore: number,
  fenAfter: string,
  isCheck: boolean,
  isCheckmate: boolean,
): MoveRecord {
  const isEnPassant = move.isEnPassant();
  const isCastleKingside = move.isKingsideCastle();
  const isCastleQueenside = move.isQueensideCastle();
  const promotion = move.promotion as PromotionPieceType | undefined;

  return {
    ply,
    moveNumber: fullMoveBefore,
    color: move.color as PieceColor,
    from: move.from as SquareName,
    to: move.to as SquareName,
    san: move.san,
    uci: `${move.from}${move.to}${promotion ?? ''}`,
    piece: move.piece as PieceType,
    captured: move.captured as PieceType | undefined,
    promotion,
    isCapture: move.isCapture() || isEnPassant,
    isEnPassant,
    isCastleKingside,
    isCastleQueenside,
    isCheck,
    isCheckmate,
    fenAfter,
  };
}

/**
 * Authoritative chess rules adapter backed by chess.js.
 * Keeps React components and future engines decoupled from the underlying rules library.
 */
export class ChessGame {
  private engine: Chess;
  private readonly initialFen: string;

  constructor(fen?: string) {
    if (fen !== undefined) {
      const validation = validateFenString(fen);
      if (!validation.valid || !validation.normalizedFen) {
        throw new Error(validation.error ?? 'Invalid FEN position.');
      }
      this.initialFen = validation.normalizedFen;
      this.engine = new Chess(this.initialFen);
    } else {
      this.initialFen = STARTING_FEN;
      this.engine = new Chess(this.initialFen);
    }
  }

  public getStartingFen(): string {
    return this.initialFen;
  }

  public getFen(): string {
    return this.engine.fen();
  }

  public getTurn(): PieceColor {
    return this.engine.turn() as PieceColor;
  }

  public getFullMoveNumber(): number {
    return this.engine.moveNumber();
  }

  public getBoard(): (PiecePlacement | null)[][] {
    const rawBoard = this.engine.board();
    return rawBoard.map((rankRow, rowIdx) =>
      rankRow.map((cell, colIdx) => {
        if (!cell) return null;
        return {
          square: indicesToSquare(rowIdx, colIdx),
          type: cell.type as PieceType,
          color: cell.color as PieceColor,
        };
      }),
    );
  }

  public getPiece(square: SquareName): PiecePlacement | null {
    const piece = this.engine.get(square);
    if (!piece) return null;
    return {
      square,
      type: piece.type as PieceType,
      color: piece.color as PieceColor,
    };
  }

  public getLegalMoves(square?: SquareName): LegalMoveOption[] {
    const rawMoves = square
      ? this.engine.moves({square, verbose: true})
      : this.engine.moves({verbose: true});

    return rawMoves.map((move) => {
      const promotion = move.promotion as PromotionPieceType | undefined;
      return {
        from: move.from as SquareName,
        to: move.to as SquareName,
        san: move.san,
        uci: `${move.from}${move.to}${promotion ?? ''}`,
        isCapture: move.isCapture() || move.isEnPassant(),
        isEnPassant: move.isEnPassant(),
        isCastleKingside: move.isKingsideCastle(),
        isCastleQueenside: move.isQueensideCastle(),
        isPromotion: move.isPromotion(),
        promotion,
      };
    });
  }

  public isPromotionMove(from: SquareName, to: SquareName): boolean {
    const options = this.getLegalMoves(from);
    return options.some((move) => move.to === to && move.isPromotion);
  }

  public makeMove(input: MoveInput): MoveExecutionResult {
    const fullMoveBefore = this.engine.moveNumber();
    const plyBefore = this.engine.history().length;

    try {
      const executed = this.engine.move({
        from: input.from,
        to: input.to,
        promotion: input.promotion as PieceSymbol | undefined,
      });

      if (!executed) {
        return {
          success: false,
          error: `Illegal move: ${input.from} to ${input.to}.`,
        };
      }

      const record = toMoveRecord(
        executed,
        plyBefore + 1,
        fullMoveBefore,
        this.engine.fen(),
        this.engine.isCheck(),
        this.engine.isCheckmate(),
      );

      return {
        success: true,
        move: record,
      };
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : `Illegal move: ${input.from} to ${input.to}.`,
      };
    }
  }

  public makeSanMove(san: string): MoveExecutionResult {
    const fullMoveBefore = this.engine.moveNumber();
    const plyBefore = this.engine.history().length;

    try {
      const executed = this.engine.move(san);
      const record = toMoveRecord(
        executed,
        plyBefore + 1,
        fullMoveBefore,
        this.engine.fen(),
        this.engine.isCheck(),
        this.engine.isCheckmate(),
      );
      return {
        success: true,
        move: record,
      };
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof Error ? error.message : `Illegal SAN move: ${san}.`,
      };
    }
  }

  public getCheckedKingSquare(): SquareName | null {
    if (!this.engine.isCheck()) {
      return null;
    }

    const turn = this.engine.turn();
    const squares = this.engine.findPiece({type: 'k', color: turn});
    return (squares[0] as SquareName | undefined) ?? null;
  }

  public getStatus(): GameStatusInfo {
    const sideToMove = this.engine.turn() as PieceColor;
    const sideLabel = sideToMove === 'w' ? 'White' : 'Black';
    const opponentLabel = sideToMove === 'w' ? 'Black' : 'White';
    const isCheck = this.engine.isCheck();

    if (this.engine.isCheckmate()) {
      const winner: PieceColor = sideToMove === 'w' ? 'b' : 'w';
      return {
        kind: 'checkmate',
        isGameOver: true,
        isCheck: true,
        isCheckmate: true,
        isStalemate: false,
        isDraw: false,
        winner,
        sideToMove,
        result: winner === 'w' ? '1-0' : '0-1',
        label: 'Checkmate',
        detail: `${opponentLabel} wins by checkmate.`,
      };
    }

    if (this.engine.isStalemate()) {
      return {
        kind: 'stalemate',
        isGameOver: true,
        isCheck: false,
        isCheckmate: false,
        isStalemate: true,
        isDraw: true,
        winner: null,
        sideToMove,
        result: '1/2-1/2',
        label: 'Stalemate',
        detail: `Draw — ${sideLabel} has no legal moves.`,
      };
    }

    if (this.engine.isThreefoldRepetition()) {
      return {
        kind: 'draw_threefold',
        isGameOver: true,
        isCheck,
        isCheckmate: false,
        isStalemate: false,
        isDraw: true,
        winner: null,
        sideToMove,
        result: '1/2-1/2',
        label: 'Draw',
        detail: 'Draw by threefold repetition.',
      };
    }

    if (this.engine.isInsufficientMaterial()) {
      return {
        kind: 'draw_insufficient',
        isGameOver: true,
        isCheck: false,
        isCheckmate: false,
        isStalemate: false,
        isDraw: true,
        winner: null,
        sideToMove,
        result: '1/2-1/2',
        label: 'Draw',
        detail: 'Draw by insufficient material.',
      };
    }

    if (this.engine.isDrawByFiftyMoves()) {
      return {
        kind: 'draw_fifty_move',
        isGameOver: true,
        isCheck,
        isCheckmate: false,
        isStalemate: false,
        isDraw: true,
        winner: null,
        sideToMove,
        result: '1/2-1/2',
        label: 'Draw',
        detail: 'Draw by the fifty-move rule.',
      };
    }

    if (this.engine.isDraw()) {
      return {
        kind: 'draw_other',
        isGameOver: true,
        isCheck,
        isCheckmate: false,
        isStalemate: false,
        isDraw: true,
        winner: null,
        sideToMove,
        result: '1/2-1/2',
        label: 'Draw',
        detail: 'Game ended in a draw.',
      };
    }

    if (isCheck) {
      return {
        kind: 'check',
        isGameOver: false,
        isCheck: true,
        isCheckmate: false,
        isStalemate: false,
        isDraw: false,
        winner: null,
        sideToMove,
        result: '*',
        label: 'Check',
        detail: `${sideLabel} king is in check.`,
      };
    }

    return {
      kind: 'active',
      isGameOver: false,
      isCheck: false,
      isCheckmate: false,
      isStalemate: false,
      isDraw: false,
      winner: null,
      sideToMove,
      result: '*',
      label: `${sideLabel} to move`,
      detail: `Move ${this.engine.moveNumber()} · ${sideLabel} to play`,
    };
  }

  public getCapturedSummary(): CapturedPiecesSummary {
    const board = this.engine.board();
    const presentWhite: Record<Exclude<PieceType, 'k'>, number> = {
      q: 0,
      r: 0,
      b: 0,
      n: 0,
      p: 0,
    };
    const presentBlack: Record<Exclude<PieceType, 'k'>, number> = {
      q: 0,
      r: 0,
      b: 0,
      n: 0,
      p: 0,
    };

    let whiteMaterial = 0;
    let blackMaterial = 0;

    for (const row of board) {
      for (const cell of row) {
        if (!cell) continue;
        const type = cell.type as PieceType;
        if (cell.color === 'w') {
          whiteMaterial += PIECE_VALUES[type];
          if (type !== 'k') presentWhite[type] += 1;
        } else {
          blackMaterial += PIECE_VALUES[type];
          if (type !== 'k') presentBlack[type] += 1;
        }
      }
    }

    const whiteCaptured: PieceType[] = [];
    const blackCaptured: PieceType[] = [];

    for (const type of CAPTURE_SORT_ORDER) {
      const missingBlack = Math.max(0, STARTING_COUNTS[type] - presentBlack[type]);
      const missingWhite = Math.max(0, STARTING_COUNTS[type] - presentWhite[type]);
      for (let i = 0; i < missingBlack; i += 1) {
        whiteCaptured.push(type);
      }
      for (let i = 0; i < missingWhite; i += 1) {
        blackCaptured.push(type);
      }
    }

    return {
      whiteCaptured,
      blackCaptured,
      whiteMaterial,
      blackMaterial,
      materialDelta: whiteMaterial - blackMaterial,
    };
  }

  public getHistoryRecords(): MoveRecord[] {
    const temp = new Chess(this.initialFen);
    const verboseHistory = this.engine.history({verbose: true});
    const records: MoveRecord[] = [];

    for (let i = 0; i < verboseHistory.length; i += 1) {
      const fullMoveBefore = temp.moveNumber();
      const executed = temp.move(verboseHistory[i].san);
      records.push(
        toMoveRecord(
          executed,
          i + 1,
          fullMoveBefore,
          temp.fen(),
          temp.isCheck(),
          temp.isCheckmate(),
        ),
      );
    }

    return records;
  }

  public getPositionHistoryFens(): string[] {
    const temp = new Chess(this.initialFen);
    const fens: string[] = [temp.fen()];
    const history = this.engine.history();
    for (const san of history) {
      temp.move(san);
      fens.push(temp.fen());
    }
    return fens;
  }

  /**
   * Separates FIDE automatic draws (stalemate, insufficient material,
   * 75-move rule, fivefold repetition) from claimable draws (threefold
   * repetition, 50-move rule) without changing legacy `getStatus()`.
   */
  public getDrawClassification(): DrawClassification {
    const fenParts = this.engine.fen().split(/\s+/);
    const halfMoveClock = Number.parseInt(fenParts[4] ?? '0', 10) || 0;

    // Count exact position-key occurrences (placement, side, castling, EP)
    const positionKeyOf = (fen: string): string => {
      const parts = fen.trim().split(/\s+/);
      return parts.slice(0, 4).join(' ');
    };
    const historyFens = this.getPositionHistoryFens();
    const currentKey = positionKeyOf(this.engine.fen());
    let repetitionCount = 0;
    for (const fen of historyFens) {
      if (positionKeyOf(fen) === currentKey) {
        repetitionCount += 1;
      }
    }

    if (this.engine.isCheckmate()) {
      return {
        isAutomaticDraw: false,
        automaticReason: null,
        claimableReasons: [],
        halfMoveClock,
        repetitionCount,
      };
    }

    let automaticReason: DrawClassification['automaticReason'] = null;
    if (this.engine.isStalemate()) {
      automaticReason = 'stalemate';
    } else if (this.engine.isInsufficientMaterial()) {
      automaticReason = 'draw_insufficient';
    } else if (halfMoveClock >= 150) {
      automaticReason = 'draw_seventy_five_move';
    } else if (repetitionCount >= 5) {
      automaticReason = 'draw_fivefold';
    }

    const claimableReasons: ClaimableDrawReason[] = [];
    if (automaticReason === null) {
      if (repetitionCount >= 3) {
        claimableReasons.push('threefold');
      }
      if (halfMoveClock >= 100) {
        claimableReasons.push('fifty_move');
      }
    }

    return {
      isAutomaticDraw: automaticReason !== null,
      automaticReason,
      claimableReasons,
      halfMoveClock,
      repetitionCount,
    };
  }

  public clone(): ChessGame {
    const cloned = new ChessGame(this.initialFen);
    const history = this.engine.history();
    for (const san of history) {
      cloned.makeSanMove(san);
    }
    return cloned;
  }
}
