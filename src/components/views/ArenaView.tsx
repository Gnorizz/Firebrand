import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Cpu,
  Download,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  Trophy,
} from 'lucide-react';
import {
  ArenaEngineRegistry,
  ArenaMatchController,
  ArenaTournamentController,
  CURATED_OPENING_POSITIONS,
  FIREBRAND_ENGINE_ID,
  createArenaEngineInstanceFactory,
  createDefaultArenaProfiles,
  createSavedGameRecordFromArenaGame,
  deleteArenaMatchSummary,
  deleteArenaTournamentSummary,
  exportArenaGamesPgn,
  loadArenaMatchHistory,
  loadArenaTournamentHistory,
  loadCustomArenaProfiles,
  persistCustomArenaProfiles,
  saveArenaMatchSummary,
  saveArenaTournamentSummary,
  validateEngineProfileConfig,
  type ArenaGameState,
  type ArenaSideTelemetry,
  type EngineProfileConfig,
  type EngineRegistration,
  type MatchConfiguration,
  type MatchSessionState,
  type OpeningPositionSpec,
  type OpeningSourceKind,
  type PersistedArenaMatchSummary,
  type PersistedArenaTournamentSummary,
  type TimeControlConfig,
  type TournamentParticipant,
  type TournamentSessionState,
} from '../../chess/arena';
import type {EngineManagerController} from '../../chess/engineManager';
import type {BookSelectionPolicy} from '../../chess/book/bookPolicy';
import {getSharedOpeningBookManager} from '../../chess/book/openingBookManager';
import type {
  IntegrationScore,
  OpeningBookSearchConfig,
} from '../../chess/engine/integration';
import {ChessGame} from '../../chess/game/ChessGame';
import {STARTING_FEN, parseFenComponents, validateFenString} from '../../chess/notation/FenService';
import {parsePgnString, triggerPgnDownload} from '../../chess/notation/PgnService';
import type {
  BoardOrientation,
  PieceColor,
  SavedGameRecord,
  StudioPreferences,
} from '../../chess/types/chess.types';
import {ChessBoard} from '../chessboard/ChessBoard';
import {GameStatus} from '../game/GameStatus';
import {MoveHistory} from '../game/MoveHistory';
import {PlayerStrip} from '../game/PlayerStrip';
import {BenchmarkPanel} from './BenchmarkPanel';
import styles from './ArenaView.module.css';

type ArenaSubTab = 'match' | 'tournament' | 'benchmarks' | 'engines' | 'history';

interface ArenaViewProps {
  preferences: StudioPreferences;
  engineManager?: EngineManagerController;
  onOpenEngineManager?: () => void;
  onSaveArenaGameToLibrary: (record: SavedGameRecord) => boolean;
  onReplayArenaGame: (record: SavedGameRecord) => void;
  onNotify: (message: string) => void;
}

function formatClockMs(ms: number | null): string {
  if (ms === null) return '--:--';
  const clamped = Math.max(0, ms);
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (clamped < 10_000) {
    const tenths = Math.floor((clamped % 1000) / 100);
    return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function formatWhitePovScore(
  score: IntegrationScore | null,
  povColor: PieceColor,
): string {
  if (!score) return '—';
  const sign = povColor === 'w' ? 1 : -1;
  if (score.kind === 'mate') {
    const mateVal = score.moves * sign;
    return `${mateVal > 0 ? '+' : '-'}M${Math.abs(mateVal)}`;
  }
  const pawns = (score.value * sign) / 100;
  const formatted = pawns.toFixed(2);
  return pawns > 0 ? `+${formatted}` : formatted;
}

function formatCompactNum(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return Math.round(val).toLocaleString();
}

function buildInspectedPosition(
  game: ArenaGameState,
  inspectPly: number | null,
) {
  const total = game.moves.length;
  const targetPly =
    inspectPly === null ? total : Math.max(0, Math.min(inspectPly, total));

  if (targetPly === total) {
    return {
      board: game.snapshot.board,
      sideToMove: game.snapshot.sideToMove,
      lastMove: game.snapshot.lastMove,
      checkedKingSquare: game.snapshot.checkedKingSquare,
      captured: game.snapshot.captured,
      status: game.gameStatus,
      currentPly: total,
      isCustomStart: game.snapshot.isCustomStart,
      startingSide:
        parseFenComponents(game.opening.startingFen)?.activeColor ?? 'w',
    };
  }

  const replay = new ChessGame(game.opening.startingFen);
  let lastMove: {from: typeof game.moves[number]['from']; to: typeof game.moves[number]['to']} | null =
    null;
  for (let i = 0; i < targetPly; i += 1) {
    const mv = game.moves[i];
    if (!mv) break;
    replay.makeMove({from: mv.from, to: mv.to, promotion: mv.promotion});
    lastMove = {from: mv.from, to: mv.to};
  }
  return {
    board: replay.getBoard(),
    sideToMove: replay.getTurn(),
    lastMove,
    checkedKingSquare: replay.getCheckedKingSquare(),
    captured: replay.getCapturedSummary(),
    status: replay.getStatus(),
    currentPly: targetPly,
    isCustomStart: game.snapshot.isCustomStart,
    startingSide:
      parseFenComponents(game.opening.startingFen)?.activeColor ?? 'w',
  };
}

function SideTelemetryCard({
  label,
  telemetry,
  isTurn,
  isRunning,
}: {
  label: string;
  telemetry: ArenaSideTelemetry | null;
  isTurn: boolean;
  isRunning: boolean;
}) {
  return (
    <div
      className={`${styles.sideCard} ${isTurn && isRunning ? styles.sideCardActive : ''}`}
      data-testid={`arena-telemetry-${label.toLowerCase()}`}
    >
      <div className={styles.sideCardHead}>
        <span className={styles.sideCardTitle}>
          {label} · {telemetry?.profileLabel ?? 'Waiting'}
        </span>
        <span className={styles.sideScore}>
          {telemetry
            ? formatWhitePovScore(telemetry.score, telemetry.scoreSideToMove)
            : '—'}
        </span>
      </div>
      <div className={styles.sideMetaLine}>
        {telemetry
          ? `${telemetry.engineName} ${telemetry.engineVersion} · ${telemetry.status}`
          : 'No search completed yet'}
      </div>
      <div className={styles.sideStatsGrid}>
        <div className={styles.statPair}>
          <span className={styles.statKey}>Depth</span>
          <span className={styles.statVal}>{telemetry?.depth ?? '—'}</span>
        </div>
        <div className={styles.statPair}>
          <span className={styles.statKey}>Nodes</span>
          <span className={styles.statVal}>{formatCompactNum(telemetry?.totalNodes)}</span>
        </div>
        <div className={styles.statPair}>
          <span className={styles.statKey}>NPS</span>
          <span className={styles.statVal}>
            {formatCompactNum(telemetry?.nodesPerSecond)}
          </span>
        </div>
        <div className={styles.statPair}>
          <span className={styles.statKey}>Time</span>
          <span className={styles.statVal}>
            {telemetry ? `${Math.round(telemetry.elapsedMs)} ms` : '—'}
          </span>
        </div>
        <div className={styles.statPair}>
          <span className={styles.statKey}>TT Hits</span>
          <span className={styles.statVal}>{formatCompactNum(telemetry?.ttHits)}</span>
        </div>
        <div className={styles.statPair}>
          <span className={styles.statKey}>Cutoffs</span>
          <span className={styles.statVal}>{formatCompactNum(telemetry?.ttCutoffs)}</span>
        </div>
      </div>
      <div className={styles.pvStrip}>
        PV:{' '}
        {telemetry && telemetry.pvUci.length > 0
          ? telemetry.pvUci.slice(0, 8).join(' ')
          : '—'}
      </div>
      {telemetry && (telemetry.source === 'book' || telemetry.bookExitReason) && (
        <div className={styles.sideMetaLine}>
          {telemetry.source === 'book' && telemetry.bookInfo
            ? `Book: ${telemetry.bookInfo.eco} ${telemetry.bookInfo.openingName} · w=${telemetry.bookInfo.weight} (${telemetry.bookInfo.percentage}%) · alts=${telemetry.bookInfo.candidateCount}${telemetry.bookInfo.seedUsed !== undefined ? ` · seed=${telemetry.bookInfo.seedUsed}` : ''}`
            : `Book exit: ${telemetry.bookExitReason}${telemetry.bookDiagnostics?.seedUsed !== undefined ? ` · seed=${telemetry.bookDiagnostics.seedUsed}` : ''}${telemetry.bookDiagnostics?.rejectedBySafetyCount ? ` · rejected=${telemetry.bookDiagnostics.rejectedBySafetyCount}` : ''}`}
        </div>
      )}
    </div>
  );
}

function ArenaGameInspector({
  game,
  preferences,
  orientation,
  onFlipOrientation,
  onSaveToLibrary,
  onReplayInStudio,
  onNotify,
}: {
  game: ArenaGameState;
  preferences: StudioPreferences;
  orientation: BoardOrientation;
  onFlipOrientation: () => void;
  onSaveToLibrary: (record: SavedGameRecord) => boolean;
  onReplayInStudio: (record: SavedGameRecord) => void;
  onNotify: (message: string) => void;
}) {
  const [inspectPly, setInspectPly] = useState<number | null>(null);

  useEffect(() => {
    setInspectPly(null);
  }, [game.gameId]);

  const pos = useMemo(
    () => buildInspectedPosition(game, inspectPly),
    [game, inspectPly],
  );

  const topColor: PieceColor = orientation === 'white' ? 'b' : 'w';
  const bottomColor: PieceColor = orientation === 'white' ? 'w' : 'b';
  const whiteAdv =
    pos.captured.materialDelta > 0 ? pos.captured.materialDelta : 0;
  const blackAdv =
    pos.captured.materialDelta < 0 ? Math.abs(pos.captured.materialDelta) : 0;

  const isLive = inspectPly === null || inspectPly >= game.moves.length;
  const isRunning = game.status === 'running';
  const isEnded =
    game.status === 'completed' ||
    game.status === 'failed' ||
    game.status === 'stopped';

  const topClock = topColor === 'w' ? game.whiteClockMs : game.blackClockMs;
  const bottomClock =
    bottomColor === 'w' ? game.whiteClockMs : game.blackClockMs;

  const handleSaveGame = () => {
    const rec = createSavedGameRecordFromArenaGame(game);
    onSaveToLibrary(rec);
  };

  const handleReplayGame = () => {
    const rec = createSavedGameRecordFromArenaGame(game);
    onReplayInStudio(rec);
  };

  const handleExportSinglePgn = () => {
    const pgn = exportArenaGamesPgn([game]);
    triggerPgnDownload(pgn, `${game.gameId}.pgn`);
    onNotify(`Exported PGN for ${game.roundLabel}`);
  };

  return (
    <div className={styles.boardInspectionGrid}>
      <div className={styles.boardStageCard}>
        <div className={styles.stripClockRow}>
          <PlayerStrip
            name={topColor === 'w' ? game.metadata.white : game.metadata.black}
            badge={
              topColor === 'w'
                ? game.whiteProfile.label
                : game.blackProfile.label
            }
            color={topColor}
            isSideToMove={pos.sideToMove === topColor}
            isGameOver={isEnded}
            isThinking={isLive && isRunning && pos.sideToMove === topColor}
            capturedOpponentPieces={
              topColor === 'w'
                ? pos.captured.whiteCaptured
                : pos.captured.blackCaptured
            }
            materialAdvantage={topColor === 'w' ? whiteAdv : blackAdv}
          />
          {game.timeControl.kind === 'fischer' && (
            <div
              className={`${styles.clockBox} ${isRunning && pos.sideToMove === topColor ? styles.clockBoxActive : ''}`}
            >
              {formatClockMs(topClock)}
            </div>
          )}
        </div>

        <ChessBoard
          board={pos.board}
          sideToMove={pos.sideToMove}
          orientation={orientation}
          isGameOver={isEnded}
          interactionDisabled={true}
          lastMove={pos.lastMove}
          checkedKingSquare={pos.checkedKingSquare}
          showCoordinates={preferences.showCoordinates}
          highlightLegalMoves={false}
          highlightLastMove={preferences.highlightLastMove}
          boardTheme={preferences.boardTheme}
          getLegalMovesForSquare={() => []}
          isPromotionMove={() => false}
          onAttemptMove={() => false}
        />

        <div className={styles.stripClockRow}>
          <PlayerStrip
            name={
              bottomColor === 'w' ? game.metadata.white : game.metadata.black
            }
            badge={
              bottomColor === 'w'
                ? game.whiteProfile.label
                : game.blackProfile.label
            }
            color={bottomColor}
            isSideToMove={pos.sideToMove === bottomColor}
            isGameOver={isEnded}
            isThinking={isLive && isRunning && pos.sideToMove === bottomColor}
            capturedOpponentPieces={
              bottomColor === 'w'
                ? pos.captured.whiteCaptured
                : pos.captured.blackCaptured
            }
            materialAdvantage={bottomColor === 'w' ? whiteAdv : blackAdv}
          />
          {game.timeControl.kind === 'fischer' && (
            <div
              className={`${styles.clockBox} ${isRunning && pos.sideToMove === bottomColor ? styles.clockBoxActive : ''}`}
            >
              {formatClockMs(bottomClock)}
            </div>
          )}
        </div>

        <GameStatus
          status={pos.status}
          currentPly={pos.currentPly}
          totalPlies={game.moves.length}
          isEngineThinking={isLive && isRunning}
          isEffectiveGameOver={isEnded}
        />

        {game.failureKind && game.failureMessage && (
          <div className={styles.errorBox} role="alert">
            Game terminated ({game.failureKind}): {game.failureMessage}
          </div>
        )}

        <div className={styles.boardActionBar}>
          <div className={styles.plyNavGroup}>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Go to start of Arena game"
              disabled={pos.currentPly === 0}
              onClick={() => setInspectPly(0)}
            >
              <ChevronsLeft size={15} />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Previous ply"
              disabled={pos.currentPly === 0}
              onClick={() => setInspectPly(Math.max(0, pos.currentPly - 1))}
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Next ply"
              disabled={pos.currentPly >= game.moves.length}
              onClick={() => {
                const next = pos.currentPly + 1;
                setInspectPly(next >= game.moves.length ? null : next);
              }}
            >
              <ChevronRight size={15} />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Jump to latest live ply"
              disabled={isLive}
              onClick={() => setInspectPly(null)}
            >
              <ChevronsRight size={15} />
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="Flip Arena board"
              onClick={onFlipOrientation}
            >
              <RefreshCw size={14} />
            </button>
          </div>

          <div className={styles.plyNavGroup}>
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={game.moves.length === 0}
              onClick={handleExportSinglePgn}
            >
              <Download size={13} />
              PGN
            </button>
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={game.moves.length === 0}
              onClick={handleSaveGame}
            >
              <BookmarkPlus size={13} />
              Save
            </button>
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={game.moves.length === 0}
              onClick={handleReplayGame}
            >
              <Play size={13} />
              Replay
            </button>
          </div>
        </div>
      </div>

      <div className={styles.telemetryPanel}>
        <div className={styles.sideTelemetryGrid}>
          <SideTelemetryCard
            label="White"
            telemetry={game.whiteTelemetry}
            isTurn={pos.sideToMove === 'w'}
            isRunning={isRunning}
          />
          <SideTelemetryCard
            label="Black"
            telemetry={game.blackTelemetry}
            isTurn={pos.sideToMove === 'b'}
            isRunning={isRunning}
          />
        </div>
        {game.gameSeed !== undefined && (
          <div className={styles.sideMetaLine}>
            Game seed: {game.gameSeed} · W book seed: {game.whiteBookSeed ?? '—'} · B book seed: {game.blackBookSeed ?? '—'}
          </div>
        )}

        <div className={styles.moveHistoryBox}>
          <MoveHistory
            moves={[...game.moves]}
            currentPly={pos.currentPly}
            status={game.gameStatus}
            isCustomStart={pos.isCustomStart}
            startingSide={pos.startingSide}
            onSelectPly={(ply) =>
              setInspectPly(ply >= game.moves.length ? null : ply)
            }
          />
        </div>
      </div>
    </div>
  );
}

function OpeningEditor({
  opening,
  disabled,
  onChange,
}: {
  opening: OpeningPositionSpec;
  disabled: boolean;
  onChange: (next: OpeningPositionSpec) => void;
}) {
  const [fenDraft, setFenDraft] = useState(opening.startingFen);
  const [pgnDraft, setPgnDraft] = useState('');
  const [openingMsg, setOpeningMsg] = useState<string | null>(null);

  useEffect(() => {
    setFenDraft(opening.startingFen);
  }, [opening.startingFen]);

  const handleKindChange = (kind: OpeningSourceKind) => {
    setOpeningMsg(null);
    if (kind === 'standard') {
      onChange({
        kind: 'standard',
        startingFen: STARTING_FEN,
        sourceLabel: 'Standard Starting Position',
      });
    } else if (kind === 'curated') {
      const first = CURATED_OPENING_POSITIONS[1] ?? CURATED_OPENING_POSITIONS[0];
      onChange({
        kind: 'curated',
        startingFen: first.startingFen,
        sourceLabel: first.label,
      });
    } else {
      onChange({
        ...opening,
        kind,
      });
    }
  };

  const handleApplyFen = () => {
    const check = validateFenString(fenDraft);
    if (!check.valid || !check.normalizedFen) {
      setOpeningMsg(check.error ?? 'Invalid FEN position.');
      return;
    }
    setOpeningMsg('FEN validated.');
    onChange({
      kind: 'fen',
      startingFen: check.normalizedFen,
      sourceLabel: 'Custom FEN',
    });
  };

  const handleApplyPgn = () => {
    const parsed = parsePgnString(pgnDraft);
    if (!parsed.success || !parsed.finalFen || !parsed.movesSan || !parsed.metadata) {
      setOpeningMsg(parsed.error ?? 'Unable to parse PGN position.');
      return;
    }
    setOpeningMsg(
      `Derived position after ${parsed.movesSan.length} half-moves (${parsed.metadata.white} vs ${parsed.metadata.black}).`,
    );
    onChange({
      kind: 'pgn',
      startingFen: parsed.finalFen,
      sourceLabel: `PGN Position (${parsed.movesSan.length} plies)`,
      pgnSourceTitle: `${parsed.metadata.white} vs ${parsed.metadata.black}`,
    });
  };

  return (
    <div className={styles.sideConfigSubbox}>
      <div className={styles.sideConfigHeader}>
        <span>Opening / Starting Position</span>
        <span className={styles.cardMeta}>{opening.sourceLabel}</span>
      </div>

      <div className={styles.formGrid}>
        <div className={`${styles.field} ${styles.fieldFull}`}>
          <label className={styles.fieldLabel}>Opening source</label>
          <select
            className={styles.select}
            disabled={disabled}
            value={opening.kind}
            onChange={(e) => handleKindChange(e.target.value as OpeningSourceKind)}
          >
            <option value="standard">Standard Starting Position</option>
            <option value="curated">Curated Opening Line</option>
            <option value="fen">Custom FEN</option>
            <option value="pgn">From PGN Line</option>
          </select>
        </div>

        {opening.kind === 'curated' && (
          <div className={`${styles.field} ${styles.fieldFull}`}>
            <label className={styles.fieldLabel}>Curated opening</label>
            <select
              className={styles.select}
              disabled={disabled}
              value={opening.startingFen}
              onChange={(e) => {
                const picked = CURATED_OPENING_POSITIONS.find(
                  (c) => c.startingFen === e.target.value,
                );
                if (picked) {
                  onChange({
                    kind: 'curated',
                    startingFen: picked.startingFen,
                    sourceLabel: picked.label,
                  });
                }
              }}
            >
              {CURATED_OPENING_POSITIONS.map((item) => (
                <option key={item.id} value={item.startingFen}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {opening.kind === 'fen' && (
          <div className={`${styles.field} ${styles.fieldFull}`}>
            <label className={styles.fieldLabel}>FEN string</label>
            <input
              type="text"
              className={`${styles.input} ${styles.monoInput}`}
              disabled={disabled}
              value={fenDraft}
              onChange={(e) => setFenDraft(e.target.value)}
            />
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={disabled}
              onClick={handleApplyFen}
            >
              Apply Custom FEN
            </button>
          </div>
        )}

        {opening.kind === 'pgn' && (
          <div className={`${styles.field} ${styles.fieldFull}`}>
            <label className={styles.fieldLabel}>Paste PGN movetext</label>
            <textarea
              className={styles.textarea}
              disabled={disabled}
              placeholder="1. e4 e5 2. Nf3 Nc6 3. Bb5"
              value={pgnDraft}
              onChange={(e) => setPgnDraft(e.target.value)}
            />
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={disabled}
              onClick={handleApplyPgn}
            >
              Derive Position from PGN
            </button>
          </div>
        )}
      </div>

      {openingMsg && <div className={styles.noticeBox}>{openingMsg}</div>}
    </div>
  );
}

function OpeningBookConfigEditor({
  openingBook,
  bookSeed,
  disabled,
  onChangeOpeningBook,
  onChangeBookSeed,
}: {
  openingBook: OpeningBookSearchConfig;
  bookSeed?: number;
  disabled: boolean;
  onChangeOpeningBook: (next: OpeningBookSearchConfig) => void;
  onChangeBookSeed: (next: number | undefined) => void;
}) {
  const policy = openingBook.policy ?? 'weighted';
  const maxPly = openingBook.maxPly ?? 16;
  const minWeight = openingBook.minWeight ?? 1;
  const variety = openingBook.variety ?? 3;
  const safetyCheck = openingBook.safetyCheck ?? true;

  return (
    <div className={styles.sideConfigSubbox}>
      <div className={styles.sideConfigHeader}>
        <span>Opening Book</span>
        <span className={styles.cardMeta}>
          {openingBook.enabled ? `${policy} · ${maxPly} plies` : 'Disabled'}
        </span>
      </div>
      <div className={styles.formGrid}>
        <div className={`${styles.field} ${styles.fieldFull}`}>
          <label className={styles.checkRow}>
            <input
              type="checkbox"
              className={styles.checkbox}
              disabled={disabled}
              checked={openingBook.enabled}
              onChange={(e) =>
                onChangeOpeningBook({...openingBook, enabled: e.target.checked})
              }
            />
            <span>Use native Polyglot opening book</span>
          </label>
        </div>

        {openingBook.enabled && (
          <>
            <div className={styles.field}>
              <label className={styles.fieldLabel}>Selection policy</label>
              <select
                className={styles.select}
                disabled={disabled}
                value={policy}
                onChange={(e) =>
                  onChangeOpeningBook({
                    ...openingBook,
                    policy: e.target.value as BookSelectionPolicy,
                  })
                }
              >
                <option value="weighted">Weighted</option>
                <option value="varied">Varied</option>
                <option value="strongest">Strongest</option>
              </select>
            </div>

            <div className={styles.field}>
              <label className={styles.fieldLabel}>Max plies</label>
              <input
                type="number"
                min={1}
                max={60}
                className={`${styles.input} ${styles.monoInput}`}
                disabled={disabled}
                value={maxPly}
                onChange={(e) =>
                  onChangeOpeningBook({
                    ...openingBook,
                    maxPly: Math.max(1, Math.min(60, Number(e.target.value) || 1)),
                  })
                }
              />
            </div>

            <div className={styles.field}>
              <label className={styles.fieldLabel}>Min weight</label>
              <input
                type="number"
                min={0}
                max={65535}
                className={`${styles.input} ${styles.monoInput}`}
                disabled={disabled}
                value={minWeight}
                onChange={(e) =>
                  onChangeOpeningBook({
                    ...openingBook,
                    minWeight: Math.max(0, Math.min(65535, Number(e.target.value) || 0)),
                  })
                }
              />
            </div>

            <div className={styles.field}>
              <label className={styles.fieldLabel}>Variety (0–10)</label>
              <input
                type="number"
                min={0}
                max={10}
                className={`${styles.input} ${styles.monoInput}`}
                disabled={disabled}
                value={variety}
                onChange={(e) =>
                  onChangeOpeningBook({
                    ...openingBook,
                    variety: Math.max(0, Math.min(10, Number(e.target.value) || 0)),
                  })
                }
              />
            </div>

            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label className={styles.fieldLabel}>Fixed seed (blank = fresh per game)</label>
              <input
                type="number"
                min={1}
                className={`${styles.input} ${styles.monoInput}`}
                disabled={disabled}
                placeholder="Auto entropy seed"
                value={bookSeed ?? ''}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    onChangeBookSeed(undefined);
                    return;
                  }
                  const parsed = Math.trunc(Number(raw));
                  onChangeBookSeed(Number.isFinite(parsed) && parsed > 0 ? parsed : undefined);
                }}
              />
            </div>

            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label className={styles.checkRow}>
                <input
                  type="checkbox"
                  className={styles.checkbox}
                  disabled={disabled}
                  checked={safetyCheck}
                  onChange={(e) =>
                    onChangeOpeningBook({...openingBook, safetyCheck: e.target.checked})
                  }
                />
                <span>Verify candidate safety with shallow search</span>
              </label>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function TimeControlEditor({
  timeControl,
  disabled,
  onChange,
}: {
  timeControl: TimeControlConfig;
  disabled: boolean;
  onChange: (next: TimeControlConfig) => void;
}) {
  const baseSec =
    timeControl.kind === 'fischer' ? Math.round(timeControl.baseMs / 1000) : 30;
  const incSec =
    timeControl.kind === 'fischer' ? Math.round(timeControl.incrementMs / 1000) : 1;

  return (
    <div className={styles.sideConfigSubbox}>
      <div className={styles.sideConfigHeader}>
        <span>Time Control</span>
        <span className={styles.cardMeta}>
          {timeControl.kind === 'none'
            ? 'Per-move limits'
            : `Fischer ${baseSec}+${incSec}`}
        </span>
      </div>
      <div className={styles.formGrid}>
        <div className={`${styles.field} ${styles.fieldFull}`}>
          <select
            className={styles.select}
            disabled={disabled}
            value={timeControl.kind}
            onChange={(e) =>
              onChange(
                e.target.value === 'fischer'
                  ? {kind: 'fischer', baseMs: 30_000, incrementMs: 1_000}
                  : {kind: 'none'},
              )
            }
          >
            <option value="none">Fixed Per-Move Search Limits</option>
            <option value="fischer">Fischer Clock (Base + Increment)</option>
          </select>
        </div>

        {timeControl.kind === 'fischer' && (
          <>
            <div className={styles.field}>
              <label className={styles.fieldLabel}>Base (sec)</label>
              <input
                type="number"
                min={2}
                max={3600}
                className={`${styles.input} ${styles.monoInput}`}
                disabled={disabled}
                value={baseSec}
                onChange={(e) => {
                  const s = Math.max(2, Number(e.target.value) || 2);
                  onChange({
                    kind: 'fischer',
                    baseMs: s * 1000,
                    incrementMs: timeControl.incrementMs,
                  });
                }}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.fieldLabel}>Increment (sec)</label>
              <input
                type="number"
                min={0}
                max={60}
                className={`${styles.input} ${styles.monoInput}`}
                disabled={disabled}
                value={incSec}
                onChange={(e) => {
                  const inc = Math.max(0, Math.min(60, Number(e.target.value) || 0));
                  onChange({
                    kind: 'fischer',
                    baseMs: timeControl.baseMs,
                    incrementMs: inc * 1000,
                  });
                }}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function SideProfileEditor({
  sideLabel,
  profile,
  profiles,
  registry,
  disabled,
  onChange,
}: {
  sideLabel: string;
  profile: EngineProfileConfig;
  profiles: readonly EngineProfileConfig[];
  registry: ArenaEngineRegistry;
  disabled: boolean;
  onChange: (next: EngineProfileConfig) => void;
}) {
  const registrations = registry.listAll();
  const selectedReg = registry.get(profile.engineId);
  const unavailable = selectedReg && !selectedReg.available;

  return (
    <div className={styles.sideConfigSubbox}>
      <div className={styles.sideConfigHeader}>
        <span>{sideLabel} Engine & Search Config</span>
      </div>

      <div className={styles.formGrid}>
        <div className={styles.field}>
          <label className={styles.fieldLabel}>{sideLabel} Engine</label>
          <select
            className={styles.select}
            disabled={disabled}
            value={profile.engineId}
            onChange={(e) => {
              const nextEngineId = e.target.value;
              const nextReg = registry.get(nextEngineId);
              const nextCaps = nextReg?.capabilities;
              const nextSearchConfig = {...profile.searchConfig};
              if (nextCaps && !nextCaps.maxDepth) {
                delete nextSearchConfig.maxDepth;
              }
              if (nextCaps && !nextCaps.transpositionTableToggle) {
                nextSearchConfig.useTranspositionTable = true;
              }
              const depthSuffix =
                nextCaps && !nextCaps.maxDepth
                  ? `${nextSearchConfig.maxTimeMs ?? 750}ms`
                  : `D${nextSearchConfig.maxDepth ?? 3}`;
              const nextLabel =
                nextEngineId === FIREBRAND_ENGINE_ID
                  ? `FIREBRAND (${depthSuffix})`
                  : `${nextReg?.identity.name ?? nextEngineId} (${depthSuffix})`;
              onChange({
                ...profile,
                engineId: nextEngineId,
                label: nextLabel,
                searchConfig: nextSearchConfig,
              });
            }}
          >
            {registrations.map((reg) => (
              <option key={reg.id} value={reg.id}>
                {reg.identity.name}
                {reg.available ? ' (Available)' : ' (Unavailable)'}
              </option>
            ))}
          </select>
        </div>

        <div className={styles.field}>
          <label className={styles.fieldLabel}>{sideLabel} Preset</label>
          <select
            className={styles.select}
            disabled={disabled || Boolean(unavailable)}
            value={
              profiles.some((p) => p.profileId === profile.profileId)
                ? profile.profileId
                : 'custom'
            }
            onChange={(e) => {
              const found = profiles.find((p) => p.profileId === e.target.value);
              if (found) {
                const caps = selectedReg?.capabilities;
                const nextSearchConfig = {...found.searchConfig};
                if (caps && !caps.maxDepth) {
                  delete nextSearchConfig.maxDepth;
                }
                if (caps && !caps.transpositionTableToggle) {
                  nextSearchConfig.useTranspositionTable = true;
                }
                const cleanPresetLabel =
                  profile.engineId === FIREBRAND_ENGINE_ID
                    ? found.label
                    : `${selectedReg?.identity.name ?? profile.engineId} ${found.label.replace(/^FIREBRAND\s+/i, '')}`;
                onChange({
                  ...found,
                  engineId: profile.engineId,
                  label: cleanPresetLabel,
                  searchConfig: nextSearchConfig,
                });
              }
            }}
          >
            {profiles.map((p) => (
              <option key={p.profileId} value={p.profileId}>
                {p.label}
              </option>
            ))}
            <option value="custom">Custom Config</option>
          </select>
        </div>
      </div>

      {unavailable && selectedReg ? (
        <div className={styles.errorBox}>
          {selectedReg.identity.name} unavailable: {selectedReg.availabilityReason}
        </div>
      ) : (
        <>
          <div className={styles.limitsRow3}>
            {(!selectedReg || selectedReg.capabilities.maxDepth) && (
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Max Depth</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  className={`${styles.input} ${styles.monoInput}`}
                  disabled={disabled}
                  value={profile.searchConfig.maxDepth ?? 3}
                  onChange={(e) => {
                    const depth = Math.max(1, Math.min(20, Number(e.target.value) || 1));
                    onChange({
                      ...profile,
                      profileId: `${profile.profileId}-custom-${sideLabel.toLowerCase()}`,
                      presetId: 'custom',
                      label: `${sideLabel} Custom (D${depth})`,
                      searchConfig: {
                        ...profile.searchConfig,
                        maxDepth: depth,
                      },
                    });
                  }}
                />
              </div>
            )}
            <div className={styles.field}>
              <label className={styles.fieldLabel}>Time (ms)</label>
              <input
                type="number"
                min={50}
                max={30000}
                className={`${styles.input} ${styles.monoInput}`}
                disabled={disabled}
                value={profile.searchConfig.maxTimeMs ?? 750}
                onChange={(e) => {
                  const time = Math.max(50, Math.min(30_000, Number(e.target.value) || 50));
                  const labelSuffix =
                    selectedReg && !selectedReg.capabilities.maxDepth
                      ? `${time}ms`
                      : `D${profile.searchConfig.maxDepth ?? '?'}`;
                  onChange({
                    ...profile,
                    profileId: `${profile.profileId}-custom-${sideLabel.toLowerCase()}`,
                    presetId: 'custom',
                    label: `${sideLabel} Custom (${labelSuffix})`,
                    searchConfig: {
                      ...profile.searchConfig,
                      maxTimeMs: time,
                    },
                  });
                }}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.fieldLabel}>Nodes</label>
              <input
                type="number"
                min={100}
                max={5000000}
                className={`${styles.input} ${styles.monoInput}`}
                disabled={disabled}
                value={profile.searchConfig.maxNodes ?? 50000}
                onChange={(e) => {
                  const nodes = Math.max(100, Math.min(5_000_000, Number(e.target.value) || 100));
                  const labelSuffix =
                    selectedReg && !selectedReg.capabilities.maxDepth
                      ? `${nodes}n`
                      : `D${profile.searchConfig.maxDepth ?? '?'}`;
                  onChange({
                    ...profile,
                    profileId: `${profile.profileId}-custom-${sideLabel.toLowerCase()}`,
                    presetId: 'custom',
                    label: `${sideLabel} Custom (${labelSuffix})`,
                    searchConfig: {
                      ...profile.searchConfig,
                      maxNodes: nodes,
                    },
                  });
                }}
              />
            </div>
          </div>

          {(!selectedReg || selectedReg.capabilities.transpositionTableToggle) && (
            <label className={styles.checkRow}>
              <input
                type="checkbox"
                className={styles.checkbox}
                disabled={disabled}
                checked={profile.searchConfig.useTranspositionTable !== false}
                onChange={(e) =>
                  onChange({
                    ...profile,
                    profileId: `${profile.profileId}-custom-${sideLabel.toLowerCase()}`,
                    presetId: 'custom',
                    label: `${sideLabel} (${e.target.checked ? 'TT On' : 'TT Off'} · D${profile.searchConfig.maxDepth ?? '?'})`,
                    searchConfig: {
                      ...profile.searchConfig,
                      useTranspositionTable: e.target.checked,
                    },
                  })
                }
              />
              <span>Use Transposition Table</span>
            </label>
          )}
        </>
      )}
    </div>
  );
}

export function ArenaView({
  preferences,
  engineManager,
  onOpenEngineManager,
  onSaveArenaGameToLibrary,
  onReplayArenaGame,
  onNotify,
}: ArenaViewProps) {
  const [managerVersion, setManagerVersion] = useState(0);
  useEffect(() => {
    if (!engineManager) return;
    return engineManager.subscribe(() => {
      setManagerVersion((v) => v + 1);
    });
  }, [engineManager]);

  const registry = useMemo(() => {
    void managerVersion;
    return engineManager
      ? engineManager.syncArenaRegistry()
      : new ArenaEngineRegistry();
  }, [engineManager, managerVersion]);

  const engineInstanceFactory = useMemo(() => {
    void managerVersion;
    return createArenaEngineInstanceFactory({
      registry,
      customRunners: engineManager?.createArenaCustomRunners(),
    });
  }, [engineManager, managerVersion, registry]);

  const [subTab, setSubTab] = useState<ArenaSubTab>('match');
  const [orientation, setOrientation] = useState<BoardOrientation>('white');

  const [customProfiles, setCustomProfiles] = useState<EngineProfileConfig[]>(() =>
    loadCustomArenaProfiles(),
  );
  const allProfiles = useMemo(
    () => [...createDefaultArenaProfiles(), ...customProfiles],
    [customProfiles],
  );

  const [matchHistory, setMatchHistory] = useState<PersistedArenaMatchSummary[]>(
    () => loadArenaMatchHistory(),
  );
  const [tournamentHistory, setTournamentHistory] = useState<
    PersistedArenaTournamentSummary[]
  >(() => loadArenaTournamentHistory());

  // Match Config Draft
  const defaultProfiles = useMemo(() => createDefaultArenaProfiles(), []);
  const [matchConfig, setMatchConfig] = useState<MatchConfiguration>(() => {
    const bookSettings = getSharedOpeningBookManager().getSettings();
    return {
      name: 'FIREBRAND Self-Play Match',
      whiteProfile: {...defaultProfiles[0], profileId: 'side-a-quick', label: 'Quick (D3)'},
      blackProfile: {...defaultProfiles[1], profileId: 'side-b-standard', label: 'Standard (D4)'},
      gameCount: 2,
      alternateColors: true,
      opening: {
        kind: 'standard',
        startingFen: STARTING_FEN,
        sourceLabel: 'Standard Starting Position',
      },
      timeControl: {kind: 'none'},
      maxConcurrency: 2,
      maxPlies: 250,
      bookSeed: bookSettings.seed,
      openingBook: {
        enabled: bookSettings.enabled,
        policy: bookSettings.policy,
        maxPly: bookSettings.maxPly,
        minWeight: bookSettings.minWeight,
        variety: bookSettings.variety,
        safetyCheck: bookSettings.safetyCheck,
      },
    };
  });
  const [matchConfigError, setMatchConfigError] = useState<string | null>(null);

  const matchControllerRef = useRef<ArenaMatchController | null>(null);
  if (!matchControllerRef.current) {
    matchControllerRef.current = new ArenaMatchController({
      config: matchConfig,
      registry,
      createEngineInstance: engineInstanceFactory,
    });
  }
  const [matchState, setMatchState] = useState<MatchSessionState>(() =>
    matchControllerRef.current!.getState(),
  );
  const latestMatchConfigRef = useRef(matchConfig);
  latestMatchConfigRef.current = matchConfig;

  // Tournament Config Draft
  const [tourneyName, setTourneyName] = useState('FIREBRAND Round-Robin');
  const [tourneyParticipants, setTourneyParticipants] = useState<
    TournamentParticipant[]
  >(() => [
    {
      participantId: 'p-quick',
      profile: {...defaultProfiles[0], label: 'Quick (D3)'},
      identity: registry.get(FIREBRAND_ENGINE_ID)!.identity,
    },
    {
      participantId: 'p-std',
      profile: {...defaultProfiles[1], label: 'Standard (D4)'},
      identity: registry.get(FIREBRAND_ENGINE_ID)!.identity,
    },
    {
      participantId: 'p-nott',
      profile: {
        profileId: 'fb-d2-nott',
        label: 'No-TT (D2)',
        engineId: FIREBRAND_ENGINE_ID,
        presetId: 'custom',
        searchConfig: {
          maxDepth: 2,
          maxTimeMs: 600,
          maxNodes: 25_000,
          useTranspositionTable: false,
          clearTable: false,
        },
      },
      identity: registry.get(FIREBRAND_ENGINE_ID)!.identity,
    },
  ]);
  const [tourneyGamesPerPair, setTourneyGamesPerPair] = useState(1);
  const [tourneyAlternate, setTourneyAlternate] = useState(true);
  const [tourneyConcurrency, setTourneyConcurrency] = useState(2);
  const [tourneyOpening, setTourneyOpening] = useState<OpeningPositionSpec>({
    kind: 'standard',
    startingFen: STARTING_FEN,
    sourceLabel: 'Standard Starting Position',
  });
  const [tourneyTimeControl, setTourneyTimeControl] = useState<TimeControlConfig>({
    kind: 'none',
  });
  const [tourneyOpeningBook, setTourneyOpeningBook] = useState<OpeningBookSearchConfig>(() => {
    const s = getSharedOpeningBookManager().getSettings();
    return {
      enabled: s.enabled,
      policy: s.policy,
      maxPly: s.maxPly,
      minWeight: s.minWeight,
      variety: s.variety,
      safetyCheck: s.safetyCheck,
    };
  });
  const [tourneyBookSeed, setTourneyBookSeed] = useState<number | undefined>(() =>
    getSharedOpeningBookManager().getSettings().seed,
  );
  const [tourneyError, setTourneyError] = useState<string | null>(null);

  const initialTourneyConfig = useMemo(
    () => ({
      name: tourneyName,
      participants: tourneyParticipants,
      gamesPerPairing: tourneyGamesPerPair,
      alternateColors: tourneyAlternate,
      opening: tourneyOpening,
      timeControl: tourneyTimeControl,
      maxConcurrency: tourneyConcurrency,
      maxPlies: 250,
      bookSeed: tourneyBookSeed,
      openingBook: tourneyOpeningBook,
    }),
    [
      tourneyAlternate,
      tourneyBookSeed,
      tourneyConcurrency,
      tourneyGamesPerPair,
      tourneyName,
      tourneyOpening,
      tourneyOpeningBook,
      tourneyParticipants,
      tourneyTimeControl,
    ],
  );
  const latestTourneyConfigRef = useRef(initialTourneyConfig);
  latestTourneyConfigRef.current = initialTourneyConfig;

  const tournamentControllerRef = useRef<ArenaTournamentController | null>(null);
  if (!tournamentControllerRef.current) {
    tournamentControllerRef.current = new ArenaTournamentController({
      config: initialTourneyConfig,
      registry,
      createEngineInstance: engineInstanceFactory,
    });
  }
  const [tourneyState, setTourneyState] = useState<TournamentSessionState>(() =>
    tournamentControllerRef.current!.getState(),
  );

  const latestRegistryRef = useRef(registry);
  latestRegistryRef.current = registry;
  const latestFactoryRef = useRef(engineInstanceFactory);
  latestFactoryRef.current = engineInstanceFactory;

  // Keep live controllers updated when Engine Manager emits without tearing down active matches.
  useEffect(() => {
    matchControllerRef.current?.setRuntimeContext(registry, engineInstanceFactory);
    tournamentControllerRef.current?.setRuntimeContext(registry, engineInstanceFactory);
  }, [engineInstanceFactory, registry]);

  // Subscribe & clean up controllers ONLY on unmount (StrictMode-safe).
  useEffect(() => {
    if (!matchControllerRef.current) {
      matchControllerRef.current = new ArenaMatchController({
        config: latestMatchConfigRef.current,
        registry: latestRegistryRef.current,
        createEngineInstance: latestFactoryRef.current,
      });
    }
    if (!tournamentControllerRef.current) {
      tournamentControllerRef.current = new ArenaTournamentController({
        config: latestTourneyConfigRef.current,
        registry: latestRegistryRef.current,
        createEngineInstance: latestFactoryRef.current,
      });
    }

    const mc = matchControllerRef.current;
    const tc = tournamentControllerRef.current;
    setMatchState(mc.getState());
    setTourneyState(tc.getState());

    const unsubMatch = mc.subscribe((next) => setMatchState(next));
    const unsubTourney = tc.subscribe((next) => setTourneyState(next));

    return () => {
      unsubMatch();
      unsubTourney();
      void mc.dispose();
      void tc.dispose();
      if (matchControllerRef.current === mc) {
        matchControllerRef.current = null;
      }
      if (tournamentControllerRef.current === tc) {
        tournamentControllerRef.current = null;
      }
    };
  }, []);

  // Persist Match summary when settled
  const persistedMatchSignatureRef = useRef<string>('');
  useEffect(() => {
    if (
      matchState.status === 'completed' ||
      matchState.status === 'stopped' ||
      matchState.status === 'error'
    ) {
      if (matchState.summary.completedGames + matchState.summary.failedGames === 0) {
        return;
      }
      const sig = `${matchState.matchId}:${matchState.status}:${matchState.summary.completedGames}:${matchState.summary.failedGames}`;
      if (sig === persistedMatchSignatureRef.current) return;
      persistedMatchSignatureRef.current = sig;
      const updated = saveArenaMatchSummary({
        matchId: matchState.matchId,
        name: matchState.config.name,
        status: matchState.status,
        createdAt: matchState.createdAt,
        updatedAt: matchState.updatedAt,
        config: matchState.config,
        summary: matchState.summary,
        gamesCount: matchState.games.length,
      });
      setMatchHistory(updated);
    }
  }, [matchState]);

  // Persist Tournament summary when settled
  const persistedTourneySignatureRef = useRef<string>('');
  useEffect(() => {
    if (
      tourneyState.status === 'completed' ||
      tourneyState.status === 'stopped' ||
      tourneyState.status === 'error'
    ) {
      if (tourneyState.completedGamesCount + tourneyState.failedGamesCount === 0) {
        return;
      }
      const sig = `${tourneyState.tournamentId}:${tourneyState.status}:${tourneyState.completedGamesCount}:${tourneyState.failedGamesCount}`;
      if (sig === persistedTourneySignatureRef.current) return;
      persistedTourneySignatureRef.current = sig;
      const updated = saveArenaTournamentSummary({
        tournamentId: tourneyState.tournamentId,
        name: tourneyState.config.name,
        status: tourneyState.status,
        createdAt: tourneyState.createdAt,
        updatedAt: tourneyState.updatedAt,
        standings: tourneyState.standings,
        totalGamesCount: tourneyState.totalGamesCount,
        completedGamesCount: tourneyState.completedGamesCount,
        failedGamesCount: tourneyState.failedGamesCount,
      });
      setTournamentHistory(updated);
    }
  }, [tourneyState]);

  // Custom Profile Creator state (Engines tab)
  const [newProfileLabel, setNewProfileLabel] = useState('');
  const [newProfileDepth, setNewProfileDepth] = useState(3);
  const [newProfileTimeMs, setNewProfileTimeMs] = useState(900);
  const [newProfileNodes, setNewProfileNodes] = useState(60000);
  const [newProfileUseTt, setNewProfileUseTt] = useState(true);
  const [profileCreatorError, setProfileCreatorError] = useState<string | null>(
    null,
  );

  const isMatchBusy =
    matchState.status === 'running' || matchState.status === 'paused';
  const isTourneyBusy =
    tourneyState.status === 'running' || tourneyState.status === 'paused';

  const applyAndStartMatch = useCallback(async () => {
    setMatchConfigError(null);
    const mc = matchControllerRef.current;
    if (!mc) return;
    const res = await mc.updateConfiguration(matchConfig);
    if (!res.ok) {
      setMatchConfigError(res.error);
      return;
    }
    void mc.start();
  }, [matchConfig]);

  const applyAndStartTournament = useCallback(async () => {
    setTourneyError(null);
    const tc = tournamentControllerRef.current;
    if (!tc) return;
    const nextConfig = {
      name: tourneyName,
      participants: tourneyParticipants,
      gamesPerPairing: tourneyGamesPerPair,
      alternateColors: tourneyAlternate,
      opening: tourneyOpening,
      timeControl: tourneyTimeControl,
      maxConcurrency: tourneyConcurrency,
      maxPlies: 250,
    };
    const res = await tc.updateConfiguration(nextConfig);
    if (!res.ok) {
      setTourneyError(res.error);
      return;
    }
    void tc.start();
  }, [
    tourneyAlternate,
    tourneyConcurrency,
    tourneyGamesPerPair,
    tourneyName,
    tourneyOpening,
    tourneyParticipants,
    tourneyTimeControl,
  ]);

  const activeMatchGame = useMemo(
    () =>
      matchState.games.find((g) => g.gameId === matchState.activeGameId) ??
      matchState.games[0],
    [matchState.activeGameId, matchState.games],
  );

  const activeTourneyGame = useMemo(
    () =>
      tourneyState.games.find((g) => g.gameId === tourneyState.activeGameId) ??
      tourneyState.games[0],
    [tourneyState.activeGameId, tourneyState.games],
  );

  const handleAddProfile = () => {
    setProfileCreatorError(null);
    const candidate: EngineProfileConfig = {
      profileId: `custom-${Date.now().toString(36)}`,
      label: newProfileLabel.trim(),
      engineId: FIREBRAND_ENGINE_ID,
      presetId: 'custom',
      searchConfig: {
        maxDepth: newProfileDepth,
        maxTimeMs: newProfileTimeMs,
        maxNodes: newProfileNodes,
        useTranspositionTable: newProfileUseTt,
        clearTable: false,
      },
    };
    const valid = validateEngineProfileConfig(candidate, registry);
    if (!valid.ok) {
      setProfileCreatorError(valid.error);
      return;
    }
    const next = [...customProfiles, candidate];
    setCustomProfiles(next);
    persistCustomArenaProfiles(next);
    setNewProfileLabel('');
    onNotify(`Saved custom engine profile "${candidate.label}"`);
  };

  const handleDeleteCustomProfile = (profileId: string) => {
    const next = customProfiles.filter((p) => p.profileId !== profileId);
    setCustomProfiles(next);
    persistCustomArenaProfiles(next);
    onNotify('Removed custom engine profile');
  };

  const participantMap = useMemo(() => {
    const map = new Map<string, TournamentParticipant>();
    for (const p of tourneyState.config.participants) {
      map.set(p.participantId, p);
    }
    return map;
  }, [tourneyState.config.participants]);

  const unavailableRegs: readonly EngineRegistration[] = useMemo(
    () => registry.listAll().filter((r) => !r.available),
    [registry],
  );
  const availableExternalRegs: readonly EngineRegistration[] = useMemo(
    () =>
      registry
        .listAll()
        .filter((r) => r.available && r.id !== FIREBRAND_ENGINE_ID),
    [registry],
  );

  return (
    <div className={styles.arenaPage}>
      <header className={styles.arenaHeader}>
        <div className={styles.headerTitleGroup}>
          <p className={styles.kicker}>Stage 5 Competition Workspace</p>
          <h1 className={styles.title}>Engine Arena</h1>
          <p className={styles.subtitle}>
            Run real FIREBRAND self-play matches and round-robin tournaments in
            isolated Web Workers with live telemetry and PGN export.
          </p>
        </div>

        <nav className={styles.subNav} aria-label="Engine Arena views">
          {(
            [
              {id: 'match', label: 'Match'},
              {id: 'tournament', label: 'Tournament'},
              {id: 'benchmarks', label: 'Benchmarks'},
              {id: 'engines', label: 'Engines'},
              {id: 'history', label: 'History'},
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              className={`${styles.subNavBtn} ${subTab === item.id ? styles.subNavBtnActive : ''}`}
              aria-current={subTab === item.id ? 'page' : undefined}
              onClick={() => setSubTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {subTab === 'match' && (
        <div className={styles.matchLayoutGrid}>
          <div className={styles.stageColumn}>
            <div className={styles.controlBanner}>
              <div className={styles.bannerStatusCopy}>
                <span className={styles.bannerTitle}>{matchState.config.name}</span>
                <span aria-hidden="true">·</span>
                <span>Status: {matchState.status}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {matchState.summary.completedGames} /{' '}
                  {matchState.summary.totalGames} completed
                </span>
                {matchState.summary.failedGames > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{matchState.summary.failedGames} failed</span>
                  </>
                )}
              </div>

              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  disabled={isMatchBusy}
                  onClick={() => void applyAndStartMatch()}
                >
                  <Play size={14} />
                  Start Match
                </button>
                {matchState.status === 'running' && (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => void matchControllerRef.current?.pause()}
                  >
                    <Pause size={14} />
                    Pause
                  </button>
                )}
                {matchState.status === 'paused' && (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => matchControllerRef.current?.resume()}
                  >
                    <Play size={14} />
                    Resume
                  </button>
                )}
                <button
                  type="button"
                  className={styles.stopBtn}
                  disabled={!isMatchBusy}
                  onClick={() => void matchControllerRef.current?.stop()}
                >
                  <Square size={13} />
                  Stop
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  disabled={isMatchBusy}
                  onClick={() => void matchControllerRef.current?.restart()}
                >
                  <RotateCcw size={13} />
                  Restart
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => {
                    const pgn = exportArenaGamesPgn(matchState.games);
                    triggerPgnDownload(pgn, `${matchState.matchId}.pgn`);
                    onNotify('Exported Match PGN');
                  }}
                >
                  <Download size={13} />
                  Match PGN
                </button>
              </div>
            </div>

            {(matchConfigError || matchState.errorMessage) && (
              <div className={styles.errorBox} role="alert">
                {matchConfigError ?? matchState.errorMessage}
              </div>
            )}

            <div className={styles.gameSwitcherStrip} role="tablist" aria-label="Match games">
              {matchState.games.map((g) => (
                <button
                  key={g.gameId}
                  type="button"
                  role="tab"
                  aria-selected={activeMatchGame?.gameId === g.gameId}
                  className={`${styles.gameChip} ${activeMatchGame?.gameId === g.gameId ? styles.gameChipActive : ''}`}
                  onClick={() => matchControllerRef.current?.selectGame(g.gameId)}
                >
                  <span>{g.roundLabel}</span>
                  <span>·</span>
                  <span>{g.gameStatus.result}</span>
                  <span>·</span>
                  <span>{g.status}</span>
                </button>
              ))}
            </div>

            {activeMatchGame && (
              <ArenaGameInspector
                game={activeMatchGame}
                preferences={preferences}
                orientation={orientation}
                onFlipOrientation={() =>
                  setOrientation((o) => (o === 'white' ? 'black' : 'white'))
                }
                onSaveToLibrary={onSaveArenaGameToLibrary}
                onReplayInStudio={onReplayArenaGame}
                onNotify={onNotify}
              />
            )}
          </div>

          <aside className={styles.sidebarColumn}>
            <section className={styles.card} aria-label="Match summary and statistics">
              <div className={styles.cardTitleRow}>
                <h2 className={styles.cardTitle}>Match Standings & Stats</h2>
                <span className={styles.cardMeta}>
                  {matchState.summary.completedGames} finished
                </span>
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Side</th>
                      <th className={styles.numCell}>Pts</th>
                      <th className={styles.numCell}>W/D/L</th>
                      <th className={styles.numCell}>Depth</th>
                      <th className={styles.numCell}>Nodes/G</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      matchState.summary.participantA,
                      matchState.summary.participantB,
                    ].map((row) => (
                      <tr key={row.participantId}>
                        <td>{row.label}</td>
                        <td className={styles.numCell}>{row.points.toFixed(1)}</td>
                        <td className={styles.numCell}>
                          {row.wins}/{row.draws}/{row.losses}
                        </td>
                        <td className={styles.numCell}>
                          {row.avgCompletedDepth !== null
                            ? row.avgCompletedDepth.toFixed(1)
                            : '—'}
                        </td>
                        <td className={styles.numCell}>
                          {formatCompactNum(row.avgNodesPerGame)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className={styles.ratingNoteCard}>
                <span className={styles.fieldLabel}>
                  Informal Match Rating Estimate (
                  {matchState.summary.ratingEstimate.methodology})
                </span>
                <span className={styles.ratingValue}>
                  {matchState.summary.ratingEstimate.available &&
                  matchState.summary.ratingEstimate.eloDelta !== null
                    ? `${matchState.summary.ratingEstimate.eloDelta >= 0 ? '+' : ''}${matchState.summary.ratingEstimate.eloDelta} Elo (±${matchState.summary.ratingEstimate.confidenceMargin95 ?? '—'})`
                    : `Insufficient sample (${matchState.summary.ratingEstimate.sampleSize}/5 games)`}
                </span>
                <p className={styles.ratingText}>
                  {matchState.summary.ratingEstimate.note}
                </p>
              </div>
            </section>

            <section className={styles.card} aria-label="Match setup">
              <div className={styles.cardTitleRow}>
                <h2 className={styles.cardTitle}>Match Configuration</h2>
                <span className={styles.cardMeta}>
                  {isMatchBusy ? 'Locked while running' : 'Editable'}
                </span>
              </div>

              <div className={styles.formGrid}>
                <div className={`${styles.field} ${styles.fieldFull}`}>
                  <label className={styles.fieldLabel}>Match Title</label>
                  <input
                    type="text"
                    className={styles.input}
                    disabled={isMatchBusy}
                    value={matchConfig.name}
                    onChange={(e) =>
                      setMatchConfig((prev) => ({...prev, name: e.target.value}))
                    }
                  />
                </div>

                <div className={styles.field}>
                  <label className={styles.fieldLabel}>Games (1–24)</label>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    className={`${styles.input} ${styles.monoInput}`}
                    disabled={isMatchBusy}
                    value={matchConfig.gameCount}
                    onChange={(e) =>
                      setMatchConfig((prev) => ({
                        ...prev,
                        gameCount: Math.max(
                          1,
                          Math.min(24, Number(e.target.value) || 1),
                        ),
                      }))
                    }
                  />
                </div>

                <div className={styles.field}>
                  <label className={styles.fieldLabel}>Workers (1–4)</label>
                  <input
                    type="number"
                    min={1}
                    max={4}
                    className={`${styles.input} ${styles.monoInput}`}
                    disabled={isMatchBusy}
                    value={matchConfig.maxConcurrency}
                    onChange={(e) =>
                      setMatchConfig((prev) => ({
                        ...prev,
                        maxConcurrency: Math.max(
                          1,
                          Math.min(4, Number(e.target.value) || 1),
                        ),
                      }))
                    }
                  />
                </div>

                <div className={`${styles.field} ${styles.fieldFull}`}>
                  <label className={styles.checkRow}>
                    <input
                      type="checkbox"
                      className={styles.checkbox}
                      disabled={isMatchBusy}
                      checked={matchConfig.alternateColors}
                      onChange={(e) =>
                        setMatchConfig((prev) => ({
                          ...prev,
                          alternateColors: e.target.checked,
                        }))
                      }
                    />
                    <span>Alternate White/Black colors between games</span>
                  </label>
                </div>
              </div>

              <SideProfileEditor
                sideLabel="Side A (White G1)"
                profile={matchConfig.whiteProfile}
                profiles={allProfiles}
                registry={registry}
                disabled={isMatchBusy}
                onChange={(next) =>
                  setMatchConfig((prev) => ({
                    ...prev,
                    whiteProfile: next,
                    maxConcurrency:
                      next.engineId !== FIREBRAND_ENGINE_ID ||
                      prev.blackProfile.engineId !== FIREBRAND_ENGINE_ID
                        ? 1
                        : prev.maxConcurrency,
                  }))
                }
              />

              <SideProfileEditor
                sideLabel="Side B (Black G1)"
                profile={matchConfig.blackProfile}
                profiles={allProfiles}
                registry={registry}
                disabled={isMatchBusy}
                onChange={(next) =>
                  setMatchConfig((prev) => ({
                    ...prev,
                    blackProfile: next,
                    maxConcurrency:
                      prev.whiteProfile.engineId !== FIREBRAND_ENGINE_ID ||
                      next.engineId !== FIREBRAND_ENGINE_ID
                        ? 1
                        : prev.maxConcurrency,
                  }))
                }
              />

              <OpeningEditor
                opening={matchConfig.opening}
                disabled={isMatchBusy}
                onChange={(opening) =>
                  setMatchConfig((prev) => ({...prev, opening}))
                }
              />

              <OpeningBookConfigEditor
                openingBook={matchConfig.openingBook ?? {enabled: true, policy: 'weighted', maxPly: 16, minWeight: 1, variety: 3, safetyCheck: true}}
                bookSeed={matchConfig.bookSeed}
                disabled={isMatchBusy}
                onChangeOpeningBook={(openingBook) =>
                  setMatchConfig((prev) => ({...prev, openingBook}))
                }
                onChangeBookSeed={(bookSeed) =>
                  setMatchConfig((prev) => ({...prev, bookSeed}))
                }
              />

              <TimeControlEditor
                timeControl={matchConfig.timeControl}
                disabled={isMatchBusy}
                onChange={(timeControl) =>
                  setMatchConfig((prev) => ({...prev, timeControl}))
                }
              />
            </section>
          </aside>
        </div>
      )}

      {subTab === 'tournament' && (
        <div className={styles.matchLayoutGrid}>
          <div className={styles.stageColumn}>
            <div className={styles.controlBanner}>
              <div className={styles.bannerStatusCopy}>
                <span className={styles.bannerTitle}>
                  {tourneyState.config.name}
                </span>
                <span aria-hidden="true">·</span>
                <span>Status: {tourneyState.status}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {tourneyState.completedGamesCount} /{' '}
                  {tourneyState.totalGamesCount} games completed
                </span>
              </div>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  disabled={isTourneyBusy}
                  onClick={() => void applyAndStartTournament()}
                >
                  <Trophy size={14} />
                  Start Tournament
                </button>
                {tourneyState.status === 'running' && (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => void tournamentControllerRef.current?.pause()}
                  >
                    <Pause size={14} />
                    Pause
                  </button>
                )}
                {tourneyState.status === 'paused' && (
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => tournamentControllerRef.current?.resume()}
                  >
                    <Play size={14} />
                    Resume
                  </button>
                )}
                <button
                  type="button"
                  className={styles.stopBtn}
                  disabled={!isTourneyBusy}
                  onClick={() => void tournamentControllerRef.current?.stop()}
                >
                  <Square size={13} />
                  Stop
                </button>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={() => {
                    const pgn = exportArenaGamesPgn(tourneyState.games);
                    triggerPgnDownload(pgn, `${tourneyState.tournamentId}.pgn`);
                    onNotify('Exported Tournament PGN');
                  }}
                >
                  <Download size={13} />
                  Tournament PGN
                </button>
              </div>
            </div>

            {(tourneyError || tourneyState.errorMessage) && (
              <div className={styles.errorBox} role="alert">
                {tourneyError ?? tourneyState.errorMessage}
              </div>
            )}

            <section className={styles.card} aria-label="Tournament standings">
              <div className={styles.cardTitleRow}>
                <h2 className={styles.cardTitle}>Round-Robin Standings</h2>
                <span className={styles.cardMeta}>
                  {tourneyState.tieBreakPolicy}
                </span>
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Participant</th>
                      <th>Engine</th>
                      <th className={styles.numCell}>P</th>
                      <th className={styles.numCell}>W</th>
                      <th className={styles.numCell}>D</th>
                      <th className={styles.numCell}>L</th>
                      <th className={styles.numCell}>Pts</th>
                      <th className={styles.numCell}>%</th>
                      <th className={styles.numCell}>SB</th>
                      <th className={styles.numCell}>Rem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tourneyState.standings.map((row) => (
                      <tr key={row.participantId}>
                        <td className={styles.numCell}>{row.rank}</td>
                        <td>{row.label}</td>
                        <td>
                          {row.engineName} {row.engineVersion}
                        </td>
                        <td className={styles.numCell}>{row.played}</td>
                        <td className={styles.numCell}>{row.wins}</td>
                        <td className={styles.numCell}>{row.draws}</td>
                        <td className={styles.numCell}>{row.losses}</td>
                        <td className={styles.numCell}>
                          <strong>{row.points.toFixed(1)}</strong>
                        </td>
                        <td className={styles.numCell}>
                          {row.scorePercentage !== null
                            ? `${row.scorePercentage.toFixed(1)}%`
                            : '—'}
                        </td>
                        <td className={styles.numCell}>
                          {row.sonnebornBerger.toFixed(2)}
                        </td>
                        <td className={styles.numCell}>{row.gamesRemaining}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className={styles.card} aria-label="Tournament schedule">
              <div className={styles.cardTitleRow}>
                <h2 className={styles.cardTitle}>Schedule & Pairings</h2>
                <span className={styles.cardMeta}>
                  Click any pairing to inspect board & telemetry
                </span>
              </div>
              <div className={styles.gameSwitcherStrip}>
                {tourneyState.pairings.map((pair) => {
                  const wName =
                    participantMap.get(pair.whiteParticipantId)?.profile.label ??
                    pair.whiteParticipantId;
                  const bName =
                    participantMap.get(pair.blackParticipantId)?.profile.label ??
                    pair.blackParticipantId;
                  return (
                    <button
                      key={pair.pairingId}
                      type="button"
                      className={`${styles.gameChip} ${activeTourneyGame?.gameId === pair.gameId ? styles.gameChipActive : ''}`}
                      onClick={() =>
                        tournamentControllerRef.current?.selectGame(pair.gameId)
                      }
                    >
                      <span>R{pair.roundNumber}</span>
                      <span>·</span>
                      <span>
                        {wName} vs {bName}
                      </span>
                      <span>·</span>
                      <span>{pair.result}</span>
                      <span>·</span>
                      <span>{pair.status}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {activeTourneyGame && (
              <ArenaGameInspector
                game={activeTourneyGame}
                preferences={preferences}
                orientation={orientation}
                onFlipOrientation={() =>
                  setOrientation((o) => (o === 'white' ? 'black' : 'white'))
                }
                onSaveToLibrary={onSaveArenaGameToLibrary}
                onReplayInStudio={onReplayArenaGame}
                onNotify={onNotify}
              />
            )}
          </div>

          <aside className={styles.sidebarColumn}>
            <section className={styles.card} aria-label="Tournament setup">
              <div className={styles.cardTitleRow}>
                <h2 className={styles.cardTitle}>Tournament Setup</h2>
                <span className={styles.cardMeta}>
                  {tourneyParticipants.length} participants
                </span>
              </div>

              <div className={styles.formGrid}>
                <div className={`${styles.field} ${styles.fieldFull}`}>
                  <label className={styles.fieldLabel}>Tournament Name</label>
                  <input
                    type="text"
                    className={styles.input}
                    disabled={isTourneyBusy}
                    value={tourneyName}
                    onChange={(e) => setTourneyName(e.target.value)}
                  />
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>Games/Pairing</label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    className={`${styles.input} ${styles.monoInput}`}
                    disabled={isTourneyBusy}
                    value={tourneyGamesPerPair}
                    onChange={(e) =>
                      setTourneyGamesPerPair(
                        Math.max(1, Math.min(8, Number(e.target.value) || 1)),
                      )
                    }
                  />
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>Workers (1–4)</label>
                  <input
                    type="number"
                    min={1}
                    max={4}
                    className={`${styles.input} ${styles.monoInput}`}
                    disabled={isTourneyBusy}
                    value={tourneyConcurrency}
                    onChange={(e) =>
                      setTourneyConcurrency(
                        Math.max(1, Math.min(4, Number(e.target.value) || 1)),
                      )
                    }
                  />
                </div>

                <div className={`${styles.field} ${styles.fieldFull}`}>
                  <label className={styles.checkRow}>
                    <input
                      type="checkbox"
                      className={styles.checkbox}
                      disabled={isTourneyBusy}
                      checked={tourneyAlternate}
                      onChange={(e) => setTourneyAlternate(e.target.checked)}
                    />
                    <span>Alternate colors across pairing cycles</span>
                  </label>
                </div>
              </div>

              <div className={styles.sideConfigSubbox}>
                <div className={styles.sideConfigHeader}>
                  <span>Participants (2–8)</span>
                  <span className={styles.cardMeta}>Add available engine configs</span>
                </div>
                <div className={styles.participantList}>
                  {tourneyParticipants.map((part) => {
                    const partReg = registry.get(part.profile.engineId);
                    const specParts: string[] = [];
                    if (!partReg || partReg.capabilities.maxDepth) {
                      specParts.push(`D${part.profile.searchConfig.maxDepth ?? '?'}`);
                    }
                    specParts.push(`${part.profile.searchConfig.maxTimeMs ?? '?'}ms`);
                    if (!partReg || partReg.capabilities.transpositionTableToggle) {
                      specParts.push(
                        `TT ${part.profile.searchConfig.useTranspositionTable === false ? 'Off' : 'On'}`,
                      );
                    }
                    return (
                      <div key={part.participantId} className={styles.participantRow}>
                        <div className={styles.participantCopy}>
                          <span className={styles.participantLabel}>
                            {part.profile.label}
                          </span>
                          <span className={styles.participantSpec}>
                            {specParts.join(' · ')}
                          </span>
                        </div>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label={`Remove ${part.profile.label}`}
                          disabled={isTourneyBusy || tourneyParticipants.length <= 2}
                          onClick={() =>
                            setTourneyParticipants((prev) =>
                              prev.filter((p) => p.participantId !== part.participantId),
                            )
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    );
                  })}
                </div>

                {tourneyParticipants.length < 8 && (
                  <div className={styles.formGrid}>
                    {allProfiles.map((prof) => {
                      const profReg = registry.get(prof.engineId);
                      const fallbackIdentity = registry.get(FIREBRAND_ENGINE_ID)!.identity;
                      return (
                        <button
                          key={prof.profileId}
                          type="button"
                          className={styles.secondaryBtn}
                          disabled={isTourneyBusy || (profReg ? !profReg.available : false)}
                          onClick={() => {
                            const idx = tourneyParticipants.length + 1;
                            setTourneyParticipants((prev) => [
                              ...prev,
                              {
                                participantId: `part-${Date.now().toString(36)}-${idx}`,
                                profile: {
                                  ...prof,
                                  label: `${prof.label} #${idx}`,
                                },
                                identity: profReg?.identity ?? fallbackIdentity,
                              },
                            ]);
                          }}
                        >
                          <Plus size={12} />
                          {prof.label}
                        </button>
                      );
                    })}
                    {availableExternalRegs.map((extReg) => (
                      <button
                        key={`ext-${extReg.id}`}
                        type="button"
                        className={styles.secondaryBtn}
                        disabled={isTourneyBusy}
                        onClick={() => {
                          const idx = tourneyParticipants.length + 1;
                          setTourneyParticipants((prev) => [
                            ...prev,
                            {
                              participantId: `part-${Date.now().toString(36)}-${idx}`,
                              profile: {
                                profileId: `${extReg.id}-arena-${idx}`,
                                label: `${extReg.identity.name} #${idx}`,
                                engineId: extReg.id,
                                presetId: 'custom',
                                searchConfig: {
                                  ...(extReg.capabilities.maxDepth ? {maxDepth: 4} : {}),
                                  maxTimeMs: 750,
                                  maxNodes: 50_000,
                                  useTranspositionTable: true,
                                  clearTable: false,
                                },
                              },
                              identity: extReg.identity,
                            },
                          ]);
                        }}
                      >
                        <Plus size={12} />
                        {extReg.identity.name}
                      </button>
                    ))}
                  </div>
                )}

                {unavailableRegs.length > 0 && (
                  <div className={styles.noticeBox}>
                    Unavailable external engines ({unavailableRegs.map((r) => r.identity.name).join(', ')}) cannot enter tournament pairings until valid runtimes are installed and verified in Engine Manager.
                  </div>
                )}
              </div>

              <OpeningEditor
                opening={tourneyOpening}
                disabled={isTourneyBusy}
                onChange={setTourneyOpening}
              />

              <OpeningBookConfigEditor
                openingBook={tourneyOpeningBook}
                bookSeed={tourneyBookSeed}
                disabled={isTourneyBusy}
                onChangeOpeningBook={setTourneyOpeningBook}
                onChangeBookSeed={setTourneyBookSeed}
              />

              <TimeControlEditor
                timeControl={tourneyTimeControl}
                disabled={isTourneyBusy}
                onChange={setTourneyTimeControl}
              />
            </section>
          </aside>
        </div>
      )}

      {subTab === 'engines' && (
        <div className={styles.stageColumn}>
          <div className={styles.noticeBox} style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap'}}>
            <span>
              FIREBRAND executes real isolated worker games. External UCI engines become selectable in Arena matches and tournaments only after their assets are imported and pass a live UCI handshake in Engine Manager.
            </span>
            {onOpenEngineManager && (
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={onOpenEngineManager}
              >
                Open Engine Manager
              </button>
            )}
          </div>

          <div className={styles.engineGrid}>
            {registry.listAll().map((reg) => (
              <section key={reg.id} className={styles.engineCard}>
                <div className={styles.engineCardHead}>
                  <div>
                    <h2 className={styles.cardTitle}>
                      <Cpu
                        size={15}
                        style={{display: 'inline', verticalAlign: '-2px', marginRight: 6}}
                      />
                      {reg.identity.name}
                    </h2>
                    <span className={styles.cardMeta}>
                      {reg.identity.version} · {reg.identity.author} · Protocol:{' '}
                      {reg.identity.protocol}
                    </span>
                  </div>
                  <span
                    className={`${styles.statusLineText} ${reg.available ? styles.statusAvail : styles.statusUnavail}`}
                  >
                    {reg.available ? 'Available' : 'Unavailable'}
                  </span>
                </div>

                <p className={styles.ratingText}>{reg.availabilityReason}</p>

                <ul className={styles.reqList}>
                  {reg.runtimeRequirements.map((req, idx) => (
                    <li key={idx}>{req}</li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          <section className={styles.card} aria-label="Custom engine profile builder">
            <div className={styles.cardTitleRow}>
              <h2 className={styles.cardTitle}>Custom FIREBRAND Profiles</h2>
              <span className={styles.cardMeta}>
                Saved locally for Match & Tournament setup
              </span>
            </div>

            <div className={styles.formGrid}>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Profile Label</label>
                <input
                  type="text"
                  placeholder="e.g. Bullet No-TT D3"
                  className={styles.input}
                  value={newProfileLabel}
                  onChange={(e) => setNewProfileLabel(e.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Max Depth</label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  className={`${styles.input} ${styles.monoInput}`}
                  value={newProfileDepth}
                  onChange={(e) => setNewProfileDepth(Number(e.target.value) || 1)}
                />
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Move Time Limit (ms)</label>
                <input
                  type="number"
                  min={50}
                  max={30000}
                  className={`${styles.input} ${styles.monoInput}`}
                  value={newProfileTimeMs}
                  onChange={(e) => setNewProfileTimeMs(Number(e.target.value) || 50)}
                />
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Max Nodes</label>
                <input
                  type="number"
                  min={100}
                  max={5000000}
                  className={`${styles.input} ${styles.monoInput}`}
                  value={newProfileNodes}
                  onChange={(e) => setNewProfileNodes(Number(e.target.value) || 100)}
                />
              </div>
              <div className={`${styles.field} ${styles.fieldFull}`}>
                <label className={styles.checkRow}>
                  <input
                    type="checkbox"
                    className={styles.checkbox}
                    checked={newProfileUseTt}
                    onChange={(e) => setNewProfileUseTt(e.target.checked)}
                  />
                  <span>Enable Transposition Table</span>
                </label>
              </div>
            </div>

            {profileCreatorError && (
              <div className={styles.errorBox}>{profileCreatorError}</div>
            )}

            <div>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={handleAddProfile}
              >
                <Plus size={14} />
                Save Profile
              </button>
            </div>

            {customProfiles.length > 0 && (
              <div className={styles.participantList}>
                {customProfiles.map((prof) => (
                  <div key={prof.profileId} className={styles.participantRow}>
                    <div className={styles.participantCopy}>
                      <span className={styles.participantLabel}>{prof.label}</span>
                      <span className={styles.participantSpec}>
                        D{prof.searchConfig.maxDepth ?? '?'} ·{' '}
                        {prof.searchConfig.maxTimeMs ?? '?'}ms ·{' '}
                        {prof.searchConfig.maxNodes?.toLocaleString() ?? '?'} nodes ·
                        TT{' '}
                        {prof.searchConfig.useTranspositionTable === false
                          ? 'Off'
                          : 'On'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={styles.iconBtn}
                      aria-label={`Delete profile ${prof.label}`}
                      onClick={() => handleDeleteCustomProfile(prof.profileId)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {subTab === 'history' && (
        <div className={styles.historyGrid}>
          <section className={styles.card} aria-label="Saved Arena matches">
            <div className={styles.cardTitleRow}>
              <h2 className={styles.cardTitle}>Match History</h2>
              <span className={styles.cardMeta}>{matchHistory.length} saved</span>
            </div>
            {matchHistory.length === 0 ? (
              <p className={styles.ratingText}>
                Completed or stopped self-play matches will appear here.
              </p>
            ) : (
              <div className={styles.participantList}>
                {matchHistory.map((item) => (
                  <div key={item.matchId} className={styles.historyItem}>
                    <div className={styles.participantCopy}>
                      <span className={styles.participantLabel}>{item.name}</span>
                      <span className={styles.participantSpec}>
                        {item.summary.participantA.label} vs{' '}
                        {item.summary.participantB.label} ·{' '}
                        {item.summary.participantA.points.toFixed(1)}–
                        {item.summary.participantB.points.toFixed(1)} ({item.status})
                      </span>
                      <span className={styles.cardMeta}>
                        {item.summary.completedGames}/{item.gamesCount} completed ·{' '}
                        {new Date(item.updatedAt).toLocaleString()}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={styles.iconBtn}
                      aria-label={`Delete match ${item.name}`}
                      onClick={() => {
                        setMatchHistory(deleteArenaMatchSummary(item.matchId));
                        onNotify('Deleted match record');
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className={styles.card} aria-label="Saved Arena tournaments">
            <div className={styles.cardTitleRow}>
              <h2 className={styles.cardTitle}>Tournament History</h2>
              <span className={styles.cardMeta}>
                {tournamentHistory.length} saved
              </span>
            </div>
            {tournamentHistory.length === 0 ? (
              <p className={styles.ratingText}>
                Completed or stopped round-robin tournaments will appear here.
              </p>
            ) : (
              <div className={styles.participantList}>
                {tournamentHistory.map((item) => (
                  <div key={item.tournamentId} className={styles.historyItem}>
                    <div className={styles.participantCopy}>
                      <span className={styles.participantLabel}>{item.name}</span>
                      <span className={styles.participantSpec}>
                        Leader: {item.standings[0]?.label ?? '—'} (
                        {item.standings[0]?.points.toFixed(1) ?? '0.0'} pts) ·{' '}
                        {item.status}
                      </span>
                      <span className={styles.cardMeta}>
                        {item.completedGamesCount}/{item.totalGamesCount} games ·{' '}
                        {new Date(item.updatedAt).toLocaleString()}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={styles.iconBtn}
                      aria-label={`Delete tournament ${item.name}`}
                      onClick={() => {
                        setTournamentHistory(
                          deleteArenaTournamentSummary(item.tournamentId),
                        );
                        onNotify('Deleted tournament record');
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {subTab === 'benchmarks' && <BenchmarkPanel onNotify={onNotify} />}
    </div>
  );
}
