import {useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent} from 'react';
import {Chess} from 'chess.js';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  FileCode2,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  BUNDLED_MASTER_BOOK_ID,
  classifyOpening,
  getSharedOpeningBookManager,
  type BookSelectionPolicy,
  type OpeningBookManagerState,
  type PolyglotReader,
} from '../../chess/book';
import {FirebrandCore} from '../../chess/engine/core';

interface OpeningsViewProps {
  currentGameFen?: string;
  onNotify: (message: string) => void;
  onReturnToPlay: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function uciToSan(fen: string, uci: string): string {
  try {
    const chess = new Chess(fen);
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length > 4 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined;
    const move = chess.move({from, to, promotion});
    return move ? move.san : uci;
  } catch {
    return uci;
  }
}

export function OpeningsView({
  currentGameFen,
  onNotify,
  onReturnToPlay,
}: OpeningsViewProps) {
  const manager = useMemo(() => getSharedOpeningBookManager(), []);
  const [state, setState] = useState<OpeningBookManagerState>(() => manager.getState());
  const [activeReader, setActiveReader] = useState<PolyglotReader | null>(null);
  const [movesUci, setMovesUci] = useState<string[]>([]);
  const [pgnName, setPgnName] = useState('Custom Repertoire');
  const [pgnText, setPgnText] = useState('');
  const [pgnMaxPly, setPgnMaxPly] = useState(20);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{kind: 'ok' | 'err'; text: string} | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return manager.subscribe((next) => setState(next));
  }, [manager]);

  useEffect(() => {
    let cancelled = false;
    void manager.getActiveBookReader().then((reader) => {
      if (!cancelled) setActiveReader(reader);
    });
    return () => {
      cancelled = true;
    };
  }, [manager, state.settings.activeBookId, state.books.length]);

  const positionInfo = useMemo(() => {
    const core = FirebrandCore.fromStartPosition();
    const sanHistory: string[] = [];
    for (const uci of movesUci) {
      const san = uciToSan(core.toFen(), uci);
      if (!core.makeUciMove(uci)) break;
      sanHistory.push(san);
    }
    const fen = core.toFen();
    const opening = classifyOpening(core);
    const candidates = activeReader
      ? activeReader.getCandidates(core, Math.max(0, state.settings.minWeight))
      : [];
    return {
      fen,
      opening,
      sanHistory,
      candidates: candidates.map((c) => ({
        ...c,
        san: uciToSan(fen, c.uci),
      })),
    };
  }, [movesUci, activeReader, state.settings.minWeight]);

  const handleLoadCurrentGame = useCallback(() => {
    if (!currentGameFen) return;
    // Reset to start if current FEN cannot be traced simply; inform user
    setMovesUci([]);
    onNotify('Explorer reset to starting position');
  }, [currentGameFen, onNotify]);

  const handleImportBinary = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusy(true);
    setFeedback(null);
    try {
      const buffer = await file.arrayBuffer();
      const baseName = file.name.replace(/\.bin$/i, '').trim() || file.name;
      const result = await manager.importPolyglotBinary(baseName, buffer);
      if (!result.ok || !result.book) {
        const msg = result.error ?? 'Failed to import Polyglot book.';
        setFeedback({kind: 'err', text: msg});
        onNotify(msg);
      } else {
        manager.updateSettings({activeBookId: result.book.id, enabled: true});
        const msg = `Imported "${result.book.name}" (${result.book.entriesCount} entries).`;
        setFeedback({kind: 'ok', text: msg});
        onNotify(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCompilePgn = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const result = await manager.importPgnRepertoire(pgnName, pgnText, {
        maxPly: pgnMaxPly,
        defaultWeight: 100,
      });
      if (!result.ok || !result.book) {
        const msg = result.error ?? 'Failed to compile PGN repertoire.';
        setFeedback({kind: 'err', text: msg});
        onNotify(msg);
      } else {
        manager.updateSettings({activeBookId: result.book.id, enabled: true});
        const msg = `Compiled "${result.book.name}" (${result.book.entriesCount} entries, ${result.book.positionsCount} positions).`;
        setFeedback({kind: 'ok', text: msg});
        setPgnText('');
        onNotify(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBook = async (id: string, name: string) => {
    const res = await manager.deleteBook(id);
    if (!res.ok) {
      setFeedback({kind: 'err', text: res.error ?? 'Delete failed.'});
      return;
    }
    setFeedback({kind: 'ok', text: `Deleted "${name}".`});
    onNotify(`Deleted opening book "${name}"`);
  };

  const activeBook = state.books.find((b) => b.id === state.settings.activeBookId) ?? state.books[0];

  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6 px-7 py-9 text-[var(--text-primary)]">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
        <div className="flex flex-col gap-2">
          <p className="m-0 text-xs font-medium text-[var(--accent-primary)]">
            Opening Books &amp; Polyglot Explorer
          </p>
          <h1 className="m-0 text-2xl font-bold tracking-tight sm:text-3xl">
            Opening Repertoire
          </h1>
          <p className="m-0 max-w-[65ch] text-sm leading-relaxed text-[var(--text-secondary)]">
            Inspect FIREBRAND&apos;s built-in Polyglot master repertoire, import custom `.bin` books or PGN lines, and configure book selection policy across gameplay, analysis, Arena, and standalone UCI.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onReturnToPlay}
            className="inline-flex h-9 items-center gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
          >
            Back to Board
          </button>
        </div>
      </header>

      {feedback && (
        <div
          role={feedback.kind === 'err' ? 'alert' : 'status'}
          className={`rounded border px-4 py-2.5 text-xs ${
            feedback.kind === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
              : 'border-red-500/40 bg-red-500/10 text-red-300'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Position Explorer */}
      <section className="flex flex-col gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BookOpen size={17} className="text-[var(--accent-primary)]" aria-hidden="true" />
            <div>
              <h2 className="m-0 text-sm font-semibold">
                {positionInfo.opening.eco} — {positionInfo.opening.name}
                {positionInfo.opening.variation ? `: ${positionInfo.opening.variation}` : ''}
              </h2>
              <p className="m-0 font-mono text-[11px] text-[var(--text-secondary)]">
                Active book: {activeBook?.name ?? 'FIREBRAND Master Repertoire'} · Ply {movesUci.length}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={movesUci.length === 0}
              onClick={() => setMovesUci((prev) => prev.slice(0, -1))}
              className="inline-flex h-8 items-center gap-1.5 rounded border border-[var(--border-subtle)] px-2.5 text-xs font-medium text-[var(--text-primary)] disabled:opacity-40"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              Back
            </button>
            <button
              type="button"
              disabled={movesUci.length === 0}
              onClick={handleLoadCurrentGame}
              className="inline-flex h-8 items-center gap-1.5 rounded border border-[var(--border-subtle)] px-2.5 text-xs font-medium text-[var(--text-primary)] disabled:opacity-40"
            >
              <RotateCcw size={13} aria-hidden="true" />
              Startpos
            </button>
          </div>
        </div>

        {/* Move Breadcrumb */}
        <div className="flex flex-wrap items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs">
          {positionInfo.sanHistory.length === 0 ? (
            <span className="text-[var(--text-secondary)]">Starting Position (1. …)</span>
          ) : (
            positionInfo.sanHistory.map((san, idx) => (
              <button
                key={`${idx}-${san}`}
                type="button"
                onClick={() => setMovesUci((prev) => prev.slice(0, idx + 1))}
                className="rounded px-1.5 py-0.5 text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]"
              >
                {idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : ''}
                {san}
              </button>
            ))
          )}
        </div>

        {/* Candidate Table */}
        {positionInfo.candidates.length === 0 ? (
          <p className="m-0 py-3 text-xs text-[var(--text-secondary)]">
            No opening book entries remain for this position under the current minimum weight ({state.settings.minWeight}). FIREBRAND falls back cleanly to its search engine here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-secondary)]">
                  <th className="py-2 pr-3 font-medium">Move</th>
                  <th className="py-2 pr-3 font-medium">UCI</th>
                  <th className="py-2 pr-3 font-medium">Weight</th>
                  <th className="py-2 font-medium">Share</th>
                </tr>
              </thead>
              <tbody>
                {positionInfo.candidates.map((cand) => (
                  <tr
                    key={cand.uci}
                    className="border-b border-[var(--border-subtle)] last:border-b-0 hover:bg-[var(--bg-elevated)]"
                  >
                    <td className="py-2 pr-3">
                      <button
                        type="button"
                        onClick={() => setMovesUci((prev) => [...prev, cand.uci])}
                        className="font-semibold text-[var(--accent-primary)] hover:underline"
                      >
                        {cand.san}
                      </button>
                    </td>
                    <td className="py-2 pr-3 font-mono text-[var(--text-secondary)]">
                      {cand.uci}
                    </td>
                    <td className="py-2 pr-3 font-mono tabular-nums">{cand.weight}</td>
                    <td className="py-2">
                      <div className="flex items-center gap-2.5">
                        <progress
                          max={100}
                          value={Math.max(4, Math.min(100, cand.percentage))}
                          className="h-2 w-32 overflow-hidden rounded bg-[var(--bg-canvas)] accent-[var(--accent-primary)]"
                        />
                        <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                          {cand.percentage.toFixed(1)}%
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Engine Book Settings */}
      <section className="flex flex-col gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck size={16} className="text-[var(--accent-primary)]" aria-hidden="true" />
            <h2 className="m-0 text-sm font-semibold">Engine Opening Book Policy</h2>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={state.settings.enabled}
              onChange={(e) => manager.updateSettings({enabled: e.target.checked})}
            />
            <span>Use Opening Book (OwnBook)</span>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <label className="flex flex-col gap-1.5 text-xs">
            <span className="text-[var(--text-secondary)]">Selection Policy</span>
            <select
              value={state.settings.policy}
              onChange={(e) =>
                manager.updateSettings({policy: e.target.value as BookSelectionPolicy})
              }
              className="h-9 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)]"
            >
              <option value="strongest">Strongest (Highest Weight)</option>
              <option value="weighted">Weighted (Proportional)</option>
              <option value="varied">Varied (Flattened Distribution)</option>
            </select>
          </label>

          <label className="flex flex-col gap-1.5 text-xs">
            <span className="text-[var(--text-secondary)]">Max Book Depth (plies)</span>
            <input
              type="number"
              min={1}
              max={60}
              value={state.settings.maxPly}
              onChange={(e) =>
                manager.updateSettings({maxPly: Number(e.target.value) || 1})
              }
              className="h-9 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs">
            <span className="text-[var(--text-secondary)]">Minimum Weight</span>
            <input
              type="number"
              min={0}
              max={65535}
              value={state.settings.minWeight}
              onChange={(e) =>
                manager.updateSettings({minWeight: Number(e.target.value) || 0})
              }
              className="h-9 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs">
            <span className="text-[var(--text-secondary)]">Variety Level (0–10)</span>
            <input
              type="number"
              min={0}
              max={10}
              value={state.settings.variety}
              onChange={(e) =>
                manager.updateSettings({variety: Number(e.target.value) || 0})
              }
              className="h-9 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs">
            <span className="text-[var(--text-secondary)]">Deterministic Seed (optional)</span>
            <input
              type="number"
              placeholder="Random"
              value={state.settings.seed ?? ''}
              onChange={(e) => {
                const raw = e.target.value.trim();
                manager.updateSettings({seed: raw === '' ? undefined : Number(raw)});
              }}
              className="h-9 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
            />
          </label>

          <label className="mt-5 inline-flex cursor-pointer items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={state.settings.safetyCheck}
              onChange={(e) => manager.updateSettings({safetyCheck: e.target.checked})}
            />
            <span>Search Safety Verification</span>
          </label>
        </div>
      </section>

      {/* Installed Books */}
      <section className="flex flex-col gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="m-0 text-sm font-semibold">Installed Opening Books</h2>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".bin"
              onChange={(e) => void handleImportBinary(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex h-8 items-center gap-1.5 rounded bg-[var(--accent-primary)] px-3 text-xs font-semibold text-white disabled:opacity-50"
            >
              <Upload size={13} aria-hidden="true" />
              Import Polyglot (.bin)
            </button>
          </div>
        </div>

        <div className="flex flex-col divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
          {state.books.map((book) => {
            const isActive = book.id === state.settings.activeBookId;
            return (
              <div
                key={book.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
              >
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-2 font-semibold">
                    <span>{book.name}</span>
                    {isActive && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                        <CheckCircle2 size={12} aria-hidden="true" />
                        Active
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                    {book.source.toUpperCase()} · {book.entriesCount} entries ·{' '}
                    {book.positionsCount} positions · {formatBytes(book.sizeBytes)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {!isActive && (
                    <button
                      type="button"
                      onClick={() => manager.updateSettings({activeBookId: book.id})}
                      className="h-7 rounded border border-[var(--border-subtle)] px-2.5 text-xs font-medium hover:bg-[var(--bg-elevated)]"
                    >
                      Set Active
                    </button>
                  )}
                  {book.id !== BUNDLED_MASTER_BOOK_ID && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteBook(book.id, book.name)}
                      className="inline-flex h-7 items-center gap-1 rounded border border-red-500/40 px-2.5 text-xs font-medium text-red-400 hover:bg-red-500/10"
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      Delete
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* PGN Repertoire Compiler */}
      <section className="flex flex-col gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex items-center gap-2">
          <FileCode2 size={16} className="text-[var(--accent-primary)]" aria-hidden="true" />
          <h2 className="m-0 text-sm font-semibold">Compile PGN Repertoire to Polyglot</h2>
        </div>
        <p className="m-0 text-xs text-[var(--text-secondary)]">
          Paste one or more standard-start PGN games. FIREBRAND compiles their opening lines into a sorted, verified Polyglot binary book stored locally in IndexedDB.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px]">
          <input
            type="text"
            value={pgnName}
            onChange={(e) => setPgnName(e.target.value)}
            placeholder="Book name"
            className="h-9 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)]"
          />
          <input
            type="number"
            min={4}
            max={40}
            value={pgnMaxPly}
            onChange={(e) => setPgnMaxPly(Number(e.target.value) || 20)}
            title="Max ply per game"
            className="h-9 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)]"
          />
        </div>
        <textarea
          rows={5}
          value={pgnText}
          onChange={(e) => setPgnText(e.target.value)}
          placeholder={`[Event "Opening Line"]\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 *`}
          className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-xs text-[var(--text-primary)]"
        />
        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy || !pgnText.trim()}
            onClick={() => void handleCompilePgn()}
            className="inline-flex h-9 items-center gap-2 rounded bg-[var(--accent-primary)] px-4 text-xs font-semibold text-white disabled:opacity-40"
          >
            Compile &amp; Save Book
          </button>
        </div>
      </section>
    </div>
  );
}
