import {useEffect, useMemo, useRef} from 'react';
import type {GameStatusInfo, MoveRecord} from '../../chess/types/chess.types';
import styles from './MoveHistory.module.css';

interface MoveHistoryProps {
  moves: MoveRecord[];
  currentPly: number;
  status: GameStatusInfo;
  isCustomStart: boolean;
  startingSide: 'w' | 'b';
  commentsByPly?: Record<number, string>;
  onSelectPly: (ply: number) => void;
}

interface PairedRow {
  moveNumber: number;
  white?: MoveRecord;
  black?: MoveRecord;
}

export function MoveHistory({
  moves,
  currentPly,
  status,
  isCustomStart,
  startingSide,
  commentsByPly,
  onSelectPly,
}: MoveHistoryProps) {
  const activeRef = useRef<HTMLButtonElement | null>(null);

  const rows = useMemo<PairedRow[]>(() => {
    const grouped: PairedRow[] = [];
    for (const move of moves) {
      if (move.color === 'w') {
        grouped.push({moveNumber: move.moveNumber, white: move});
      } else {
        const last = grouped[grouped.length - 1];
        if (last && last.moveNumber === move.moveNumber && !last.black) {
          last.black = move;
        } else {
          grouped.push({moveNumber: move.moveNumber, black: move});
        }
      }
    }
    return grouped;
  }, [moves]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({block: 'nearest', behavior: 'smooth'});
  }, [currentPly]);

  return (
    <div className={styles.historyRoot}>
      <div className={styles.historyHeader}>
        <h2 className={styles.historyTitle}>Move history</h2>
        <span className={styles.historyMeta}>
          {currentPly} / {moves.length} plies
        </span>
      </div>

      <div className={styles.historyScroll}>
        {moves.length === 0 ? (
          <div className={styles.emptyState}>
            <p className={styles.emptyTitle}>No moves recorded</p>
            <p className={styles.emptyBody}>
              {isCustomStart
                ? `Loaded position — ${startingSide === 'w' ? 'White' : 'Black'} to move. Select a piece on the board to begin.`
                : 'Select a White piece on the board to make the opening move.'}
            </p>
          </div>
        ) : (
          <div className={styles.moveTable} role="list" aria-label="Game moves">
            {rows.map((row) => (
              <div
                key={`${row.moveNumber}-${row.white?.ply ?? row.black?.ply}`}
                className={styles.moveRow}
                role="listitem"
              >
                <span className={styles.moveNumber}>{row.moveNumber}.</span>

                {row.white ? (
                  <button
                    ref={currentPly === row.white.ply ? activeRef : undefined}
                    type="button"
                    className={`${styles.moveCell} ${currentPly === row.white.ply ? styles.moveCellActive : ''}`}
                    onClick={() => onSelectPly(row.white!.ply)}
                    aria-current={currentPly === row.white.ply ? 'step' : undefined}
                  >
                    {row.white.san}
                  </button>
                ) : (
                  <span className={styles.moveCellPlaceholder} aria-hidden="true">
                    ...
                  </span>
                )}

                {row.black ? (
                  <button
                    ref={currentPly === row.black.ply ? activeRef : undefined}
                    type="button"
                    className={`${styles.moveCell} ${currentPly === row.black.ply ? styles.moveCellActive : ''}`}
                    onClick={() => onSelectPly(row.black!.ply)}
                    aria-current={currentPly === row.black.ply ? 'step' : undefined}
                  >
                    {row.black.san}
                  </button>
                ) : (
                  <span aria-hidden="true" />
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {commentsByPly?.[currentPly] && (
        <div className={styles.commentBox} aria-label="Move comment">
          {commentsByPly[currentPly]}
        </div>
      )}

      <div className={styles.historyFooter}>
        <span>{status.label}</span>
        <span className={styles.footerMono}>{status.result}</span>
      </div>
    </div>
  );
}
