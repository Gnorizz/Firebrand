import type {PieceColor, PieceType} from '../../chess/types/chess.types';
import {ChessPiece} from '../chessboard/ChessPiece';
import styles from './GameControls.module.css';

interface PlayerStripProps {
  name: string;
  color: PieceColor;
  isSideToMove: boolean;
  isGameOver: boolean;
  capturedOpponentPieces: PieceType[];
  materialAdvantage: number;
  badge?: string;
  isThinking?: boolean;
}

export function PlayerStrip({
  name,
  color,
  isSideToMove,
  isGameOver,
  capturedOpponentPieces,
  materialAdvantage,
  badge,
  isThinking = false,
}: PlayerStripProps) {
  const opponentColor: PieceColor = color === 'w' ? 'b' : 'w';
  const sideLabel = color === 'w' ? 'White' : 'Black';

  return (
    <div className={styles.playerStrip}>
      <div className={styles.playerIdentity}>
        <span
          className={`${styles.playerSwatch} ${color === 'w' ? styles.playerSwatchWhite : styles.playerSwatchBlack}`}
          aria-hidden="true"
        />
        <span className={styles.playerName}>{name}</span>
        {badge && <span className={styles.playerBadge}>{badge}</span>}
        <span className={styles.playerSideText}>{sideLabel}</span>
        {isThinking && !isGameOver && (
          <span className={styles.playerTurnMarker}>· Thinking…</span>
        )}
        {!isThinking && isSideToMove && !isGameOver && (
          <span className={styles.playerTurnMarker}>· To move</span>
        )}
      </div>

      <div className={styles.capturedRow}>
        {capturedOpponentPieces.length > 0 && (
          <div
            className={styles.capturedIcons}
            aria-label={`${capturedOpponentPieces.length} captured opponent pieces`}
          >
            {capturedOpponentPieces.map((pieceType, idx) => (
              <ChessPiece
                key={`${pieceType}-${idx}`}
                color={opponentColor}
                type={pieceType}
                className={styles.capturedPieceIcon}
              />
            ))}
          </div>
        )}
        {materialAdvantage > 0 && (
          <span
            className={styles.materialAdvantage}
            title="Material count difference from pieces on the board (not an engine evaluation)"
          >
            +{materialAdvantage}
          </span>
        )}
      </div>
    </div>
  );
}
