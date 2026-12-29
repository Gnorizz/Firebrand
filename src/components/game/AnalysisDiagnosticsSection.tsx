import {useEffect, useMemo, useState} from 'react';
import {Activity, CornerDownRight, RotateCcw, Square} from 'lucide-react';
import {
  describeOrientationAdvantage,
  formatPvMoves,
  type PositionAnalysisState,
} from '../../chess/analysis';
import {
  SEARCH_LIMIT_PRESETS,
  validateUiSearchConfig,
  type SearchLimitPresetId,
} from '../../chess/game/humanVsEngine';
import type {BoardOrientation} from '../../chess/types/chess.types';
import {EvaluationHistory} from './EvaluationHistory';
import styles from './AnalysisDiagnosticsSection.module.css';

interface AnalysisDiagnosticsSectionProps {
  analysisState: PositionAnalysisState;
  currentFen: string;
  currentPly: number;
  totalPlies: number;
  currentMoveNumber: number;
  orientation: BoardOrientation;
  isGameplayThinking: boolean;
  showSearchLimitControls?: boolean;
  onAnalyzePosition: () => void;
  onStopAnalysis: () => void;
  onReturnToLatest: () => void;
  onSelectPly: (ply: number) => void;
  onApplyPreset?: (presetId: Exclude<SearchLimitPresetId, 'custom'>) => void;
  onUpdateCustomConfig?: (config: {
    maxDepth?: number;
    maxTimeMs?: number;
    maxNodes?: number;
  }) => {ok: true} | {ok: false; error: string};
}

function formatInteger(value: number): string {
  return Math.round(value).toLocaleString();
}

export function AnalysisDiagnosticsSection({
  analysisState,
  currentFen,
  currentPly,
  totalPlies,
  currentMoveNumber,
  orientation,
  isGameplayThinking,
  showSearchLimitControls = false,
  onAnalyzePosition,
  onStopAnalysis,
  onReturnToLatest,
  onSelectPly,
  onApplyPreset,
  onUpdateCustomConfig,
}: AnalysisDiagnosticsSectionProps) {
  const [depthDraft, setDepthDraft] = useState(
    String(analysisState.searchConfig.maxDepth ?? 6),
  );
  const [timeDraft, setTimeDraft] = useState(
    String(analysisState.searchConfig.maxTimeMs ?? 4000),
  );
  const [nodesDraft, setNodesDraft] = useState(
    String(analysisState.searchConfig.maxNodes ?? 1000000),
  );
  const [configError, setConfigError] = useState<string | null>(null);

  useEffect(() => {
    setDepthDraft(String(analysisState.searchConfig.maxDepth ?? ''));
    setTimeDraft(String(analysisState.searchConfig.maxTimeMs ?? ''));
    setNodesDraft(String(analysisState.searchConfig.maxNodes ?? ''));
  }, [
    analysisState.searchConfig.maxDepth,
    analysisState.searchConfig.maxTimeMs,
    analysisState.searchConfig.maxNodes,
  ]);

  const isViewingHistory = currentPly < totalPlies;
  const activeSnap = analysisState.currentPositionSnapshot;

  // Format PV safely in SAN (falling back to UCI only if conversion fails).
  // Strictly keyed to the CURRENTLY viewed FEN and the position-matched snapshot.
  const formattedPv = useMemo(() => {
    if (!activeSnap || activeSnap.pvUci.length === 0) {
      return null;
    }
    return formatPvMoves(currentFen, activeSnap.pvUci, activeSnap.depth);
  }, [activeSnap, currentFen]);

  const handleApplyCustom = () => {
    if (!onUpdateCustomConfig) return;
    setConfigError(null);
    const maxDepth = depthDraft.trim() ? Number(depthDraft) : undefined;
    const maxTimeMs = timeDraft.trim() ? Number(timeDraft) : undefined;
    const maxNodes = nodesDraft.trim() ? Number(nodesDraft) : undefined;
    const check = validateUiSearchConfig({maxDepth, maxTimeMs, maxNodes});
    if (!check.ok) {
      setConfigError(check.error);
      return;
    }
    const res = onUpdateCustomConfig(check.value);
    if (!res.ok) {
      setConfigError(res.error);
    }
  };

  const overallStatusText = (() => {
    if (analysisState.isAnalyzing) {
      if (activeSnap && !activeSnap.isComplete && activeSnap.depth > 0) {
        return `Analyzing · Depth ${activeSnap.depth} complete`;
      }
      return 'Analyzing position…';
    }
    if (isGameplayThinking) {
      return activeSnap && !activeSnap.isComplete && activeSnap.depth > 0
        ? `Engine searching · Depth ${activeSnap.depth} complete`
        : 'Engine searching…';
    }
    if (analysisState.status === 'error') {
      return 'Analysis error';
    }
    if (analysisState.status === 'stopped') {
      return activeSnap ? `Stopped at depth ${activeSnap.depth}` : 'Analysis stopped';
    }
    if (activeSnap) {
      return `Depth ${activeSnap.depth} · ${activeSnap.status}`;
    }
    return 'Not yet searched';
  })();

  const displayedEval =
    activeSnap?.whiteEval ??
    (!isViewingHistory ? analysisState.barEvaluation : null);

  const evalDirection = displayedEval
    ? describeOrientationAdvantage(displayedEval, orientation)
    : 'equal';

  return (
    <div className={styles.wrap} aria-label="Live analysis and evaluation">
      {/* Position context & Analysis action */}
      <section className={styles.section}>
        <div className={styles.headerRow}>
          <span className={styles.sectionLabel}>
            {isViewingHistory
              ? `Historical position · Move ${currentMoveNumber} (ply ${currentPly})`
              : currentPly === 0
                ? 'Starting position · Ply 0'
                : `Current position · Move ${currentMoveNumber}`}
          </span>
        </div>

        <div className={styles.actionRow}>
          <button
            type="button"
            className={styles.analyzeBtn}
            onClick={onAnalyzePosition}
            disabled={analysisState.isAnalyzing || isGameplayThinking}
            title={
              isViewingHistory
                ? 'Analyze this selected historical position without altering the game'
                : 'Analyze the current position without altering the game'
            }
          >
            <Activity size={13} aria-hidden="true" />
            <span>
              {analysisState.isAnalyzing
                ? 'Analyzing…'
                : activeSnap
                  ? 'Re-analyze'
                  : 'Analyze Position'}
            </span>
          </button>

          {analysisState.canStopAnalysis && (
            <button
              type="button"
              className={styles.stopBtn}
              onClick={onStopAnalysis}
            >
              <Square size={12} aria-hidden="true" />
              <span>Stop Analysis</span>
            </button>
          )}

          {isViewingHistory && (
            <button
              type="button"
              className={styles.returnBtn}
              onClick={onReturnToLatest}
              title="Return to the latest game position without changing game state"
            >
              <CornerDownRight size={13} aria-hidden="true" />
              <span>Return to Game</span>
            </button>
          )}
        </div>

        {showSearchLimitControls && onApplyPreset && onUpdateCustomConfig && (
          <div className={styles.limitsBlock}>
            <div className={styles.presetRow} role="group" aria-label="Analysis search limits">
              {SEARCH_LIMIT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`${styles.presetBtn} ${
                    analysisState.presetId === preset.id ? styles.presetBtnActive : ''
                  }`}
                  onClick={() => {
                    setConfigError(null);
                    onApplyPreset(preset.id);
                  }}
                  aria-pressed={analysisState.presetId === preset.id}
                  title={preset.description}
                >
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                className={`${styles.presetBtn} ${
                  analysisState.presetId === 'custom' ? styles.presetBtnActive : ''
                }`}
                onClick={handleApplyCustom}
                aria-pressed={analysisState.presetId === 'custom'}
              >
                Apply
              </button>
            </div>

            <div className={styles.limitsGrid}>
              <label className={styles.limitField}>
                <span className={styles.fieldLabel}>Max depth</span>
                <input
                  type="number"
                  min={1}
                  max={64}
                  step={1}
                  className={styles.monoInput}
                  value={depthDraft}
                  onChange={(e) => {
                    setDepthDraft(e.target.value);
                    if (configError) setConfigError(null);
                  }}
                  aria-label="Analysis maximum depth"
                />
              </label>
              <label className={styles.limitField}>
                <span className={styles.fieldLabel}>Time (ms)</span>
                <input
                  type="number"
                  min={0}
                  max={60000}
                  step={100}
                  className={styles.monoInput}
                  value={timeDraft}
                  onChange={(e) => {
                    setTimeDraft(e.target.value);
                    if (configError) setConfigError(null);
                  }}
                  aria-label="Analysis time limit in milliseconds"
                />
              </label>
              <label className={styles.limitField}>
                <span className={styles.fieldLabel}>Max nodes</span>
                <input
                  type="number"
                  min={1}
                  step={10000}
                  className={styles.monoInput}
                  value={nodesDraft}
                  onChange={(e) => {
                    setNodesDraft(e.target.value);
                    if (configError) setConfigError(null);
                  }}
                  aria-label="Analysis maximum nodes"
                />
              </label>
            </div>

            {configError && (
              <p className={styles.feedbackError} role="alert">
                {configError}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Evaluation & Search Status */}
      <section className={styles.section}>
        <div className={styles.statusRow}>
          <span className={styles.statusText} role="status" aria-live="polite">
            {overallStatusText}
          </span>
          <span className={styles.evalValue} data-testid="analysis-eval-label">
            {displayedEval ? displayedEval.label : '—'}
          </span>
        </div>

        {displayedEval && (
          <div className={styles.evalMeta}>
            {displayedEval.summary}
            {!activeSnap && analysisState.barEvaluationIsFromPriorMove && (
              <>
                <span aria-hidden="true"> · </span>
                <span>From previous searched move</span>
              </>
            )}
            <span aria-hidden="true"> · </span>
            <span>
              {evalDirection === 'equal'
                ? 'Level position'
                : evalDirection === 'bottom'
                  ? `Favors ${orientation === 'white' ? 'White' : 'Black'} (bottom)`
                  : `Favors ${orientation === 'white' ? 'Black' : 'White'} (top)`}
            </span>
          </div>
        )}

        {analysisState.lastError && (
          <div className={styles.errorRow} role="alert">
            <span>{analysisState.lastError}</span>
            <button
              type="button"
              className={styles.retryLinkBtn}
              onClick={onAnalyzePosition}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {analysisState.lastNotice && !analysisState.lastError && (
          <p className={styles.noticeText} role="status">
            {analysisState.lastNotice}
          </p>
        )}
      </section>

      {/* Live Principal Variation (Best Move separated from continuation) */}
      <section className={styles.section} aria-label="Principal variation">
        <div className={styles.headerRow}>
          <span className={styles.sectionLabel}>Principal Variation</span>
          {activeSnap && activeSnap.depth > 0 && (
            <span className={styles.pvDepthMeta}>
              Depth {activeSnap.depth}
              {!activeSnap.isComplete ? ' · iterating' : ''}
            </span>
          )}
        </div>

        {formattedPv && formattedPv.bestMove ? (
          <div className={styles.pvBox} data-testid="pv-box">
            <div className={styles.pvRow}>
              <span className={styles.pvBestMove} data-testid="pv-best-move">
                {formattedPv.bestMove.movePrefix
                  ? `${formattedPv.bestMove.movePrefix} ${formattedPv.bestMove.notation}`
                  : formattedPv.bestMove.notation}
              </span>
              {formattedPv.continuation.length > 0 && (
                <>
                  <span className={styles.pvDivider} aria-hidden="true">
                    │
                  </span>
                  <span className={styles.pvContinuation} data-testid="pv-continuation">
                    {formattedPv.continuation
                      .map((m) =>
                        m.movePrefix ? `${m.movePrefix} ${m.notation}` : m.notation,
                      )
                      .join(' ')}
                  </span>
                </>
              )}
            </div>
          </div>
        ) : (
          <p className={styles.emptyNote}>
            {activeSnap?.isTerminal
              ? `Terminal position (${activeSnap.status}) — no continuation moves.`
              : 'Run Analyze Position or play vs FIREBRAND to view the principal variation.'}
          </p>
        )}
      </section>

      {/* Compact Genuine Search Telemetry */}
      {activeSnap && (
        <section className={styles.section} aria-label="Search telemetry">
          <div className={styles.headerRow}>
            <span className={styles.sectionLabel}>Search Telemetry</span>
            <span className={styles.pvDepthMeta}>
              {activeSnap.isComplete ? 'Final iteration' : 'Completed iteration'}
            </span>
          </div>

          <div className={styles.statsGrid} data-testid="telemetry-grid">
            <div className={styles.statItem}>
              <span className={styles.statKey}>Depth</span>
              <span className={styles.statValue}>{activeSnap.depth}</span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statKey}>Status</span>
              <span className={styles.statValue}>{activeSnap.status}</span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statKey}>Nodes</span>
              <span className={styles.statValue}>{formatInteger(activeSnap.nodes)}</span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statKey}>Q-Nodes</span>
              <span className={styles.statValue}>{formatInteger(activeSnap.qNodes)}</span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statKey}>Total Nodes</span>
              <span className={styles.statValue}>
                {formatInteger(activeSnap.totalNodes)}
              </span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statKey}>NPS</span>
              <span className={styles.statValue}>
                {formatInteger(activeSnap.nodesPerSecond)}
              </span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statKey}>Elapsed</span>
              <span className={styles.statValue}>
                {Math.round(activeSnap.elapsedMs)} ms
              </span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statKey}>TT Hits</span>
              <span className={styles.statValue}>{formatInteger(activeSnap.ttHits)}</span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statKey}>TT Cutoffs</span>
              <span className={styles.statValue}>
                {formatInteger(activeSnap.ttCutoffs)}
              </span>
            </div>
            <div className={styles.statItem}>
              <span className={styles.statKey}>TT Stores</span>
              <span className={styles.statValue}>
                {formatInteger(activeSnap.ttStores)}
              </span>
            </div>
          </div>
        </section>
      )}

      {/* Evaluation History Visualization */}
      <EvaluationHistory
        entries={analysisState.history}
        currentPly={currentPly}
        onSelectPly={onSelectPly}
      />
    </div>
  );
}
