import {useMemo, useRef, useState} from 'react';
import {Download, Play, Trash2, Upload} from 'lucide-react';
import {
  DEFAULT_BENCHMARK_POSITIONS,
  DEFAULT_TEST_SUITE_POSITIONS,
  compareBenchmarkRuns,
  deleteSavedBenchmarkRun,
  exportBenchmarkRunToJson,
  exportComparisonToJson,
  exportMatchGamesToCsv,
  exportPositionRecordsToCsv,
  exportSuiteResultsToCsv,
  loadSavedBenchmarkRuns,
  parseBenchmarkRunJson,
  runTacticalSuite,
  runWorkerPositionBenchmark,
  saveBenchmarkRun,
  triggerTextDownload,
  type BenchmarkSuiteRun,
  type MetricDelta,
} from '../../chess/benchmark';
import {createBrowserEngineSession} from '../../chess/engine/integration';
import styles from './BenchmarkPanel.module.css';

interface BenchmarkPanelProps {
  onNotify: (message: string) => void;
}

function formatNum(value: number | null | undefined, suffix = ''): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toLocaleString()}${suffix}`;
}

function formatDelta(delta: MetricDelta, suffix = ''): string {
  if (delta.absoluteDelta === null) return '—';
  const sign = delta.absoluteDelta > 0 ? '+' : '';
  const pct =
    delta.percentDelta !== null
      ? ` (${delta.percentDelta > 0 ? '+' : ''}${delta.percentDelta.toFixed(1)}%)`
      : '';
  return `${sign}${delta.absoluteDelta.toLocaleString()}${suffix}${pct}`;
}

export function BenchmarkPanel({onNotify}: BenchmarkPanelProps) {
  const [runs, setRuns] = useState<BenchmarkSuiteRun[]>(() => loadSavedBenchmarkRuns());
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    () => loadSavedBenchmarkRuns()[0]?.runId ?? null,
  );
  const [compareBaseId, setCompareBaseId] = useState<string>('');
  const [compareCandId, setCompareCandId] = useState<string>('');

  const [runLabel, setRunLabel] = useState('Baseline D4');
  const [maxDepth, setMaxDepth] = useState<number>(4);
  const [useTT, setUseTT] = useState(true);
  const [running, setRunning] = useState(false);
  const [progressText, setProgressText] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedRun = useMemo(
    () => runs.find((r) => r.runId === selectedRunId) ?? runs[0] ?? null,
    [runs, selectedRunId],
  );

  const comparison = useMemo(() => {
    if (!compareBaseId || !compareCandId || compareBaseId === compareCandId) {
      return null;
    }
    const base = runs.find((r) => r.runId === compareBaseId);
    const cand = runs.find((r) => r.runId === compareCandId);
    if (!base || !cand) return null;
    return compareBenchmarkRuns(base, cand);
  }, [runs, compareBaseId, compareCandId]);

  const handleRunPositionBenchmark = async () => {
    if (running) return;
    setRunning(true);
    setProgressText('Initialising isolated Web Worker…');
    const session = createBrowserEngineSession();
    try {
      const result = await runWorkerPositionBenchmark({
        session,
        label: runLabel.trim() || `Position benchmark D${maxDepth}`,
        positions: DEFAULT_BENCHMARK_POSITIONS,
        maxDepth,
        useTranspositionTable: useTT,
        onProgress: (done, total, posId) => {
          setProgressText(`Position ${done}/${total}: ${posId}`);
        },
      });
      const updated = saveBenchmarkRun(result);
      setRuns(updated);
      setSelectedRunId(result.runId);
      if (!compareBaseId && updated.length >= 2) {
        setCompareBaseId(updated[1].runId);
        setCompareCandId(updated[0].runId);
      }
      onNotify(`Saved benchmark run "${result.label}" (${result.positionRecords.length} positions).`);
    } catch (error) {
      onNotify(
        error instanceof Error
          ? `Benchmark failed: ${error.message}`
          : 'Benchmark failed due to an unexpected error.',
      );
    } finally {
      session.dispose();
      setRunning(false);
      setProgressText(null);
    }
  };

  const handleRunTacticalSuite = () => {
    if (running) return;
    setRunning(true);
    setProgressText('Running multi-category test suite…');
    setTimeout(() => {
      try {
        const result = runTacticalSuite({
          label: runLabel.trim() || `Test suite D${maxDepth}`,
          entries: DEFAULT_TEST_SUITE_POSITIONS,
          maxDepth,
          useTranspositionTable: useTT,
        });
        const updated = saveBenchmarkRun(result);
        setRuns(updated);
        setSelectedRunId(result.runId);
        onNotify(
          `Test suite completed: ${result.suiteSummary?.solvedCount ?? 0}/${result.suiteSummary?.scoredPositions ?? 0} scored positions solved.`,
        );
      } catch (error) {
        onNotify(
          error instanceof Error
            ? `Test suite failed: ${error.message}`
            : 'Test suite failed.',
        );
      } finally {
        setRunning(false);
        setProgressText(null);
      }
    }, 10);
  };

  const handleDeleteRun = (runId: string) => {
    const updated = deleteSavedBenchmarkRun(runId);
    setRuns(updated);
    if (selectedRunId === runId) {
      setSelectedRunId(updated[0]?.runId ?? null);
    }
    if (compareBaseId === runId) setCompareBaseId('');
    if (compareCandId === runId) setCompareCandId('');
    onNotify('Deleted saved benchmark run.');
  };

  const handleExportJson = (run: BenchmarkSuiteRun) => {
    const res = triggerTextDownload(
      exportBenchmarkRunToJson(run),
      `firebrand-${run.runId}.json`,
      'application/json;charset=utf-8',
    );
    onNotify(res.initiated ? 'Exported benchmark JSON.' : res.error ?? 'Export unavailable.');
  };

  const handleExportCsv = (run: BenchmarkSuiteRun) => {
    const csv =
      run.kind === 'match'
        ? exportMatchGamesToCsv(run)
        : run.kind === 'tactical_suite'
          ? exportSuiteResultsToCsv(run)
          : exportPositionRecordsToCsv(run);
    const res = triggerTextDownload(
      csv,
      `firebrand-${run.runId}.csv`,
      'text/csv;charset=utf-8',
    );
    onNotify(res.initiated ? 'Exported benchmark CSV.' : res.error ?? 'Export unavailable.');
  };

  const handleExportComparison = () => {
    if (!comparison) return;
    const res = triggerTextDownload(
      exportComparisonToJson(comparison),
      `firebrand-comparison-${comparison.baselineRunId}-vs-${comparison.candidateRunId}.json`,
      'application/json;charset=utf-8',
    );
    onNotify(res.initiated ? 'Exported comparison JSON.' : res.error ?? 'Export unavailable.');
  };

  const handleImportJson = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseBenchmarkRunJson(text);
      if (!parsed.ok) {
        onNotify(`Import rejected: ${parsed.error}`);
        return;
      }
      const updated = saveBenchmarkRun(parsed.run);
      setRuns(updated);
      setSelectedRunId(parsed.run.runId);
      onNotify(`Imported benchmark run "${parsed.run.label}".`);
    } catch {
      onNotify('Failed to read benchmark JSON file.');
    }
  };

  return (
    <div className={styles.panelRoot}>
      <section className={styles.controlsCard} aria-label="Benchmark runner">
        <div className={styles.sectionHeader}>
          <div>
            <h2 className={styles.sectionTitle}>Benchmark & Measurement Suite</h2>
            <p className={styles.sectionMeta}>
              Reproducible position benchmarks, EPD test suites, and run comparisons.
              Efficiency, evaluation behaviour, and playing strength are kept strictly separate.
            </p>
          </div>
          <div className={styles.actionRow}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className={styles.hiddenFileInput}
              onChange={handleImportJson}
            />
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={14} aria-hidden="true" />
              <span>Import JSON</span>
            </button>
          </div>
        </div>

        <div className={styles.controlsGrid}>
          <label className={styles.field}>
            <span className={styles.fieldLabel}>Run label</span>
            <input
              type="text"
              className={styles.input}
              value={runLabel}
              onChange={(e) => setRunLabel(e.target.value)}
              placeholder="e.g. Baseline D4"
            />
          </label>

          <label className={styles.field}>
            <span className={styles.fieldLabel}>Fixed depth</span>
            <select
              className={styles.select}
              value={maxDepth}
              onChange={(e) => setMaxDepth(Number(e.target.value))}
            >
              <option value={2}>Depth 2 (fast check)</option>
              <option value={3}>Depth 3</option>
              <option value={4}>Depth 4</option>
              <option value={5}>Depth 5</option>
            </select>
          </label>

          <label className={styles.field}>
            <span className={styles.fieldLabel}>Transposition table</span>
            <select
              className={styles.select}
              value={useTT ? 'on' : 'off'}
              onChange={(e) => setUseTT(e.target.value === 'on')}
            >
              <option value="on">Enabled (default)</option>
              <option value="off">Disabled</option>
            </select>
          </label>
        </div>

        <div className={styles.actionRow}>
          <button
            type="button"
            className={styles.primaryBtn}
            disabled={running}
            onClick={handleRunPositionBenchmark}
          >
            <Play size={14} aria-hidden="true" />
            <span>{running ? 'Running…' : `Run Position Benchmark (${DEFAULT_BENCHMARK_POSITIONS.length})`}</span>
          </button>
          <button
            type="button"
            className={styles.secondaryBtn}
            disabled={running}
            onClick={handleRunTacticalSuite}
          >
            <Play size={14} aria-hidden="true" />
            <span>Run Test Suite ({DEFAULT_TEST_SUITE_POSITIONS.length})</span>
          </button>
          {progressText && <span className={styles.sectionMeta}>{progressText}</span>}
        </div>
      </section>

      <div className={styles.splitGrid}>
        <section className={styles.sectionCard} aria-label="Saved benchmark runs">
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>Saved Runs ({runs.length})</h2>
          </div>

          {runs.length === 0 ? (
            <p className={styles.notice}>
              No saved benchmark runs yet. Run a position benchmark, execute a test
              suite, or import a benchmark JSON report generated via Node/Bun.
            </p>
          ) : (
            <div className={styles.runList}>
              {runs.map((run) => (
                <div
                  key={run.runId}
                  className={`${styles.runRow} ${selectedRun?.runId === run.runId ? styles.runRowActive : ''}`}
                >
                  <div className={styles.runCopy}>
                    <span className={styles.runTitle}>{run.label}</span>
                    <span className={styles.runMeta}>
                      {run.kind} · {run.runtime.engineName} {run.runtime.engineVersion} ·{' '}
                      {new Date(run.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div className={styles.actionRow}>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={() => setSelectedRunId(run.runId)}
                    >
                      Inspect
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={() => handleExportJson(run)}
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>JSON</span>
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={() => handleExportCsv(run)}
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>CSV</span>
                    </button>
                    <button
                      type="button"
                      className={styles.dangerBtn}
                      aria-label={`Delete ${run.label}`}
                      onClick={() => handleDeleteRun(run.runId)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className={styles.sectionCard} aria-label="Run comparison">
          <div className={styles.sectionHeader}>
            <h2 className={styles.sectionTitle}>Compare Runs</h2>
            {comparison && (
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={handleExportComparison}
              >
                <Download size={13} aria-hidden="true" />
                <span>Comparison JSON</span>
              </button>
            )}
          </div>

          <div className={styles.controlsGrid}>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Baseline</span>
              <select
                className={styles.select}
                value={compareBaseId}
                onChange={(e) => setCompareBaseId(e.target.value)}
              >
                <option value="">Select baseline…</option>
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.label} ({r.kind})
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Candidate</span>
              <select
                className={styles.select}
                value={compareCandId}
                onChange={(e) => setCompareCandId(e.target.value)}
              >
                <option value="">Select candidate…</option>
                {runs.map((r) => (
                  <option key={r.runId} value={r.runId}>
                    {r.label} ({r.kind})
                  </option>
                ))}
              </select>
            </label>
          </div>

          {comparison ? (
            <>
              {comparison.searchEfficiency.comparabilityWarning && (
                <p className={styles.notice}>{comparison.searchEfficiency.comparabilityWarning}</p>
              )}
              <div className={styles.metricGrid}>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>1. Efficiency — Time Δ</span>
                  <span className={styles.metricValue}>
                    {formatDelta(comparison.searchEfficiency.totalElapsedMs, ' ms')}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>1. Efficiency — NPS Δ</span>
                  <span className={styles.metricValue}>
                    {formatDelta(comparison.searchEfficiency.aggregateNps)}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>1. Efficiency — Nodes Δ</span>
                  <span className={styles.metricValue}>
                    {formatDelta(comparison.searchEfficiency.totalNodes)}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>2. Behaviour — Move match</span>
                  <span className={styles.metricValue}>
                    {formatNum(comparison.evaluationBehaviour.bestMoveAgreementPct, '%')}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>2. Behaviour — Mean |Δcp|</span>
                  <span className={styles.metricValue}>
                    {formatNum(comparison.evaluationBehaviour.meanAbsScoreDiffCp, ' cp')}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>3. Strength — Match data</span>
                  <span className={styles.metricValue}>
                    {comparison.playingStrength.hasMatchData ? 'Present' : 'None'}
                  </span>
                </div>
              </div>
              <p className={styles.notice}>{comparison.playingStrength.note}</p>
            </>
          ) : (
            <p className={styles.notice}>
              Select two distinct saved runs to inspect efficiency, evaluation behaviour,
              and playing-strength differences separately.
            </p>
          )}
        </section>
      </div>

      {selectedRun && (
        <section className={styles.sectionCard} aria-label="Selected benchmark details">
          <div className={styles.sectionHeader}>
            <div>
              <h2 className={styles.sectionTitle}>{selectedRun.label}</h2>
              <p className={styles.sectionMeta}>
                ID: {selectedRun.runId} · Runtime: {selectedRun.runtime.runtime} ·{' '}
                {selectedRun.positionSummary?.timingVarianceNote ??
                  selectedRun.suiteSummary?.disclaimer ??
                  selectedRun.matchResult?.disclaimer ??
                  ''}
              </p>
            </div>
          </div>

          {selectedRun.positionSummary && (
            <>
              <div className={styles.metricGrid}>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Positions</span>
                  <span className={styles.metricValue}>
                    {selectedRun.positionSummary.positionCount}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Total nodes</span>
                  <span className={styles.metricValue}>
                    {formatNum(selectedRun.positionSummary.totalNodes)}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Total time</span>
                  <span className={styles.metricValue}>
                    {formatNum(selectedRun.positionSummary.totalElapsedMs, ' ms')}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Aggregate NPS</span>
                  <span className={styles.metricValue}>
                    {formatNum(selectedRun.positionSummary.aggregateNps)}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Eval cache hit rate</span>
                  <span className={styles.metricValue}>
                    {formatNum(selectedRun.positionSummary.evalCacheHitRate, '%')}
                  </span>
                </div>
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.dataTable}>
                  <thead>
                    <tr>
                      <th>Position</th>
                      <th>Depth</th>
                      <th>Nodes</th>
                      <th>Time (ms)</th>
                      <th>NPS</th>
                      <th>Best Move</th>
                      <th>Score</th>
                      <th>Stop</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedRun.positionRecords.map((r) => (
                      <tr key={r.positionId}>
                        <td>{r.positionId}</td>
                        <td>{r.completedDepth ?? '—'}</td>
                        <td>{formatNum(r.totalNodes)}</td>
                        <td>{formatNum(r.elapsedMs)}</td>
                        <td>{formatNum(r.nodesPerSecond)}</td>
                        <td>{r.bestMoveUci ?? '—'}</td>
                        <td>
                          {r.mateIn !== null
                            ? `M${r.mateIn}`
                            : r.scoreCp !== null
                              ? `${r.scoreCp} cp`
                              : '—'}
                        </td>
                        <td>{r.stoppedReason ?? r.errorMessage ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {selectedRun.suiteSummary && (
            <>
              <div className={styles.metricGrid}>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Solved (trusted answers)</span>
                  <span className={styles.metricValue}>
                    {selectedRun.suiteSummary.solvedCount} / {selectedRun.suiteSummary.scoredPositions}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Solve rate</span>
                  <span className={styles.metricValue}>
                    {formatNum(selectedRun.suiteSummary.solveRate, '%')}
                  </span>
                </div>
                <div className={styles.metricCell}>
                  <span className={styles.metricLabel}>Unscored probes</span>
                  <span className={styles.metricValue}>
                    {selectedRun.suiteSummary.unscoredCount}
                  </span>
                </div>
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.dataTable}>
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Category</th>
                      <th>Expected</th>
                      <th>Actual</th>
                      <th>Solved</th>
                      <th>Nodes</th>
                      <th>Time (ms)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedRun.suiteResults.map((r) => (
                      <tr key={r.entryId}>
                        <td>{r.entryId}</td>
                        <td>{r.category}</td>
                        <td>
                          {r.expectedTerminalKind ??
                            r.expectedClaimableDraw ??
                            (r.expectedBestMoves.length > 0 ? r.expectedBestMoves.join(' ') : 'Unscored')}
                        </td>
                        <td>{r.actualBestMoveSan ?? r.actualTerminalKind ?? '—'}</td>
                        <td>{r.solved === null ? '—' : r.solved ? 'Yes' : 'No'}</td>
                        <td>{formatNum(r.totalNodes)}</td>
                        <td>{formatNum(r.elapsedMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {selectedRun.matchResult && (
            <div className={styles.metricGrid}>
              <div className={styles.metricCell}>
                <span className={styles.metricLabel}>Counted games</span>
                <span className={styles.metricValue}>
                  {selectedRun.matchResult.stats.countedGames} / {selectedRun.matchResult.stats.totalScheduled}
                </span>
              </div>
              <div className={styles.metricCell}>
                <span className={styles.metricLabel}>W / D / L (Side A)</span>
                <span className={styles.metricValue}>
                  {selectedRun.matchResult.stats.winsA} / {selectedRun.matchResult.stats.draws} / {selectedRun.matchResult.stats.lossesA}
                </span>
              </div>
              <div className={styles.metricCell}>
                <span className={styles.metricLabel}>Score % (Side A)</span>
                <span className={styles.metricValue}>
                  {formatNum(selectedRun.matchResult.stats.scorePercentageA, '%')}
                </span>
              </div>
              <div className={styles.metricCell}>
                <span className={styles.metricLabel}>ΔElo estimate (unofficial)</span>
                <span className={styles.metricValue}>
                  {selectedRun.matchResult.stats.eloEstimate.available
                    ? `${selectedRun.matchResult.stats.eloEstimate.eloDelta} ± ${selectedRun.matchResult.stats.eloEstimate.confidenceInterval95?.marginElo ?? '—'}`
                    : '—'}
                </span>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
