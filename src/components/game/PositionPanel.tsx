import {useState} from 'react';
import {Check, Copy, Download, Upload} from 'lucide-react';
import {
  buildPgnFilename,
  triggerPgnDownload,
} from '../../chess/notation/PgnService';
import type {GameMetadata} from '../../chess/types/chess.types';
import styles from './MoveHistory.module.css';

interface PositionPanelProps {
  fen: string;
  pgn: string;
  metadata: GameMetadata;
  onImportFen: (fen: string) => {success: boolean; error?: string};
  onImportPgn: (pgn: string) => {
    success: boolean;
    warnings?: string[];
    error?: string;
  };
  onNotify: (message: string) => void;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function PositionPanel({
  fen,
  pgn,
  metadata,
  onImportFen,
  onImportPgn,
  onNotify,
}: PositionPanelProps) {
  const [fenDraft, setFenDraft] = useState('');
  const [fenError, setFenError] = useState<string | null>(null);
  const [fenSuccess, setFenSuccess] = useState<string | null>(null);
  const [pgnDraft, setPgnDraft] = useState('');
  const [pgnError, setPgnError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'fen' | 'pgn' | null>(null);

  const handleCopy = async (kind: 'fen' | 'pgn', value: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopiedKey(kind);
      onNotify(kind === 'fen' ? 'FEN copied to clipboard' : 'PGN copied to clipboard');
      window.setTimeout(() => setCopiedKey(null), 1600);
    } else {
      onNotify('Unable to copy automatically — select the text manually');
    }
  };

  const handleFenSubmit = () => {
    setFenError(null);
    setFenSuccess(null);
    const result = onImportFen(fenDraft);
    if (!result.success) {
      setFenError(result.error ?? 'Invalid FEN position.');
      return;
    }
    setFenSuccess('Position loaded.');
    setFenDraft('');
    onNotify('FEN position loaded');
  };

  const handlePgnDownload = () => {
    const filename = buildPgnFilename(metadata);
    const res = triggerPgnDownload(pgn, filename);
    if (res.initiated) {
      onNotify(`Downloaded ${filename}`);
    } else {
      onNotify(res.error ?? 'Failed to start PGN download');
    }
  };

  const handlePgnLoad = () => {
    setPgnError(null);
    const result = onImportPgn(pgnDraft);
    if (!result.success) {
      setPgnError(result.error ?? 'Invalid PGN game.');
      return;
    }
    setPgnDraft('');
    if (result.warnings && result.warnings.length > 0) {
      onNotify(`PGN loaded (${result.warnings[0]})`);
    } else {
      onNotify('PGN game loaded');
    }
  };

  return (
    <div className={styles.panelSectionWrap}>
      <section className={styles.sectionBlock} aria-label="Current position FEN">
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionLabel}>Current FEN</h2>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => void handleCopy('fen', fen)}
          >
            {copiedKey === 'fen' ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            <span>{copiedKey === 'fen' ? 'Copied' : 'Copy FEN'}</span>
          </button>
        </div>
        <input
          type="text"
          className={styles.monoInput}
          value={fen}
          readOnly
          aria-label="Current position FEN"
          onFocus={(e) => e.currentTarget.select()}
        />
      </section>

      <section className={styles.sectionBlock} aria-label="Import FEN position">
        <label htmlFor="fen-import-input" className={styles.sectionLabel}>
          Load FEN position
        </label>
        <input
          id="fen-import-input"
          type="text"
          className={styles.monoInput}
          placeholder="Paste FEN string to load position..."
          value={fenDraft}
          onChange={(e) => {
            setFenDraft(e.target.value);
            if (fenError) setFenError(null);
            if (fenSuccess) setFenSuccess(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleFenSubmit();
            }
          }}
        />
        <div className={styles.btnRow}>
          <button
            type="button"
            className={styles.accentBtn}
            onClick={handleFenSubmit}
          >
            <Upload size={14} aria-hidden="true" />
            <span>Load Position</span>
          </button>
        </div>
        {fenError && (
          <p className={styles.feedbackError} role="alert">
            {fenError}
          </p>
        )}
        {fenSuccess && (
          <p className={styles.feedbackSuccess} role="status">
            {fenSuccess}
          </p>
        )}
        <p className={styles.sectionHint}>
          Invalid input leaves the active game unchanged.
        </p>
      </section>

      <hr className={styles.divider} />

      <section className={styles.sectionBlock} aria-label="Export PGN">
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionLabel}>PGN export</h2>
        </div>
        <textarea
          className={`${styles.monoTextarea} ${styles.pgnTextarea}`}
          value={pgn}
          readOnly
          aria-label="Current game PGN"
          onFocus={(e) => e.currentTarget.select()}
        />
        <div className={styles.btnRow}>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => void handleCopy('pgn', pgn)}
          >
            {copiedKey === 'pgn' ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            <span>{copiedKey === 'pgn' ? 'Copied' : 'Copy PGN'}</span>
          </button>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={handlePgnDownload}
          >
            <Download size={14} aria-hidden="true" />
            <span>Download .pgn</span>
          </button>
        </div>
      </section>

      <section className={styles.sectionBlock} aria-label="Import PGN">
        <label htmlFor="pgn-import-input" className={styles.sectionLabel}>
          Import PGN
        </label>
        <textarea
          id="pgn-import-input"
          className={styles.monoTextarea}
          placeholder="Paste PGN movetext to replay..."
          value={pgnDraft}
          onChange={(e) => {
            setPgnDraft(e.target.value);
            if (pgnError) setPgnError(null);
          }}
        />
        <div className={styles.btnRow}>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={handlePgnLoad}
            disabled={pgnDraft.trim().length === 0}
          >
            <Upload size={14} aria-hidden="true" />
            <span>Import PGN</span>
          </button>
        </div>
        {pgnError && (
          <p className={styles.feedbackError} role="alert">
            {pgnError}
          </p>
        )}
      </section>
    </div>
  );
}
