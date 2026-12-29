/**
 * FIREBRAND Stage 4B — Human vs FIREBRAND Gameplay Coordinator (Framework-Free).
 *
 * Bridges the authoritative `GameController` (chess.js) with the Stage 4A
 * `EngineSearchSession` (real browser Web Worker in production/dev, injectable
 * session in tests). Enforces strict turn ownership, stale-result rejection,
 * honest FIDE claimable-vs-automatic draw separation, and clean worker recovery.
 *
 * Zero React, DOM, or browser storage dependencies.
 */

import {
  EngineSearchSession,
  createBrowserEngineSession,
  validateEngineResultForController,
  validateSearchConfig,
  type IntegrationBookInfo,
  type IntegrationDiagnostics,
  type IntegrationProgressEvent,
  type IntegrationScore,
  type ValidatedSearchConfig,
} from '../engine/integration';
import {deriveSeed, generateEntropySeed} from '../book/bookPolicy';
import {getSharedOpeningBookManager} from '../book/openingBookManager';
import {MAX_SEARCH_DEPTH} from '../engine/search';
import type {
  BoardOrientation,
  ClaimableDrawReason,
  DrawClassification,
  GameSnapshot,
  MoveRecord,
  PieceColor,
  PromotionPieceType,
  SquareName,
} from '../types/chess.types';
import {STARTING_FEN} from '../notation/FenService';
import type {GameController} from './GameController';

export type PlayMode = 'human_vs_engine' | 'local';

export type SearchLimitPresetId = 'quick' | 'standard' | 'deep' | 'custom';

export interface SearchLimitPreset {
  readonly id: Exclude<SearchLimitPresetId, 'custom'>;
  readonly label: string;
  readonly description: string;
  readonly config: {
    readonly maxDepth: number;
    readonly maxTimeMs: number;
    readonly maxNodes: number;
  };
}

/**
 * Actual supported Stage 3 search limit combinations.
 * Intentionally contains NO Elo ratings or unmeasured playing-strength claims.
 */
export const SEARCH_LIMIT_PRESETS: readonly SearchLimitPreset[] = [
  {
    id: 'quick',
    label: 'Quick',
    description: 'Depth 3 · 0.75 s · 50k nodes',
    config: {maxDepth: 3, maxTimeMs: 750, maxNodes: 50_000},
  },
  {
    id: 'standard',
    label: 'Standard',
    description: 'Depth 4 · 1.8 s · 250k nodes',
    config: {maxDepth: 4, maxTimeMs: 1_800, maxNodes: 250_000},
  },
  {
    id: 'deep',
    label: 'Deep',
    description: 'Depth 6 · 4.0 s · 1M nodes',
    config: {maxDepth: 6, maxTimeMs: 4_000, maxNodes: 1_000_000},
  },
];

export const DEFAULT_SEARCH_PRESET: SearchLimitPresetId = 'standard';
export const DEFAULT_SEARCH_CONFIG: ValidatedSearchConfig = {
  ...SEARCH_LIMIT_PRESETS[1].config,
};

export interface LiveEngineTelemetry {
  readonly depth: number;
  readonly nodes: number;
  readonly qNodes: number;
  readonly totalNodes: number;
  readonly elapsedMs: number;
  readonly nodesPerSecond: number;
  readonly score: IntegrationScore;
  readonly scoreSideToMove: PieceColor;
  readonly pvUci: readonly string[];
  readonly status: string;
  readonly stoppedReason: string | null;
  readonly ttHits: number;
  readonly ttCutoffs: number;
  readonly ttStores: number;
  readonly ttCollisions: number;
  readonly source?: 'book' | 'search';
  readonly bookInfo?: IntegrationBookInfo;
}

export type EngineUiStatus =
  | 'idle'
  | 'thinking'
  | 'ready'
  | 'stopped'
  | 'error';

export interface HumanVsEngineState {
  readonly mode: PlayMode;
  readonly humanColor: PieceColor;
  readonly engineColor: PieceColor;
  readonly presetId: SearchLimitPresetId;
  readonly searchConfig: ValidatedSearchConfig;
  readonly engineStatus: EngineUiStatus;
  readonly isEngineThinking: boolean;
  readonly isEffectiveGameOver: boolean;
  readonly isHumanTurn: boolean;
  readonly isViewingHistory: boolean;
  readonly isReviewMode: boolean;
  readonly drawClassification: DrawClassification;
  readonly telemetry: LiveEngineTelemetry | null;
  readonly lastError: string | null;
  readonly lastNotice: string | null;
  readonly canRetryEngineMove: boolean;
  readonly canOfferDraw: boolean;
  readonly canClaimDraw: boolean;
  readonly canResign: boolean;
  readonly canStopSearch: boolean;
}

export interface DrawOfferOutcome {
  readonly outcome: 'claimable' | 'declined' | 'mutual_confirmation_required' | 'unavailable';
  readonly message: string;
  readonly claimableReasons?: readonly ClaimableDrawReason[];
}

export interface FormattedEvaluation {
  /** Signed score from White's perspective (+ favors White, - favors Black). */
  readonly whiteRelativeLabel: string;
  /** Plain-language summary explicitly naming the favored side. */
  readonly summary: string;
  /** Score sign relative to the side currently shown at the bottom of the board. */
  readonly favorsOrientation: 'bottom' | 'top' | 'equal';
}

export function formatEvaluationForOrientation(
  score: IntegrationScore,
  sideToMoveAtEval: PieceColor,
  orientation: BoardOrientation,
): FormattedEvaluation {
  const bottomColor: PieceColor = orientation === 'white' ? 'w' : 'b';
  const signForWhite = sideToMoveAtEval === 'w' ? 1 : -1;

  if (score.kind === 'mate') {
    if (score.moves === 0) {
      const winnerColor: PieceColor = sideToMoveAtEval === 'w' ? 'b' : 'w';
      const winnerName = winnerColor === 'w' ? 'White' : 'Black';
      return {
        whiteRelativeLabel: winnerColor === 'w' ? '1-0' : '0-1',
        summary: `Checkmate (${winnerName})`,
        favorsOrientation: winnerColor === bottomColor ? 'bottom' : 'top',
      };
    }

    const whiteMoves = score.moves * signForWhite;
    const winnerColor: PieceColor = whiteMoves > 0 ? 'w' : 'b';
    const winnerName = winnerColor === 'w' ? 'White' : 'Black';
    const absMoves = Math.abs(whiteMoves);
    const label = whiteMoves > 0 ? `+M${absMoves}` : `-M${absMoves}`;

    return {
      whiteRelativeLabel: label,
      summary: `${winnerName} mates in ${absMoves}`,
      favorsOrientation: winnerColor === bottomColor ? 'bottom' : 'top',
    };
  }

  const whiteCp = score.value * signForWhite;
  const pawns = whiteCp / 100;
  const absFormatted = Math.abs(pawns).toFixed(2);
  const label = whiteCp === 0 ? '0.00' : whiteCp > 0 ? `+${absFormatted}` : `-${absFormatted}`;

  if (whiteCp === 0) {
    return {
      whiteRelativeLabel: '0.00',
      summary: 'Equal',
      favorsOrientation: 'equal',
    };
  }

  const favoredColor: PieceColor = whiteCp > 0 ? 'w' : 'b';
  const favoredName = favoredColor === 'w' ? 'White' : 'Black';
  return {
    whiteRelativeLabel: label,
    summary: `${favoredName} +${absFormatted}`,
    favorsOrientation: favoredColor === bottomColor ? 'bottom' : 'top',
  };
}

export interface HumanVsEngineControllerOptions {
  readonly gameController: GameController;
  readonly createSession?: () => EngineSearchSession;
  readonly initialMode?: PlayMode;
  readonly initialHumanColor?: PieceColor;
  readonly initialConfig?: ValidatedSearchConfig;
  readonly initialPresetId?: SearchLimitPresetId;
  readonly onMoveExecuted?: (move: MoveRecord, isEngineMove: boolean) => void;
  readonly onGameFinished?: (snapshot: GameSnapshot) => void;
  readonly onSearchIteration?: (info: {
    readonly fen: string;
    readonly ply: number;
    readonly moveNumber: number;
    readonly sideToMove: PieceColor;
    readonly event: IntegrationProgressEvent;
  }) => void;
  readonly onSearchComplete?: (info: {
    readonly fen: string;
    readonly ply: number;
    readonly moveNumber: number;
    readonly sideToMove: PieceColor;
    readonly requestId: string;
    readonly diagnostics: IntegrationDiagnostics;
  }) => void;
}

export type HumanVsEngineListener = (state: HumanVsEngineState) => void;

export function buildMatchMetadataNames(
  mode: PlayMode,
  humanColor: PieceColor,
): {white: string; black: string; event: string} {
  if (mode === 'local') {
    return {white: 'White', black: 'Black', event: 'Free Play'};
  }
  return {
    white: humanColor === 'w' ? 'Human' : 'FIREBRAND',
    black: humanColor === 'b' ? 'Human' : 'FIREBRAND',
    event: 'Human vs FIREBRAND',
  };
}

export function validateUiSearchConfig(
  raw: ValidatedSearchConfig,
): {ok: true; value: ValidatedSearchConfig} | {ok: false; error: string} {
  const checked = validateSearchConfig(raw);
  if (!checked.ok) {
    return checked;
  }
  const v = checked.value;
  if (v.maxDepth !== undefined && v.maxDepth > MAX_SEARCH_DEPTH) {
    return {
      ok: false,
      error: `maxDepth must be between 1 and ${MAX_SEARCH_DEPTH}.`,
    };
  }
  if (v.maxTimeMs !== undefined && v.maxTimeMs > 60_000) {
    return {
      ok: false,
      error: 'maxTimeMs must be 60,000 ms or less.',
    };
  }
  return {ok: true, value: v};
}

export class HumanVsEngineController {
  private readonly controller: GameController;
  private readonly createSession: () => EngineSearchSession;
  private readonly onMoveExecuted?: (move: MoveRecord, isEngineMove: boolean) => void;
  private readonly onGameFinished?: (snapshot: GameSnapshot) => void;
  private readonly onSearchIteration?: HumanVsEngineControllerOptions['onSearchIteration'];
  private readonly onSearchComplete?: HumanVsEngineControllerOptions['onSearchComplete'];
  private readonly listeners = new Set<HumanVsEngineListener>();

  private session: EngineSearchSession | null = null;
  private unsubscribeController: (() => void) | null = null;

  private mode: PlayMode;
  private humanColor: PieceColor;
  private presetId: SearchLimitPresetId;
  private searchConfig: ValidatedSearchConfig;

  private engineStatus: EngineUiStatus = 'idle';
  private isEngineThinking = false;
  private telemetry: LiveEngineTelemetry | null = null;
  private lastError: string | null = null;
  private lastNotice: string | null = null;

  private matchGeneration = 0;
  private gameBookSeed = generateEntropySeed();
  private inFlightSearch = false;
  private isReviewMode = false;
  private notifiedFinishedGeneration: number | null = null;
  private disposed = false;

  constructor(options: HumanVsEngineControllerOptions) {
    this.controller = options.gameController;
    this.createSession =
      options.createSession ?? (() => createBrowserEngineSession());
    this.onMoveExecuted = options.onMoveExecuted;
    this.onGameFinished = options.onGameFinished;
    this.onSearchIteration = options.onSearchIteration;
    this.onSearchComplete = options.onSearchComplete;

    this.mode = options.initialMode ?? 'human_vs_engine';
    this.humanColor = options.initialHumanColor ?? 'w';
    this.presetId = options.initialPresetId ?? DEFAULT_SEARCH_PRESET;
    this.searchConfig = options.initialConfig ?? {...DEFAULT_SEARCH_CONFIG};

    this.unsubscribeController = this.controller.subscribe(() => {
      this.checkAndNotifyGameFinished();
      this.emit();
    });
  }

  private get engineColor(): PieceColor {
    return this.humanColor === 'w' ? 'b' : 'w';
  }

  private ensureSession(): EngineSearchSession {
    if (!this.session) {
      this.session = this.createSession();
    }
    return this.session;
  }

  public subscribe(listener: HumanVsEngineListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) {
      listener(state);
    }
  }

  private isEffectiveGameOver(): boolean {
    const snap = this.controller.getSnapshot();
    const status = snap.status;
    // Explicit manual endings (resignation, agreed draw, claimed draw) always end the game.
    if (
      status.kind === 'resignation' ||
      status.kind === 'draw_agreed' ||
      status.termination !== undefined
    ) {
      return true;
    }
    if (status.isCheckmate) {
      return true;
    }
    // Both Human vs FIREBRAND and Local Free Play follow the same FIDE policy:
    // threefold repetition and the 50-move rule are CLAIMABLE, not automatic draws.
    // Only automatic FIDE endings (stalemate, insufficient material, 75-move rule,
    // fivefold repetition) halt play automatically.
    const drawClass = this.controller.getDrawClassification();
    return drawClass.isAutomaticDraw;
  }

  private checkAndNotifyGameFinished(): void {
    if (this.isReviewMode || !this.onGameFinished || !this.isEffectiveGameOver()) {
      return;
    }
    if (this.notifiedFinishedGeneration === this.matchGeneration) {
      return;
    }
    const snap = this.controller.getSnapshot();
    if (snap.totalPlies === 0 && snap.status.kind !== 'resignation' && snap.status.kind !== 'draw_agreed') {
      return;
    }
    this.notifiedFinishedGeneration = this.matchGeneration;
    this.onGameFinished(snap);
  }

  public getState(): HumanVsEngineState {
    const snap = this.controller.getSnapshot();
    const drawClassification = this.controller.getDrawClassification();
    const effectiveGameOver = this.isEffectiveGameOver();
    const isViewingHistory = snap.currentPly < snap.totalPlies;
    const isEngineTurn =
      !this.isReviewMode &&
      this.mode === 'human_vs_engine' &&
      !effectiveGameOver &&
      !isViewingHistory &&
      snap.sideToMove === this.engineColor;
    const isHumanTurn =
      !this.isReviewMode &&
      !effectiveGameOver &&
      !isViewingHistory &&
      (this.mode === 'local' ||
        (snap.sideToMove === this.humanColor && !this.isEngineThinking));

    const canClaimDraw =
      !this.isReviewMode &&
      !effectiveGameOver &&
      !isViewingHistory &&
      drawClassification.claimableReasons.length > 0;

    return {
      mode: this.mode,
      humanColor: this.humanColor,
      engineColor: this.engineColor,
      presetId: this.presetId,
      searchConfig: {...this.searchConfig},
      engineStatus: this.engineStatus,
      isEngineThinking: this.isEngineThinking,
      isEffectiveGameOver: effectiveGameOver,
      isHumanTurn,
      isViewingHistory,
      isReviewMode: this.isReviewMode,
      drawClassification,
      telemetry: this.telemetry ? {...this.telemetry} : null,
      lastError: this.lastError,
      lastNotice: this.lastNotice,
      canRetryEngineMove: isEngineTurn && !this.isEngineThinking,
      canOfferDraw: !this.isReviewMode && !effectiveGameOver && !isViewingHistory,
      canClaimDraw,
      canResign: !this.isReviewMode && !effectiveGameOver && !isViewingHistory,
      canStopSearch: this.isEngineThinking,
    };
  }

  public async initialize(): Promise<void> {
    if (this.disposed) return;
    if (this.mode === 'human_vs_engine') {
      const session = this.ensureSession();
      await session.initialize();
      const names = buildMatchMetadataNames(this.mode, this.humanColor);
      this.controller.updateMetadata(names);
      this.engineStatus = 'ready';
      this.emit();
      this.maybeTriggerEngineTurn();
    }
  }

  public switchMode(nextMode: PlayMode): void {
    if (this.disposed || (nextMode === this.mode && !this.isReviewMode)) {
      return;
    }
    this.cancelActiveSearch('Switched game mode.');
    this.isReviewMode = false;
    this.mode = nextMode;
    this.matchGeneration += 1;
    this.notifiedFinishedGeneration = null;
    this.lastError = null;
    this.lastNotice = null;
    this.telemetry = null;

    const names = buildMatchMetadataNames(this.mode, this.humanColor);
    this.controller.updateMetadata(names);

    if (nextMode === 'local') {
      this.engineStatus = 'idle';
      this.emit();
      return;
    }

    this.engineStatus = 'ready';
    this.emit();
    this.maybeTriggerEngineTurn();
  }

  public setHumanColor(color: PieceColor): void {
    if (this.disposed || (color === this.humanColor && !this.isReviewMode)) {
      return;
    }
    this.isReviewMode = false;
    this.humanColor = color;
    this.controller.setOrientation(color === 'w' ? 'white' : 'black');
    this.controller.updateMetadata(buildMatchMetadataNames(this.mode, color));
    this.cancelActiveSearch('Player color changed.');
    this.matchGeneration += 1;
    this.notifiedFinishedGeneration = null;
    this.lastError = null;
    this.lastNotice = null;
    this.emit();
    this.maybeTriggerEngineTurn();
  }

  public updateSearchConfig(
    config: ValidatedSearchConfig,
    presetId: SearchLimitPresetId = 'custom',
  ): {ok: true} | {ok: false; error: string} {
    const validated = validateUiSearchConfig(config);
    if (!validated.ok) {
      return validated;
    }
    this.searchConfig = validated.value;
    this.presetId = presetId;
    this.lastError = null;
    this.emit();
    return {ok: true};
  }

  public applyPreset(presetId: Exclude<SearchLimitPresetId, 'custom'>): void {
    const preset = SEARCH_LIMIT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    this.searchConfig = {...preset.config};
    this.presetId = preset.id;
    this.lastError = null;
    this.emit();
  }

  private cancelActiveSearch(reason: string): void {
    this.inFlightSearch = false;
    this.isEngineThinking = false;
    if (this.session) {
      this.session.stopSearch();
    }
    if (this.engineStatus === 'thinking') {
      this.engineStatus = 'stopped';
      this.lastNotice = reason;
    }
  }

  public startNewMatch(options?: {
    mode?: PlayMode;
    humanColor?: PieceColor;
    config?: ValidatedSearchConfig;
    presetId?: SearchLimitPresetId;
  }): {ok: true} | {ok: false; error: string} {
    if (this.disposed) {
      return {ok: false, error: 'Controller has been disposed.'};
    }

    if (options?.config) {
      const validated = validateUiSearchConfig(options.config);
      if (!validated.ok) {
        return validated;
      }
      this.searchConfig = validated.value;
      this.presetId = options.presetId ?? 'custom';
    } else if (options?.presetId && options.presetId !== 'custom') {
      this.applyPreset(options.presetId);
    }

    if (options?.mode) {
      this.mode = options.mode;
    }
    if (options?.humanColor) {
      this.humanColor = options.humanColor;
    }

    this.isReviewMode = false;
    this.matchGeneration += 1;
    this.gameBookSeed = generateEntropySeed();
    this.notifiedFinishedGeneration = null;
    this.inFlightSearch = false;
    this.isEngineThinking = false;
    this.telemetry = null;
    this.lastError = null;
    this.lastNotice = null;

    if (this.session) {
      this.session.notifyNewGame(STARTING_FEN);
    }

    this.controller.newGame();
    this.controller.setOrientation(this.humanColor === 'w' ? 'white' : 'black');
    this.controller.updateMetadata(
      buildMatchMetadataNames(this.mode, this.humanColor),
    );

    if (this.mode === 'human_vs_engine') {
      this.engineStatus = 'ready';
      this.emit();
      this.maybeTriggerEngineTurn();
    } else {
      this.engineStatus = 'idle';
      this.emit();
    }

    return {ok: true};
  }

  public restartMatch(): void {
    if (this.disposed) return;

    this.isReviewMode = false;
    this.matchGeneration += 1;
    this.gameBookSeed = generateEntropySeed();
    this.notifiedFinishedGeneration = null;
    this.inFlightSearch = false;
    this.isEngineThinking = false;
    this.telemetry = null;
    this.lastError = null;
    this.lastNotice = null;

    const startFen = this.controller.getSnapshot().startingFen;
    if (this.session) {
      this.session.notifyNewGame(startFen);
    }

    this.controller.restartGame();
    if (this.mode === 'human_vs_engine') {
      this.engineStatus = 'ready';
      this.emit();
      this.maybeTriggerEngineTurn();
    } else {
      this.engineStatus = 'idle';
      this.emit();
    }
  }

  /**
   * Puts gameplay coordinator into strict Read-Only Saved Game Review mode:
   * stops any active gameplay search, preserves loaded saved-game metadata,
   * blocks board moves & engine replies, and leaves Stage 4C analysis unaffected.
   */
  public enterReviewMode(): void {
    this.isReviewMode = true;
    this.matchGeneration += 1;
    this.notifiedFinishedGeneration = this.matchGeneration;
    this.inFlightSearch = false;
    this.isEngineThinking = false;
    this.telemetry = null;
    this.lastError = null;
    this.lastNotice = null;

    if (this.session) {
      this.session.stopSearch();
      this.session.notifyPositionChanged(this.controller.exportFen());
    }
    this.engineStatus = 'idle';
    this.emit();
  }

  public exitReviewMode(nextMode?: PlayMode): void {
    if (!this.isReviewMode) return;
    this.isReviewMode = false;
    if (nextMode) {
      this.mode = nextMode;
    }
    this.matchGeneration += 1;
    this.notifiedFinishedGeneration = null;
    this.lastError = null;
    this.lastNotice = null;
    this.engineStatus = this.mode === 'human_vs_engine' ? 'ready' : 'idle';
    this.emit();
  }

  /**
   * Called whenever the user externally loads a FEN, PGN, or saved game so any
   * in-flight worker search is strictly invalidated and cleaned up.
   */
  public notifyExternalPositionChange(): void {
    this.isReviewMode = false;
    this.matchGeneration += 1;
    this.notifiedFinishedGeneration = null;
    this.inFlightSearch = false;
    this.isEngineThinking = false;
    this.telemetry = null;
    this.lastError = null;
    this.lastNotice = null;

    if (this.session) {
      this.session.notifyPositionChanged(this.controller.exportFen());
    }
    this.engineStatus = this.mode === 'human_vs_engine' ? 'ready' : 'idle';
    this.emit();
  }

  public stopEngineSearch(): void {
    if (!this.isEngineThinking) {
      return;
    }
    this.matchGeneration += 1;
    this.inFlightSearch = false;
    this.isEngineThinking = false;
    this.session?.stopSearch();
    this.engineStatus = 'stopped';
    this.lastNotice = 'Search stopped. Click "Move Now / Retry" to let FIREBRAND play.';
    this.emit();
  }

  public retryEngineMove(): void {
    if (this.disposed || this.isReviewMode || this.mode !== 'human_vs_engine') {
      return;
    }
    this.lastError = null;
    this.lastNotice = null;
    this.maybeTriggerEngineTurn();
  }

  /**
   * Execute a human move through the authoritative `GameController`.
   * Strictly refuses moves during FIREBRAND's turn, while viewing history,
   * while in read-only saved game review, or after game termination.
   */
  public attemptHumanMove(
    from: SquareName,
    to: SquareName,
    promotion?: PromotionPieceType,
  ): boolean {
    if (this.disposed || this.isReviewMode) return false;
    const snap = this.controller.getSnapshot();

    if (this.isEffectiveGameOver() || snap.currentPly < snap.totalPlies) {
      return false;
    }

    if (this.mode === 'human_vs_engine') {
      if (this.isEngineThinking || snap.sideToMove !== this.humanColor) {
        return false;
      }
    }

    const result = this.controller.makeMove({from, to, promotion});
    if (!result.success || !result.move) {
      return false;
    }

    this.lastError = null;
    this.lastNotice = null;
    this.onMoveExecuted?.(result.move, false);

    if (this.mode === 'human_vs_engine' && !this.isEffectiveGameOver()) {
      this.maybeTriggerEngineTurn();
    } else {
      this.emit();
    }
    return true;
  }

  public resign(): boolean {
    if (this.disposed || this.isEffectiveGameOver()) {
      return false;
    }
    const snap = this.controller.getSnapshot();
    const resigningColor =
      this.mode === 'human_vs_engine' ? this.humanColor : snap.sideToMove;

    this.matchGeneration += 1;
    this.inFlightSearch = false;
    this.isEngineThinking = false;
    this.session?.stopSearch();
    this.engineStatus = this.mode === 'human_vs_engine' ? 'stopped' : 'idle';

    const ok = this.controller.resign(resigningColor);
    if (ok) {
      this.lastNotice = null;
      this.emit();
    }
    return ok;
  }

  /**
   * Evaluates a draw offer honestly:
   * - If a FIDE draw is claimable, instructs the user to claim it explicitly.
   * - In Human vs FIREBRAND with no claimable draw, declines honestly (never
   *   silently claiming an agreement when none occurred).
   * - In Free Play (Local), requires explicit mutual agreement confirmation.
   */
  public offerDraw(): DrawOfferOutcome {
    if (this.disposed || this.isEffectiveGameOver()) {
      return {
        outcome: 'unavailable',
        message: 'Game is already over.',
      };
    }
    const drawClass = this.controller.getDrawClassification();
    if (drawClass.claimableReasons.length > 0) {
      return {
        outcome: 'claimable',
        claimableReasons: drawClass.claimableReasons,
        message:
          drawClass.claimableReasons.includes('threefold')
            ? 'Threefold repetition is available — use Claim Draw to end the game.'
            : 'The fifty-move rule is available — use Claim Draw to end the game.',
      };
    }
    if (this.mode === 'local') {
      return {
        outcome: 'mutual_confirmation_required',
        message: 'Confirm that both White and Black agree to a draw.',
      };
    }
    this.lastNotice =
      'Draw offer declined — FIREBRAND does not currently accept manual draw offers.';
    this.emit();
    return {
      outcome: 'declined',
      message: this.lastNotice,
    };
  }

  /**
   * Records a mutually agreed draw (used ONLY after explicit confirmation in
   * local play or explicit agreement).
   */
  public agreeDraw(): boolean {
    if (this.disposed || this.isEffectiveGameOver()) {
      return false;
    }
    this.matchGeneration += 1;
    this.inFlightSearch = false;
    this.isEngineThinking = false;
    this.session?.stopSearch();
    this.engineStatus = this.mode === 'human_vs_engine' ? 'stopped' : 'idle';
    const ok = this.controller.agreeDraw();
    if (ok) {
      this.lastNotice = null;
      this.emit();
    }
    return ok;
  }

  public claimDraw(reason?: ClaimableDrawReason): {
    success: boolean;
    reason?: ClaimableDrawReason;
    error?: string;
  } {
    if (this.disposed || this.isEffectiveGameOver()) {
      return {success: false, error: 'Game is already over.'};
    }
    const result = this.controller.claimDraw(reason);
    if (result.success) {
      this.matchGeneration += 1;
      this.inFlightSearch = false;
      this.isEngineThinking = false;
      this.session?.stopSearch();
      this.engineStatus = this.mode === 'human_vs_engine' ? 'stopped' : 'idle';
      this.lastNotice = null;
      this.emit();
    }
    return result;
  }

  private telemetryFromProgress(
    event: IntegrationProgressEvent,
    scoreSideToMove: PieceColor,
  ): LiveEngineTelemetry {
    return {
      depth: event.depth,
      nodes: event.nodes,
      qNodes: event.qNodes,
      totalNodes: event.totalNodes,
      elapsedMs: event.elapsedMs,
      nodesPerSecond: event.nodesPerSecond,
      score: event.score,
      scoreSideToMove,
      pvUci: [...event.pvUci],
      status: 'searching',
      stoppedReason: null,
      ttHits: event.ttStats.hits,
      ttCutoffs: event.ttStats.cutoffs,
      ttStores: event.ttStats.stores,
      ttCollisions: event.ttStats.collisions,
    };
  }

  private telemetryFromDiagnostics(
    d: IntegrationDiagnostics,
    scoreSideToMove: PieceColor,
  ): LiveEngineTelemetry {
    return {
      depth: d.completedDepth,
      nodes: d.nodes,
      qNodes: d.qNodes,
      totalNodes: d.totalNodes,
      elapsedMs: d.elapsedMs,
      nodesPerSecond: d.nodesPerSecond,
      score: d.score,
      scoreSideToMove,
      pvUci: [...d.pvUci],
      status: d.status,
      stoppedReason: d.stoppedReason,
      ttHits: d.ttStats.hits,
      ttCutoffs: d.ttStats.cutoffs,
      ttStores: d.ttStats.stores,
      ttCollisions: d.ttStats.collisions,
      source: d.source,
      bookInfo: d.bookInfo,
    };
  }

  private maybeTriggerEngineTurn(): void {
    if (
      this.disposed ||
      this.isReviewMode ||
      this.mode !== 'human_vs_engine' ||
      this.inFlightSearch
    ) {
      return;
    }

    const snap = this.controller.getSnapshot();
    if (
      this.isEffectiveGameOver() ||
      snap.currentPly < snap.totalPlies ||
      snap.sideToMove !== this.engineColor
    ) {
      return;
    }

    const session = this.ensureSession();
    const expectedGeneration = this.matchGeneration;
    const fen = snap.fen;
    const searchedPly = snap.currentPly;
    const searchedMoveNumber = snap.fenComponents.fullMoveNumber;
    const historyFens = this.controller.getPositionHistoryFens();
    const evalSide = snap.sideToMove;

    this.inFlightSearch = true;
    this.isEngineThinking = true;
    this.engineStatus = 'thinking';
    this.lastError = null;
    this.lastNotice = null;
    this.emit();

    const bookManager = getSharedOpeningBookManager();
    const bookSettings = bookManager.getSettings();
    const effectiveBookSeed =
      bookSettings.seed !== undefined
        ? deriveSeed(bookSettings.seed, this.engineColor)
        : deriveSeed(this.gameBookSeed, this.engineColor);
    const configToUse: ValidatedSearchConfig = {
      ...this.searchConfig,
      openingBook: this.searchConfig.openingBook ?? {
        enabled: bookSettings.enabled,
        policy: bookSettings.policy,
        maxPly: bookSettings.maxPly,
        minWeight: bookSettings.minWeight,
        variety: bookSettings.variety,
        safetyCheck: bookSettings.safetyCheck,
        seed: effectiveBookSeed,
      },
    };
    if (configToUse.openingBook?.enabled) {
      void bookManager.getActiveBookPayload().then((payload) => {
        if (!this.disposed) {
          session.setBook(payload);
        }
      });
    }
    const searchPromise = session.startSearch({
      fen,
      historyFens,
      config: configToUse,
      onProgress: (progress) => {
        if (
          this.disposed ||
          expectedGeneration !== this.matchGeneration ||
          this.controller.exportFen().trim() !== fen.trim()
        ) {
          return;
        }
        this.telemetry = this.telemetryFromProgress(progress, evalSide);
        this.onSearchIteration?.({
          fen,
          ply: searchedPly,
          moveNumber: searchedMoveNumber,
          sideToMove: evalSide,
          event: progress,
        });
        this.emit();
      },
    });

    const expectedIdentity = session.getCurrentPositionIdentity();

    void searchPromise.then((result) => {
      // Strictly discard results from superseded match generations
      if (this.disposed || expectedGeneration !== this.matchGeneration) {
        return;
      }

      this.inFlightSearch = false;
      this.isEngineThinking = false;

      if (!result.ok) {
        if (result.errorCode === 'cancelled' || result.errorCode === 'stale_result') {
          this.engineStatus = 'stopped';
          this.lastNotice =
            result.errorCode === 'stale_result'
              ? 'Obsolete search result discarded.'
              : 'Search stopped.';
        } else {
          this.engineStatus = 'error';
          this.lastError = result.errorMessage;
        }
        this.emit();
        return;
      }

      this.telemetry = this.telemetryFromDiagnostics(result.diagnostics, evalSide);
      this.onSearchComplete?.({
        fen,
        ply: searchedPly,
        moveNumber: searchedMoveNumber,
        sideToMove: evalSide,
        requestId: result.requestId,
        diagnostics: result.diagnostics,
      });

      const liveSnap = this.controller.getSnapshot();
      if (
        this.isEffectiveGameOver() ||
        liveSnap.currentPly < liveSnap.totalPlies ||
        liveSnap.sideToMove !== this.engineColor ||
        !expectedIdentity
      ) {
        this.engineStatus = 'stopped';
        this.lastNotice = 'Obsolete search result discarded.';
        this.emit();
        return;
      }

      const acceptance = validateEngineResultForController(
        result,
        this.controller,
        expectedIdentity,
      );
      if (!acceptance.accepted) {
        this.engineStatus =
          acceptance.reason === 'stale_result' || acceptance.reason === 'cancelled'
            ? 'stopped'
            : 'error';
        if (this.engineStatus === 'error') {
          this.lastError = acceptance.message;
        } else {
          this.lastNotice = acceptance.message;
        }
        this.emit();
        return;
      }

      // Terminal or automatic draw returned by engine (no move to apply)
      if (!acceptance.moveUci || !acceptance.parsedMove) {
        this.engineStatus = 'ready';
        this.emit();
        return;
      }

      const applied = this.controller.makeMove({
        from: acceptance.parsedMove.from as SquareName,
        to: acceptance.parsedMove.to as SquareName,
        promotion: acceptance.parsedMove.promotion,
      });

      if (!applied.success || !applied.move) {
        this.engineStatus = 'error';
        this.lastError =
          applied.error ?? `Failed to apply validated move ${acceptance.moveUci}.`;
        this.emit();
        return;
      }

      this.engineStatus = 'ready';
      this.onMoveExecuted?.(applied.move, true);
      this.emit();
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.matchGeneration += 1;
    this.inFlightSearch = false;
    this.isEngineThinking = false;
    this.unsubscribeController?.();
    this.unsubscribeController = null;
    this.session?.dispose();
    this.session = null;
    this.listeners.clear();
  }
}
