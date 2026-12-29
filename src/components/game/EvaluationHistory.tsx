import {useMemo, useState} from 'react';
import {
  scoreToChartRatio,
  type EvaluationHistoryEntry,
} from '../../chess/analysis';
import styles from './EvaluationHistory.module.css';

interface EvaluationHistoryProps {
  entries: readonly EvaluationHistoryEntry[];
  currentPly: number;
  onSelectPly?: (ply: number) => void;
}

const CHART_WIDTH = 300;
const CHART_HEIGHT = 76;
const PAD_X = 10;
const PAD_Y = 8;

export function EvaluationHistory({
  entries,
  currentPly,
  onSelectPly,
}: EvaluationHistoryProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const points = useMemo(() => {
    const count = entries.length;
    if (count === 0) return [];
    const innerWidth = CHART_WIDTH - PAD_X * 2;
    const midY = CHART_HEIGHT / 2;
    const maxOffset = midY - PAD_Y;

    return entries.map((entry, idx) => {
      const x =
        count === 1 ? CHART_WIDTH / 2 : PAD_X + (idx / (count - 1)) * innerWidth;
      const ratio = scoreToChartRatio(entry.whiteEval);
      const y = midY - ratio * maxOffset;
      return {entry, x, y};
    });
  }, [entries]);

  const activePoint =
    points.find((p) => p.entry.id === hoveredId) ??
    points.find((p) => p.entry.ply === currentPly) ??
    points[points.length - 1] ??
    null;

  if (entries.length === 0) {
    return (
      <div className={styles.wrap} aria-label="Evaluation history">
        <div className={styles.header}>
          <span className={styles.title}>Evaluation History</span>
          <span className={styles.caption}>No searched positions</span>
        </div>
        <p className={styles.emptyText}>
          Recorded only after genuine completed search iterations or position analysis.
        </p>
      </div>
    );
  }

  const polylinePoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const midY = CHART_HEIGHT / 2;
  const areaPath =
    points.length > 1
      ? `M ${points[0].x.toFixed(1)},${midY} ` +
        points.map((p) => `L ${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') +
        ` L ${points[points.length - 1].x.toFixed(1)},${midY} Z`
      : '';

  return (
    <div className={styles.wrap} aria-label="Evaluation history">
      <div className={styles.header}>
        <span className={styles.title}>Evaluation History</span>
        {activePoint && (
          <span className={styles.caption}>
            Move {activePoint.entry.moveNumber}
            <span aria-hidden="true"> · </span>
            Depth {activePoint.entry.depth}
            <span aria-hidden="true"> · </span>
            {activePoint.entry.whiteEval.summary}
          </span>
        )}
      </div>

      <svg
        className={styles.chartSvg}
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        role="img"
        aria-label={`Evaluation chart across ${entries.length} searched position${
          entries.length === 1 ? '' : 's'
        }`}
      >
        {/* Subtle White (top) and Black (bottom) territory bands */}
        <rect
          x={0}
          y={0}
          width={CHART_WIDTH}
          height={midY}
          className={styles.whiteBand}
        />
        <rect
          x={0}
          y={midY}
          width={CHART_WIDTH}
          height={midY}
          className={styles.blackBand}
        />

        {/* Neutral 0.00 centerline */}
        <line
          x1={0}
          y1={midY}
          x2={CHART_WIDTH}
          y2={midY}
          className={styles.zeroLine}
        />

        {areaPath && <path d={areaPath} className={styles.areaFill} />}

        {points.length > 1 && (
          <polyline
            points={polylinePoints}
            className={styles.evalLine}
          />
        )}

        {points.map(({entry, x, y}) => {
          const isCurrent = entry.ply === currentPly;
          const isMate =
            entry.whiteEval.kind === 'mate' ||
            entry.whiteEval.kind === 'checkmate';

          return (
            <g
              key={entry.id}
              className={onSelectPly ? styles.pointInteractive : undefined}
              onMouseEnter={() => setHoveredId(entry.id)}
              onMouseLeave={() => setHoveredId(null)}
              onClick={() => onSelectPly?.(entry.ply)}
            >
              <title>
                {`Move ${entry.moveNumber} (ply ${entry.ply}) · Depth ${entry.depth} · ${entry.whiteEval.summary}`}
              </title>
              {isCurrent && (
                <line
                  x1={x}
                  y1={2}
                  x2={x}
                  y2={CHART_HEIGHT - 2}
                  className={styles.currentGuide}
                />
              )}
              {isMate ? (
                <polygon
                  points={`${x},${y - 4.2} ${x + 4.2},${y} ${x},${y + 4.2} ${x - 4.2},${y}`}
                  className={`${styles.matePoint} ${
                    isCurrent ? styles.pointActive : ''
                  }`}
                />
              ) : (
                <circle
                  cx={x}
                  cy={y}
                  r={isCurrent ? 3.8 : 2.6}
                  className={`${styles.cpPoint} ${
                    isCurrent ? styles.pointActive : ''
                  }`}
                />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
