/**
 * FIREBRAND Stage 6 — Analysis Studio Controller (Framework-Free).
 *
 * Coordinates dedicated chess analysis independently from active Play (`HumanVsEngineController`)
 * and Stage 5 Arena (`ArenaController`) without ever mutating Play state or Stage 4D saved games:
 * - Isolated `EngineSearchSession` (Web Worker in browser, injectable in tests)
 * - Isolated variation exploration scratchpad & saved candidate lines
 * - Honest Multi-PV = 1 capability disclosure
 * - Consecutive-ply evaluation deltas & swing detection
 * - Sequential full-game analysis with pause/stop/resume & partial-completion honesty
 * - Worker failure recovery & strict stale-result cancellation fencing
 */

import {
  EngineSearchSession,
  createBrowserEngineSession,
  extractPositionKey,
  type ValidatedSearchConfig,
} from '../engine/integration';
import {ChessGame} from '../game/ChessGame';
import {
  SEARCH_LIMIT_PRESETS,
  validateUiSearchConfig,
  type SearchLimitPresetId,
} from '../game/humanVsEngine';
import {STARTING_FEN, parseFenComponents, validateFenString} from '../notation/FenService';
import {createDefaultMetadata, parsePgnString} from '../notation/PgnService';
import type {
  BoardOrientation,
  CapturedPiecesSummary,
  GameMetadata,
  GameStatusInfo,
  LegalMoveOption,
  MoveRecord,
  PieceColor,
  PiecePlacement,
  PromotionPieceType,
  SavedGameRecord,
  SquareName,
} from '../types/chess.types';
import {
  evaluationHistoryEntryFromSnapshot,
  snapshotFromDiagnostics,
  snapshotFromProgressEvent,
} from './analysisHelpers';
import {CURRENT_ANALYSIS_SESSION_SCHEMA_VERSION} from './analysisStorageService';
import type {
  ActiveVariationExploration,
  AnalysisSourceKind,
  AnalysisSourceMeta,
  AnalysisStudioState,
  AnalysisUiStatus,
  AnalyzedPlyRecord,
  EvaluatedPositionSnapshot,
  EvaluationHistoryEntry,
  GameAnalysisCompletionStatus,
  GameAnalysisSessionRecord,
  VariationLineRecord,
  WhiteRelativeEvaluation,
} from './analysisTypes';
import {
  FIREBRAND_MULTI_PV_CAPABILITY,
  applyMoveToActiveVariation,
  buildBaselinePliesFromTimeline,
  buildVariationNodesFromUci,
  computeEvaluationSwings,
  deriveBatchCompletionStatus,
  findNextPendingPlyIndex,
  formatVariationMovesText,
  getVariationFenAtCursor,
} from './studioHelpers';

export interface AnalysisStudioBoardDisplay {
  readonly board: (PiecePlacement | null)[][];
  readonly sideToMove: PieceColor;
  readonly checkedKingSquare: SquareName | null;
  readonly captured: CapturedPiecesSummary;
  readonly status: GameStatusInfo;
  readonly legalMoveCount: number;
  readonly moveNumber: number;
  readonly halfMoveClock: number;
  readonly lastMove: {from: SquareName; to: SquareName} | null;
  readonly orientation: BoardOrientation;
  readonly startingSide: PieceColor;
  readonly isCustomStart: boolean;
}

export type AnalysisStudioListener = (state: AnalysisStudioState) => void;

export interface AnalysisStudioControllerOptions {
  readonly createSession?: () => EngineSearchSession;
  readonly initialOrientation?: BoardOrientation;
  readonly initialPresetId?: SearchLimitPresetId;
  readonly initialConfig?: ValidatedSearchConfig;
}

function createStudioSessionId(): string {
  return `analysis-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildTimelineMovesAndFens(
  startingFen: string,
  movesSan: readonly string[],
): {moves: MoveRecord[]; timelineFens: string[]} {
  const game = new ChessGame(startingFen);
  const moves: MoveRecord[] = [];
  const timelineFens: string[] = [game.getFen()];

  for (const san of movesSan) {
    const res = game.makeSanMove(san);
    if (!res.success || !res.move) {
      throw new Error(`Failed to replay move "${san}": ${res.error ?? 'Illegal move'}`);
    }
    moves.push(res.move);
    timelineFens.push(res.move.fenAfter);
  }

  return {moves, timelineFens};
}

export class AnalysisStudioController {
  private readonly createSession: () => EngineSearchSession;
  private readonly listeners = new Set<AnalysisStudioListener>();

  private session: EngineSearchSession | null = null;
  private sessionId: string = createStudioSessionId();
  private savedAtIso: string | null = null;

  private source: AnalysisSourceMeta;
  private moves: MoveRecord[] = [];
  private timelineFens: string[] = [STARTING_FEN];
  private currentMainPly = 0;
  private orientation: BoardOrientation;

  private activeVariation: ActiveVariationExploration | null = null;
  private savedVariations: VariationLineRecord[] = [];
  private variationSnapshotsByFen = new Map<string, EvaluatedPositionSnapshot>();

  private presetId: SearchLimitPresetId;
  private searchConfig: ValidatedSearchConfig;

  private singleStatus: AnalysisUiStatus = 'idle';
  private isAnalyzingSingle = false;
  private isAnalyzingGame = false;
  private activeBatchPly: number | null = null;
  private stoppedByUser = false;

  private plies: AnalyzedPlyRecord[] = [];
  private lastError: string | null = null;
  private lastNotice: string | null = null;

  private searchGeneration = 0;
  private disposed = false;

  constructor(options: AnalysisStudioControllerOptions = {}) {
    this.createSession =
      options.createSession ?? (() => createBrowserEngineSession());
    this.orientation = options.initialOrientation ?? 'white';
    this.presetId = options.initialPresetId ?? 'standard';
    const presetConfig =
      SEARCH_LIMIT_PRESETS.find((p) => p.id === this.presetId)?.config ??
      SEARCH_LIMIT_PRESETS[1].config;
    this.searchConfig = options.initialConfig ?? {...presetConfig};

    const defaultMeta = createDefaultMetadata();
    this.source = {
      sourceKind: 'fen',
      sourceGameId: null,
      title: 'Starting Position',
      startingFen: STARTING_FEN,
      result: '*',
      metadata: defaultMeta,
    };
    this.plies = buildBaselinePliesFromTimeline({
      startingFen: STARTING_FEN,
      moves: [],
    });
  }

  private ensureSession(): EngineSearchSession {
    if (!this.session) {
      this.session = this.createSession();
    }
    return this.session;
  }

  public async initialize(): Promise<void> {
    if (this.disposed) return;
    const session = this.ensureSession();
    await session.initialize();
    if (this.singleStatus === 'idle') {
      this.singleStatus = 'ready';
      this.emit();
    }
  }

  public subscribe(listener: AnalysisStudioListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    if (this.disposed) return;
    const state = this.getState();
    for (const listener of this.listeners) {
      listener(state);
    }
  }

  private getCurrentBoardFenInternal(): string {
    if (this.activeVariation) {
      return this.activeVariation.currentFen;
    }
    return this.timelineFens[this.currentMainPly] ?? this.source.startingFen;
  }

  private getHistoryFensForCurrentBoard(): string[] {
    if (this.activeVariation) {
      const anchorHistory = this.timelineFens.slice(
        0,
        this.activeVariation.anchorPly + 1,
      );
      const varHistory = this.activeVariation.moves
        .slice(0, this.activeVariation.cursorIndex)
        .map((m) => m.fenAfter);
      return [...anchorHistory, ...varHistory];
    }
    return this.timelineFens.slice(0, this.currentMainPly + 1);
  }

  private buildHistoryEntries(): EvaluationHistoryEntry[] {
    const entries: EvaluationHistoryEntry[] = [];
    for (const plyRec of this.plies) {
      if (plyRec.snapshot && (plyRec.snapshot.depth >= 1 || plyRec.snapshot.isTerminal)) {
        entries.push(evaluationHistoryEntryFromSnapshot(plyRec.snapshot));
      }
    }
    return entries;
  }

  public getState(): AnalysisStudioState {
    const currentBoardFen = this.getCurrentBoardFenInternal();
    const isViewingVariation = this.activeVariation !== null;

    let currentSnapshot: EvaluatedPositionSnapshot | null = null;
    if (this.activeVariation) {
      currentSnapshot =
        this.variationSnapshotsByFen.get(extractPositionKey(currentBoardFen)) ??
        this.activeVariation.snapshot ??
        null;
    } else {
      currentSnapshot = this.plies[this.currentMainPly]?.snapshot ?? null;
    }

    const barEvaluation: WhiteRelativeEvaluation | null =
      currentSnapshot ? currentSnapshot.whiteEval : null;
    const barEvaluationDepth: number | null =
      currentSnapshot ? currentSnapshot.depth : null;

    const batchStatus: GameAnalysisCompletionStatus = deriveBatchCompletionStatus(
      this.plies,
      this.isAnalyzingGame,
      this.stoppedByUser,
    );

    const swings = computeEvaluationSwings(this.plies);
    const historyEntries = this.buildHistoryEntries();

    return {
      sessionId: this.sessionId,
      source: {
        ...this.source,
        metadata: {...this.source.metadata},
      },
      moves: [...this.moves],
      timelineFens: [...this.timelineFens],
      currentMainPly: this.currentMainPly,
      currentBoardFen,
      isViewingVariation,
      activeVariation: this.activeVariation
        ? {
            ...this.activeVariation,
            snapshot: currentSnapshot,
          }
        : null,
      savedVariations: [...this.savedVariations],
      presetId: this.presetId,
      searchConfig: {...this.searchConfig},
      singleStatus: this.singleStatus,
      isAnalyzingSingle: this.isAnalyzingSingle,
      batchStatus,
      isAnalyzingGame: this.isAnalyzingGame,
      activeBatchPly: this.activeBatchPly,
      plies: this.plies.map((p) => ({...p})),
      historyEntries,
      swings,
      currentSnapshot: currentSnapshot ? {...currentSnapshot} : null,
      barEvaluation,
      barEvaluationDepth,
      multiPvCapability: FIREBRAND_MULTI_PV_CAPABILITY,
      lastError: this.lastError,
      lastNotice: this.lastNotice,
    };
  }

  public getBoardDisplay(): AnalysisStudioBoardDisplay {
    const currentFen = this.getCurrentBoardFenInternal();
    const game = new ChessGame(currentFen);
    const fenParts = parseFenComponents(currentFen);
    const startParts = parseFenComponents(this.source.startingFen);

    let lastMove: {from: SquareName; to: SquareName} | null = null;
    if (this.activeVariation) {
      if (this.activeVariation.cursorIndex > 0) {
        const mv = this.activeVariation.moves[this.activeVariation.cursorIndex - 1];
        if (mv) {
          lastMove = {from: mv.from, to: mv.to};
        }
      } else if (this.activeVariation.anchorPly > 0) {
        const mv = this.moves[this.activeVariation.anchorPly - 1];
        if (mv) {
          lastMove = {from: mv.from, to: mv.to};
        }
      }
    } else if (this.currentMainPly > 0) {
      const mv = this.moves[this.currentMainPly - 1];
      if (mv) {
        lastMove = {from: mv.from, to: mv.to};
      }
    }

    return {
      board: game.getBoard(),
      sideToMove: game.getTurn(),
      checkedKingSquare: game.getCheckedKingSquare(),
      captured: game.getCapturedSummary(),
      status: game.getStatus(),
      legalMoveCount: game.getLegalMoves().length,
      moveNumber: fenParts?.fullMoveNumber ?? 1,
      halfMoveClock: fenParts?.halfMoveClock ?? 0,
      lastMove,
      orientation: this.orientation,
      startingSide: startParts?.activeColor ?? 'w',
      isCustomStart: this.source.startingFen !== STARTING_FEN,
    };
  }

  public getLegalMovesForSquare(square: SquareName): LegalMoveOption[] {
    try {
      const game = new ChessGame(this.getCurrentBoardFenInternal());
      return game.getLegalMoves(square);
    } catch {
      return [];
    }
  }

  public isPromotionMove(from: SquareName, to: SquareName): boolean {
    try {
      const game = new ChessGame(this.getCurrentBoardFenInternal());
      return game.isPromotionMove(from, to);
    } catch {
      return false;
    }
  }

  public setOrientation(orientation: BoardOrientation): void {
    this.orientation = orientation;
    this.emit();
  }

  public flipBoard(): void {
    this.orientation = this.orientation === 'white' ? 'black' : 'white';
    this.emit();
  }

  public applyPreset(presetId: Exclude<SearchLimitPresetId, 'custom'>): void {
    const preset = SEARCH_LIMIT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    this.searchConfig = {...preset.config};
    this.presetId = preset.id;
    this.lastError = null;
    this.emit();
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

  private cancelActiveSearchState(notice: string | null = null): void {
    this.searchGeneration += 1;
    const wasRunning = this.isAnalyzingSingle || this.isAnalyzingGame;
    this.isAnalyzingSingle = false;
    this.isAnalyzingGame = false;
    this.activeBatchPly = null;

    if (wasRunning) {
      this.session?.stopSearch();
    }

    this.plies = this.plies.map((p) =>
      p.status === 'analyzing'
        ? {
            ...p,
            status: p.snapshot ? 'analyzed' : 'interrupted',
          }
        : p,
    );

    if (wasRunning) {
      this.singleStatus = 'stopped';
      if (notice) {
        this.lastNotice = notice;
      }
    }
  }

  public stopAnalysis(): void {
    if (!this.isAnalyzingSingle && !this.isAnalyzingGame) {
      return;
    }
    this.stoppedByUser = true;
    this.cancelActiveSearchState('Analysis stopped.');
    this.emit();
  }

  public loadSavedGame(
    record: SavedGameRecord,
    initialPly?: number,
  ): {success: true} | {success: false; error: string} {
    return this.loadFromTimelineSnapshot({
      sourceKind: 'library_game',
      sourceGameId: record.id,
      title: record.title,
      startingFen: record.startingFen,
      movesSan: record.movesSan,
      metadata: record.metadata,
      result: record.result,
      termination: record.termination,
      initialPly,
    });
  }

  public loadFromTimelineSnapshot(params: {
    readonly sourceKind?: AnalysisSourceKind;
    readonly sourceGameId?: string | null;
    readonly title: string;
    readonly startingFen: string;
    readonly movesSan: readonly string[];
    readonly metadata: GameMetadata;
    readonly result: GameStatusInfo['result'];
    readonly termination?: string;
    readonly initialPly?: number;
  }): {success: true} | {success: false; error: string} {
    let timeline: {moves: MoveRecord[]; timelineFens: string[]};
    try {
      timeline = buildTimelineMovesAndFens(params.startingFen, params.movesSan);
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : 'Unable to load timeline into Analysis Studio.',
      };
    }

    this.cancelActiveSearchState();
    this.session?.notifyNewGame(params.startingFen);

    this.sessionId = createStudioSessionId();
    this.savedAtIso = null;
    this.stoppedByUser = false;
    this.lastError = null;
    this.lastNotice = `Loaded "${params.title}" into Analysis Studio (read-only copy).`;
    this.singleStatus = 'ready';

    this.source = {
      sourceKind: params.sourceKind ?? 'active_play',
      sourceGameId: params.sourceGameId ?? null,
      title: params.title,
      startingFen: params.startingFen,
      result: params.result,
      metadata: {...params.metadata},
      termination: params.termination,
    };
    this.moves = timeline.moves;
    this.timelineFens = timeline.timelineFens;
    this.plies = buildBaselinePliesFromTimeline({
      startingFen: params.startingFen,
      moves: timeline.moves,
    });

    const targetPly =
      params.initialPly !== undefined
        ? Math.max(0, Math.min(Math.trunc(params.initialPly), timeline.moves.length))
        : timeline.moves.length;
    this.currentMainPly = targetPly;
    this.activeVariation = null;
    this.savedVariations = [];
    this.variationSnapshotsByFen.clear();
    this.emit();
    return {success: true};
  }

  public loadCustomFen(
    fenInput: string,
  ): {success: true} | {success: false; error: string} {
    const check = validateFenString(fenInput);
    if (!check.valid || !check.normalizedFen) {
      return {success: false, error: check.error ?? 'Invalid FEN string.'};
    }

    const meta = createDefaultMetadata();
    return this.loadFromTimelineSnapshot({
      sourceKind: 'fen',
      sourceGameId: null,
      title: 'Custom Position (FEN)',
      startingFen: check.normalizedFen,
      movesSan: [],
      metadata: {
        ...meta,
        event: 'Custom FEN Analysis',
      },
      result: '*',
      initialPly: 0,
    });
  }

  public loadCustomPgn(
    pgnText: string,
  ): {success: true; warnings?: string[]} | {success: false; error: string} {
    const parsed = parsePgnString(pgnText);
    if (!parsed.success || !parsed.startingFen || !parsed.movesSan || !parsed.metadata) {
      return {success: false, error: parsed.error ?? 'Invalid PGN input.'};
    }

    const loaded = this.loadFromTimelineSnapshot({
      sourceKind: 'pgn',
      sourceGameId: null,
      title: `${parsed.metadata.white} vs ${parsed.metadata.black}`,
      startingFen: parsed.startingFen,
      movesSan: parsed.movesSan,
      metadata: parsed.metadata,
      result: parsed.result ?? '*',
      termination: parsed.termination,
    });

    if (!loaded.success) {
      return loaded;
    }

    if (parsed.warnings && parsed.warnings.length > 0) {
      this.lastNotice = parsed.warnings[0];
      this.emit();
      return {success: true, warnings: parsed.warnings};
    }

    return {success: true};
  }

  public restoreSavedSession(
    sessionRecord: GameAnalysisSessionRecord,
  ): {success: true} | {success: false; error: string} {
    let timeline: {moves: MoveRecord[]; timelineFens: string[]};
    try {
      timeline = buildTimelineMovesAndFens(
        sessionRecord.source.startingFen,
        sessionRecord.movesSan,
      );
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : 'Unable to reconstruct saved analysis session moves.',
      };
    }

    if (sessionRecord.plies.length !== timeline.timelineFens.length) {
      return {
        success: false,
        error: 'Saved analysis ply count does not match game timeline.',
      };
    }

    this.cancelActiveSearchState();
    this.session?.notifyNewGame(sessionRecord.source.startingFen);

    this.sessionId = sessionRecord.sessionId;
    this.savedAtIso = sessionRecord.savedAt;
    this.source = {
      ...sessionRecord.source,
      metadata: {...sessionRecord.source.metadata},
    };
    this.moves = timeline.moves;
    this.timelineFens = timeline.timelineFens;
    this.plies = sessionRecord.plies.map((p) => ({...p}));
    this.searchConfig = {...sessionRecord.searchConfig};
    const matchedPreset = SEARCH_LIMIT_PRESETS.find(
      (p) =>
        p.config.maxDepth === this.searchConfig.maxDepth &&
        p.config.maxTimeMs === this.searchConfig.maxTimeMs &&
        p.config.maxNodes === this.searchConfig.maxNodes,
    );
    this.presetId = matchedPreset ? matchedPreset.id : 'custom';

    this.savedVariations = sessionRecord.savedVariations.map((v) => ({...v}));
    this.variationSnapshotsByFen.clear();
    for (const v of this.savedVariations) {
      if (v.evaluation) {
        this.variationSnapshotsByFen.set(
          extractPositionKey(v.terminalFen),
          v.evaluation,
        );
      }
    }

    this.activeVariation = null;
    this.stoppedByUser = sessionRecord.completionStatus === 'interrupted';
    this.lastError = null;
    this.singleStatus = 'ready';

    const firstPending = findNextPendingPlyIndex(this.plies, 0);
    const firstAnalyzed = this.plies.findIndex((p) => p.status === 'analyzed');
    this.currentMainPly =
      firstPending >= 0
        ? firstPending
        : firstAnalyzed >= 0
          ? firstAnalyzed
          : timeline.moves.length;

    this.lastNotice = `Loaded saved analysis "${sessionRecord.source.title}" (${sessionRecord.analyzedPlyCount}/${sessionRecord.totalPositions} analyzed · ${sessionRecord.completionStatus}).`;
    this.emit();
    return {success: true};
  }

  public goToMainPly(ply: number): void {
    const clamped = Math.max(0, Math.min(Math.trunc(ply), this.moves.length));
    if (this.isAnalyzingSingle) {
      this.cancelActiveSearchState();
      this.session?.notifyPositionChanged(this.timelineFens[clamped]);
    }
    this.activeVariation = null;
    this.currentMainPly = clamped;
    this.emit();
  }

  public stepMainBackward(): void {
    if (this.activeVariation) {
      if (this.activeVariation.cursorIndex > 0) {
        this.stepVariationCursor(this.activeVariation.cursorIndex - 1);
      } else {
        this.returnToMainLine();
      }
      return;
    }
    if (this.currentMainPly > 0) {
      this.goToMainPly(this.currentMainPly - 1);
    }
  }

  public stepMainForward(): void {
    if (this.activeVariation) {
      if (this.activeVariation.cursorIndex < this.activeVariation.moves.length) {
        this.stepVariationCursor(this.activeVariation.cursorIndex + 1);
      }
      return;
    }
    if (this.currentMainPly < this.moves.length) {
      this.goToMainPly(this.currentMainPly + 1);
    }
  }

  public goToMainStart(): void {
    if (this.activeVariation) {
      this.stepVariationCursor(0);
      return;
    }
    this.goToMainPly(0);
  }

  public goToMainEnd(): void {
    if (this.activeVariation) {
      this.stepVariationCursor(this.activeVariation.moves.length);
      return;
    }
    this.goToMainPly(this.moves.length);
  }

  public previewPvFromCurrentPosition(jumpToOffset?: number): boolean {
    if (this.isAnalyzingGame) return false;
    const anchorPly = this.activeVariation
      ? this.activeVariation.anchorPly
      : this.currentMainPly;
    const anchorFen = this.timelineFens[anchorPly] ?? this.source.startingFen;
    const snap = this.activeVariation
      ? this.variationSnapshotsByFen.get(
          extractPositionKey(this.activeVariation.currentFen),
        ) ?? this.activeVariation.snapshot
      : this.plies[anchorPly]?.snapshot ?? null;

    if (!snap || snap.pvUci.length === 0) {
      return false;
    }

    const baseFen = this.activeVariation
      ? this.activeVariation.currentFen
      : anchorFen;
    const pvNodes = buildVariationNodesFromUci(baseFen, snap.pvUci);
    if (pvNodes.length === 0) {
      return false;
    }

    if (this.isAnalyzingSingle) {
      this.cancelActiveSearchState();
    }

    const targetCursor =
      jumpToOffset !== undefined
        ? Math.max(0, Math.min(jumpToOffset, pvNodes.length))
        : pvNodes.length;
    const nextFen = getVariationFenAtCursor(baseFen, pvNodes, targetCursor);

    this.activeVariation = {
      anchorPly: this.activeVariation ? this.activeVariation.anchorPly : anchorPly,
      anchorFen: baseFen,
      origin: 'pv_preview',
      label: `PV from Ply ${anchorPly} (Depth ${snap.depth})`,
      moves: pvNodes,
      cursorIndex: targetCursor,
      currentFen: nextFen,
      snapshot:
        this.variationSnapshotsByFen.get(extractPositionKey(nextFen)) ?? null,
    };
    this.lastNotice = `Inspecting engine PV (${pvNodes.length} half-moves) — main game remains unchanged.`;
    this.emit();
    return true;
  }

  public startManualVariationFromCurrentPly(): void {
    if (this.isAnalyzingGame) return;
    if (this.isAnalyzingSingle) {
      this.cancelActiveSearchState();
    }
    const anchorFen = this.timelineFens[this.currentMainPly] ?? this.source.startingFen;
    this.activeVariation = {
      anchorPly: this.currentMainPly,
      anchorFen,
      origin: 'manual_exploration',
      label: `Candidate line from Ply ${this.currentMainPly}`,
      moves: [],
      cursorIndex: 0,
      currentFen: anchorFen,
      snapshot: null,
    };
    this.lastNotice =
      'Variation scratchpad active — play moves on the board without changing the main game.';
    this.emit();
  }

  public attemptVariationMove(
    from: SquareName,
    to: SquareName,
    promotion?: PromotionPieceType,
  ): boolean {
    if (this.disposed || this.isAnalyzingGame) {
      return false;
    }

    let baseVariation = this.activeVariation;
    if (!baseVariation) {
      const anchorFen =
        this.timelineFens[this.currentMainPly] ?? this.source.startingFen;
      baseVariation = {
        anchorPly: this.currentMainPly,
        anchorFen,
        origin: 'manual_exploration',
        label: `Candidate line from Ply ${this.currentMainPly}`,
        moves: [],
        cursorIndex: 0,
        currentFen: anchorFen,
        snapshot: null,
      };
    }

    const applied = applyMoveToActiveVariation(baseVariation, {
      from,
      to,
      promotion,
    });
    if (!applied.ok) {
      return false;
    }

    if (this.isAnalyzingSingle) {
      this.cancelActiveSearchState();
    }

    const cachedSnap =
      this.variationSnapshotsByFen.get(
        extractPositionKey(applied.nextVariation.currentFen),
      ) ?? null;

    this.activeVariation = {
      ...applied.nextVariation,
      snapshot: cachedSnap,
    };
    this.session?.notifyPositionChanged(applied.nextVariation.currentFen);
    this.lastError = null;
    this.lastNotice = `Exploring variation (${formatVariationMovesText(
      applied.nextVariation.moves,
    )}) — main game unmodified.`;
    this.emit();
    return true;
  }

  public stepVariationCursor(cursorIndex: number): void {
    if (!this.activeVariation) return;
    if (this.isAnalyzingSingle) {
      this.cancelActiveSearchState();
    }
    const clamped = Math.max(
      0,
      Math.min(Math.trunc(cursorIndex), this.activeVariation.moves.length),
    );
    const nextFen = getVariationFenAtCursor(
      this.activeVariation.anchorFen,
      this.activeVariation.moves,
      clamped,
    );
    const cachedSnap =
      this.variationSnapshotsByFen.get(extractPositionKey(nextFen)) ?? null;

    this.activeVariation = {
      ...this.activeVariation,
      cursorIndex: clamped,
      currentFen: nextFen,
      snapshot: cachedSnap,
    };
    this.emit();
  }

  public returnToMainLine(): void {
    if (!this.activeVariation) return;
    const anchorPly = this.activeVariation.anchorPly;
    if (this.isAnalyzingSingle) {
      this.cancelActiveSearchState();
      this.session?.notifyPositionChanged(
        this.timelineFens[anchorPly] ?? this.source.startingFen,
      );
    }
    this.activeVariation = null;
    this.currentMainPly = anchorPly;
    this.lastNotice = `Returned to main line at Ply ${anchorPly}.`;
    this.emit();
  }

  public saveActiveVariationComparison(customLabel?: string): VariationLineRecord | null {
    if (!this.activeVariation || this.activeVariation.moves.length === 0) {
      return null;
    }
    const terminalFen =
      this.activeVariation.moves[this.activeVariation.moves.length - 1]
        ?.fenAfter ?? this.activeVariation.anchorFen;
    const terminalEval =
      this.variationSnapshotsByFen.get(extractPositionKey(terminalFen)) ??
      null;
    const lineText = formatVariationMovesText(this.activeVariation.moves);
    const label = customLabel?.trim() || lineText;

    // Update existing saved line if exact same anchorPly + terminalFen + move sequence
    const movesKey = this.activeVariation.moves.map((m) => m.uci).join(' ');
    const existingIdx = this.savedVariations.findIndex(
      (v) =>
        v.anchorPly === this.activeVariation!.anchorPly &&
        v.anchorFen === this.activeVariation!.anchorFen &&
        v.moves.map((m) => m.uci).join(' ') === movesKey,
    );

    const record: VariationLineRecord = {
      id:
        existingIdx >= 0
          ? this.savedVariations[existingIdx].id
          : `cand-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label,
      anchorPly: this.activeVariation.anchorPly,
      anchorFen: this.activeVariation.anchorFen,
      origin: this.activeVariation.origin,
      moves: [...this.activeVariation.moves],
      terminalFen,
      evaluation: terminalEval,
    };

    if (existingIdx >= 0) {
      const next = this.savedVariations.slice();
      next[existingIdx] = record;
      this.savedVariations = next;
    } else {
      this.savedVariations = [record, ...this.savedVariations];
    }

    this.lastNotice = `Saved candidate line "${label}" for comparison.`;
    this.emit();
    return record;
  }

  public loadSavedVariation(variationId: string): boolean {
    const found = this.savedVariations.find((v) => v.id === variationId);
    if (!found) return false;
    if (this.isAnalyzingSingle || this.isAnalyzingGame) {
      this.cancelActiveSearchState();
    }
    this.currentMainPly = Math.max(
      0,
      Math.min(found.anchorPly, this.moves.length),
    );
    const snap =
      this.variationSnapshotsByFen.get(extractPositionKey(found.terminalFen)) ??
      found.evaluation;
    this.activeVariation = {
      anchorPly: found.anchorPly,
      anchorFen: found.anchorFen,
      origin: found.origin,
      label: found.label,
      moves: [...found.moves],
      cursorIndex: found.moves.length,
      currentFen: found.terminalFen,
      snapshot: snap,
    };
    this.emit();
    return true;
  }

  public deleteSavedVariation(variationId: string): void {
    this.savedVariations = this.savedVariations.filter((v) => v.id !== variationId);
    this.emit();
  }

  public async analyzeCurrentBoardPosition(): Promise<void> {
    if (this.disposed) return;

    if (this.isAnalyzingGame || this.isAnalyzingSingle) {
      this.cancelActiveSearchState();
    }

    const session = this.ensureSession();
    this.searchGeneration += 1;
    const expectedGen = this.searchGeneration;

    const isVariationTarget = this.activeVariation !== null;
    const targetFen = this.getCurrentBoardFenInternal().trim();
    const targetPly = isVariationTarget
      ? this.activeVariation!.anchorPly
      : this.currentMainPly;
    const fenParts = parseFenComponents(targetFen);
    const targetMoveNumber = fenParts?.fullMoveNumber ?? 1;
    const targetSide: PieceColor = fenParts?.activeColor ?? 'w';
    const targetPosKey = extractPositionKey(targetFen);
    const historyFens = this.getHistoryFensForCurrentBoard();

    this.isAnalyzingSingle = true;
    this.singleStatus = 'analyzing';
    this.lastError = null;
    this.lastNotice = null;

    if (!isVariationTarget) {
      this.plies = this.plies.map((p, idx) =>
        idx === targetPly && p.status !== 'terminal'
          ? {...p, status: 'analyzing', errorMessage: null}
          : p,
      );
    }
    this.emit();

    const configToUse = {...this.searchConfig};
    const result = await session.startSearch({
      fen: targetFen,
      historyFens,
      config: configToUse,
      onProgress: (event) => {
        if (this.disposed || expectedGen !== this.searchGeneration) {
          return;
        }
        if (extractPositionKey(this.getCurrentBoardFenInternal()) !== targetPosKey) {
          return;
        }
        if (event.depth < 1) return;

        const progressSnap = snapshotFromProgressEvent({
          fen: targetFen,
          ply: targetPly,
          moveNumber: targetMoveNumber,
          sideToMove: targetSide,
          event,
          source: 'analysis',
        });

        if (isVariationTarget && this.activeVariation) {
          this.variationSnapshotsByFen.set(targetPosKey, progressSnap);
          this.activeVariation = {
            ...this.activeVariation,
            snapshot: progressSnap,
          };
        } else {
          this.plies = this.plies.map((p, idx) =>
            idx === targetPly ? {...p, snapshot: progressSnap} : p,
          );
        }
        this.emit();
      },
    });

    if (this.disposed || expectedGen !== this.searchGeneration) {
      return;
    }

    this.isAnalyzingSingle = false;

    if (!result.ok) {
      if (result.errorCode === 'cancelled' || result.errorCode === 'stale_result') {
        this.singleStatus = 'stopped';
        this.lastNotice =
          result.errorCode === 'stale_result'
            ? 'Stale search result discarded.'
            : 'Analysis stopped.';
        if (!isVariationTarget) {
          this.plies = this.plies.map((p, idx) =>
            idx === targetPly && p.status === 'analyzing'
              ? {
                  ...p,
                  status: p.snapshot ? 'analyzed' : 'interrupted',
                }
              : p,
          );
        }
      } else {
        this.singleStatus = 'error';
        this.lastError = result.errorMessage;
        if (!isVariationTarget) {
          this.plies = this.plies.map((p, idx) =>
            idx === targetPly && p.status !== 'terminal'
              ? {
                  ...p,
                  status: p.snapshot ? 'analyzed' : 'failed',
                  errorMessage: result.errorMessage,
                }
              : p,
          );
        }
      }
      this.emit();
      return;
    }

    if (result.diagnostics.completedDepth >= 1 || result.diagnostics.isTerminal) {
      const finalSnap = snapshotFromDiagnostics({
        fen: targetFen,
        ply: targetPly,
        moveNumber: targetMoveNumber,
        sideToMove: targetSide,
        diagnostics: result.diagnostics,
        requestId: result.requestId,
        source: 'analysis',
      });

      if (isVariationTarget && this.activeVariation) {
        this.variationSnapshotsByFen.set(targetPosKey, finalSnap);
        this.activeVariation = {
          ...this.activeVariation,
          snapshot: finalSnap,
        };
        // Update matching saved variations automatically when their terminal FEN is analyzed
        this.savedVariations = this.savedVariations.map((sv) =>
          extractPositionKey(sv.terminalFen) === targetPosKey
            ? {...sv, evaluation: finalSnap}
            : sv,
        );
      } else {
        const nowIso = new Date().toISOString();
        this.plies = this.plies.map((p, idx) =>
          idx === targetPly
            ? {
                ...p,
                status: result.diagnostics.isTerminal ? 'terminal' : 'analyzed',
                snapshot: finalSnap,
                errorMessage: null,
                analyzedAt: nowIso,
              }
            : p,
        );
      }
    }

    this.singleStatus = 'ready';
    this.lastNotice = isVariationTarget
      ? 'Variation position analyzed.'
      : `Analyzed Ply ${targetPly}.`;
    this.emit();
  }

  public async startFullGameAnalysis(
    options: {readonly resume?: boolean} = {},
  ): Promise<void> {
    if (this.disposed) return;

    const resume = options.resume ?? false;
    this.cancelActiveSearchState();
    this.activeVariation = null;
    this.stoppedByUser = false;
    this.lastError = null;
    this.lastNotice = null;

    if (!resume) {
      this.plies = this.plies.map((p) => ({
        ...p,
        status: p.status === 'terminal' ? 'terminal' : 'not_analyzed',
        snapshot: null,
        errorMessage: null,
        analyzedAt: null,
      }));
    }

    const startIdx = findNextPendingPlyIndex(this.plies, 0);
    const hasPendingTerminalSnapshot = this.plies.some(
      (p) => p.status === 'terminal' && p.snapshot === null,
    );

    if (startIdx === -1 && !hasPendingTerminalSnapshot) {
      this.isAnalyzingGame = false;
      this.activeBatchPly = null;
      this.singleStatus = 'ready';
      this.lastNotice = 'All positions in this game are already analyzed.';
      this.emit();
      return;
    }

    const session = this.ensureSession();
    this.searchGeneration += 1;
    const expectedGen = this.searchGeneration;

    this.isAnalyzingGame = true;
    this.singleStatus = 'analyzing';
    this.emit();

    const configToUse = {...this.searchConfig};

    for (let i = 0; i < this.plies.length; i += 1) {
      if (this.disposed || expectedGen !== this.searchGeneration) {
        break;
      }

      const plyRec = this.plies[i];
      const needsRun =
        plyRec.status === 'not_analyzed' ||
        plyRec.status === 'interrupted' ||
        plyRec.status === 'failed' ||
        (plyRec.status === 'terminal' && plyRec.snapshot === null);

      if (!needsRun) {
        continue;
      }

      this.activeBatchPly = plyRec.ply;
      if (plyRec.status !== 'terminal') {
        this.plies = this.plies.map((p, idx) =>
          idx === i ? {...p, status: 'analyzing', errorMessage: null} : p,
        );
      }
      this.emit();

      const historyFens = this.timelineFens.slice(0, i + 1);
      const result = await session.startSearch({
        fen: plyRec.fen,
        historyFens,
        config: configToUse,
        onProgress: (event) => {
          if (this.disposed || expectedGen !== this.searchGeneration || event.depth < 1) {
            return;
          }
          const progressSnap = snapshotFromProgressEvent({
            fen: plyRec.fen,
            ply: plyRec.ply,
            moveNumber: plyRec.moveNumber,
            sideToMove: plyRec.sideToMove,
            event,
            source: 'analysis',
          });
          this.plies = this.plies.map((p, idx) =>
            idx === i ? {...p, snapshot: progressSnap} : p,
          );
          this.emit();
        },
      });

      if (this.disposed || expectedGen !== this.searchGeneration) {
        break;
      }

      if (!result.ok) {
        if (result.errorCode === 'cancelled' || result.errorCode === 'stale_result') {
          this.stoppedByUser = true;
          this.plies = this.plies.map((p, idx) =>
            idx === i && p.status === 'analyzing'
              ? {...p, status: 'interrupted'}
              : p,
          );
          this.isAnalyzingGame = false;
          this.activeBatchPly = null;
          this.singleStatus = 'stopped';
          this.lastNotice = 'Game analysis interrupted — resume anytime from remaining plies.';
          this.emit();
          return;
        }

        // Genuine worker / search error: preserve already-analyzed plies and surface error
        this.plies = this.plies.map((p, idx) =>
          idx === i && p.status !== 'terminal'
            ? {...p, status: 'failed', errorMessage: result.errorMessage}
            : p,
        );
        this.isAnalyzingGame = false;
        this.activeBatchPly = null;
        this.singleStatus = 'error';
        this.lastError = `Ply ${plyRec.ply} failed: ${result.errorMessage}`;
        this.emit();
        return;
      }

      if (result.diagnostics.completedDepth >= 1 || result.diagnostics.isTerminal) {
        const finalSnap = snapshotFromDiagnostics({
          fen: plyRec.fen,
          ply: plyRec.ply,
          moveNumber: plyRec.moveNumber,
          sideToMove: plyRec.sideToMove,
          diagnostics: result.diagnostics,
          requestId: result.requestId,
          source: 'analysis',
        });
        const nowIso = new Date().toISOString();
        this.plies = this.plies.map((p, idx) =>
          idx === i
            ? {
                ...p,
                status: result.diagnostics.isTerminal ? 'terminal' : 'analyzed',
                snapshot: finalSnap,
                errorMessage: null,
                analyzedAt: nowIso,
              }
            : p,
        );
      } else {
        this.plies = this.plies.map((p, idx) =>
          idx === i && p.status === 'analyzing'
            ? {...p, status: 'interrupted'}
            : p,
        );
      }
      this.emit();
    }

    if (this.disposed || expectedGen !== this.searchGeneration) {
      return;
    }

    this.isAnalyzingGame = false;
    this.activeBatchPly = null;
    this.singleStatus = 'ready';

    const finalStatus = deriveBatchCompletionStatus(
      this.plies,
      false,
      this.stoppedByUser,
    );
    this.lastNotice =
      finalStatus === 'completed'
        ? 'Full-game analysis completed.'
        : finalStatus === 'interrupted'
          ? 'Game analysis interrupted — remaining plies can be resumed.'
          : 'Partial game analysis finished.';
    this.emit();
  }

  public buildSessionRecordForPersistence(): GameAnalysisSessionRecord {
    const nowIso = new Date().toISOString();
    if (!this.savedAtIso) {
      this.savedAtIso = nowIso;
    }

    const sanitizedPlies: AnalyzedPlyRecord[] = this.plies.map((p) =>
      p.status === 'analyzing'
        ? {...p, status: p.snapshot ? 'analyzed' : 'interrupted'}
        : {...p},
    );

    const completionStatus = deriveBatchCompletionStatus(
      sanitizedPlies,
      false,
      this.stoppedByUser || this.isAnalyzingGame,
    );

    return {
      sessionId: this.sessionId,
      schemaVersion: CURRENT_ANALYSIS_SESSION_SCHEMA_VERSION,
      savedAt: this.savedAtIso,
      updatedAt: nowIso,
      source: {
        ...this.source,
        metadata: {...this.source.metadata},
      },
      movesSan: this.moves.map((m) => m.san),
      searchConfig: {...this.searchConfig},
      completionStatus,
      evaluationPerspective: 'white',
      analyzedPlyCount: sanitizedPlies.filter((p) => p.status === 'analyzed').length,
      totalPositions: sanitizedPlies.length,
      plies: sanitizedPlies,
      savedVariations: this.savedVariations.map((v) => ({...v})),
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.searchGeneration += 1;
    this.isAnalyzingSingle = false;
    this.isAnalyzingGame = false;
    this.activeBatchPly = null;
    this.session?.dispose();
    this.session = null;
    this.listeners.clear();
  }
}
