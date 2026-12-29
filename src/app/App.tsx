import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  PositionAnalysisController,
  type PositionAnalysisState,
} from '../chess/analysis';
import {EngineManagerController} from '../chess/engineManager';
import {GameController} from '../chess/game/GameController';
import {
  HumanVsEngineController,
  type HumanVsEngineState,
  type PlayMode,
  type SearchLimitPresetId,
} from '../chess/game/humanVsEngine';
import {STARTING_FEN, parseFenComponents} from '../chess/notation/FenService';
import {
  batchImportSavedGames,
  loadPreferences,
  loadSavedGames,
  persistSavedGames,
  savePreferences,
  updateSavedGameMetadata,
  upsertSavedGame,
} from '../chess/storage/localStorageService';
import type {
  BoardOrientation,
  ClaimableDrawReason,
  GameMetadata,
  GameSnapshot,
  MoveRecord,
  PieceColor,
  PromotionPieceType,
  SavedGameRecord,
  SquareName,
  StudioPreferences,
} from '../chess/types/chess.types';
import {ChessBoard} from '../components/chessboard/ChessBoard';
import {EnginePanel} from '../components/game/EnginePanel';
import {EvaluationBar} from '../components/game/EvaluationBar';
import {GameControls} from '../components/game/GameControls';
import {GameInfoPanel} from '../components/game/GameInfoPanel';
import {GameStatus} from '../components/game/GameStatus';
import {MoveHistory} from '../components/game/MoveHistory';
import {PlayerStrip} from '../components/game/PlayerStrip';
import {PositionPanel} from '../components/game/PositionPanel';
import {AppLayout} from '../components/layout/AppLayout';
import type {StudioSectionId} from '../components/layout/Sidebar';
import {
  AnalysisStudioView,
  type ActivePlaySnapshotPayload,
  type AnalysisStudioLoadRequest,
} from '../components/views/AnalysisStudioView';
import {ArenaView} from '../components/views/ArenaView';
import {EngineManagerView} from '../components/views/EngineManagerView';
import {GameLibraryView} from '../components/views/GameLibraryView';
import {OpeningsView} from '../components/views/OpeningsView';
import {PlaceholderView} from '../components/views/PlaceholderView';
import {SettingsView} from '../components/views/SettingsView';
import {playChessSound} from '../utils/sound';
import './App.css';

type RightPanelTab = 'engine' | 'moves' | 'position' | 'info';

interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  secondaryLabel?: string;
  onConfirm: () => void;
  onSecondary?: () => void;
}

export function App() {
  const [preferences, setPreferences] = useState<StudioPreferences>(() =>
    loadPreferences(),
  );
  const [savedGames, setSavedGames] = useState<SavedGameRecord[]>(() =>
    loadSavedGames(),
  );
  const [activeSection, setActiveSection] = useState<StudioSectionId>('play');
  const [activeTab, setActiveTab] = useState<RightPanelTab>('engine');
  const [activeReviewGame, setActiveReviewGame] = useState<SavedGameRecord | null>(
    null,
  );
  const [studioLoadRequest, setStudioLoadRequest] =
    useState<AnalysisStudioLoadRequest | null>(null);
  const studioRequestSeqRef = useRef(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const soundEnabledRef = useRef<boolean>(preferences.soundEnabled);
  const savedGamesRef = useRef<SavedGameRecord[]>(savedGames);

  useEffect(() => {
    soundEnabledRef.current = preferences.soundEnabled;
  }, [preferences.soundEnabled]);

  useEffect(() => {
    savedGamesRef.current = savedGames;
  }, [savedGames]);

  const controller = useMemo(
    () =>
      new GameController({
        orientation: preferences.defaultOrientation,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [engineManager, setEngineManager] = useState<EngineManagerController>(
    () => new EngineManagerController(),
  );
  const initialEngineManagerRef = useRef<EngineManagerController | null>(engineManager);

  useEffect(() => {
    const active = initialEngineManagerRef.current ?? new EngineManagerController();
    initialEngineManagerRef.current = null;
    setEngineManager(active);
    return () => {
      void active.dispose();
    };
  }, []);

  const [snapshot, setSnapshot] = useState<GameSnapshot>(() =>
    controller.getSnapshot(),
  );

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  const saveRecordSafely = useCallback(
    (record: SavedGameRecord, silentOnDuplicate = false): boolean => {
      const result = upsertSavedGame(savedGamesRef.current, record);
      if (result.duplicate) {
        if (!silentOnDuplicate) {
          showToast('This exact game is already saved in your library');
        }
        return false;
      }
      savedGamesRef.current = result.games;
      setSavedGames(result.games);
      persistSavedGames(result.games);
      showToast(`Saved "${record.title}" to Game Library`);
      return true;
    },
    [showToast],
  );

  const playMoveAudio = useCallback(
    (move: MoveRecord) => {
      const nextStatus = controller.getSnapshot().status;
      if (nextStatus.isCheckmate || nextStatus.isDraw) {
        playChessSound('gameEnd', soundEnabledRef.current);
      } else if (move.isCheck) {
        playChessSound('check', soundEnabledRef.current);
      } else if (move.promotion) {
        playChessSound('promotion', soundEnabledRef.current);
      } else if (move.isCastleKingside || move.isCastleQueenside) {
        playChessSound('castle', soundEnabledRef.current);
      } else if (move.isCapture) {
        playChessSound('capture', soundEnabledRef.current);
      } else {
        playChessSound('move', soundEnabledRef.current);
      }
    },
    [controller],
  );

  const matchControllerRef = useRef<HumanVsEngineController | null>(null);
  const analysisControllerRef = useRef<PositionAnalysisController | null>(null);

  const [engineState, setEngineState] = useState<HumanVsEngineState>(() => {
    const temp = new HumanVsEngineController({
      gameController: controller,
      initialMode: 'human_vs_engine',
      initialHumanColor: preferences.defaultOrientation === 'black' ? 'b' : 'w',
    });
    const initial = temp.getState();
    temp.dispose();
    return initial;
  });

  const [analysisState, setAnalysisState] = useState<PositionAnalysisState>(() => {
    const temp = new PositionAnalysisController({
      gameController: controller,
    });
    const initial = temp.getState();
    temp.dispose();
    return initial;
  });

  useEffect(() => {
    const unsubscribeGame = controller.subscribe((next) => {
      setSnapshot(next);
    });

    const analysisInstance = new PositionAnalysisController({
      gameController: controller,
    });
    analysisControllerRef.current = analysisInstance;
    setAnalysisState(analysisInstance.getState());

    const unsubscribeAnalysis = analysisInstance.subscribe((next) => {
      setAnalysisState(next);
    });
    void analysisInstance.initialize();

    const instance = new HumanVsEngineController({
      gameController: controller,
      initialMode: 'human_vs_engine',
      initialHumanColor: preferences.defaultOrientation === 'black' ? 'b' : 'w',
      onMoveExecuted: (move) => {
        playMoveAudio(move);
      },
      onGameFinished: () => {
        const currentMode = matchControllerRef.current?.getState().mode ?? 'human_vs_engine';
        const currentHumanColor = matchControllerRef.current?.getState().humanColor;
        const record = controller.createSavedGameRecord(undefined, {
          gameMode: currentMode,
          humanColor: currentMode === 'human_vs_engine' ? currentHumanColor : undefined,
        });
        saveRecordSafely(record, true);
      },
      onSearchIteration: (info) => {
        analysisInstance.ingestGameplayIteration(info);
      },
      onSearchComplete: (info) => {
        analysisInstance.ingestGameplayDiagnostics(info);
      },
    });
    matchControllerRef.current = instance;
    setEngineState(instance.getState());

    const unsubscribeEngine = instance.subscribe((next) => {
      setEngineState(next);
    });
    void instance.initialize();

    return () => {
      unsubscribeGame();
      unsubscribeEngine();
      unsubscribeAnalysis();
      instance.dispose();
      analysisInstance.dispose();
      if (matchControllerRef.current === instance) {
        matchControllerRef.current = null;
      }
      if (analysisControllerRef.current === analysisInstance) {
        analysisControllerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const handleUpdatePreferences = useCallback(
    (partial: Partial<StudioPreferences>) => {
      setPreferences((current) => {
        const next = {...current, ...partial};
        savePreferences(next);
        return next;
      });
    },
    [],
  );

  const handleApplyOrientation = useCallback(
    (orientation: BoardOrientation) => {
      controller.setOrientation(orientation);
    },
    [controller],
  );

  const handleAttemptMove = useCallback(
    (
      from: SquareName,
      to: SquareName,
      promotion?: PromotionPieceType,
    ): boolean => {
      const moved = matchControllerRef.current?.attemptHumanMove(from, to, promotion) ?? false;
      if (!moved) {
        playChessSound('illegal', preferences.soundEnabled);
        return false;
      }
      return true;
    },
    [preferences.soundEnabled],
  );

  const getLegalMovesForSquare = useCallback(
    (square: SquareName) => controller.getLegalMoves(square),
    [controller],
  );

  const isPromotionMove = useCallback(
    (from: SquareName, to: SquareName) => controller.isPromotionMove(from, to),
    [controller],
  );

  const handleImportFen = useCallback(
    (fen: string) => {
      const res = controller.loadFen(fen);
      if (res.success) {
        setActiveReviewGame(null);
        matchControllerRef.current?.notifyExternalPositionChange();
      }
      return res;
    },
    [controller],
  );

  const handleImportPgn = useCallback(
    (pgn: string) => {
      const res = controller.loadPgn(pgn);
      if (res.success) {
        setActiveReviewGame(null);
        matchControllerRef.current?.notifyExternalPositionChange();
      }
      return res;
    },
    [controller],
  );

  const handleUpdateMetadata = useCallback(
    (partial: Partial<GameMetadata>) => {
      if (matchControllerRef.current?.getState().isReviewMode) {
        return;
      }
      controller.updateMetadata(partial);
    },
    [controller],
  );

  const handleSaveCurrentGame = useCallback(() => {
    const mcState = matchControllerRef.current?.getState();
    const record = controller.createSavedGameRecord(undefined, {
      gameMode: mcState?.isReviewMode
        ? activeReviewGame?.gameMode ?? 'imported'
        : mcState?.mode ?? 'human_vs_engine',
      humanColor:
        !mcState?.isReviewMode && mcState?.mode === 'human_vs_engine'
          ? mcState.humanColor
          : activeReviewGame?.humanColor,
    });
    saveRecordSafely(record, false);
  }, [activeReviewGame, controller, saveRecordSafely]);

  const handleLoadSavedGame = useCallback(
    (saved: SavedGameRecord) => {
      const result = controller.loadSavedGame(saved);
      if (!result.success) {
        showToast(result.error ?? 'Failed to load saved game');
        return;
      }
      controller.setOrientation(
        saved.humanColor === 'b'
          ? 'black'
          : saved.humanColor === 'w'
            ? 'white'
            : preferences.defaultOrientation,
      );
      analysisControllerRef.current?.resetForNewGame(saved.startingFen);
      matchControllerRef.current?.enterReviewMode();
      setActiveReviewGame(saved);
      setActiveSection('play');
      setActiveTab('moves');
      showToast(`Reviewing "${saved.title}" (read-only replay)`);
    },
    [controller, preferences.defaultOrientation, showToast],
  );

  const handleUpdateSavedGameMetadata = useCallback(
    (id: string, patch: {title?: string; metadata?: Partial<GameMetadata>}) => {
      const updated = updateSavedGameMetadata(savedGamesRef.current, id, patch);
      if (!updated.updatedRecord) {
        return false;
      }
      savedGamesRef.current = updated.games;
      setSavedGames(updated.games);
      persistSavedGames(updated.games);

      if (activeReviewGame?.id === id) {
        setActiveReviewGame(updated.updatedRecord);
        controller.updateMetadata(updated.updatedRecord.metadata);
      }
      return true;
    },
    [activeReviewGame?.id, controller],
  );

  const handleImportSavedGames = useCallback(
    (records: SavedGameRecord[], options?: {allowDuplicates?: boolean}) => {
      const res = batchImportSavedGames(savedGamesRef.current, records, options);
      savedGamesRef.current = res.games;
      setSavedGames(res.games);
      persistSavedGames(res.games);
      return {
        addedCount: res.added.length,
        skippedCount: res.skippedDuplicates.length,
      };
    },
    [],
  );

  const handleDeleteSavedGame = useCallback(
    (id: string) => {
      const next = savedGamesRef.current.filter((item) => item.id !== id);
      savedGamesRef.current = next;
      setSavedGames(next);
      persistSavedGames(next);
      setActiveReviewGame((prev) => (prev?.id === id ? null : prev));
      showToast('Game removed from library');
    },
    [showToast],
  );

  /** Guard destructive actions when an active game has moves that would be lost. */
  const confirmIfActiveProgress = useCallback(
    (title: string, message: string, proceedLabel: string, action: () => void) => {
      const snap = controller.getSnapshot();
      const eng = matchControllerRef.current?.getState();
      if (
        snap.totalPlies > 0 &&
        eng &&
        !eng.isReviewMode &&
        !eng.isEffectiveGameOver
      ) {
        setConfirmDialog({
          title,
          message,
          confirmLabel: proceedLabel,
          secondaryLabel: 'Save & Continue',
          onConfirm: () => {
            setConfirmDialog(null);
            action();
          },
          onSecondary: () => {
            saveRecordSafely(controller.createSavedGameRecord(), true);
            setConfirmDialog(null);
            action();
          },
        });
        return;
      }
      action();
    },
    [controller, saveRecordSafely],
  );

  const handleRestart = useCallback(() => {
    confirmIfActiveProgress(
      'Restart game?',
      'Restarting clears the current move history back to the starting position.',
      'Restart',
      () => {
        analysisControllerRef.current?.resetForNewGame(
          controller.getSnapshot().startingFen,
        );
        matchControllerRef.current?.restartMatch();
        showToast('Game restarted');
      },
    );
  }, [confirmIfActiveProgress, controller, showToast]);

  const handleNewGame = useCallback(() => {
    confirmIfActiveProgress(
      'Start a new game?',
      'Your current game is still in progress. Save it to your Game Library or discard it to begin a new game.',
      'Discard & Start',
      () => {
        const mc = matchControllerRef.current;
        if (!mc) return;
        setActiveReviewGame(null);
        analysisControllerRef.current?.resetForNewGame(STARTING_FEN);
        mc.startNewMatch();
        showToast(
          mc.getState().mode === 'human_vs_engine'
            ? 'New match vs FIREBRAND started'
            : 'New Free Play game started',
        );
      },
    );
  }, [confirmIfActiveProgress, showToast]);

  const handleSwitchMode = useCallback(
    (mode: PlayMode) => {
      const mc = matchControllerRef.current;
      if (!mc || mode === mc.getState().mode) return;
      analysisControllerRef.current?.notifyModeSwitch();
      mc.switchMode(mode);
      showToast(
        mode === 'human_vs_engine'
          ? 'Switched to Human vs FIREBRAND'
          : 'Switched to Free Play (no engine)',
      );
    },
    [showToast],
  );

  const handleChangeHumanColor = useCallback(
    (color: PieceColor) => {
      const mc = matchControllerRef.current;
      if (!mc || color === mc.getState().humanColor) return;
      confirmIfActiveProgress(
        'Switch side?',
        'Changing sides starts a new turn order from the current position.',
        'Switch Side',
        () => {
          mc.setHumanColor(color);
          showToast(
            color === 'w'
              ? 'Playing as White (you move first)'
              : 'Playing as Black (FIREBRAND opens)',
          );
        },
      );
    },
    [confirmIfActiveProgress, showToast],
  );

  const handleApplyPreset = useCallback(
    (presetId: Exclude<SearchLimitPresetId, 'custom'>) => {
      matchControllerRef.current?.applyPreset(presetId);
    },
    [],
  );

  const handleUpdateCustomConfig = useCallback(
    (config: {maxDepth?: number; maxTimeMs?: number; maxNodes?: number}) => {
      const mc = matchControllerRef.current;
      if (!mc) return {ok: false as const, error: 'Engine session unavailable.'};
      const res = mc.updateSearchConfig(config, 'custom');
      if (res.ok) {
        showToast('Search limits updated');
      }
      return res;
    },
    [showToast],
  );

  const handleStopSearch = useCallback(() => {
    matchControllerRef.current?.stopEngineSearch();
    showToast('Engine search stopped');
  }, [showToast]);

  const handleRetryEngineMove = useCallback(() => {
    matchControllerRef.current?.retryEngineMove();
  }, []);

  const handleResign = useCallback(() => {
    if (!engineState.canResign) return;
    setConfirmDialog({
      title: 'Resign current game?',
      message: 'This records a loss and ends the game immediately.',
      confirmLabel: 'Resign',
      onConfirm: () => {
        setConfirmDialog(null);
        if (matchControllerRef.current?.resign()) {
          playChessSound('gameEnd', preferences.soundEnabled);
          showToast('Game ended by resignation');
        }
      },
    });
  }, [engineState.canResign, preferences.soundEnabled, showToast]);

  const handleOfferDraw = useCallback(() => {
    const result = matchControllerRef.current?.offerDraw();
    if (!result) return;
    if (result.outcome === 'claimable') {
      showToast(result.message);
      return;
    }
    if (result.outcome === 'mutual_confirmation_required') {
      setConfirmDialog({
        title: 'Agree to a draw?',
        message: result.message,
        confirmLabel: 'Record Draw',
        onConfirm: () => {
          setConfirmDialog(null);
          if (matchControllerRef.current?.agreeDraw()) {
            playChessSound('gameEnd', preferences.soundEnabled);
            showToast('Draw recorded by mutual agreement');
          }
        },
      });
      return;
    }
    showToast(result.message);
  }, [preferences.soundEnabled, showToast]);

  const handleClaimDraw = useCallback(
    (reason: ClaimableDrawReason) => {
      const res = matchControllerRef.current?.claimDraw(reason);
      if (!res) return;
      if (res.success) {
        playChessSound('gameEnd', preferences.soundEnabled);
        showToast(
          res.reason === 'threefold'
            ? 'Draw claimed by threefold repetition'
            : 'Draw claimed by the fifty-move rule',
        );
      } else if (res.error) {
        showToast(res.error);
      }
    },
    [preferences.soundEnabled, showToast],
  );

  const handleAnalyzePosition = useCallback(() => {
    void analysisControllerRef.current?.analyzeCurrentPosition();
  }, []);

  const handleStopAnalysis = useCallback(() => {
    analysisControllerRef.current?.stopAnalysis();
    showToast('Position analysis stopped');
  }, [showToast]);

  const handleSelectSection = useCallback((section: StudioSectionId) => {
    setActiveSection(section);
  }, []);

  const getActivePlaySnapshot = useCallback((): ActivePlaySnapshotPayload => {
    const snap = controller.getSnapshot();
    const title = activeReviewGame
      ? activeReviewGame.title
      : snap.totalPlies > 0
        ? `${snap.metadata.white} vs ${snap.metadata.black}`
        : 'Current Play Position';
    return {
      title,
      startingFen: snap.startingFen,
      movesSan: snap.moves.map((m) => m.san),
      metadata: snap.metadata,
      result: snap.status.result,
      currentPly: snap.currentPly,
      termination: snap.termination,
    };
  }, [activeReviewGame, controller]);

  // Keyboard shortcuts for fast navigation when focus is not inside a form field.
  useEffect(() => {
    if (activeSection !== 'play') return;

    const handleKeyDown = (event: KeyboardEvent) => {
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

      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        controller.undo();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        controller.redo();
      } else if (event.key === 'Home') {
        event.preventDefault();
        controller.goToStart();
      } else if (event.key === 'End') {
        event.preventDefault();
        controller.goToEnd();
      } else if (event.key.toLowerCase() === 'f' && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        controller.flipBoard();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeSection, controller]);

  const startingSide =
    parseFenComponents(snapshot.startingFen)?.activeColor ?? 'w';

  const topColor = snapshot.orientation === 'white' ? 'b' : 'w';
  const bottomColor = snapshot.orientation === 'white' ? 'w' : 'b';

  const whiteAdvantage =
    snapshot.captured.materialDelta > 0 ? snapshot.captured.materialDelta : 0;
  const blackAdvantage =
    snapshot.captured.materialDelta < 0
      ? Math.abs(snapshot.captured.materialDelta)
      : 0;

  const isVsEngine = engineState.mode === 'human_vs_engine' && !engineState.isReviewMode;
  const boardLocked =
    engineState.isReviewMode ||
    engineState.isEffectiveGameOver ||
    engineState.isViewingHistory ||
    (isVsEngine && !engineState.isHumanTurn);

  const showBoardWorkspace = activeSection === 'play';
  const effectiveTab: RightPanelTab = activeTab;

  return (
    <AppLayout
      activeSection={activeSection}
      onSelectSection={handleSelectSection}
    >
      {showBoardWorkspace && (
        <div className="workspaceGrid">
          <section className="boardColumn" aria-label="Chessboard area">
            <div className="boardFrameWrap">
              {engineState.isReviewMode && activeReviewGame && (
                <div className="boardStageAlign">
                  <div className="reviewBanner" role="region" aria-label="Saved game review bar">
                    <div className="reviewBannerCopy">
                      <span className="reviewBannerTitle">
                        Reviewing: {activeReviewGame.title}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>Read-only replay</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        Ply {snapshot.currentPly} / {snapshot.totalPlies}
                      </span>
                    </div>
                    <div className="reviewBannerActions">
                      <button
                        type="button"
                        className="reviewBannerBtn"
                        onClick={() => {
                          studioRequestSeqRef.current += 1;
                          setStudioLoadRequest({
                            id: studioRequestSeqRef.current,
                            game: activeReviewGame,
                            initialPly: snapshot.currentPly,
                            autoAnalyzeCurrentPly: true,
                          });
                          setActiveSection('analysis');
                        }}
                      >
                        Analyze Ply
                      </button>
                      <button
                        type="button"
                        className="reviewBannerBtn"
                        onClick={() => setActiveSection('library')}
                      >
                        Library
                      </button>
                      <button
                        type="button"
                        className="reviewBannerBtn"
                        onClick={handleNewGame}
                      >
                        New Match
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <div className="boardStageAlign">
                <PlayerStrip
                  name={
                    topColor === 'w'
                      ? snapshot.metadata.white
                      : snapshot.metadata.black
                  }
                  badge={
                    isVsEngine && engineState.engineColor === topColor
                      ? 'Engine'
                      : undefined
                  }
                  isThinking={
                    isVsEngine &&
                    engineState.engineColor === topColor &&
                    engineState.isEngineThinking
                  }
                  color={topColor}
                  isSideToMove={snapshot.sideToMove === topColor}
                  isGameOver={engineState.isEffectiveGameOver}
                  capturedOpponentPieces={
                    topColor === 'w'
                      ? snapshot.captured.whiteCaptured
                      : snapshot.captured.blackCaptured
                  }
                  materialAdvantage={topColor === 'w' ? whiteAdvantage : blackAdvantage}
                />
              </div>

              <div className="boardStageRow">
                <EvaluationBar
                  evaluation={analysisState.barEvaluation}
                  orientation={snapshot.orientation}
                  isSearching={
                    analysisState.isAnalyzing || engineState.isEngineThinking
                  }
                  depth={analysisState.barEvaluationDepth}
                  isFromPriorMove={analysisState.barEvaluationIsFromPriorMove}
                />

                <ChessBoard
                  board={snapshot.board}
                  sideToMove={snapshot.sideToMove}
                  orientation={snapshot.orientation}
                  isGameOver={engineState.isEffectiveGameOver}
                  interactionDisabled={boardLocked}
                  lastMove={snapshot.lastMove}
                  checkedKingSquare={snapshot.checkedKingSquare}
                  showCoordinates={preferences.showCoordinates}
                  highlightLegalMoves={preferences.highlightLegalMoves}
                  highlightLastMove={preferences.highlightLastMove}
                  boardTheme={preferences.boardTheme}
                  getLegalMovesForSquare={getLegalMovesForSquare}
                  isPromotionMove={isPromotionMove}
                  onAttemptMove={handleAttemptMove}
                />
              </div>

              <div className="boardStageAlign">
                <PlayerStrip
                  name={
                    bottomColor === 'w'
                      ? snapshot.metadata.white
                      : snapshot.metadata.black
                  }
                  badge={
                    isVsEngine && engineState.engineColor === bottomColor
                      ? 'Engine'
                      : undefined
                  }
                  isThinking={
                    isVsEngine &&
                    engineState.engineColor === bottomColor &&
                    engineState.isEngineThinking
                  }
                  color={bottomColor}
                  isSideToMove={snapshot.sideToMove === bottomColor}
                  isGameOver={engineState.isEffectiveGameOver}
                  capturedOpponentPieces={
                    bottomColor === 'w'
                      ? snapshot.captured.whiteCaptured
                      : snapshot.captured.blackCaptured
                  }
                  materialAdvantage={
                    bottomColor === 'w' ? whiteAdvantage : blackAdvantage
                  }
                />
              </div>

              <div className="boardStageAlign">
                <GameStatus
                  status={snapshot.status}
                  currentPly={snapshot.currentPly}
                  totalPlies={snapshot.totalPlies}
                  isEngineThinking={engineState.isEngineThinking}
                  isEffectiveGameOver={engineState.isEffectiveGameOver}
                  claimableDrawReasons={
                    !engineState.isReviewMode
                      ? engineState.drawClassification.claimableReasons
                      : []
                  }
                  onClaimDraw={handleClaimDraw}
                />
              </div>

              <div className="boardStageAlign">
                <GameControls
                  canUndo={snapshot.canUndo}
                  canRedo={snapshot.canRedo}
                  hasMoves={snapshot.totalPlies > 0}
                  isReviewMode={engineState.isReviewMode}
                  canStopSearch={
                    engineState.canStopSearch || analysisState.canStopAnalysis
                  }
                  canOfferDraw={engineState.canOfferDraw}
                  canResign={engineState.canResign}
                  onGoToStart={() => controller.goToStart()}
                  onUndo={() => controller.undo()}
                  onRedo={() => controller.redo()}
                  onGoToEnd={() => controller.goToEnd()}
                  onFlipBoard={() => controller.flipBoard()}
                  onRestart={handleRestart}
                  onNewGame={handleNewGame}
                  onSaveGame={handleSaveCurrentGame}
                  onStopSearch={
                    analysisState.canStopAnalysis ? handleStopAnalysis : handleStopSearch
                  }
                  onOfferDraw={handleOfferDraw}
                  onResign={handleResign}
                />
              </div>
            </div>
          </section>

          <aside className="rightPanel" aria-label="Game details, engine, and notation">
            <div className="panelTabs" role="tablist" aria-label="Panel view">
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'engine'}
                className={`panelTab ${effectiveTab === 'engine' ? 'panelTabActive' : ''}`}
                onClick={() => setActiveTab('engine')}
              >
                Engine
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'moves'}
                className={`panelTab ${effectiveTab === 'moves' ? 'panelTabActive' : ''}`}
                onClick={() => setActiveTab('moves')}
              >
                Moves
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'position'}
                className={`panelTab ${effectiveTab === 'position' ? 'panelTabActive' : ''}`}
                onClick={() => setActiveTab('position')}
              >
                Position
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'info'}
                className={`panelTab ${effectiveTab === 'info' ? 'panelTabActive' : ''}`}
                onClick={() => setActiveTab('info')}
              >
                Info
              </button>
            </div>

            <div className="panelBody" role="tabpanel">
              {effectiveTab === 'engine' && (
                <EnginePanel
                  engineState={engineState}
                  analysisState={analysisState}
                  currentFen={snapshot.fen}
                  currentPly={snapshot.currentPly}
                  totalPlies={snapshot.totalPlies}
                  currentMoveNumber={snapshot.fenComponents.fullMoveNumber}
                  orientation={snapshot.orientation}
                  onSwitchMode={handleSwitchMode}
                  onChangeHumanColor={handleChangeHumanColor}
                  onApplyPreset={handleApplyPreset}
                  onUpdateCustomConfig={handleUpdateCustomConfig}
                  onStartNewMatch={handleNewGame}
                  onStopSearch={handleStopSearch}
                  onRetryEngineMove={handleRetryEngineMove}
                  onAnalyzePosition={handleAnalyzePosition}
                  onStopAnalysis={handleStopAnalysis}
                  onReturnToLatest={() => controller.goToEnd()}
                  onSelectPly={(ply) => controller.goToPly(ply)}
                />
              )}

              {effectiveTab === 'moves' && (
                <MoveHistory
                  moves={snapshot.moves}
                  currentPly={snapshot.currentPly}
                  status={snapshot.status}
                  isCustomStart={snapshot.isCustomStart}
                  startingSide={startingSide}
                  commentsByPly={snapshot.commentsByPly}
                  onSelectPly={(ply) => controller.goToPly(ply)}
                />
              )}

              {effectiveTab === 'position' && (
                <PositionPanel
                  fen={snapshot.fen}
                  pgn={snapshot.pgn}
                  metadata={snapshot.metadata}
                  onImportFen={handleImportFen}
                  onImportPgn={handleImportPgn}
                  onNotify={showToast}
                />
              )}

              {effectiveTab === 'info' && (
                <GameInfoPanel
                  metadata={snapshot.metadata}
                  fenComponents={snapshot.fenComponents}
                  status={snapshot.status}
                  captured={snapshot.captured}
                  legalMoveCount={snapshot.legalMoveCount}
                  isCustomStart={snapshot.isCustomStart}
                  isReviewMode={engineState.isReviewMode}
                  termination={snapshot.termination}
                  extraHeaders={snapshot.extraHeaders}
                  onUpdateMetadata={handleUpdateMetadata}
                />
              )}
            </div>
          </aside>
        </div>
      )}

      {activeSection === 'analysis' && (
        <AnalysisStudioView
          preferences={preferences}
          savedGames={savedGames}
          getActivePlaySnapshot={getActivePlaySnapshot}
          initialLoadRequest={studioLoadRequest}
          onNotify={showToast}
        />
      )}

      {activeSection === 'arena' && (
        <ArenaView
          preferences={preferences}
          engineManager={engineManager}
          onOpenEngineManager={() => setActiveSection('engines')}
          onSaveArenaGameToLibrary={(record) => saveRecordSafely(record, false)}
          onReplayArenaGame={handleLoadSavedGame}
          onNotify={showToast}
        />
      )}

      {activeSection === 'engines' && (
        <EngineManagerView
          controller={engineManager}
          onOpenArena={() => setActiveSection('arena')}
          onOpenOpenings={() => setActiveSection('openings')}
          onNotify={showToast}
        />
      )}

      {activeSection === 'openings' && (
        <OpeningsView
          currentGameFen={snapshot.fen}
          onNotify={showToast}
          onReturnToPlay={() => setActiveSection('play')}
        />
      )}

      {activeSection === 'training' && (
        <PlaceholderView
          sectionName="Training"
          title="Tactical Training"
          lead="Interactive tactical drills and endgame exercises are reserved for a later stage."
          cardTitle="Planned scope"
          cardBody="Custom positions can be practiced manually on the Play board using FEN import."
          specs={[
            {
              key: 'Tactical suites',
              description:
                'Curated drill suites and automated grading are planned for a future stage.',
            },
          ]}
          onReturnToPlay={() => setActiveSection('play')}
        />
      )}

      {activeSection === 'library' && (
        <GameLibraryView
          games={savedGames}
          onSaveCurrentGame={handleSaveCurrentGame}
          onLoadGame={handleLoadSavedGame}
          onDeleteGame={handleDeleteSavedGame}
          onUpdateGameMetadata={handleUpdateSavedGameMetadata}
          onImportGames={handleImportSavedGames}
          onNotify={showToast}
        />
      )}

      {activeSection === 'settings' && (
        <SettingsView
          preferences={preferences}
          onUpdatePreferences={handleUpdatePreferences}
          onApplyOrientation={handleApplyOrientation}
        />
      )}

      {confirmDialog && (
        <div className="confirmBackdrop" role="dialog" aria-modal="true" aria-labelledby="fb-confirm-title">
          <div className="confirmDialog">
            <h2 id="fb-confirm-title" className="confirmTitle">
              {confirmDialog.title}
            </h2>
            <p className="confirmMessage">{confirmDialog.message}</p>
            <div className="confirmActions">
              <button
                type="button"
                className="confirmSecondaryBtn"
                onClick={() => setConfirmDialog(null)}
              >
                Cancel
              </button>
              {confirmDialog.secondaryLabel && confirmDialog.onSecondary && (
                <button
                  type="button"
                  className="confirmSecondaryBtn"
                  onClick={confirmDialog.onSecondary}
                >
                  {confirmDialog.secondaryLabel}
                </button>
              )}
              <button
                type="button"
                className="confirmPrimaryBtn"
                onClick={confirmDialog.onConfirm}
              >
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {toastMessage && (
        <div className="statusToast" role="status" aria-live="polite">
          {toastMessage}
        </div>
      )}
    </AppLayout>
  );
}

export default App;
