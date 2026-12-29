import {useEffect} from 'react';
import type {
  PieceColor,
  PromotionPieceType,
  SquareName,
} from '../../chess/types/chess.types';
import {ChessPiece} from './ChessPiece';
import styles from './ChessBoard.module.css';

interface PromotionModalProps {
  color: PieceColor;
  from: SquareName;
  to: SquareName;
  onSelect: (piece: PromotionPieceType) => void;
  onCancel: () => void;
}

const PROMOTION_OPTIONS: {type: PromotionPieceType; label: string; key: string}[] = [
  {type: 'q', label: 'Queen', key: 'q'},
  {type: 'r', label: 'Rook', key: 'r'},
  {type: 'b', label: 'Bishop', key: 'b'},
  {type: 'n', label: 'Knight', key: 'n'},
];

export function PromotionModal({
  color,
  from,
  to,
  onSelect,
  onCancel,
}: PromotionModalProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
        return;
      }
      const lower = event.key.toLowerCase();
      if (lower === 'q' || event.key === '1') {
        event.preventDefault();
        onSelect('q');
      } else if (lower === 'r' || event.key === '2') {
        event.preventDefault();
        onSelect('r');
      } else if (lower === 'b' || event.key === '3') {
        event.preventDefault();
        onSelect('b');
      } else if (lower === 'n' || event.key === '4') {
        event.preventDefault();
        onSelect('n');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel, onSelect]);

  return (
    <div
      className={styles.promoBackdrop}
      role="dialog"
      aria-modal="true"
      aria-labelledby="promotion-dialog-title"
      onClick={onCancel}
    >
      <div className={styles.promoDialog} onClick={(e) => e.stopPropagation()}>
        <div className={styles.promoHeader}>
          <div>
            <h2 id="promotion-dialog-title" className={styles.promoTitle}>
              Promote pawn
            </h2>
            <p className={styles.promoSubtitle}>
              Select replacement piece for {from} to {to}
            </p>
          </div>
        </div>

        <div className={styles.promoGrid}>
          {PROMOTION_OPTIONS.map((option) => (
            <button
              key={option.type}
              type="button"
              className={styles.promoOption}
              onClick={() => onSelect(option.type)}
              aria-label={`Promote to ${option.label}`}
            >
              <div className={styles.promoPieceBox}>
                <ChessPiece color={color} type={option.type} />
              </div>
              <span className={styles.promoLabel}>{option.label}</span>
            </button>
          ))}
        </div>

        <button
          type="button"
          className={styles.promoCancelBtn}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
