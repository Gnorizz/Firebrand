import type {DragEvent} from 'react';
import type {
  PiecePlacement,
  SquareName,
} from '../../chess/types/chess.types';
import {ChessPiece} from './ChessPiece';
import styles from './ChessBoard.module.css';

interface ChessSquareProps {
  square: SquareName;
  isLight: boolean;
  piece: PiecePlacement | null;
  isSelected: boolean;
  isLastMove: boolean;
  isLegalTarget: boolean;
  isCaptureTarget: boolean;
  isInCheck: boolean;
  isInteractive: boolean;
  isDraggable: boolean;
  isDragOver: boolean;
  showRankCoord: boolean;
  showFileCoord: boolean;
  onSquareClick: (square: SquareName) => void;
  onPieceDragStart: (square: SquareName, event: DragEvent<HTMLDivElement>) => void;
  onSquareDragOver: (square: SquareName, event: DragEvent<HTMLButtonElement>) => void;
  onSquareDragLeave: (square: SquareName) => void;
  onSquareDrop: (square: SquareName, event: DragEvent<HTMLButtonElement>) => void;
  onPieceDragEnd: () => void;
}

const PIECE_LABELS: Record<string, string> = {
  p: 'pawn',
  n: 'knight',
  b: 'bishop',
  r: 'rook',
  q: 'queen',
  k: 'king',
};

export function ChessSquare({
  square,
  isLight,
  piece,
  isSelected,
  isLastMove,
  isLegalTarget,
  isCaptureTarget,
  isInCheck,
  isInteractive,
  isDraggable,
  isDragOver,
  showRankCoord,
  showFileCoord,
  onSquareClick,
  onPieceDragStart,
  onSquareDragOver,
  onSquareDragLeave,
  onSquareDrop,
  onPieceDragEnd,
}: ChessSquareProps) {
  const classes = [
    styles.square,
    isLight ? styles.squareLight : styles.squareDark,
    isLastMove
      ? isLight
        ? styles.squareLastMoveLight
        : styles.squareLastMoveDark
      : '',
    isSelected ? styles.squareSelected : '',
    isInCheck ? styles.squareCheck : '',
    isInteractive ? styles.squareInteractive : '',
    isDragOver ? styles.squareDragOver : '',
  ]
    .filter(Boolean)
    .join(' ');

  const pieceDesc = piece
    ? `${piece.color === 'w' ? 'white' : 'black'} ${PIECE_LABELS[piece.type]}`
    : 'empty';
  const flags: string[] = [];
  if (isSelected) flags.push('selected');
  if (isInCheck) flags.push('in check');
  if (isLegalTarget) flags.push(isCaptureTarget ? 'legal capture' : 'legal move');
  if (isLastMove) flags.push('last move');
  const ariaLabel = `${square}, ${pieceDesc}${flags.length > 0 ? `, ${flags.join(', ')}` : ''}`;

  return (
    <button
      type="button"
      className={classes}
      data-square={square}
      aria-label={ariaLabel}
      aria-pressed={isSelected}
      onClick={() => onSquareClick(square)}
      onDragOver={(e) => onSquareDragOver(square, e)}
      onDragLeave={() => onSquareDragLeave(square)}
      onDrop={(e) => onSquareDrop(square, e)}
    >
      {showRankCoord && (
        <span className={styles.coordRank} aria-hidden="true">
          {square[1]}
        </span>
      )}

      {showFileCoord && (
        <span className={styles.coordFile} aria-hidden="true">
          {square[0]}
        </span>
      )}

      {piece && (
        <div
          className={`${styles.pieceWrap} ${isDraggable ? styles.pieceDraggable : ''}`}
          draggable={isDraggable}
          onDragStart={(e) => onPieceDragStart(square, e)}
          onDragEnd={onPieceDragEnd}
        >
          <ChessPiece
            color={piece.color}
            type={piece.type}
            className={styles.pieceSvg}
          />
        </div>
      )}

      {isLegalTarget && !isCaptureTarget && (
        <span className={styles.legalDot} aria-hidden="true" />
      )}
      {isLegalTarget && isCaptureTarget && (
        <span className={styles.legalCaptureRing} aria-hidden="true" />
      )}
    </button>
  );
}
