import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Activity,
  AlertCircle,
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  CornerDownLeft,
  Download,
  FileCode2,
  FlipVertical2,
  FolderOpen,
  GitBranch,
  Play,
  RotateCcw,
  Save,
  Square,
  Trash2,
} from 'lucide-react';
import {
  AnalysisStudioController,
  DIAGNOSTIC_METRIC_GUIDE,
  UNSUPPORTED_DIAGNOSTICS_LIST,
  buildAnalysisExportJson,
  deleteSavedAnalysisSession,
  exportAnalysisAnnotatedPgn,
  formatPvMoves,
  formatVariationMovesText,
  loadSavedAnalysisSessions,
  persistSavedAnalysisSessions,
  triggerTextFileDownload,
  upsertSavedAnalysisSession,
  type AnalysisStudioBoardDisplay,
  type AnalysisStudioState,
  type GameAnalysisSessionRecord,
} from '../../chess/analysis';
import {
  SEARCH_LIMIT_PRESETS,
  validateUiSearchConfig,
} from '../../chess/game/humanVsEngine';
import type {
  GameMetadata,
  GameStatusInfo,
  PromotionPieceType,
  SavedGameRecord,
  SquareName,
  StudioPreferences,
} from '../../chess/types/chess.types';
import {playChessSound} from '../../utils/sound';
import {ChessBoard} from '../chessboard/ChessBoard';
import {EvaluationBar} from '../game/EvaluationBar';
import {EvaluationHistory} from '../game/EvaluationHistory';
import {GameStatus} from '../game/GameStatus';
import {PlayerStrip} from '../game/PlayerStrip';
import styles from './AnalysisStudioView.module.css';

type StudioTabId = 'variations' | 'game' | 'diagnostics' | 'saved';

export interface ActivePlaySnapshotPayload {
  readonly title: string;
  readonly startingFen: string;
  readonly movesSan: readonly string[];
  readonly metadata: GameMetadata;
  readonly result: GameStatusInfo['result'];
  readonly currentPly: number;
  readonly termination?: string;
}

export interface AnalysisStudioLoadRequest {
  readonly id: number;
  readonly game?: SavedGameRecord;
  readonly initialPly?: number;
  readonly autoAnalyzeCurrentPly?: boolean;
}

interface AnalysisStudioViewProps {
  preferences: StudioPreferences;
  savedGames: readonly SavedGameRecord[];
  getActivePlaySnapshot: () => ActivePlaySnapshotPayload;
  initialLoadRequest: AnalysisStudioLoadRequest | null;
  onNotify: (message: string) => void;
}

function formatPlyStatusLabel(status: string): string {
  switch (status) {
    case 'analyzed':
      return 'Analyzed';
    case 'analyzing':
      return 'Analyzing…';
    case 'interrupted':
      return 'Interrupted';
    case 'failed':
      return 'Failed';
    case 'terminal':
      return 'Terminal';
    default:
      return 'Pending';
  }
}

function formatCompletionLabel(status: string): string {
  switch (status) {
    case 'completed':
      return 'Completed';
    case 'in_progress':
      return 'Analyzing…';
    case 'interrupted':
      return 'Interrupted';
    case 'partial':
      return 'Partial';
    case 'error':
      return 'Error';
    default:
      return 'Not started';
  }
}

function formatInteger(n: number): string {
  return Math.round(n).toLocaleString();
}

export function AnalysisStudioView({
  preferences,
  savedGames,
  getActivePlaySnapshot,
  initialLoadRequest,
  onNotify,
}: AnalysisStudioViewProps) {
  const controllerRef = useRef<AnalysisStudioController | null>(null);
  const lastHandledRequestIdRef = useRef<number | null>(null);
  const soundEnabledRef = useRef<boolean>(preferences.soundEnabled);

  useEffect(() => {
    soundEnabledRef.current = preferences.soundEnabled;
  }, [preferences.soundEnabled]);

  const [studioState, setStudioState] = useState<AnalysisStudioState>(() => {
    const temp = new AnalysisStudioController({
      initialOrientation: preferences.defaultOrientation,
    });
    const init = temp.getState();
    temp.dispose();
    return init;
  });

  const [boardDisplay, setBoardDisplay] = useState<AnalysisStudioBoardDisplay>(
    () => {
      const temp = new AnalysisStudioController({
        initialOrientation: preferences.defaultOrientation,
      });
      const disp = temp.getBoardDisplay();
      temp.dispose();
      return disp;
    },
  );

  const [activeTab, setActiveTab] = useState<StudioTabId>('variations');
  const [showImportDrawer, setShowImportDrawer] = useState(false);
  const [fenDraft, setFenDraft] = useState('');
  const [pgnDraft, setPgnDraft] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [depthDraft, setDepthDraft] = useState('4');
  const [timeDraft, setTimeDraft] = useState('1800');
  const [nodesDraft, setNodesDraft] = useState('250000');
  const [configError, setConfigError] = useState<string | null>(null);
  const [savedSessions, setSavedSessions] = useState<GameAnalysisSessionRecord[]>(
    () => loadSavedAnalysisSessions(),
  );

  useEffect(() => {
    const instance = new AnalysisStudioController({
      initialOrientation: preferences.defaultOrientation,
    });
    controllerRef.current = instance;

    const syncFromController = (next: AnalysisStudioState) => {
      setStudioState(next);
      setBoardDisplay(instance.getBoardDisplay());
    };

    const unsub = instance.subscribe(syncFromController);
    void instance.initialize();

    if (initialLoadRequest?.game) {
      lastHandledRequestIdRef.current = initialLoadRequest.id;
      instance.loadSavedGame(
        initialLoadRequest.game,
        initialLoadRequest.initialPly,
      );
      if (initialLoadRequest.autoAnalyzeCurrentPly) {
        void instance.analyzeCurrentBoardPosition();
      }
    } else {
      const activePlay = getActivePlaySnapshot();
      instance.loadFromTimelineSnapshot({
        sourceKind: 'active_play',
        title: activePlay.title,
        startingFen: activePlay.startingFen,
        movesSan: activePlay.movesSan,
        metadata: activePlay.metadata,
        result: activePlay.result,
        termination: activePlay.termination,
        initialPly: activePlay.currentPly,
      });
    }

    syncFromController(instance.getState());

    return () => {
      unsub();
      instance.dispose();
      if (controllerRef.current === instance) {
        controllerRef.current = null;
      }
    };
    // Mount/unmount lifecycle only; external load requests are tracked separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const ctrl = controllerRef.current;
    if (
      !ctrl ||
      !initialLoadRequest ||
      lastHandledRequestIdRef.current === initialLoadRequest.id
    ) {
      return;
    }
    lastHandledRequestIdRef.current = initialLoadRequest.id;
    if (initialLoadRequest.game) {
      ctrl.loadSavedGame(initialLoadRequest.game, initialLoadRequest.initialPly);
      if (initialLoadRequest.autoAnalyzeCurrentPly) {
        void ctrl.analyzeCurrentBoardPosition();
      }
    }
  }, [initialLoadRequest]);

  useEffect(() => {
    setDepthDraft(String(studioState.searchConfig.maxDepth ?? ''));
    setTimeDraft(String(studioState.searchConfig.maxTimeMs ?? ''));
    setNodesDraft(String(studioState.searchConfig.maxNodes ?? ''));
  }, [
    studioState.searchConfig.maxDepth,
    studioState.searchConfig.maxTimeMs,
    studioState.searchConfig.maxNodes,
  ]);

  // Keyboard shortcuts strictly scoped to Analysis Studio
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }
      const ctrl = controllerRef.current;
      if (!ctrl) return;

      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        ctrl.stepMainBackward();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        ctrl.stepMainForward();
      } else if (event.key === 'Home') {
        event.preventDefault();
        ctrl.goToMainStart();
      } else if (event.key === 'End') {
        event.preventDefault();
        ctrl.goToMainEnd();
      } else if (
        event.key.toLowerCase() === 'f' &&
        !event.metaKey &&
        !event.ctrlKey
      ) {
        event.preventDefault();
        ctrl.flipBoard();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const getLegalMovesForSquare = useCallback(
    (square: SquareName) =>
      controllerRef.current?.getLegalMovesForSquare(square) ?? [],
    [],
  );

  const isPromotionMove = useCallback(
    (from: SquareName, to: SquareName) =>
      controllerRef.current?.isPromotionMove(from, to) ?? false,
    [],
  );

  const handleAttemptBoardMove = useCallback(
    (
      from: SquareName,
      to: SquareName,
      promotion?: PromotionPieceType,
    ): boolean => {
      const ctrl = controllerRef.current;
      if (!ctrl) return false;
      const ok = ctrl.attemptVariationMove(from, to, promotion);
      if (!ok) {
        playChessSound('illegal', soundEnabledRef.current);
        return false;
      }
      const nextDisp = ctrl.getBoardDisplay();
      if (nextDisp.status.isCheckmate || nextDisp.status.isDraw) {
        playChessSound('gameEnd', soundEnabledRef.current);
      } else if (nextDisp.status.isCheck) {
        playChessSound('check', soundEnabledRef.current);
      } else {
        playChessSound('move', soundEnabledRef.current);
      }
      setActiveTab('variations');
      return true;
    },
    [],
  );

  const handleUseActivePlay = () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const active = getActivePlaySnapshot();
    const res = ctrl.loadFromTimelineSnapshot({
      sourceKind: 'active_play',
      title: active.title,
      startingFen: active.startingFen,
      movesSan: active.movesSan,
      metadata: active.metadata,
      result: active.result,
      termination: active.termination,
      initialPly: active.currentPly,
    });
    if (res.success) {
      onNotify(`Loaded active Play snapshot at ply ${active.currentPly}`);
    }
  };

  const handleSelectSavedGame = (gameId: string) => {
    const ctrl = controllerRef.current;
    if (!ctrl || !gameId) return;
    const found = savedGames.find((g) => g.id === gameId);
    if (!found) return;
    const res = ctrl.loadSavedGame(found);
    if (res.success) {
      onNotify(`Loaded "${found.title}" into Analysis Studio`);
    } else {
      onNotify(res.error);
    }
  };

  const handleLoadFen = () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    setImportError(null);
    const res = ctrl.loadCustomFen(fenDraft);
    if (!res.success) {
      setImportError(res.error);
      return;
    }
    setShowImportDrawer(false);
    onNotify('Loaded custom FEN into Analysis Studio');
  };

  const handleLoadPgn = () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    setImportError(null);
    const res = ctrl.loadCustomPgn(pgnDraft);
    if (!res.success) {
      setImportError(res.error);
      return;
    }
    setShowImportDrawer(false);
    onNotify('Loaded custom PGN into Analysis Studio');
  };

  const handleApplyCustomConfig = () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    setConfigError(null);
    const maxDepth = depthDraft.trim() ? Number(depthDraft) : undefined;
    const maxTimeMs = timeDraft.trim() ? Number(timeDraft) : undefined;
    const maxNodes = nodesDraft.trim() ? Number(nodesDraft) : undefined;
    const check = validateUiSearchConfig({maxDepth, maxTimeMs, maxNodes});
    if (!check.ok) {
      setConfigError(check.error);
      return;
    }
    const res = ctrl.updateSearchConfig(check.value, 'custom');
    if (!res.ok) {
      setConfigError(res.error);
      return;
    }
    onNotify('Analysis search limits updated');
  };

  const handleSaveAnalysisSession = () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const record = ctrl.buildSessionRecordForPersistence();
    const next = upsertSavedAnalysisSession(savedSessions, record);
    setSavedSessions(next);
    persistSavedAnalysisSessions(next);
    onNotify(
      `Saved analysis session "${record.source.title}" (${record.analyzedPlyCount}/${record.totalPositions} analyzed)`,
    );
  };

  const handleRestoreSession = (record: GameAnalysisSessionRecord) => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const res = ctrl.restoreSavedSession(record);
    if (res.success) {
      onNotify(`Restored "${record.source.title}" (${record.completionStatus})`);
    } else {
      onNotify(res.error);
    }
  };

  const handleDeleteSession = (sessionId: string) => {
    const next = deleteSavedAnalysisSession(savedSessions, sessionId);
    setSavedSessions(next);
    persistSavedAnalysisSessions(next);
    onNotify('Removed saved analysis session');
  };

  const handleExportJson = () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const session = ctrl.buildSessionRecordForPersistence();
    const json = buildAnalysisExportJson(session);
    const slug = session.source.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'game';
    triggerTextFileDownload(
      `firebrand-analysis-${slug}.json`,
      json,
      'application/json;charset=utf-8',
    );
    onNotify(
      `Exported JSON analysis (${session.analyzedPlyCount}/${session.totalPositions} positions)`,
    );
  };

  const handleExportAnnotatedPgn = () => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    const session = ctrl.buildSessionRecordForPersistence();
    const pgn = exportAnalysisAnnotatedPgn(session);
    const slug = session.source.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'game';
    triggerTextFileDownload(
      `firebrand-analysis-${slug}.pgn`,
      pgn,
      'application/x-chess-pgn;charset=utf-8',
    );
    onNotify('Exported annotated PGN');
  };

  const analyzedCount = useMemo(
    () => studioState.plies.filter((p) => p.status === 'analyzed').length,
    [studioState.plies],
  );

  const playableTotal = useMemo(
    () => studioState.plies.filter((p) => p.status !== 'terminal').length,
    [studioState.plies],
  );

  const hasResumablePlies = useMemo(
    () =>
      studioState.plies.some(
        (p) =>
          p.status === 'not_analyzed' ||
          p.status === 'interrupted' ||
          p.status === 'failed',
      ) && analyzedCount > 0,
    [studioState.plies, analyzedCount],
  );

  const currentSnap = studioState.currentSnapshot;
  const formattedPv = useMemo(() => {
    if (!currentSnap || currentSnap.pvUci.length === 0) return null;
    return formatPvMoves(
      studioState.currentBoardFen,
      currentSnap.pvUci,
      currentSnap.depth,
    );
  }, [currentSnap, studioState.currentBoardFen]);

  const topColor = boardDisplay.orientation === 'white' ? 'b' : 'w';
  const bottomColor = boardDisplay.orientation === 'white' ? 'w' : 'b';
  const whiteAdv =
    boardDisplay.captured.materialDelta > 0
      ? boardDisplay.captured.materialDelta
      : 0;
  const blackAdv =
    boardDisplay.captured.materialDelta < 0
      ? Math.abs(boardDisplay.captured.materialDelta)
      : 0;

  const isBusy = studioState.isAnalyzingSingle || studioState.isAnalyzingGame;

  return (
    <div className={styles.studioPage} data-testid="analysis-studio-view">
      {/* Studio Header */}
      <header className={styles.studioHeader}>
        <div className={styles.headerCopy}>
          <p className={styles.kicker}>Stage 6 · Dedicated Analysis Workspace</p>
          <h1 className={styles.title}>Analysis Studio</h1>
          <p className={styles.subtitle}>
            Source: <strong>{studioState.source.title}</strong> ({studioState.source.result})
            {' · '}
            Independent read-only board copy (White-perspective scores)
          </p>
        </div>

        <div className={styles.headerMetaBar}>
          <span
            className={styles.capabilityBadge}
            data-testid="multipv-capability-badge"
          >
            Multi-PV: 1 (Single PV active)
          </span>
          <span
            className={styles.capabilityBadge}
            data-testid="batch-coverage-badge"
          >
            {analyzedCount} / {playableTotal} playable analyzed ·{' '}
            {formatCompletionLabel(studioState.batchStatus)}
          </span>
        </div>
      </header>

      {/* Source & Batch Control Ribbon */}
      <div className={styles.controlStrip}>
        <div className={styles.controlGroup}>
          <select
            aria-label="Load saved game into Analysis Studio"
            className={styles.sourceSelect}
            value={
              studioState.source.sourceKind === 'library_game' &&
              studioState.source.sourceGameId
                ? studioState.source.sourceGameId
                : ''
            }
            onChange={(e) => handleSelectSavedGame(e.target.value)}
            data-testid="studio-saved-game-select"
          >
            <option value="">
              {savedGames.length > 0
                ? 'Load saved game…'
                : 'No saved games in library'}
            </option>
            {savedGames.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title} ({g.plyCount} plies · {g.result})
              </option>
            ))}
          </select>

          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={handleUseActivePlay}
            data-testid="studio-use-active-play-btn"
          >
            <CornerDownLeft size={13} aria-hidden="true" />
            <span>Import Play Position</span>
          </button>

          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => setShowImportDrawer((prev) => !prev)}
            aria-expanded={showImportDrawer}
            data-testid="studio-toggle-import-drawer-btn"
          >
            <FolderOpen size={13} aria-hidden="true" />
            <span>FEN / PGN / Limits</span>
          </button>
        </div>

        <div className={styles.controlGroup}>
          <div className={styles.presetGroup} role="group" aria-label="Search depth preset">
            {SEARCH_LIMIT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`${styles.presetBtn} ${
                  studioState.presetId === preset.id ? styles.presetBtnActive : ''
                }`}
                onClick={() => controllerRef.current?.applyPreset(preset.id)}
                aria-pressed={studioState.presetId === preset.id}
                title={preset.description}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={styles.primaryBtn}
            onClick={() => void controllerRef.current?.analyzeCurrentBoardPosition()}
            disabled={isBusy}
            data-testid="studio-analyze-position-btn"
          >
            <Activity size={13} aria-hidden="true" />
            <span>
              {studioState.isAnalyzingSingle
                ? 'Analyzing…'
                : studioState.isViewingVariation
                  ? 'Analyze Line Node'
                  : 'Analyze Position'}
            </span>
          </button>

          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() =>
              void controllerRef.current?.startFullGameAnalysis({resume: false})
            }
            disabled={isBusy}
            data-testid="studio-analyze-game-btn"
          >
            <Play size={13} aria-hidden="true" />
            <span>Analyze Full Game</span>
          </button>

          {hasResumablePlies && !isBusy && (
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() =>
                void controllerRef.current?.startFullGameAnalysis({resume: true})
              }
              data-testid="studio-resume-game-btn"
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>Resume Analysis</span>
            </button>
          )}

          {isBusy && (
            <button
              type="button"
              className={styles.stopBtn}
              onClick={() => controllerRef.current?.stopAnalysis()}
              data-testid="studio-stop-analysis-btn"
            >
              <Square size={12} aria-hidden="true" />
              <span>Stop</span>
            </button>
          )}
        </div>
      </div>

      {/* Collapsible FEN/PGN & Custom Search Limits Drawer */}
      {showImportDrawer && (
        <section className={styles.drawerCard} aria-label="Import position or edit search limits">
          <div className={styles.drawerSection}>
            <h2 className={styles.drawerTitle}>Load Custom FEN or PGN</h2>
            <div className={styles.inputRow}>
              <input
                type="text"
                className={styles.monoInput}
                placeholder="Paste FEN string…"
                value={fenDraft}
                onChange={(e) => {
                  setFenDraft(e.target.value);
                  if (importError) setImportError(null);
                }}
                aria-label="Custom FEN input"
                data-testid="studio-fen-input"
              />
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={handleLoadFen}
                data-testid="studio-load-fen-btn"
              >
                Load FEN
              </button>
            </div>
            <textarea
              className={styles.pgnTextarea}
              placeholder="Or paste single-game PGN text…"
              value={pgnDraft}
              onChange={(e) => {
                setPgnDraft(e.target.value);
                if (importError) setImportError(null);
              }}
              aria-label="Custom PGN input"
              data-testid="studio-pgn-input"
            />
            <div className={styles.inputRow}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={handleLoadPgn}
                data-testid="studio-load-pgn-btn"
              >
                Load PGN
              </button>
              {importError && (
                <span className={styles.plyStatusFailed} role="alert">
                  {importError}
                </span>
              )}
            </div>
          </div>

          <div className={styles.drawerSection}>
            <h2 className={styles.drawerTitle}>Custom Search Limits (Stage 3 Engine)</h2>
            <div className={styles.limitsRow3}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Max depth</span>
                <input
                  type="number"
                  min={1}
                  max={64}
                  className={styles.monoInput}
                  value={depthDraft}
                  onChange={(e) => setDepthDraft(e.target.value)}
                />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Time (ms)</span>
                <input
                  type="number"
                  min={0}
                  max={60000}
                  step={100}
                  className={styles.monoInput}
                  value={timeDraft}
                  onChange={(e) => setTimeDraft(e.target.value)}
                />
              </label>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Max nodes</span>
                <input
                  type="number"
                  min={1}
                  step={10000}
                  className={styles.monoInput}
                  value={nodesDraft}
                  onChange={(e) => setNodesDraft(e.target.value)}
                />
              </label>
            </div>
            <div className={styles.inputRow}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={handleApplyCustomConfig}
                data-testid="studio-apply-custom-limits-btn"
              >
                Apply Custom Limits
              </button>
              {configError && (
                <span className={styles.plyStatusFailed} role="alert">
                  {configError}
                </span>
              )}
            </div>
          </div>
        </section>
      )}

      {studioState.lastError && (
        <div className={styles.errorBanner} role="alert" data-testid="studio-error-banner">
          <span>
            <AlertCircle size={14} style={{verticalAlign: 'middle', marginRight: 6}} aria-hidden="true" />
            {studioState.lastError}
          </span>
          <button
            type="button"
            className={styles.smallLinkBtn}
            onClick={() =>
              void (hasResumablePlies
                ? controllerRef.current?.startFullGameAnalysis({resume: true})
                : controllerRef.current?.analyzeCurrentBoardPosition())
            }
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{hasResumablePlies ? 'Resume' : 'Retry'}</span>
          </button>
        </div>
      )}

      {studioState.lastNotice && !studioState.lastError && (
        <div className={styles.noticeBanner} role="status" data-testid="studio-notice-banner">
          {studioState.lastNotice}
        </div>
      )}

      {/* Main 2-Column Studio Grid */}
      <div className={styles.studioGrid}>
        <section className={styles.boardColumn} aria-label="Analysis board stage">
          <div className={styles.boardFrameWrap}>
            {studioState.isViewingVariation && studioState.activeVariation && (
              <div className={styles.boardStageAlign}>
                <div className={styles.variationBanner} data-testid="variation-mode-banner">
                  <div className={styles.variationBannerCopy}>
                    <span className={styles.variationBannerTitle}>
                      <GitBranch size={12} style={{verticalAlign: 'middle', marginRight: 4}} aria-hidden="true" />
                      {studioState.activeVariation.origin === 'pv_preview'
                        ? 'Previewing Engine PV (Main game untouched)'
                        : 'Exploring Candidate Variation (Main game untouched)'}
                    </span>
                    <span className={styles.variationBannerMoves}>
                      Anchor Ply {studioState.activeVariation.anchorPly} ·{' '}
                      {formatVariationMovesText(studioState.activeVariation.moves)}
                    </span>
                  </div>
                  <div className={styles.actionRowWrap}>
                    {studioState.activeVariation.moves.length > 0 && (
                      <button
                        type="button"
                        className={styles.smallLinkBtn}
                        onClick={() =>
                          controllerRef.current?.saveActiveVariationComparison()
                        }
                        data-testid="save-variation-btn"
                      >
                        <BookmarkPlus size={12} aria-hidden="true" />
                        <span>Save Line</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.smallLinkBtn}
                      onClick={() => controllerRef.current?.returnToMainLine()}
                      data-testid="return-main-line-btn"
                    >
                      <CornerDownLeft size={12} aria-hidden="true" />
                      <span>Return to Main Line</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className={styles.boardStageAlign}>
              <PlayerStrip
                name={
                  topColor === 'w'
                    ? studioState.source.metadata.white
                    : studioState.source.metadata.black
                }
                color={topColor}
                isSideToMove={boardDisplay.sideToMove === topColor}
                isGameOver={boardDisplay.status.isGameOver}
                capturedOpponentPieces={
                  topColor === 'w'
                    ? boardDisplay.captured.whiteCaptured
                    : boardDisplay.captured.blackCaptured
                }
                materialAdvantage={topColor === 'w' ? whiteAdv : blackAdv}
              />
            </div>

            <div className={styles.boardStageRow}>
              <EvaluationBar
                evaluation={studioState.barEvaluation}
                orientation={boardDisplay.orientation}
                isSearching={isBusy}
                depth={studioState.barEvaluationDepth}
              />

              <ChessBoard
                board={boardDisplay.board}
                sideToMove={boardDisplay.sideToMove}
                orientation={boardDisplay.orientation}
                isGameOver={boardDisplay.status.isGameOver}
                interactionDisabled={
                  studioState.isAnalyzingGame || boardDisplay.legalMoveCount === 0
                }
                lastMove={boardDisplay.lastMove}
                checkedKingSquare={boardDisplay.checkedKingSquare}
                showCoordinates={preferences.showCoordinates}
                highlightLegalMoves={preferences.highlightLegalMoves}
                highlightLastMove={preferences.highlightLastMove}
                boardTheme={preferences.boardTheme}
                getLegalMovesForSquare={getLegalMovesForSquare}
                isPromotionMove={isPromotionMove}
                onAttemptMove={handleAttemptBoardMove}
              />
            </div>

            <div className={styles.boardStageAlign}>
              <PlayerStrip
                name={
                  bottomColor === 'w'
                    ? studioState.source.metadata.white
                    : studioState.source.metadata.black
                }
                color={bottomColor}
                isSideToMove={boardDisplay.sideToMove === bottomColor}
                isGameOver={boardDisplay.status.isGameOver}
                capturedOpponentPieces={
                  bottomColor === 'w'
                    ? boardDisplay.captured.whiteCaptured
                    : boardDisplay.captured.blackCaptured
                }
                materialAdvantage={bottomColor === 'w' ? whiteAdv : blackAdv}
              />
            </div>

            <div className={styles.boardStageAlign}>
              <GameStatus
                status={boardDisplay.status}
                currentPly={
                  studioState.isViewingVariation
                    ? studioState.activeVariation?.cursorIndex ?? 0
                    : studioState.currentMainPly
                }
                totalPlies={
                  studioState.isViewingVariation
                    ? studioState.activeVariation?.moves.length ?? 0
                    : studioState.moves.length
                }
                isEngineThinking={studioState.isAnalyzingSingle || studioState.isAnalyzingGame}
              />
            </div>

            <div className={styles.boardStageAlign}>
              <div className={styles.navStrip}>
                <div className={styles.navButtons}>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => controllerRef.current?.goToMainStart()}
                    disabled={
                      studioState.isViewingVariation
                        ? (studioState.activeVariation?.cursorIndex ?? 0) === 0
                        : studioState.currentMainPly === 0
                    }
                    aria-label="Go to start"
                  >
                    <ChevronsLeft size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => controllerRef.current?.stepMainBackward()}
                    disabled={
                      !studioState.isViewingVariation &&
                      studioState.currentMainPly === 0
                    }
                    aria-label="Step backward"
                  >
                    <ChevronLeft size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => controllerRef.current?.stepMainForward()}
                    disabled={
                      studioState.isViewingVariation
                        ? (studioState.activeVariation?.cursorIndex ?? 0) >=
                          (studioState.activeVariation?.moves.length ?? 0)
                        : studioState.currentMainPly >= studioState.moves.length
                    }
                    aria-label="Step forward"
                  >
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => controllerRef.current?.goToMainEnd()}
                    disabled={
                      studioState.isViewingVariation
                        ? (studioState.activeVariation?.cursorIndex ?? 0) >=
                          (studioState.activeVariation?.moves.length ?? 0)
                        : studioState.currentMainPly >= studioState.moves.length
                    }
                    aria-label="Go to end"
                  >
                    <ChevronsRight size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className={styles.iconBtn}
                    onClick={() => controllerRef.current?.flipBoard()}
                    aria-label="Flip board orientation"
                  >
                    <FlipVertical2 size={14} aria-hidden="true" />
                  </button>
                </div>

                <span className={styles.plyReadout} data-testid="studio-ply-readout">
                  {studioState.isViewingVariation && studioState.activeVariation
                    ? `Var step ${studioState.activeVariation.cursorIndex}/${studioState.activeVariation.moves.length} (from Ply ${studioState.activeVariation.anchorPly})`
                    : `Ply ${studioState.currentMainPly} / ${studioState.moves.length} · Move ${boardDisplay.moveNumber}`}
                </span>

                <button
                  type="button"
                  className={styles.smallLinkBtn}
                  onClick={() => {
                    if (studioState.isViewingVariation) {
                      controllerRef.current?.returnToMainLine();
                    } else {
                      controllerRef.current?.startManualVariationFromCurrentPly();
                      setActiveTab('variations');
                    }
                  }}
                  disabled={studioState.isAnalyzingGame}
                  data-testid="toggle-variation-scratchpad-btn"
                >
                  <GitBranch size={12} aria-hidden="true" />
                  <span>
                    {studioState.isViewingVariation ? 'Exit Variation' : 'Explore Line'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* Studio Right Inspector */}
        <aside className={styles.inspectorPanel} aria-label="Analysis Studio inspector">
          <div className={styles.tabBar} role="tablist" aria-label="Studio tools">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'variations'}
              className={`${styles.tabBtn} ${
                activeTab === 'variations' ? styles.tabBtnActive : ''
              }`}
              onClick={() => setActiveTab('variations')}
            >
              Variations
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'game'}
              className={`${styles.tabBtn} ${
                activeTab === 'game' ? styles.tabBtnActive : ''
              }`}
              onClick={() => setActiveTab('game')}
            >
              Game & Swings
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'diagnostics'}
              className={`${styles.tabBtn} ${
                activeTab === 'diagnostics' ? styles.tabBtnActive : ''
              }`}
              onClick={() => setActiveTab('diagnostics')}
            >
              Diagnostics
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'saved'}
              className={`${styles.tabBtn} ${
                activeTab === 'saved' ? styles.tabBtnActive : ''
              }`}
              onClick={() => setActiveTab('saved')}
            >
              Saved & Export
            </button>
          </div>

          <div className={styles.tabBody} role="tabpanel">
            {/* TAB 1: VARIATIONS */}
            {activeTab === 'variations' && (
              <>
                <section className={styles.sectionBlock}>
                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      Position Evaluation (White-Relative)
                    </span>
                    <span className={styles.sectionMeta}>
                      {currentSnap ? `Depth ${currentSnap.depth}` : 'Unsearched'}
                    </span>
                  </div>

                  <div className={styles.evalHeroRow}>
                    <span
                      className={styles.evalScoreBig}
                      data-testid="studio-current-eval"
                    >
                      {currentSnap ? currentSnap.whiteEval.label : '—'}
                    </span>
                    <span className={styles.evalSummaryText}>
                      {currentSnap
                        ? currentSnap.whiteEval.summary
                        : 'Click Analyze Position or move a piece on the board'}
                    </span>
                  </div>

                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      Engine Principal Variation (Click move to view board)
                    </span>
                  </div>

                  {formattedPv && formattedPv.allMoves.length > 0 ? (
                    <>
                      <div className={styles.pvMovesWrap} data-testid="studio-pv-moves">
                        {formattedPv.allMoves.map((mv, idx) => (
                          <button
                            key={`${mv.index}-${mv.uci}`}
                            type="button"
                            className={styles.pvMoveChip}
                            onClick={() =>
                              controllerRef.current?.previewPvFromCurrentPosition(
                                idx + 1,
                              )
                            }
                            title={`Jump to resulting board after ${mv.notation} (${mv.uci})`}
                          >
                            {mv.movePrefix ? `${mv.movePrefix} ` : ''}
                            {mv.notation}
                          </button>
                        ))}
                      </div>
                      <div className={styles.actionRowWrap}>
                        <button
                          type="button"
                          className={styles.smallLinkBtn}
                          onClick={() =>
                            controllerRef.current?.previewPvFromCurrentPosition()
                          }
                          disabled={studioState.isAnalyzingGame}
                          data-testid="studio-preview-full-pv-btn"
                        >
                          Preview Full PV on Board
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className={styles.itemSubtext}>
                      {currentSnap?.isTerminal
                        ? `Terminal position (${currentSnap.status}) — no continuation.`
                        : 'No PV recorded for this position yet. Run Analyze Position.'}
                    </p>
                  )}
                </section>

                <section className={styles.sectionBlock}>
                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      Active Manual Variation Scratchpad
                    </span>
                    <span className={styles.sectionMeta}>
                      Play moves directly on board
                    </span>
                  </div>

                  {studioState.activeVariation ? (
                    <>
                      <div className={styles.pvMovesWrap} data-testid="studio-active-variation-moves">
                        <button
                          type="button"
                          className={`${styles.pvMoveChip} ${
                            studioState.activeVariation.cursorIndex === 0
                              ? styles.pvMoveChipActive
                              : ''
                          }`}
                          onClick={() =>
                            controllerRef.current?.stepVariationCursor(0)
                          }
                        >
                          Anchor (Ply {studioState.activeVariation.anchorPly})
                        </button>
                        {studioState.activeVariation.moves.map((mv, idx) => (
                          <button
                            key={mv.id}
                            type="button"
                            className={`${styles.pvMoveChip} ${
                              studioState.activeVariation?.cursorIndex === idx + 1
                                ? styles.pvMoveChipActive
                                : ''
                            }`}
                            onClick={() =>
                              controllerRef.current?.stepVariationCursor(idx + 1)
                            }
                          >
                            {mv.color === 'w'
                              ? `${mv.moveNumber}.`
                              : idx === 0
                                ? `${mv.moveNumber}...`
                                : ''}
                            {mv.san}
                          </button>
                        ))}
                      </div>
                      <div className={styles.actionRowWrap}>
                        <button
                          type="button"
                          className={styles.smallLinkBtn}
                          onClick={() =>
                            void controllerRef.current?.analyzeCurrentBoardPosition()
                          }
                          disabled={isBusy}
                          data-testid="studio-analyze-variation-btn"
                        >
                          Analyze Variation Node
                        </button>
                        {studioState.activeVariation.moves.length > 0 && (
                          <button
                            type="button"
                            className={styles.smallLinkBtn}
                            onClick={() =>
                              controllerRef.current?.saveActiveVariationComparison()
                            }
                            data-testid="studio-save-comparison-btn"
                          >
                            Save for Comparison
                          </button>
                        )}
                        <button
                          type="button"
                          className={styles.smallLinkBtn}
                          onClick={() => controllerRef.current?.returnToMainLine()}
                        >
                          Return to Main Line
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className={styles.itemSubtext}>
                      Make any legal move on the board (or click Explore Line) to branch from
                      Ply {studioState.currentMainPly} without altering the recorded game.
                    </p>
                  )}
                </section>

                <section className={styles.sectionBlock}>
                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      Candidate Lines Comparison ({studioState.savedVariations.length})
                    </span>
                  </div>
                  {studioState.savedVariations.length === 0 ? (
                    <p className={styles.itemSubtext}>
                      No candidate lines saved yet. Play a variation and click Save Line to
                      compare evaluations side-by-side.
                    </p>
                  ) : (
                    <div className={styles.listStack} data-testid="saved-variations-list">
                      {studioState.savedVariations.map((line) => (
                        <div key={line.id} className={styles.itemCard}>
                          <div className={styles.itemCardHead}>
                            <span className={styles.itemTitle}>{line.label}</span>
                            <span className={styles.itemMono}>
                              {line.evaluation
                                ? `${line.evaluation.whiteEval.label} (D${line.evaluation.depth})`
                                : 'Unsearched'}
                            </span>
                          </div>
                          <div className={styles.itemCardHead}>
                            <span className={styles.itemSubtext}>
                              From Ply {line.anchorPly} · {line.moves.length} half-moves
                            </span>
                            <div className={styles.actionRowWrap}>
                              <button
                                type="button"
                                className={styles.smallLinkBtn}
                                onClick={() =>
                                  controllerRef.current?.loadSavedVariation(line.id)
                                }
                              >
                                Inspect
                              </button>
                              <button
                                type="button"
                                className={styles.smallLinkBtn}
                                onClick={() =>
                                  controllerRef.current?.deleteSavedVariation(line.id)
                                }
                                aria-label={`Delete candidate line ${line.label}`}
                              >
                                <Trash2 size={11} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className={styles.honestyBox} data-testid="multipv-honesty-box">
                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      {studioState.multiPvCapability.title}
                    </span>
                  </div>
                  <p className={styles.itemSubtext}>
                    {studioState.multiPvCapability.detail}
                  </p>
                  <p className={styles.itemSubtext}>
                    <strong>Future Architecture:</strong>{' '}
                    {studioState.multiPvCapability.technicalProposal}
                  </p>
                </section>
              </>
            )}

            {/* TAB 2: GAME & SWINGS */}
            {activeTab === 'game' && (
              <>
                <EvaluationHistory
                  entries={studioState.historyEntries}
                  currentPly={studioState.currentMainPly}
                  onSelectPly={(ply) => controllerRef.current?.goToMainPly(ply)}
                />

                <section className={styles.sectionBlock}>
                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      Evaluation Swings ({studioState.swings.length})
                    </span>
                    <span className={styles.sectionMeta}>
                      ≥ 1.00 shift · ≥ 2.00 major
                    </span>
                  </div>
                  <p className={styles.itemSubtext}>
                    Computed strictly from adjacent analyzed plies (White-relative
                    centipawns or mate shifts). Game results (*, 1-0, 0-1, 1/2-1/2) are
                    kept separate from engine evaluations.
                  </p>

                  {studioState.swings.length === 0 ? (
                    <p className={styles.itemSubtext}>
                      {analyzedCount < 2
                        ? 'Analyze adjacent positions or run Analyze Full Game to detect evaluation swings.'
                        : 'No shifts ≥ 1.00 pawns or mate transitions between adjacent analyzed plies.'}
                    </p>
                  ) : (
                    <div className={styles.listStack} data-testid="evaluation-swings-list">
                      {studioState.swings.map((swing) => {
                        const kindClass =
                          swing.kind === 'major_swing'
                            ? styles.swingMajor
                            : swing.kind === 'mate_change'
                              ? styles.swingMate
                              : styles.swingModerate;
                        const kindLabel =
                          swing.kind === 'major_swing'
                            ? 'Major Swing'
                            : swing.kind === 'mate_change'
                              ? 'Mate Shift'
                              : 'Moderate Shift';
                        return (
                          <button
                            key={swing.id}
                            type="button"
                            className={`${styles.swingCard} ${kindClass}`}
                            onClick={() =>
                              controllerRef.current?.goToMainPly(swing.toPly)
                            }
                          >
                            <div className={styles.itemCardHead}>
                              <span className={styles.itemTitle}>{kindLabel}</span>
                              <span className={styles.itemMono}>
                                {swing.beforeEval.label} → {swing.afterEval.label}
                              </span>
                            </div>
                            <span className={styles.itemSubtext}>
                              {swing.explanation}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className={styles.sectionBlock}>
                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      Ply-by-Ply Coverage ({studioState.plies.length} positions)
                    </span>
                    <span className={styles.sectionMeta}>
                      {studioState.activeBatchPly !== null
                        ? `Active: Ply ${studioState.activeBatchPly}`
                        : formatCompletionLabel(studioState.batchStatus)}
                    </span>
                  </div>

                  <div className={styles.plyTable} data-testid="ply-coverage-list">
                    {studioState.plies.map((plyRec) => {
                      const isActive =
                        !studioState.isViewingVariation &&
                        studioState.currentMainPly === plyRec.ply;
                      const statusClass =
                        plyRec.status === 'analyzed'
                          ? styles.plyStatusAnalyzed
                          : plyRec.status === 'failed'
                            ? styles.plyStatusFailed
                            : plyRec.status === 'interrupted'
                              ? styles.plyStatusInterrupted
                              : '';
                      return (
                        <button
                          key={plyRec.ply}
                          type="button"
                          className={`${styles.plyRow} ${
                            isActive ? styles.plyRowActive : ''
                          }`}
                          onClick={() =>
                            controllerRef.current?.goToMainPly(plyRec.ply)
                          }
                        >
                          <span className={styles.plyNum}>#{plyRec.ply}</span>
                          <span className={styles.plyMove}>
                            {plyRec.moveSanPlayed
                              ? `${plyRec.moveNumber}${
                                  plyRec.sideToMove === 'b' ? '.' : '...'
                                }${plyRec.moveSanPlayed}`
                              : 'Start Position'}
                          </span>
                          <span className={`${styles.plyStatusText} ${statusClass}`}>
                            {formatPlyStatusLabel(plyRec.status)}
                          </span>
                          <span className={styles.itemMono}>
                            {plyRec.snapshot ? plyRec.snapshot.whiteEval.label : '—'}
                          </span>
                          <span className={styles.itemMono}>
                            {plyRec.snapshot ? `D${plyRec.snapshot.depth}` : '—'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              </>
            )}

            {/* TAB 3: DIAGNOSTICS */}
            {activeTab === 'diagnostics' && (
              <>
                <section className={styles.sectionBlock}>
                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      Genuine Stage 3 Search Telemetry
                    </span>
                    <span className={styles.sectionMeta}>
                      {currentSnap ? `Req ${currentSnap.requestId}` : 'No search yet'}
                    </span>
                  </div>

                  {currentSnap ? (
                    <div className={styles.statsGrid} data-testid="studio-diagnostics-grid">
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>Completed Depth</span>
                        <span className={styles.statValue}>{currentSnap.depth}</span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>Search Status</span>
                        <span className={styles.statValue}>
                          {currentSnap.status}
                          {currentSnap.stoppedReason
                            ? ` (${currentSnap.stoppedReason})`
                            : ''}
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>White-Relative Eval</span>
                        <span className={styles.statValue}>
                          {currentSnap.whiteEval.label} ({currentSnap.whiteEval.summary})
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>Elapsed Time</span>
                        <span className={styles.statValue}>
                          {Math.round(currentSnap.elapsedMs)} ms
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>Main Nodes</span>
                        <span className={styles.statValue}>
                          {formatInteger(currentSnap.nodes)}
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>Quiescence Nodes</span>
                        <span className={styles.statValue}>
                          {formatInteger(currentSnap.qNodes)}
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>Total Nodes</span>
                        <span className={styles.statValue}>
                          {formatInteger(currentSnap.totalNodes)}
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>Throughput (NPS)</span>
                        <span className={styles.statValue}>
                          {formatInteger(currentSnap.nodesPerSecond)}
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>TT Hits / Cutoffs</span>
                        <span className={styles.statValue}>
                          {formatInteger(currentSnap.ttHits)} /{' '}
                          {formatInteger(currentSnap.ttCutoffs)}
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>TT Stores / Collisions</span>
                        <span className={styles.statValue}>
                          {formatInteger(currentSnap.ttStores)} /{' '}
                          {formatInteger(currentSnap.ttCollisions)}
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>Beta Cutoffs</span>
                        <span className={styles.statValue}>
                          {formatInteger(currentSnap.betaCutoffs)}
                        </span>
                      </div>
                      <div className={styles.statItem}>
                        <span className={styles.statKey}>Board FEN</span>
                        <span className={styles.statValue} style={{fontSize: 10.5, wordBreak: 'break-all'}}>
                          {studioState.currentBoardFen}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className={styles.itemSubtext}>
                      Analyze the current position to inspect Stage 3 search depth, node
                      counts, transposition-table hits, cutoffs, and raw PV data.
                    </p>
                  )}
                </section>

                <section className={styles.sectionBlock}>
                  <span className={styles.sectionLabel}>How These Diagnostics Work</span>
                  <div className={styles.listStack}>
                    {DIAGNOSTIC_METRIC_GUIDE.map((item) => (
                      <div key={item.key} className={styles.itemCard}>
                        <span className={styles.itemTitle}>{item.label}</span>
                        <p className={styles.itemSubtext}>{item.description}</p>
                      </div>
                    ))}
                  </div>
                </section>

                <section className={styles.honestyBox} data-testid="unsupported-diagnostics-box">
                  <span className={styles.sectionLabel}>
                    Not Supported by Current Engine
                  </span>
                  <ul className={styles.honestyList}>
                    {UNSUPPORTED_DIAGNOSTICS_LIST.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </section>
              </>
            )}

            {/* TAB 4: SAVED & EXPORT */}
            {activeTab === 'saved' && (
              <>
                <section className={styles.sectionBlock}>
                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      Export Current Analysis
                    </span>
                    <span className={styles.sectionMeta}>
                      {analyzedCount}/{playableTotal} playable analyzed ·{' '}
                      {formatCompletionLabel(studioState.batchStatus)}
                    </span>
                  </div>

                  <p className={styles.itemSubtext}>
                    Exports preserve exact coverage status and White-relative evaluations.
                    Original Game Library records remain untouched.
                  </p>

                  <div className={styles.actionRowWrap}>
                    <button
                      type="button"
                      className={styles.primaryBtn}
                      onClick={handleSaveAnalysisSession}
                      data-testid="studio-save-session-btn"
                    >
                      <Save size={13} aria-hidden="true" />
                      <span>Save Analysis Session</span>
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={handleExportJson}
                      data-testid="studio-export-json-btn"
                    >
                      <FileCode2 size={13} aria-hidden="true" />
                      <span>Export JSON</span>
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={handleExportAnnotatedPgn}
                      data-testid="studio-export-pgn-btn"
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>Annotated PGN</span>
                    </button>
                  </div>
                </section>

                <section className={styles.sectionBlock}>
                  <div className={styles.sectionHead}>
                    <span className={styles.sectionLabel}>
                      Saved Analysis Sessions ({savedSessions.length})
                    </span>
                    <span className={styles.sectionMeta}>Separate storage</span>
                  </div>

                  {savedSessions.length === 0 ? (
                    <p className={styles.itemSubtext}>
                      No analysis sessions saved yet. Click Save Analysis Session to store
                      partial, interrupted, or completed analysis separately from your Game
                      Library.
                    </p>
                  ) : (
                    <div className={styles.listStack} data-testid="saved-analysis-sessions-list">
                      {savedSessions.map((rec) => (
                        <div
                          key={rec.sessionId}
                          className={`${styles.itemCard} ${
                            rec.sessionId === studioState.sessionId
                              ? styles.itemCardActive
                              : ''
                          }`}
                        >
                          <div className={styles.itemCardHead}>
                            <span className={styles.itemTitle}>{rec.source.title}</span>
                            <span className={styles.itemMono}>
                              {rec.analyzedPlyCount}/{rec.totalPositions} ·{' '}
                              {formatCompletionLabel(rec.completionStatus)}
                            </span>
                          </div>
                          <div className={styles.itemCardHead}>
                            <span className={styles.itemSubtext}>
                              {new Date(rec.updatedAt).toLocaleString()} · {rec.savedVariations.length} var
                            </span>
                            <div className={styles.actionRowWrap}>
                              <button
                                type="button"
                                className={styles.smallLinkBtn}
                                onClick={() => handleRestoreSession(rec)}
                                data-testid={`load-analysis-session-${rec.sessionId}`}
                              >
                                Load
                              </button>
                              <button
                                type="button"
                                className={styles.smallLinkBtn}
                                onClick={() => handleDeleteSession(rec.sessionId)}
                                aria-label={`Delete analysis session ${rec.source.title}`}
                              >
                                <Trash2 size={11} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
