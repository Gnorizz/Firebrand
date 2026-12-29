import {useEffect, useState} from 'react';
import {Cpu, Play, RotateCw, Square, Users} from 'lucide-react';
import type {PositionAnalysisState} from '../../chess/analysis';
import {FIREBRAND_ENGINE_INFO} from '../../chess/engine/integration';
import {
  SEARCH_LIMIT_PRESETS,
  validateUiSearchConfig,
  type HumanVsEngineState,
  type PlayMode,
  type SearchLimitPresetId,
} from '../../chess/game/humanVsEngine';
import type {BoardOrientation, PieceColor} from '../../chess/types/chess.types';
import {AnalysisDiagnosticsSection} from './AnalysisDiagnosticsSection';
import styles from './EnginePanel.module.css';

interface EnginePanelProps {
  engineState: HumanVsEngineState;
  analysisState: PositionAnalysisState;
  currentFen: string;
  currentPly: number;
  totalPlies: number;
  currentMoveNumber: number;
  orientation: BoardOrientation;
  onSwitchMode: (mode: PlayMode) => void;
  onChangeHumanColor: (color: PieceColor) => void;
  onApplyPreset: (presetId: Exclude<SearchLimitPresetId, 'custom'>) => void;
  onUpdateCustomConfig: (config: {
    maxDepth?: number;
    maxTimeMs?: number;
    maxNodes?: number;
  }) => {ok: true} | {ok: false; error: string};
  onStartNewMatch: () => void;
  onStopSearch: () => void;
  onRetryEngineMove: () => void;
  onAnalyzePosition: () => void;
  onStopAnalysis: () => void;
  onReturnToLatest: () => void;
  onSelectPly: (ply: number) => void;
}

export function EnginePanel({
  engineState,
  analysisState,
  currentFen,
  currentPly,
  totalPlies,
  currentMoveNumber,
  orientation,
  onSwitchMode,
  onChangeHumanColor,
  onApplyPreset,
  onUpdateCustomConfig,
  onStartNewMatch,
  onStopSearch,
  onRetryEngineMove,
  onAnalyzePosition,
  onStopAnalysis,
  onReturnToLatest,
  onSelectPly,
}: EnginePanelProps) {
  const [depthDraft, setDepthDraft] = useState(
    String(engineState.searchConfig.maxDepth ?? 4),
  );
  const [timeDraft, setTimeDraft] = useState(
    String(engineState.searchConfig.maxTimeMs ?? 1800),
  );
  const [nodesDraft, setNodesDraft] = useState(
    String(engineState.searchConfig.maxNodes ?? 250000),
  );
  const [configError, setConfigError] = useState<string | null>(null);

  useEffect(() => {
    setDepthDraft(String(engineState.searchConfig.maxDepth ?? ''));
    setTimeDraft(String(engineState.searchConfig.maxTimeMs ?? ''));
    setNodesDraft(String(engineState.searchConfig.maxNodes ?? ''));
  }, [
    engineState.searchConfig.maxDepth,
    engineState.searchConfig.maxTimeMs,
    engineState.searchConfig.maxNodes,
  ]);

  const handleApplyCustom = () => {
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

  const matchStatusLabel = (() => {
    if (engineState.isReviewMode) {
      return 'Read-only saved game review';
    }
    switch (engineState.engineStatus) {
      case 'thinking':
        return 'FIREBRAND thinking…';
      case 'ready':
        return 'Match ready';
      case 'stopped':
        return 'Match search stopped';
      case 'error':
        return 'Engine error';
      default:
        return 'Engine inactive (Free Play)';
    }
  })();

  const dotClass = [
    styles.statusDot,
    !engineState.isReviewMode && engineState.engineStatus === 'ready'
      ? styles.statusDotReady
      : '',
    !engineState.isReviewMode && engineState.engineStatus === 'thinking'
      ? styles.statusDotThinking
      : '',
    !engineState.isReviewMode && engineState.engineStatus === 'error'
      ? styles.statusDotError
      : '',
  ]
    .filter(Boolean)
    .join(' ');

  const activePreset = SEARCH_LIMIT_PRESETS.find(
    (p) => p.id === engineState.presetId,
  );

  return (
    <div className={styles.panelWrap}>
      {engineState.isReviewMode ? (
        <section className={styles.section} aria-label="Saved game review notice">
          <div className={styles.sectionHeader}>
            <span className={styles.sectionLabel}>Saved Game Review</span>
            <span className={styles.identityNote}>Read-only replay</span>
          </div>
          <p className={styles.limitNote}>
            Automatic FIREBRAND replies are disabled while reviewing a saved game. Use the Analysis controls below to evaluate any historical move read-only, or start a new match to play.
          </p>
          <div className={styles.actionRow}>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={onStartNewMatch}
            >
              <Play size={13} aria-hidden="true" />
              <span>Start New Match</span>
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* Mode selection */}
          <section className={styles.section} aria-label="Game mode">
            <div className={styles.sectionHeader}>
              <span className={styles.sectionLabel}>Game Mode</span>
              <span className={styles.identityNote}>
                {FIREBRAND_ENGINE_INFO.name} {FIREBRAND_ENGINE_INFO.version}
              </span>
            </div>
            <div className={styles.segmentedRow} role="group" aria-label="Select play mode">
              <button
                type="button"
                className={`${styles.segmentedBtn} ${engineState.mode === 'human_vs_engine' ? styles.segmentedBtnActive : ''}`}
                onClick={() => onSwitchMode('human_vs_engine')}
                aria-pressed={engineState.mode === 'human_vs_engine'}
              >
                <Cpu size={14} aria-hidden="true" />
                <span>vs FIREBRAND</span>
              </button>
              <button
                type="button"
                className={`${styles.segmentedBtn} ${engineState.mode === 'local' ? styles.segmentedBtnActive : ''}`}
                onClick={() => onSwitchMode('local')}
                aria-pressed={engineState.mode === 'local'}
              >
                <Users size={14} aria-hidden="true" />
                <span>Free Play</span>
              </button>
            </div>
          </section>

          {engineState.mode === 'human_vs_engine' && (
        <>
          <section className={styles.section} aria-label="Play color">
            <span className={styles.sectionLabel}>Your Side</span>
            <div className={styles.segmentedRow} role="group" aria-label="Choose your color">
              <button
                type="button"
                className={`${styles.segmentedBtn} ${engineState.humanColor === 'w' ? styles.segmentedBtnActive : ''}`}
                onClick={() => onChangeHumanColor('w')}
                aria-pressed={engineState.humanColor === 'w'}
              >
                White (first)
              </button>
              <button
                type="button"
                className={`${styles.segmentedBtn} ${engineState.humanColor === 'b' ? styles.segmentedBtnActive : ''}`}
                onClick={() => onChangeHumanColor('b')}
                aria-pressed={engineState.humanColor === 'b'}
              >
                Black (engine opens)
              </button>
            </div>
          </section>

          <section className={styles.section} aria-label="Search limits">
            <span className={styles.sectionLabel}>Match Search Limits</span>
            <div className={styles.presetRow} role="group" aria-label="Search limit presets">
              {SEARCH_LIMIT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`${styles.presetBtn} ${engineState.presetId === preset.id ? styles.presetBtnActive : ''}`}
                  onClick={() => {
                    setConfigError(null);
                    onApplyPreset(preset.id);
                  }}
                  aria-pressed={engineState.presetId === preset.id}
                  title={preset.description}
                >
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                className={`${styles.presetBtn} ${engineState.presetId === 'custom' ? styles.presetBtnActive : ''}`}
                onClick={handleApplyCustom}
                aria-pressed={engineState.presetId === 'custom'}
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
                  aria-label="Maximum search depth"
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
                  aria-label="Maximum thinking time in milliseconds"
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
                  aria-label="Maximum search nodes"
                />
              </label>
            </div>

            <p className={styles.limitNote}>
              {activePreset
                ? `${activePreset.label}: ${activePreset.description}. `
                : 'Custom limits active. '}
              Presets configure raw search limits only and carry no Elo rating.
            </p>

            {configError && (
              <p className={styles.feedbackError} role="alert">
                {configError}
              </p>
            )}
          </section>

          <div className={styles.actionRow}>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={onStartNewMatch}
            >
              <Play size={13} aria-hidden="true" />
              <span>Start New Match</span>
            </button>

            {engineState.canStopSearch && (
              <button
                type="button"
                className={styles.stopBtn}
                onClick={onStopSearch}
              >
                <Square size={12} aria-hidden="true" />
                <span>Stop</span>
              </button>
            )}

            {engineState.canRetryEngineMove && (
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={onRetryEngineMove}
              >
                <RotateCw size={13} aria-hidden="true" />
                <span>Move</span>
              </button>
            )}
          </div>

          <div className={styles.statusRow}>
            <span className={styles.statusBadge} role="status" aria-live="polite">
              <span className={dotClass} aria-hidden="true" />
              <span>{matchStatusLabel}</span>
            </span>
          </div>

          {engineState.telemetry?.source === 'book' && engineState.telemetry.bookInfo && (
            <p className={styles.feedbackNotice} role="status">
              Book move ({engineState.telemetry.bookInfo.eco}{' '}
              {engineState.telemetry.bookInfo.openingName}) ·{' '}
              {engineState.telemetry.bookInfo.policy} · share{' '}
              {engineState.telemetry.bookInfo.percentage.toFixed(1)}%
            </p>
          )}

          {engineState.lastError && (
            <p className={styles.feedbackError} role="alert">
              {engineState.lastError}
            </p>
          )}

          {engineState.lastNotice && !engineState.lastError && (
            <p className={styles.feedbackNotice} role="status">
              {engineState.lastNotice}
            </p>
          )}
        </>
      )}

          {engineState.mode === 'local' && (
            <p className={styles.limitNote}>
              Free Play lets both sides move on the shared board without automatic engine replies.
            </p>
          )}
        </>
      )}

      <hr className={styles.divider} />

      <AnalysisDiagnosticsSection
        analysisState={analysisState}
        currentFen={currentFen}
        currentPly={currentPly}
        totalPlies={totalPlies}
        currentMoveNumber={currentMoveNumber}
        orientation={orientation}
        isGameplayThinking={engineState.isEngineThinking}
        onAnalyzePosition={onAnalyzePosition}
        onStopAnalysis={onStopAnalysis}
        onReturnToLatest={onReturnToLatest}
        onSelectPly={onSelectPly}
      />
    </div>
  );
}
