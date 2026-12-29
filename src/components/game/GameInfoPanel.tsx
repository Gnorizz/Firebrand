import {formatCastlingRights} from '../../chess/notation/FenService';
import type {
  CapturedPiecesSummary,
  FenComponents,
  GameMetadata,
  GameStatusInfo,
} from '../../chess/types/chess.types';
import styles from './MoveHistory.module.css';

interface GameInfoPanelProps {
  metadata: GameMetadata;
  fenComponents: FenComponents;
  status: GameStatusInfo;
  captured: CapturedPiecesSummary;
  legalMoveCount: number;
  isCustomStart: boolean;
  isReviewMode?: boolean;
  termination?: string;
  extraHeaders?: Record<string, string>;
  onUpdateMetadata: (partial: Partial<GameMetadata>) => void;
}

export function GameInfoPanel({
  metadata,
  fenComponents,
  status,
  captured,
  legalMoveCount,
  isCustomStart,
  isReviewMode = false,
  termination,
  extraHeaders,
  onUpdateMetadata,
}: GameInfoPanelProps) {
  const materialSummary =
    captured.materialDelta === 0
      ? 'Equal (0)'
      : captured.materialDelta > 0
        ? `White +${captured.materialDelta}`
        : `Black +${Math.abs(captured.materialDelta)}`;

  return (
    <div className={styles.panelSectionWrap}>
      <section className={styles.sectionBlock} aria-label="Game metadata">
        <h2 className={styles.sectionLabel}>Game details</h2>
        <p className={styles.sectionHint}>
          {isReviewMode
            ? 'Read-only during saved game replay. Edit saved details from the Game Library.'
            : 'Included in exported PGN headers.'}
        </p>

        <div className={styles.fieldGrid}>
          <label className={styles.fieldItem}>
            <span className={styles.fieldLabel}>White</span>
            <input
              type="text"
              className={styles.textInput}
              value={metadata.white}
              readOnly={isReviewMode}
              onChange={(e) => onUpdateMetadata({white: e.target.value})}
            />
          </label>

          <label className={styles.fieldItem}>
            <span className={styles.fieldLabel}>Black</span>
            <input
              type="text"
              className={styles.textInput}
              value={metadata.black}
              readOnly={isReviewMode}
              onChange={(e) => onUpdateMetadata({black: e.target.value})}
            />
          </label>

          <label className={`${styles.fieldItem} ${styles.fieldItemFull}`}>
            <span className={styles.fieldLabel}>Event</span>
            <input
              type="text"
              className={styles.textInput}
              value={metadata.event}
              readOnly={isReviewMode}
              onChange={(e) => onUpdateMetadata({event: e.target.value})}
            />
          </label>

          <label className={`${styles.fieldItem} ${styles.fieldItemFull}`}>
            <span className={styles.fieldLabel}>Site</span>
            <input
              type="text"
              className={styles.textInput}
              value={metadata.site}
              readOnly={isReviewMode}
              onChange={(e) => onUpdateMetadata({site: e.target.value})}
            />
          </label>

          <label className={styles.fieldItem}>
            <span className={styles.fieldLabel}>Date</span>
            <input
              type="text"
              className={styles.monoInput}
              value={metadata.date}
              readOnly={isReviewMode}
              onChange={(e) => onUpdateMetadata({date: e.target.value})}
              placeholder="YYYY.MM.DD"
            />
          </label>

          <label className={styles.fieldItem}>
            <span className={styles.fieldLabel}>Round</span>
            <input
              type="text"
              className={styles.monoInput}
              value={metadata.round}
              readOnly={isReviewMode}
              onChange={(e) => onUpdateMetadata({round: e.target.value})}
            />
          </label>
        </div>
      </section>

      <section className={styles.sectionBlock} aria-label="Position details">
        <h2 className={styles.sectionLabel}>Position facts</h2>
        <div className={styles.factList}>
          <div className={styles.factRow}>
            <span className={styles.factKey}>Side to move</span>
            <span className={styles.factVal}>
              {fenComponents.activeColor === 'w' ? 'White' : 'Black'}
            </span>
          </div>
          <div className={styles.factRow}>
            <span className={styles.factKey}>Move number</span>
            <span className={styles.factVal}>{fenComponents.fullMoveNumber}</span>
          </div>
          <div className={styles.factRow}>
            <span className={styles.factKey}>Halfmove clock</span>
            <span className={styles.factVal}>{fenComponents.halfMoveClock}</span>
          </div>
          <div className={styles.factRow}>
            <span className={styles.factKey}>Castling rights</span>
            <span className={styles.factVal}>
              {formatCastlingRights(fenComponents.castling)}
            </span>
          </div>
          <div className={styles.factRow}>
            <span className={styles.factKey}>En passant target</span>
            <span className={styles.factVal}>
              {fenComponents.enPassant === '-' ? 'None' : fenComponents.enPassant}
            </span>
          </div>
          <div className={styles.factRow}>
            <span className={styles.factKey}>Legal moves</span>
            <span className={styles.factVal}>{legalMoveCount}</span>
          </div>
          <div className={styles.factRow}>
            <span className={styles.factKey}>Material balance</span>
            <span className={styles.factVal}>{materialSummary}</span>
          </div>
          <div className={styles.factRow}>
            <span className={styles.factKey}>Start position</span>
            <span className={styles.factVal}>
              {isCustomStart ? 'Custom FEN' : 'Standard'}
            </span>
          </div>
          <div className={styles.factRow}>
            <span className={styles.factKey}>Result</span>
            <span className={styles.factVal}>{status.result}</span>
          </div>
          {termination && (
            <div className={styles.factRow}>
              <span className={styles.factKey}>Termination</span>
              <span className={styles.factVal}>{termination}</span>
            </div>
          )}
          {extraHeaders &&
            Object.entries(extraHeaders).map(([key, value]) => (
              <div key={key} className={styles.factRow}>
                <span className={styles.factKey}>{key}</span>
                <span className={styles.factVal}>{value}</span>
              </div>
            ))}
        </div>
      </section>
    </div>
  );
}
