import {
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Flag,
  Handshake,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
} from 'lucide-react';
import styles from './GameControls.module.css';

interface GameControlsProps {
  canUndo: boolean;
  canRedo: boolean;
  hasMoves: boolean;
  isReviewMode?: boolean;
  canStopSearch?: boolean;
  canOfferDraw?: boolean;
  canResign?: boolean;
  onGoToStart: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onGoToEnd: () => void;
  onFlipBoard: () => void;
  onRestart: () => void;
  onNewGame: () => void;
  onSaveGame: () => void;
  onStopSearch?: () => void;
  onOfferDraw?: () => void;
  onResign?: () => void;
}

export function GameControls({
  canUndo,
  canRedo,
  hasMoves,
  isReviewMode = false,
  canStopSearch = false,
  canOfferDraw = false,
  canResign = false,
  onGoToStart,
  onUndo,
  onRedo,
  onGoToEnd,
  onFlipBoard,
  onRestart,
  onNewGame,
  onSaveGame,
  onStopSearch,
  onOfferDraw,
  onResign,
}: GameControlsProps) {
  return (
    <div className={styles.controlsWrap}>
      <div className={styles.controlsRow}>
        <div
          className={styles.controlGroup}
          role="group"
          aria-label="Move navigation"
        >
          <button
            type="button"
            className={styles.iconBtn}
            onClick={onGoToStart}
            disabled={!canUndo}
            title="Go to start (Home)"
            aria-label="Go to starting position"
          >
            <ChevronsLeft size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={onUndo}
            disabled={!canUndo}
            title={isReviewMode ? 'Previous move (Left Arrow)' : 'Undo move (Left Arrow)'}
            aria-label={isReviewMode ? 'Previous move' : 'Undo move'}
          >
            <ChevronLeft size={16} aria-hidden="true" />
            <span>{isReviewMode ? 'Prev' : 'Undo'}</span>
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={onRedo}
            disabled={!canRedo}
            title={isReviewMode ? 'Next move (Right Arrow)' : 'Redo move (Right Arrow)'}
            aria-label={isReviewMode ? 'Next move' : 'Redo move'}
          >
            <span>{isReviewMode ? 'Next' : 'Redo'}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={onGoToEnd}
            disabled={!canRedo}
            title="Go to latest move (End)"
            aria-label="Go to latest move"
          >
            <ChevronsRight size={16} aria-hidden="true" />
          </button>
        </div>

        <div
          className={styles.controlGroup}
          role="group"
          aria-label="Board and game actions"
        >
          {canStopSearch && onStopSearch && (
            <button
              type="button"
              className={styles.stopActionBtn}
              onClick={onStopSearch}
              title="Stop active engine search"
              aria-label="Stop thinking"
            >
              <Square size={12} aria-hidden="true" />
              <span>Stop</span>
            </button>
          )}
          {!isReviewMode && onOfferDraw && (
            <button
              type="button"
              className={styles.iconBtn}
              onClick={onOfferDraw}
              disabled={!canOfferDraw}
              title="Offer draw"
              aria-label="Offer draw"
            >
              <Handshake size={15} aria-hidden="true" />
              <span>Draw</span>
            </button>
          )}
          {!isReviewMode && onResign && (
            <button
              type="button"
              className={styles.iconBtn}
              onClick={onResign}
              disabled={!canResign}
              title="Resign current game"
              aria-label="Resign game"
            >
              <Flag size={14} aria-hidden="true" />
              <span>Resign</span>
            </button>
          )}
          <button
            type="button"
            className={styles.iconBtn}
            onClick={onFlipBoard}
            title="Flip board orientation (F)"
            aria-label="Flip board orientation"
          >
            <RefreshCw size={15} aria-hidden="true" />
            <span>Flip</span>
          </button>
          {!isReviewMode && (
            <>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={onRestart}
                disabled={!hasMoves && !canStopSearch}
                title="Restart current position"
                aria-label="Restart current game"
              >
                <RotateCcw size={15} aria-hidden="true" />
                <span>Restart</span>
              </button>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={onSaveGame}
                title="Save game to local library"
                aria-label="Save game to library"
              >
                <BookmarkPlus size={15} aria-hidden="true" />
                <span>Save</span>
              </button>
            </>
          )}
          <button
            type="button"
            className={styles.primaryActionBtn}
            onClick={onNewGame}
            title="Start a new standard game"
            aria-label="New game"
          >
            <Plus size={15} aria-hidden="true" />
            <span>New Game</span>
          </button>
        </div>
      </div>
    </div>
  );
}

