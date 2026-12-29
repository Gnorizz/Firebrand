import {AlertTriangle, Cpu, Flag, Scale, ShieldAlert} from 'lucide-react';
import type {
  ClaimableDrawReason,
  GameStatusInfo,
} from '../../chess/types/chess.types';
import styles from './GameControls.module.css';

interface GameStatusProps {
  status: GameStatusInfo;
  currentPly: number;
  totalPlies: number;
  isEngineThinking?: boolean;
  isEffectiveGameOver?: boolean;
  claimableDrawReasons?: readonly ClaimableDrawReason[];
  onClaimDraw?: (reason: ClaimableDrawReason) => void;
}

export function GameStatus({
  status,
  currentPly,
  totalPlies,
  isEngineThinking = false,
  isEffectiveGameOver,
  claimableDrawReasons = [],
  onClaimDraw,
}: GameStatusProps) {
  const isHistoricalView = currentPly < totalPlies;
  const gameOver = isEffectiveGameOver ?? status.isGameOver;
  const hasClaimable = !gameOver && !isHistoricalView && claimableDrawReasons.length > 0;
  const claimReason = claimableDrawReasons[0];

  const barClasses = [
    styles.statusBar,
    status.isCheck && !status.isCheckmate ? styles.statusBarCheck : '',
    gameOver ? styles.statusBarGameOver : '',
  ]
    .filter(Boolean)
    .join(' ');

  const displayLabel = isEngineThinking
    ? 'FIREBRAND thinking'
    : hasClaimable
      ? 'Draw claimable'
      : status.label;

  const displayDetail = isHistoricalView
    ? `Viewing ply ${currentPly} of ${totalPlies}`
    : isEngineThinking
      ? 'Calculating off the main thread…'
      : hasClaimable
        ? claimReason === 'threefold'
          ? 'Threefold repetition reached — play on or claim draw.'
          : 'Fifty-move threshold reached — play on or claim draw.'
        : status.detail;

  const displayResult = gameOver ? status.result : '*';

  return (
    <div className={barClasses} role="status" aria-live="polite">
      <div className={styles.statusLeft}>
        {isEngineThinking && (
          <Cpu size={15} aria-hidden="true" color="var(--accent-primary)" />
        )}
        {!isEngineThinking && (status.isCheckmate || status.kind === 'resignation') && (
          <Flag size={15} aria-hidden="true" color="var(--accent-primary)" />
        )}
        {!isEngineThinking && status.isCheck && !status.isCheckmate && (
          <ShieldAlert
            size={15}
            aria-hidden="true"
            color="var(--color-check-text)"
          />
        )}
        {!isEngineThinking && (hasClaimable || (gameOver && status.isDraw)) && (
          <Scale size={15} aria-hidden="true" color="var(--color-warning)" />
        )}
        {!isEngineThinking && isHistoricalView && !gameOver && !status.isCheck && (
          <AlertTriangle
            size={14}
            aria-hidden="true"
            color="var(--color-warning)"
          />
        )}

        <span
          className={`${styles.statusLabel} ${status.isCheck && !status.isCheckmate ? styles.statusLabelCheck : ''}`}
        >
          {displayLabel}
        </span>
        <span className={styles.statusSeparator} aria-hidden="true">
          ·
        </span>
        <span className={styles.statusDetail}>{displayDetail}</span>
      </div>

      <div className={styles.statusRight}>
        {hasClaimable && onClaimDraw && claimReason && (
          <button
            type="button"
            className={styles.claimDrawBtn}
            onClick={() => onClaimDraw(claimReason)}
          >
            Claim Draw
          </button>
        )}
        <span className={`${styles.statusResult} tabular-nums`}>
          {displayResult}
        </span>
      </div>
    </div>
  );
}

