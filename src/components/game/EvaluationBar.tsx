import {
  computeEvaluationBarWhiteFraction,
  describeOrientationAdvantage,
  type WhiteRelativeEvaluation,
} from '../../chess/analysis';
import type {BoardOrientation} from '../../chess/types/chess.types';
import styles from './EvaluationBar.module.css';

interface EvaluationBarProps {
  evaluation: WhiteRelativeEvaluation | null;
  orientation: BoardOrientation;
  isSearching?: boolean;
  depth?: number | null;
  isFromPriorMove?: boolean;
}

export function EvaluationBar({
  evaluation,
  orientation,
  isSearching = false,
  depth = null,
  isFromPriorMove = false,
}: EvaluationBarProps) {
  const whiteFraction = computeEvaluationBarWhiteFraction(evaluation);
  const whitePercent = Math.round(whiteFraction * 1000) / 10;

  const isWhiteAtBottom = orientation === 'white';
  const labelText = evaluation ? evaluation.barLabel : '—';

  // Place the numeric badge at the favored side's end (or bottom when equal/unsearched)
  const favorDirection = evaluation
    ? describeOrientationAdvantage(evaluation, orientation)
    : 'equal';
  const labelPlacement =
    favorDirection === 'top' ? 'top' : 'bottom';
  const labelColorTone =
    labelPlacement === 'top'
      ? isWhiteAtBottom
        ? 'onDark'
        : 'onLight'
      : isWhiteAtBottom
        ? 'onLight'
        : 'onDark';

  const statusDescriptor = evaluation
    ? `${evaluation.summary}${depth !== null && depth > 0 ? ` · Depth ${depth}` : ''}${
        isFromPriorMove ? ' (last searched move)' : ''
      }${isSearching ? ' · updating' : ''}`
    : isSearching
      ? 'Searching position…'
      : 'Unsearched position';

  return (
    <div
      className={`${styles.barOuter} ${isSearching ? styles.barSearching : ''}`}
      role="meter"
      aria-label={`Position evaluation: ${statusDescriptor}`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={whitePercent}
      aria-valuetext={statusDescriptor}
      data-orientation={orientation}
      data-white-percent={whitePercent.toFixed(1)}
      title={statusDescriptor}
    >
      <div
        className={`${styles.whiteFill} ${
          isWhiteAtBottom ? styles.whiteBottom : styles.whiteTop
        }`}
        style={{transform: `scaleY(${whiteFraction})`}}
        aria-hidden="true"
      />
      <div className={styles.midlineTick} aria-hidden="true" />
      <span
        className={`${styles.scoreLabel} ${
          labelPlacement === 'top' ? styles.labelTop : styles.labelBottom
        } ${labelColorTone === 'onLight' ? styles.labelOnLight : styles.labelOnDark}`}
        data-eval-label="true"
      >
        {labelText}
      </span>
    </div>
  );
}
