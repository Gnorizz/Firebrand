import type {
  BoardOrientation,
  ClaimableDrawReason,
  DrawClassification,
  GameMetadata,
  GameSnapshot,
  GameStatusInfo,
  LegalMoveOption,
  MoveExecutionResult,
  MoveInput,
  MoveRecord,
  PieceColor,
  PiecePlacement,
  SavedGameMode,
  SavedGameRecord,
  SquareName,
} from '../types/chess.types';
import {
  isStartingFen,
  parseFenComponents,
  STARTING_FEN,
  validateFenString,
} from '../notation/FenService';
import {
  createDefaultMetadata,
  exportGamePgn,
  parsePgnString,
} from '../notation/PgnService';
import {CURRENT_SAVED_GAME_SCHEMA_VERSION} from '../storage/localStorageService';
import {ChessGame} from './ChessGame';

export type GameStateListener = (snapshot: GameSnapshot) => void;

/**
 * Stateful session controller coordinating ChessGame, full move history,
 * undo/redo cursor navigation, board orientation, FEN import/export, and PGN export.
 * Completely independent of React so future engines and tests can drive it directly.
 */
export class GameController {
  private startingFen: string;
  private fullMoves: MoveRecord[] = [];
  private currentPly = 0;
  private activeGame: ChessGame;
  private orientation: BoardOrientation;
  private metadata: GameMetadata;
  private extraHeaders: Record<string, string> = {};
  private commentsByPly: Record<number, string> = {};
  private recordedTermination: string | undefined = undefined;
  private manualOutcome: GameStatusInfo | null = null;
  private listeners: Set<GameStateListener> = new Set();

  constructor(options?: {
    startingFen?: string;
    orientation?: BoardOrientation;
    metadata?: GameMetadata;
  }) {
    const initialFen = options?.startingFen ?? STARTING_FEN;
    const game = new ChessGame(initialFen);
    this.startingFen = game.getStartingFen();
    this.activeGame = game;
    this.orientation = options?.orientation ?? 'white';
    this.metadata = options?.metadata ?? createDefaultMetadata();
  }

  public subscribe(listener: GameStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private rebuildGameAtPly(ply: number): ChessGame {
    const clamped = Math.max(0, Math.min(ply, this.fullMoves.length));
    const game = new ChessGame(this.startingFen);
    for (let i = 0; i < clamped; i += 1) {
      const result = game.makeSanMove(this.fullMoves[i].san);
      if (!result.success) {
        throw new Error(
          `Failed to replay move ${this.fullMoves[i].san} at ply ${i + 1}: ${result.error}`,
        );
      }
    }
    return game;
  }

  public getSnapshot(): GameSnapshot {
    const fen = this.activeGame.getFen();
    const status: GameStatusInfo = this.manualOutcome
      ? {...this.manualOutcome}
      : this.activeGame.getStatus();
    const lastMoveRecord =
      this.currentPly > 0 ? this.fullMoves[this.currentPly - 1] : null;
    const activeSanMoves = this.fullMoves
      .slice(0, this.currentPly)
      .map((m) => m.san);
    const fullSanMoves = this.fullMoves.map((m) => m.san);

    // Export full recorded game PGN when at latest ply; otherwise show active line up to cursor
    // while keeping status/result accurate for the exported sequence.
    const exportStatusGame =
      this.currentPly === this.fullMoves.length
        ? this.activeGame
        : this.rebuildGameAtPly(this.fullMoves.length);

    const pgnResult = this.manualOutcome
      ? this.manualOutcome.result
      : this.currentPly === this.fullMoves.length
        ? status.result
        : exportStatusGame.getStatus().result;

    const effectiveTermination =
      this.manualOutcome?.termination ?? this.recordedTermination;

    const pgn = exportGamePgn({
      startingFen: this.startingFen,
      movesSan:
        this.currentPly === this.fullMoves.length ? activeSanMoves : fullSanMoves,
      metadata: this.metadata,
      result: pgnResult,
      termination: effectiveTermination,
      extraHeaders:
        Object.keys(this.extraHeaders).length > 0 ? this.extraHeaders : undefined,
      commentsByPly:
        Object.keys(this.commentsByPly).length > 0 ? this.commentsByPly : undefined,
    });

    const parsedComponents = parseFenComponents(fen);
    if (!parsedComponents) {
      throw new Error(`Unable to parse active FEN components: ${fen}`);
    }

    return {
      fen,
      startingFen: this.startingFen,
      isCustomStart: !isStartingFen(this.startingFen),
      board: this.activeGame.getBoard(),
      sideToMove: this.activeGame.getTurn(),
      status,
      moves: [...this.fullMoves],
      currentPly: this.currentPly,
      totalPlies: this.fullMoves.length,
      lastMove: lastMoveRecord
        ? {from: lastMoveRecord.from, to: lastMoveRecord.to}
        : null,
      checkedKingSquare: this.activeGame.getCheckedKingSquare(),
      captured: this.activeGame.getCapturedSummary(),
      legalMoveCount: this.activeGame.getLegalMoves().length,
      orientation: this.orientation,
      canUndo: this.currentPly > 0,
      canRedo: this.currentPly < this.fullMoves.length,
      metadata: {...this.metadata},
      extraHeaders: {...this.extraHeaders},
      commentsByPly: {...this.commentsByPly},
      termination: effectiveTermination,
      fenComponents: parsedComponents,
      pgn,
    };
  }

  public getPiece(square: SquareName): PiecePlacement | null {
    return this.activeGame.getPiece(square);
  }

  public getLegalMoves(square?: SquareName): LegalMoveOption[] {
    return this.activeGame.getLegalMoves(square);
  }

  public isPromotionMove(from: SquareName, to: SquareName): boolean {
    return this.activeGame.isPromotionMove(from, to);
  }

  public makeMove(input: MoveInput): MoveExecutionResult {
    // Revalidate on the current active game position.
    const candidate = this.activeGame.clone();
    const result = candidate.makeMove(input);

    if (!result.success || !result.move) {
      return result;
    }

    // If user played from an earlier ply, discard the undone branch and continue from here.
    const nextMoves = this.fullMoves.slice(0, this.currentPly);
    nextMoves.push(result.move);
    this.fullMoves = nextMoves;
    this.currentPly = nextMoves.length;
    this.activeGame = candidate;
    this.manualOutcome = null;
    this.recordedTermination = undefined;
    for (const key of Object.keys(this.commentsByPly)) {
      if (Number(key) > this.currentPly) {
        delete this.commentsByPly[Number(key)];
      }
    }
    this.emit();

    return result;
  }

  public makeSanMove(san: string): MoveExecutionResult {
    const candidate = this.activeGame.clone();
    const result = candidate.makeSanMove(san);

    if (!result.success || !result.move) {
      return result;
    }

    const nextMoves = this.fullMoves.slice(0, this.currentPly);
    nextMoves.push(result.move);
    this.fullMoves = nextMoves;
    this.currentPly = nextMoves.length;
    this.activeGame = candidate;
    this.manualOutcome = null;
    this.recordedTermination = undefined;
    for (const key of Object.keys(this.commentsByPly)) {
      if (Number(key) > this.currentPly) {
        delete this.commentsByPly[Number(key)];
      }
    }
    this.emit();

    return result;
  }

  public undo(): boolean {
    if (this.currentPly <= 0) {
      return false;
    }
    this.currentPly -= 1;
    this.activeGame = this.rebuildGameAtPly(this.currentPly);
    this.emit();
    return true;
  }

  public redo(): boolean {
    if (this.currentPly >= this.fullMoves.length) {
      return false;
    }
    this.currentPly += 1;
    this.activeGame = this.rebuildGameAtPly(this.currentPly);
    this.emit();
    return true;
  }

  public goToPly(ply: number): boolean {
    const clamped = Math.max(0, Math.min(Math.trunc(ply), this.fullMoves.length));
    if (clamped === this.currentPly) {
      return false;
    }
    this.currentPly = clamped;
    this.activeGame = this.rebuildGameAtPly(clamped);
    this.emit();
    return true;
  }

  public goToStart(): boolean {
    return this.goToPly(0);
  }

  public goToEnd(): boolean {
    return this.goToPly(this.fullMoves.length);
  }

  public restartGame(): void {
    this.fullMoves = [];
    this.currentPly = 0;
    this.activeGame = new ChessGame(this.startingFen);
    this.manualOutcome = null;
    this.recordedTermination = undefined;
    this.commentsByPly = {};
    this.emit();
  }

  public newGame(): void {
    this.startingFen = STARTING_FEN;
    this.fullMoves = [];
    this.currentPly = 0;
    this.activeGame = new ChessGame(STARTING_FEN);
    this.metadata = createDefaultMetadata();
    this.extraHeaders = {};
    this.commentsByPly = {};
    this.recordedTermination = undefined;
    this.manualOutcome = null;
    this.emit();
  }

  public loadFen(rawFen: string): {success: boolean; error?: string} {
    const validation = validateFenString(rawFen);
    if (!validation.valid || !validation.normalizedFen) {
      return {
        success: false,
        error: validation.error ?? 'Invalid FEN string.',
      };
    }

    try {
      const nextGame = new ChessGame(validation.normalizedFen);
      this.startingFen = nextGame.getStartingFen();
      this.fullMoves = [];
      this.currentPly = 0;
      this.activeGame = nextGame;
      this.extraHeaders = {};
      this.commentsByPly = {};
      this.recordedTermination = undefined;
      this.manualOutcome = null;
      this.emit();
      return {success: true};
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : 'Unable to load the provided FEN position.',
      };
    }
  }

  private buildRecordedOutcome(
    endGame: ChessGame,
    result: GameStatusInfo['result'] | undefined,
    termination: string | undefined,
  ): GameStatusInfo | null {
    const natural = endGame.getStatus();
    if (!result || result === '*') {
      return null;
    }
    if (natural.isGameOver && natural.result === result) {
      return null;
    }
    const termLower = termination?.trim().toLowerCase() ?? '';
    const winner: PieceColor | null =
      result === '1-0' ? 'w' : result === '0-1' ? 'b' : null;
    const winnerLabel = winner === 'w' ? 'White' : 'Black';

    if (termLower.includes('resign')) {
      const loserLabel = winner === 'w' ? 'Black' : 'White';
      return {
        kind: 'resignation',
        isGameOver: true,
        isCheck: natural.isCheck,
        isCheckmate: false,
        isStalemate: false,
        isDraw: false,
        winner,
        sideToMove: endGame.getTurn(),
        result,
        label: 'Resignation',
        detail: `${loserLabel} resigned. ${winnerLabel} wins.`,
        termination: termination?.trim() || 'resignation',
      };
    }

    if (result === '1/2-1/2') {
      return {
        kind: termLower.includes('threefold')
          ? 'draw_threefold'
          : termLower.includes('fifty')
            ? 'draw_fifty_move'
            : 'draw_agreed',
        isGameOver: true,
        isCheck: natural.isCheck,
        isCheckmate: false,
        isStalemate: false,
        isDraw: true,
        winner: null,
        sideToMove: endGame.getTurn(),
        result: '1/2-1/2',
        label: 'Draw',
        detail: termination
          ? `Recorded draw (${termination}).`
          : 'Game recorded as a draw.',
        termination: termination?.trim() || 'agreed draw',
      };
    }

    return {
      kind: 'resignation',
      isGameOver: true,
      isCheck: natural.isCheck,
      isCheckmate: false,
      isStalemate: false,
      isDraw: false,
      winner,
      sideToMove: endGame.getTurn(),
      result,
      label: termination ? termination : `${winnerLabel} wins`,
      detail: termination
        ? `${winnerLabel} won (${termination}).`
        : `Recorded result: ${result}.`,
      termination: termination?.trim() || 'normal',
    };
  }

  public loadPgn(pgn: string): {
    success: boolean;
    warnings?: string[];
    error?: string;
  } {
    const parsed = parsePgnString(pgn);
    if (!parsed.success || !parsed.startingFen || !parsed.movesSan) {
      return {
        success: false,
        error: parsed.error ?? 'Invalid PGN string.',
      };
    }

    try {
      const replayGame = new ChessGame(parsed.startingFen);
      for (const san of parsed.movesSan) {
        const res = replayGame.makeSanMove(san);
        if (!res.success) {
          return {
            success: false,
            error: `Illegal move in PGN: ${san}`,
          };
        }
      }

      this.startingFen = replayGame.getStartingFen();
      this.fullMoves = replayGame.getHistoryRecords();
      this.currentPly = this.fullMoves.length;
      this.activeGame = replayGame;
      this.extraHeaders = parsed.extraHeaders ? {...parsed.extraHeaders} : {};
      this.commentsByPly = parsed.commentsByPly ? {...parsed.commentsByPly} : {};
      this.recordedTermination = parsed.termination;
      this.manualOutcome = this.buildRecordedOutcome(
        replayGame,
        parsed.result,
        parsed.termination,
      );
      if (parsed.metadata) {
        this.metadata = parsed.metadata;
      }
      this.emit();
      return {success: true, warnings: parsed.warnings};
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof Error ? error.message : 'Unable to load PGN game.',
      };
    }
  }

  public loadSavedGame(saved: SavedGameRecord): {success: boolean; error?: string} {
    if (saved.startingFen && Array.isArray(saved.movesSan)) {
      try {
        const replayGame = new ChessGame(saved.startingFen);
        for (const san of saved.movesSan) {
          const res = replayGame.makeSanMove(san);
          if (!res.success) {
            return this.loadPgn(saved.pgn);
          }
        }
        this.startingFen = replayGame.getStartingFen();
        this.fullMoves = replayGame.getHistoryRecords();
        this.currentPly = this.fullMoves.length;
        this.activeGame = replayGame;
        this.metadata = {...saved.metadata};
        this.extraHeaders = saved.extraHeaders ? {...saved.extraHeaders} : {};
        this.commentsByPly = saved.commentsByPly ? {...saved.commentsByPly} : {};
        this.recordedTermination = saved.termination;
        this.manualOutcome = this.buildRecordedOutcome(
          replayGame,
          saved.result,
          saved.termination,
        );
        this.emit();
        return {success: true};
      } catch {
        return this.loadPgn(saved.pgn);
      }
    }
    return this.loadPgn(saved.pgn);
  }

  public flipBoard(): void {
    this.orientation = this.orientation === 'white' ? 'black' : 'white';
    this.emit();
  }

  public setOrientation(orientation: BoardOrientation): void {
    if (this.orientation === orientation) return;
    this.orientation = orientation;
    this.emit();
  }

  public updateMetadata(partial: Partial<GameMetadata>): void {
    this.metadata = {
      ...this.metadata,
      ...partial,
    };
    this.emit();
  }

  public setExtraHeaders(headers: Record<string, string>): void {
    this.extraHeaders = {...headers};
    this.emit();
  }

  public setArenaDrawOutcome(
    kind: 'draw_other' | 'draw_fifty_move' | 'draw_threefold',
    label: string,
    detail: string,
    termination: string,
  ): void {
    if (this.manualOutcome) return;
    this.manualOutcome = {
      kind,
      isGameOver: true,
      isCheck: false,
      isCheckmate: false,
      isStalemate: false,
      isDraw: true,
      winner: null,
      sideToMove: this.activeGame.getTurn(),
      result: '1/2-1/2',
      label,
      detail,
      termination,
    };
    this.emit();
  }

  public exportPgn(): string {
    return this.getSnapshot().pgn;
  }

  public exportFen(): string {
    return this.activeGame.getFen();
  }

  public getPositionHistoryFens(): string[] {
    return this.activeGame.getPositionHistoryFens();
  }

  public getDrawClassification(): DrawClassification {
    return this.activeGame.getDrawClassification();
  }

  public resign(resigningColor: PieceColor): boolean {
    if (this.manualOutcome) {
      return false;
    }
    const drawClass = this.activeGame.getDrawClassification();
    if (this.activeGame.getStatus().isCheckmate || drawClass.isAutomaticDraw) {
      return false;
    }
    const winner: PieceColor = resigningColor === 'w' ? 'b' : 'w';
    const loserLabel = resigningColor === 'w' ? 'White' : 'Black';
    const winnerLabel = winner === 'w' ? 'White' : 'Black';
    this.manualOutcome = {
      kind: 'resignation',
      isGameOver: true,
      isCheck: false,
      isCheckmate: false,
      isStalemate: false,
      isDraw: false,
      winner,
      sideToMove: this.activeGame.getTurn(),
      result: winner === 'w' ? '1-0' : '0-1',
      label: 'Resignation',
      detail: `${loserLabel} resigned. ${winnerLabel} wins.`,
      termination: 'resignation',
    };
    this.emit();
    return true;
  }

  /**
   * Explicitly records a draw by mutual agreement. Callers must only invoke
   * this after genuine agreement from both players.
   */
  public agreeDraw(): boolean {
    if (this.manualOutcome) {
      return false;
    }
    const drawClass = this.activeGame.getDrawClassification();
    if (this.activeGame.getStatus().isCheckmate || drawClass.isAutomaticDraw) {
      return false;
    }
    this.manualOutcome = {
      kind: 'draw_agreed',
      isGameOver: true,
      isCheck: false,
      isCheckmate: false,
      isStalemate: false,
      isDraw: true,
      winner: null,
      sideToMove: this.activeGame.getTurn(),
      result: '1/2-1/2',
      label: 'Draw agreed',
      detail: 'Draw by mutual agreement.',
      termination: 'agreed draw',
    };
    this.emit();
    return true;
  }

  /**
   * Claims an eligible FIDE threefold-repetition or fifty-move draw.
   * Refuses if the current position does not satisfy the claimed rule.
   */
  public claimDraw(reason?: ClaimableDrawReason): {
    success: boolean;
    reason?: ClaimableDrawReason;
    error?: string;
  } {
    if (this.manualOutcome) {
      return {success: false, error: 'Game has already ended.'};
    }
    const drawClass = this.activeGame.getDrawClassification();
    const chosen =
      reason && drawClass.claimableReasons.includes(reason)
        ? reason
        : drawClass.claimableReasons[0];
    if (!chosen) {
      return {
        success: false,
        error: 'No threefold repetition or fifty-move draw is currently claimable.',
      };
    }
    this.manualOutcome = {
      kind: chosen === 'threefold' ? 'draw_threefold' : 'draw_fifty_move',
      isGameOver: true,
      isCheck: false,
      isCheckmate: false,
      isStalemate: false,
      isDraw: true,
      winner: null,
      sideToMove: this.activeGame.getTurn(),
      result: '1/2-1/2',
      label: 'Draw claimed',
      detail:
        chosen === 'threefold'
          ? 'Draw claimed by threefold repetition.'
          : 'Draw claimed by the fifty-move rule.',
      termination:
        chosen === 'threefold' ? 'threefold repetition' : 'fifty-move rule',
    };
    this.emit();
    return {success: true, reason: chosen};
  }

  public createSavedGameRecord(
    customTitle?: string,
    context?: {gameMode?: SavedGameMode; humanColor?: PieceColor},
  ): SavedGameRecord {
    const snapshot = this.getSnapshot();
    const endGame =
      this.currentPly === this.fullMoves.length
        ? this.activeGame
        : this.rebuildGameAtPly(this.fullMoves.length);
    const defaultTitle = `${snapshot.metadata.white} vs ${snapshot.metadata.black}`;
    const endStatus = endGame.getStatus();
    const result = this.manualOutcome
      ? this.manualOutcome.result
      : endStatus.result;

    const inferredTermination =
      this.manualOutcome?.termination ??
      this.recordedTermination ??
      (endStatus.isCheckmate
        ? 'checkmate'
        : endStatus.isStalemate
          ? 'stalemate'
          : endStatus.kind === 'draw_insufficient'
            ? 'insufficient material'
            : endStatus.kind === 'draw_threefold'
              ? 'threefold repetition'
              : endStatus.kind === 'draw_fifty_move'
                ? 'fifty-move rule'
                : undefined);

    return {
      id: `game-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      savedAt: new Date().toISOString(),
      schemaVersion: CURRENT_SAVED_GAME_SCHEMA_VERSION,
      title: customTitle?.trim() || defaultTitle,
      startingFen: snapshot.startingFen,
      finalFen: endGame.getFen(),
      pgn: snapshot.pgn,
      metadata: {...snapshot.metadata},
      result,
      plyCount: snapshot.totalPlies,
      movesSan: snapshot.moves.map((m) => m.san),
      gameMode: context?.gameMode,
      humanColor: context?.humanColor,
      termination: inferredTermination,
      extraHeaders:
        Object.keys(this.extraHeaders).length > 0
          ? {...this.extraHeaders}
          : undefined,
      commentsByPly:
        Object.keys(this.commentsByPly).length > 0
          ? {...this.commentsByPly}
          : undefined,
    };
  }
}
