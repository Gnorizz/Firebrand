/**
 * FIREBRAND Stage 4C — Dedicated Position Analysis Coordinator (Framework-Free).
 *
 * Manages an isolated `EngineSearchSession` dedicated strictly to read-only
 * position analysis so analysis searches NEVER:
 * - make moves on `GameController`
 * - alter game outcomes or move history
 * - trigger Human vs FIREBRAND replies
 * - interfere with the gameplay `EngineSearchSession`
 *
 * Enforces generation fencing, position-change cancellation, stale-result
 * rejection, deduplicated evaluation history, and clean worker recovery.
 */

import {
  EngineSearchSession,
  createBrowserEngineSession,
  extractPositionKey,
  type IntegrationDiagnostics,
  type IntegrationProgressEvent,
  type ValidatedSearchConfig,
} from '../engine/integration';
import type {GameController} from '../game/GameController';
import {
  SEARCH_LIMIT_PRESETS,
  validateUiSearchConfig,
  type SearchLimitPresetId,
} from '../game/humanVsEngine';
import type {GameSnapshot, PieceColor} from '../types/chess.types';
import {
  createTimelinePositionKey,
  evaluationHistoryEntryFromSnapshot,
  pruneHistoryToTimeline,
  snapshotFromDiagnostics,
  snapshotFromProgressEvent,
  upsertEvaluationHistoryEntry,
} from './analysisHelpers';
import type {
  AnalysisUiStatus,
  EvaluatedPositionSnapshot,
  EvaluationHistoryEntry,
  WhiteRelativeEvaluation,
} from './analysisTypes';

export const DEFAULT_ANALYSIS_PRESET: Exclude<SearchLimitPresetId, 'custom'> = 'deep';
export const DEFAULT_ANALYSIS_CONFIG: ValidatedSearchConfig = {
  ...SEARCH_LIMIT_PRESETS[2].config,
};

export interface PositionAnalysisState {
  readonly status: AnalysisUiStatus;
  readonly isAnalyzing: boolean;
  readonly canAnalyze: boolean;
  readonly canStopAnalysis: boolean;
  readonly presetId: SearchLimitPresetId;
  readonly searchConfig: ValidatedSearchConfig;
  /** Latest genuine snapshot strictly matching the CURRENTLY viewed position, or null. */
  readonly currentPositionSnapshot: EvaluatedPositionSnapshot | null;
  /**
   * White-relative score to display on the Evaluation Bar:
   * - Exact match for the currently viewed position if searched
   * - When at latest ply and NOT viewing history, falls back to the latest game
   *   search evaluation if the engine just replied (never shown when viewing unsearched history)
   */
  readonly barEvaluation: WhiteRelativeEvaluation | null;
  readonly barEvaluationDepth: number | null;
  readonly barEvaluationIsFromPriorMove: boolean;
  /** Chronological evaluated positions on the active game timeline (never fabricated). */
  readonly history: readonly EvaluationHistoryEntry[];
  readonly lastError: string | null;
  readonly lastNotice: string | null;
}

export type PositionAnalysisListener = (state: PositionAnalysisState) => void;

export interface PositionAnalysisControllerOptions {
  readonly gameController: GameController;
  readonly createSession?: () => EngineSearchSession;
  readonly initialPresetId?: SearchLimitPresetId;
  readonly initialConfig?: ValidatedSearchConfig;
}

function timelineFensFromSnapshot(snap: GameSnapshot): string[] {
  const fens: string[] = [snap.startingFen];
  for (const move of snap.moves) {
    fens.push(move.fenAfter);
  }
  return fens;
}

export class PositionAnalysisController {
  private readonly controller: GameController;
  private readonly createSession: () => EngineSearchSession;
  private readonly listeners = new Set<PositionAnalysisListener>();

  private session: EngineSearchSession | null = null;
  private unsubscribeController: (() => void) | null = null;

  private presetId: SearchLimitPresetId;
  private searchConfig: ValidatedSearchConfig;

  private status: AnalysisUiStatus = 'idle';
  private isAnalyzing = false;
  private lastError: string | null = null;
  private lastNotice: string | null = null;

  private snapshotsByPosition = new Map<string, EvaluatedPositionSnapshot>();
  private history: readonly EvaluationHistoryEntry[] = [];
  private lastTrackedStartingFen: string;
  private lastTrackedPly: number;
  private lastTrackedFenKey: string;
  private analysisGeneration = 0;
  private disposed = false;

  constructor(options: PositionAnalysisControllerOptions) {
    this.controller = options.gameController;
    this.createSession =
      options.createSession ?? (() => createBrowserEngineSession());
    this.presetId = options.initialPresetId ?? DEFAULT_ANALYSIS_PRESET;
    this.searchConfig = options.initialConfig ?? {...DEFAULT_ANALYSIS_CONFIG};

    const initialSnap = this.controller.getSnapshot();
    this.lastTrackedStartingFen = initialSnap.startingFen;
    this.lastTrackedPly = initialSnap.currentPly;
    this.lastTrackedFenKey = extractPositionKey(initialSnap.fen);

    this.unsubscribeController = this.controller.subscribe((nextSnap) => {
      this.handleControllerChange(nextSnap);
    });
  }

  private ensureSession(): EngineSearchSession {
    if (!this.session) {
      this.session = this.createSession();
    }
    return this.session;
  }

  public subscribe(listener: PositionAnalysisListener): () => void {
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

  private clearRecordedEvaluations(): void {
    this.snapshotsByPosition.clear();
    this.history = [];
  }

  private pruneSnapshotsToTimeline(timelineFens: readonly string[]): void {
    for (const [mapKey, snapshot] of this.snapshotsByPosition.entries()) {
      const fenAtPly = timelineFens[snapshot.ply];
      if (!fenAtPly || extractPositionKey(fenAtPly) !== snapshot.positionKey) {
        this.snapshotsByPosition.delete(mapKey);
      }
    }
    this.history = pruneHistoryToTimeline(this.history, timelineFens);
  }

  private handleControllerChange(nextSnap: GameSnapshot): void {
    if (this.disposed) return;

    const nextFenKey = extractPositionKey(nextSnap.fen);
    const startingChanged = nextSnap.startingFen !== this.lastTrackedStartingFen;
    const timelineFens = timelineFensFromSnapshot(nextSnap);

    // Detect full restart / new game / loaded game when move list became empty or startingFen changed
    const isFreshReset =
      startingChanged ||
      (nextSnap.totalPlies === 0 && this.history.length > 0 && timelineFens.length === 1);

    if (isFreshReset) {
      this.analysisGeneration += 1;
      this.isAnalyzing = false;
      this.lastError = null;
      this.lastNotice = null;
      this.status = 'idle';
      this.clearRecordedEvaluations();
      this.session?.notifyNewGame(nextSnap.startingFen);
      this.lastTrackedStartingFen = nextSnap.startingFen;
      this.lastTrackedPly = nextSnap.currentPly;
      this.lastTrackedFenKey = nextFenKey;
      this.emit();
      return;
    }

    this.pruneSnapshotsToTimeline(timelineFens);

    const positionChanged =
      nextSnap.currentPly !== this.lastTrackedPly ||
      nextFenKey !== this.lastTrackedFenKey;

    if (positionChanged) {
      if (this.isAnalyzing) {
        // Cancel obsolete analysis search when user moves/navigates
        this.analysisGeneration += 1;
        this.isAnalyzing = false;
        this.session?.notifyPositionChanged(nextSnap.fen);
        this.status = 'ready';
      } else if (this.status === 'error' || this.status === 'stopped') {
        this.status = 'ready';
        this.lastError = null;
      }
      this.lastNotice = null;
      this.lastTrackedPly = nextSnap.currentPly;
      this.lastTrackedFenKey = nextFenKey;
    }

    this.emit();
  }

  public getState(): PositionAnalysisState {
    const snap = this.controller.getSnapshot();
    const posKey = createTimelinePositionKey(snap.currentPly, snap.fen);
    const currentSnapshot = this.snapshotsByPosition.get(posKey) ?? null;

    let barEvaluation: WhiteRelativeEvaluation | null =
      currentSnapshot ? currentSnapshot.whiteEval : null;
    let barEvaluationDepth: number | null =
      currentSnapshot ? currentSnapshot.depth : null;
    let barEvaluationIsFromPriorMove = false;

    // On the latest move (not viewing earlier history), if no analysis has run on
    // the exact latest ply yet, preserve the immediately preceding ply's genuine
    // game evaluation on the Evaluation Bar so gameplay remains smooth without
    // inventing a history entry or stale PV for the unsearched ply.
    if (
      !barEvaluation &&
      snap.currentPly > 0 &&
      snap.currentPly === snap.totalPlies &&
      snap.moves.length >= snap.currentPly
    ) {
      const prevEntry = this.history.find((item) => item.ply === snap.currentPly - 1);
      if (prevEntry) {
        barEvaluation = prevEntry.whiteEval;
        barEvaluationDepth = prevEntry.depth;
        barEvaluationIsFromPriorMove = true;
      }
    }

    return {
      status: this.status,
      isAnalyzing: this.isAnalyzing,
      canAnalyze: !this.disposed,
      canStopAnalysis: this.isAnalyzing,
      presetId: this.presetId,
      searchConfig: {...this.searchConfig},
      currentPositionSnapshot: currentSnapshot ? {...currentSnapshot} : null,
      barEvaluation,
      barEvaluationDepth,
      barEvaluationIsFromPriorMove,
      history: this.history,
      lastError: this.lastError,
      lastNotice: this.lastNotice,
    };
  }

  public async initialize(): Promise<void> {
    if (this.disposed) return;
    const session = this.ensureSession();
    await session.initialize();
    if (this.status === 'idle') {
      this.status = 'ready';
      this.emit();
    }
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

  private recordSnapshot(snapshot: EvaluatedPositionSnapshot): void {
    const timelineFens = timelineFensFromSnapshot(this.controller.getSnapshot());
    const fenAtPly = timelineFens[snapshot.ply];
    if (!fenAtPly || extractPositionKey(fenAtPly) !== snapshot.positionKey) {
      return;
    }

    const mapKey = createTimelinePositionKey(snapshot.ply, snapshot.fen);
    const existing = this.snapshotsByPosition.get(mapKey);

    // Do not downgrade an existing deeper completed analysis snapshot with a shallower gameplay iteration
    if (
      existing &&
      existing.isComplete &&
      existing.depth > snapshot.depth &&
      snapshot.source === 'gameplay'
    ) {
      return;
    }

    this.snapshotsByPosition.set(mapKey, snapshot);

    // Only record valid scores from depth >= 1 iterations or true terminal positions
    if (snapshot.depth >= 1 || snapshot.isTerminal) {
      this.history = upsertEvaluationHistoryEntry(
        this.history,
        evaluationHistoryEntryFromSnapshot(snapshot),
      );
    }
  }

  /**
   * Ingest live iteration updates from Human vs FIREBRAND gameplay searches so
   * the Evaluation Bar, PV, and Evaluation History reflect actual gameplay search data
   * without duplicating searches.
   */
  public ingestGameplayIteration(params: {
    readonly fen: string;
    readonly ply: number;
    readonly moveNumber: number;
    readonly sideToMove: PieceColor;
    readonly event: IntegrationProgressEvent;
  }): void {
    if (this.disposed || params.event.depth < 1) return;
    // Never overwrite an active user-initiated Position Analysis display with gameplay events
    if (this.isAnalyzing) return;

    const snapshot = snapshotFromProgressEvent({
      ...params,
      source: 'gameplay',
    });
    this.recordSnapshot(snapshot);
    this.emit();
  }

  public ingestGameplayDiagnostics(params: {
    readonly fen: string;
    readonly ply: number;
    readonly moveNumber: number;
    readonly sideToMove: PieceColor;
    readonly requestId: string;
    readonly diagnostics: IntegrationDiagnostics;
  }): void {
    if (this.disposed) return;
    if (
      params.diagnostics.completedDepth < 1 &&
      !params.diagnostics.isTerminal
    ) {
      return;
    }

    const snapshot = snapshotFromDiagnostics({
      ...params,
      source: 'gameplay',
    });
    this.recordSnapshot(snapshot);
    this.emit();
  }

  /**
   * Analyze the currently selected position in `GameController` (whether latest
   * or an earlier historical move) strictly read-only without mutating game state
   * or triggering gameplay moves.
   */
  public async analyzeCurrentPosition(): Promise<void> {
    if (this.disposed) return;

    const snap = this.controller.getSnapshot();
    const targetFen = snap.fen.trim();
    const targetPly = snap.currentPly;
    const targetMoveNumber = snap.fenComponents.fullMoveNumber;
    const targetSide = snap.sideToMove;
    const targetPosKey = extractPositionKey(targetFen);
    const historyFens = this.controller.getPositionHistoryFens();

    const session = this.ensureSession();
    this.analysisGeneration += 1;
    const expectedGeneration = this.analysisGeneration;

    this.isAnalyzing = true;
    this.status = 'analyzing';
    this.lastError = null;
    this.lastNotice = null;
    this.emit();

    const configToUse = {...this.searchConfig};
    const result = await session.startSearch({
      fen: targetFen,
      historyFens,
      config: configToUse,
      onProgress: (event) => {
        if (this.disposed || expectedGeneration !== this.analysisGeneration) {
          return;
        }
        const live = this.controller.getSnapshot();
        if (
          live.currentPly !== targetPly ||
          extractPositionKey(live.fen) !== targetPosKey
        ) {
          return;
        }
        const progressSnap = snapshotFromProgressEvent({
          fen: targetFen,
          ply: targetPly,
          moveNumber: targetMoveNumber,
          sideToMove: targetSide,
          event,
          source: 'analysis',
        });
        this.recordSnapshot(progressSnap);
        this.emit();
      },
    });

    if (this.disposed || expectedGeneration !== this.analysisGeneration) {
      return;
    }

    const liveAfter = this.controller.getSnapshot();
    if (
      liveAfter.currentPly !== targetPly ||
      extractPositionKey(liveAfter.fen) !== targetPosKey
    ) {
      // Position moved while analysis was finishing -> ignore obsolete result
      this.isAnalyzing = false;
      this.status = 'ready';
      this.emit();
      return;
    }

    this.isAnalyzing = false;

    if (!result.ok) {
      if (
        result.errorCode === 'cancelled' ||
        result.errorCode === 'stale_result'
      ) {
        this.status = 'stopped';
        this.lastNotice =
          result.errorCode === 'stale_result'
            ? 'Obsolete analysis result discarded.'
            : 'Analysis stopped.';
      } else {
        this.status = 'error';
        this.lastError = result.errorMessage;
      }
      this.emit();
      return;
    }

    // Do not record empty/aborted depth-0 evaluations on non-terminal positions
    if (
      result.diagnostics.completedDepth >= 1 ||
      result.diagnostics.isTerminal
    ) {
      const finalSnap = snapshotFromDiagnostics({
        fen: targetFen,
        ply: targetPly,
        moveNumber: targetMoveNumber,
        sideToMove: targetSide,
        diagnostics: result.diagnostics,
        requestId: result.requestId,
        source: 'analysis',
      });
      this.recordSnapshot(finalSnap);
    }

    this.status = 'ready';
    this.lastNotice =
      targetPly < liveAfter.totalPlies
        ? `Analyzed historical position (move ${targetMoveNumber}, ply ${targetPly}).`
        : null;
    this.emit();
  }

  public stopAnalysis(): void {
    if (!this.isAnalyzing) {
      return;
    }
    this.analysisGeneration += 1;
    this.isAnalyzing = false;
    this.session?.stopSearch();
    this.status = 'stopped';
    this.lastNotice = 'Analysis stopped.';
    this.emit();
  }

  public notifyModeSwitch(): void {
    if (this.isAnalyzing) {
      this.stopAnalysis();
    }
  }

  public resetForNewGame(startingFen: string): void {
    this.analysisGeneration += 1;
    this.isAnalyzing = false;
    this.status = 'idle';
    this.lastError = null;
    this.lastNotice = null;
    this.clearRecordedEvaluations();
    this.session?.notifyNewGame(startingFen);
    this.emit();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.analysisGeneration += 1;
    this.isAnalyzing = false;
    this.unsubscribeController?.();
    this.unsubscribeController = null;
    this.session?.dispose();
    this.session = null;
    this.listeners.clear();
  }
}
