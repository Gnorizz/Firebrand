import {useEffect, useMemo, useRef, useState} from 'react';
import {
  BookOpen,
  CheckCircle2,
  Download,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Square,
  Swords,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  getSharedOpeningBookManager,
  type OpeningBookManagerState,
} from '../../chess/book';
import type {UciOptionDefinition} from '../../chess/arena/uci/uciProtocol';
import {
  BUNDLED_STOCKFISH_DISTRIBUTION,
  getEffectiveOptionValue,
  type AssetRole,
  type EngineLifecycleState,
  type EngineManagerController,
  type EngineManagerState,
  type ImportAssetFileInput,
  type ManagedEngineStatus,
  type UciOptionValue,
} from '../../chess/engineManager';
import styles from './EngineManagerView.module.css';

interface EngineManagerViewProps {
  controller: EngineManagerController;
  onOpenArena: () => void;
  onOpenOpenings?: () => void;
  onNotify: (message: string) => void;
}

interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  isDanger?: boolean;
  onConfirm: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatLifecycleLabel(state: EngineLifecycleState): string {
  switch (state) {
    case 'registered':
      return 'Registered';
    case 'installed':
      return 'Installed';
    case 'available':
      return 'Available';
    case 'initialized':
      return 'Ready';
    case 'running':
      return 'Running';
    case 'error':
      return 'Error';
  }
}

function lifecycleColorClass(state: EngineLifecycleState): string {
  switch (state) {
    case 'initialized':
    case 'running':
      return styles.valOk;
    case 'available':
    case 'installed':
      return styles.valWarn;
    case 'error':
      return styles.valError;
    case 'registered':
      return styles.valMuted;
  }
}

function verificationLabel(status: string): string {
  switch (status) {
    case 'verified_reference':
      return 'Verified (SHA-256 match)';
    case 'hash_computed_unverified':
      return 'SHA-256 computed (no reference hash)';
    case 'mismatch':
      return 'Checksum mismatch';
    case 'corrupted':
      return 'Corrupted / invalid';
    default:
      return 'Missing';
  }
}

function UciOptionEditorRow({
  option,
  savedValues,
  disabled,
  onSave,
}: {
  option: UciOptionDefinition;
  savedValues: Readonly<Record<string, UciOptionValue>>;
  disabled: boolean;
  onSave: (name: string, value: unknown) => {ok: boolean; error?: string};
}) {
  const effective = getEffectiveOptionValue(option, savedValues);
  const [draft, setDraft] = useState<string>(
    effective === undefined ? '' : String(effective),
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(effective === undefined ? '' : String(effective));
  }, [effective]);

  const metaParts: string[] = [`type: ${option.type}`];
  if (option.defaultValue !== undefined) {
    metaParts.push(`default: ${String(option.defaultValue)}`);
  }
  if (option.min !== undefined) metaParts.push(`min: ${option.min}`);
  if (option.max !== undefined) metaParts.push(`max: ${option.max}`);
  if (option.vars && option.vars.length > 0) {
    metaParts.push(`vars: ${option.vars.join(', ')}`);
  }

  const commit = (val: unknown) => {
    setError(null);
    const res = onSave(option.name, val);
    if (!res.ok) {
      setError(res.error ?? 'Invalid option value.');
    }
  };

  return (
    <div className={styles.optionRow}>
      <div className={styles.optionCopy}>
        <span className={styles.optionName}>{option.name}</span>
        <span className={styles.optionMeta}>{metaParts.join(' · ')}</span>
        {error && <span className={styles.valError}>{error}</span>}
      </div>

      <div className={styles.optionControlWrap}>
        {option.type === 'button' && (
          <span className={styles.metaText}>Action only (sent during search/reset)</span>
        )}

        {option.type === 'check' && (
          <label className={styles.metaText} style={{display: 'inline-flex', alignItems: 'center', gap: 6}}>
            <input
              type="checkbox"
              className={styles.checkbox}
              disabled={disabled}
              checked={Boolean(effective)}
              onChange={(e) => commit(e.target.checked)}
            />
            {Boolean(effective) ? 'true' : 'false'}
          </label>
        )}

        {option.type === 'spin' && (
          <>
            <input
              type="number"
              min={option.min}
              max={option.max}
              step={1}
              className={`${styles.input} ${styles.monoInput}`}
              disabled={disabled}
              aria-label={`UCI option ${option.name}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={disabled}
              onClick={() => commit(draft)}
            >
              Apply
            </button>
          </>
        )}

        {option.type === 'combo' && (
          <select
            className={styles.select}
            disabled={disabled}
            aria-label={`UCI option ${option.name}`}
            value={String(effective ?? '')}
            onChange={(e) => commit(e.target.value)}
          >
            {(option.vars ?? []).map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        )}

        {option.type === 'string' && (
          <>
            <input
              type="text"
              className={`${styles.input} ${styles.monoInput}`}
              style={{width: 220}}
              disabled={disabled}
              aria-label={`UCI option ${option.name}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button
              type="button"
              className={styles.secondaryBtn}
              disabled={disabled}
              onClick={() => commit(draft)}
            >
              Apply
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function EngineManagerView({
  controller,
  onOpenArena,
  onOpenOpenings,
  onNotify,
}: EngineManagerViewProps) {
  const bookManager = useMemo(() => getSharedOpeningBookManager(), []);
  const [bookState, setBookState] = useState<OpeningBookManagerState>(() =>
    bookManager.getState(),
  );
  useEffect(() => bookManager.subscribe((next) => setBookState(next)), [bookManager]);
  const [state, setState] = useState<EngineManagerState>(() =>
    controller.getState(),
  );
  const [selectedId, setSelectedId] = useState<string>(
    () => controller.getState().engines[1]?.catalog.id ?? controller.getState().engines[0]?.catalog.id ?? 'firebrand',
  );
  const [trustChecked, setTrustChecked] = useState(false);
  const [refHashes, setRefHashes] = useState<Record<string, string>>({});
  const [localError, setLocalError] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  // Register custom UCI engine modal
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customAuthor, setCustomAuthor] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [customNeedsSab, setCustomNeedsSab] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);

  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    setState(controller.getState());
    const unsub = controller.subscribe((next) => setState(next));
    void controller.refreshCapabilities();
    return unsub;
  }, [controller]);

  const selectedEngine: ManagedEngineStatus | undefined = useMemo(
    () =>
      state.engines.find((e) => e.catalog.id === selectedId) ?? state.engines[0],
    [state.engines, selectedId],
  );

  useEffect(() => {
    setLocalError(null);
    setTrustChecked(Boolean(selectedEngine?.trustAcknowledged));
  }, [selectedEngine?.catalog.id, selectedEngine?.trustAcknowledged]);

  const isBusy = state.busyEngineId !== null;
  const caps = state.capabilities;

  const executeImport = async (
    engineId: string,
    fileInput: ImportAssetFileInput,
    allowReplace: boolean,
  ) => {
    setLocalError(null);
    const res = await controller.importEngineAssets({
      engineId,
      files: [fileInput],
      allowReplace,
      acknowledgeWorkerTrust: trustChecked,
    });
    if (res.requiresConfirmation) {
      setConfirmState({
        title: 'Replace existing engine asset?',
        message:
          res.error ??
          'An asset is already installed for this role. Replacing it will reset handshake verification and stop any active instances of this engine.',
        confirmLabel: 'Replace Asset',
        onConfirm: () => {
          setConfirmState(null);
          void executeImport(engineId, fileInput, true);
        },
      });
      return;
    }
    if (!res.ok) {
      setLocalError(res.error ?? 'Import failed.');
      return;
    }
    onNotify(`Imported "${fileInput.fileName}"`);
  };

  const handleFileSelected = async (
    engine: ManagedEngineStatus,
    role: AssetRole,
    file: File | undefined,
  ) => {
    if (!file) return;
    setLocalError(null);

    if (role === 'js_loader' && !trustChecked) {
      setLocalError(
        'Acknowledge the local Web Worker execution notice before importing a JavaScript loader file.',
      );
      return;
    }

    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const hashKey = `${engine.catalog.id}:${role}`;
    const referenceSha256 = (refHashes[hashKey] ?? '').trim() || undefined;

    await executeImport(
      engine.catalog.id,
      {
        role,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        bytes,
        referenceSha256,
      },
      false,
    );
  };

  const handleInstallBundledStockfish = async (allowReplace: boolean) => {
    setLocalError(null);
    if (!trustChecked && !selectedEngine?.trustAcknowledged) {
      setLocalError(
        'Acknowledge the local Web Worker execution notice before installing Stockfish.',
      );
      return;
    }
    const res = await controller.installBundledStockfish({
      allowReplace,
      acknowledgeWorkerTrust: trustChecked || Boolean(selectedEngine?.trustAcknowledged),
    });
    if (res.requiresConfirmation) {
      setConfirmState({
        title: 'Replace existing Stockfish assets?',
        message:
          res.error ??
          'Replacing installed Stockfish assets will reset handshake verification and stop any active Stockfish instances.',
        confirmLabel: 'Install Bundled Stockfish',
        onConfirm: () => {
          setConfirmState(null);
          void handleInstallBundledStockfish(true);
        },
      });
      return;
    }
    if (!res.ok) {
      setLocalError(res.error ?? 'Failed to install bundled Stockfish.');
      return;
    }
    onNotify('Installed Stockfish 19 Lite WASM (SHA-256 verified). Click Initialize / Test Handshake to verify.');
  };

  const handleVerifyIntegrity = async (engine: ManagedEngineStatus) => {
    setLocalError(null);
    const res = await controller.verifyEngineIntegrity(engine.catalog.id);
    if (!res.ok) {
      setLocalError(res.error ?? 'One or more assets failed integrity verification.');
    } else {
      onNotify(`Integrity verified for ${engine.identity.name}`);
    }
  };

  const handleTestHandshake = async (engine: ManagedEngineStatus) => {
    setLocalError(null);
    const res = await controller.testAndInitializeEngine(engine.catalog.id);
    if (!res.ok) {
      setLocalError(res.error ?? 'UCI handshake failed.');
    } else {
      onNotify(
        `UCI handshake succeeded: ${res.detectedName ?? engine.identity.name}`,
      );
    }
  };

  const handleRemoveEngine = (engine: ManagedEngineStatus) => {
    setConfirmState({
      title: `Remove ${engine.identity.name}?`,
      message:
        'This terminates any active instances, deletes all locally stored binary assets from IndexedDB, and clears saved UCI options. FIREBRAND remains fully unaffected.',
      confirmLabel: 'Remove Engine',
      isDanger: true,
      onConfirm: () => {
        setConfirmState(null);
        void (async () => {
          const res = await controller.removeEngine(engine.catalog.id);
          if (!res.ok) {
            setLocalError(res.error ?? 'Failed to remove engine.');
          } else {
            onNotify(`Removed ${engine.identity.name}`);
            if (engine.catalog.isCustomEntry) {
              setSelectedId('firebrand');
            }
          }
        })();
      },
    });
  };

  const handleRegisterCustom = () => {
    setCustomError(null);
    const res = controller.registerCustomEngine({
      name: customName,
      author: customAuthor,
      description: customDesc,
      requiresSharedArrayBufferForMultiThread: customNeedsSab,
    });
    if (!res.ok) {
      setCustomError(res.error);
      return;
    }
    setShowCustomModal(false);
    setCustomName('');
    setCustomAuthor('');
    setCustomDesc('');
    setCustomNeedsSab(false);
    setSelectedId(res.entry.id);
    onNotify(`Registered "${res.entry.name}"`);
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerCopy}>
          <p className={styles.kicker}>Stage 7 Engine Runtime Workspace</p>
          <h1 className={styles.title}>Engine Manager</h1>
          <p className={styles.subtitle}>
            Inspect host runtime capabilities, manage external browser-safe UCI engine assets, verify SHA-256 digests, and validate real UCI handshakes.
          </p>
        </div>

        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.secondaryBtn}
            disabled={isBusy}
            onClick={() => void controller.refreshCapabilities()}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Refresh Capabilities
          </button>
          <button
            type="button"
            className={styles.primaryBtn}
            disabled={isBusy}
            onClick={() => {
              setCustomError(null);
              setShowCustomModal(true);
            }}
          >
            <Plus size={14} aria-hidden="true" />
            Register UCI Engine
          </button>
        </div>
      </header>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs">
        <div className="flex items-center gap-2.5">
          <BookOpen size={15} className="text-[var(--accent-primary)]" aria-hidden="true" />
          <span>
            <strong>Opening Book:</strong>{' '}
            {bookState.books.find((b) => b.id === bookState.settings.activeBookId)?.name ??
              'FIREBRAND Master Repertoire'}{' '}
            ({bookState.settings.policy}, max ply {bookState.settings.maxPly})
          </span>
        </div>
        <div className="flex items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={bookState.settings.enabled}
              onChange={(e) => bookManager.updateSettings({enabled: e.target.checked})}
            />
            <span>OwnBook</span>
          </label>
          {onOpenOpenings && (
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={onOpenOpenings}
            >
              Manage Books
            </button>
          )}
        </div>
      </section>

      {(localError || state.errorMessage) && (
        <div className={styles.errorBox} role="alert">
          {localError ?? state.errorMessage}
        </div>
      )}

      {state.statusMessage && !localError && (
        <div className={styles.noticeBox} role="status">
          {state.statusMessage}
        </div>
      )}

      {/* Live Host Runtime Capabilities */}
      <section className={styles.capsSurface} aria-label="Browser runtime capabilities">
        <div className={styles.capsHead}>
          <h2 className={styles.sectionTitle}>Host Runtime Capabilities</h2>
          <span className={styles.metaText}>
            Storage: {state.storageBackend === 'indexeddb' ? 'IndexedDB' : state.storageBackend} · Checked{' '}
            {new Date(caps.checkedAt).toLocaleTimeString()}
          </span>
        </div>
        <div className={styles.capsGrid}>
          <div className={styles.capCell}>
            <span className={styles.capLabel}>WebAssembly</span>
            <span className={`${styles.capValue} ${caps.webAssemblySupported ? styles.valOk : styles.valError}`}>
              {caps.webAssemblySupported ? 'Supported' : 'Unavailable'}
            </span>
          </div>
          <div className={styles.capCell}>
            <span className={styles.capLabel}>WASM SIMD</span>
            <span className={`${styles.capValue} ${caps.webAssemblySimdSupported ? styles.valOk : styles.valWarn}`}>
              {caps.webAssemblySimdSupported ? 'Supported' : 'Unavailable'}
            </span>
          </div>
          <div className={styles.capCell}>
            <span className={styles.capLabel}>Web Workers</span>
            <span className={`${styles.capValue} ${caps.webWorkerSupported ? styles.valOk : styles.valError}`}>
              {caps.webWorkerSupported ? 'Supported' : 'Unavailable'}
            </span>
          </div>
          <div className={styles.capCell}>
            <span className={styles.capLabel}>COOP/COEP Isolated</span>
            <span className={`${styles.capValue} ${caps.crossOriginIsolated ? styles.valOk : styles.valWarn}`}>
              {caps.crossOriginIsolated ? 'Isolated' : 'Not Isolated'}
            </span>
          </div>
          <div className={styles.capCell}>
            <span className={styles.capLabel}>SharedArrayBuffer</span>
            <span className={`${styles.capValue} ${caps.sharedArrayBufferSupported ? styles.valOk : styles.valWarn}`}>
              {caps.sharedArrayBufferSupported ? 'Available' : 'Blocked'}
            </span>
          </div>
          <div className={styles.capCell}>
            <span className={styles.capLabel}>WebGPU Adapter</span>
            <span
              className={`${styles.capValue} ${
                caps.webGpuAdapterAvailable === true
                  ? styles.valOk
                  : caps.webGpuAdapterAvailable === null
                    ? styles.valMuted
                    : styles.valWarn
              }`}
            >
              {caps.webGpuAdapterAvailable === true
                ? 'Adapter Ready'
                : caps.webGpuAdapterAvailable === null
                  ? 'Pending Probe'
                  : 'Unavailable'}
            </span>
          </div>
          <div className={styles.capCell}>
            <span className={styles.capLabel}>Web Crypto SHA-256</span>
            <span className={`${styles.capValue} ${caps.webCryptoDigestSupported ? styles.valOk : styles.valError}`}>
              {caps.webCryptoDigestSupported ? 'Supported' : 'Unavailable'}
            </span>
          </div>
          <div className={styles.capCell}>
            <span className={styles.capLabel}>CPU Concurrency</span>
            <span className={styles.capValue}>
              {caps.hardwareConcurrency !== null ? `${caps.hardwareConcurrency} threads` : 'Unknown'}
            </span>
          </div>
        </div>
      </section>

      {/* Main Master-Detail Engine Registry */}
      <div className={styles.workspaceGrid}>
        <section className={styles.listPanel} aria-label="Registered chess engines">
          <div className={styles.listHeader}>
            <h2 className={styles.sectionTitle}>Registered Engines</h2>
            <span className={styles.metaText}>{state.engines.length} total</span>
          </div>
          {state.engines.map((eng) => {
            const active = selectedEngine?.catalog.id === eng.catalog.id;
            return (
              <button
                key={eng.catalog.id}
                type="button"
                className={`${styles.engineRowBtn} ${active ? styles.engineRowActive : ''}`}
                aria-current={active ? 'true' : undefined}
                onClick={() => setSelectedId(eng.catalog.id)}
              >
                <div className={styles.engineRowTop}>
                  <span className={styles.engineRowName}>{eng.identity.name}</span>
                  <span className={`${styles.engineRowState} ${lifecycleColorClass(eng.lifecycle)}`}>
                    {formatLifecycleLabel(eng.lifecycle)}
                  </span>
                </div>
                <span className={styles.engineRowMeta}>
                  {eng.catalog.isBuiltinCore ? 'Built-in core' : 'External UCI'} · {eng.identity.version}
                </span>
              </button>
            );
          })}
        </section>

        {selectedEngine && (
          <section className={styles.inspectorPanel} aria-label="Engine details and configuration">
            <div className={styles.inspectorHeader}>
              <div className={styles.inspectorIdentity}>
                <div className={styles.inspectorNameRow}>
                  <h2 className={styles.inspectorTitle}>{selectedEngine.identity.name}</h2>
                  <span className={`${styles.engineRowState} ${lifecycleColorClass(selectedEngine.lifecycle)}`}>
                    {formatLifecycleLabel(selectedEngine.lifecycle)}
                  </span>
                </div>
                <div className={styles.metaText}>
                  {selectedEngine.identity.author} · {selectedEngine.identity.version} · Protocol: {selectedEngine.catalog.protocol} · Installed: {selectedEngine.isInstalled ? 'Yes' : 'No'} · Ready: {selectedEngine.isInitialized ? 'Yes' : 'No'} · Active: {selectedEngine.activeInstances}
                </div>
                <p className={styles.inspectorDesc}>{selectedEngine.catalog.description}</p>
                <span className={styles.metaText}>{selectedEngine.catalog.licenseNote}</span>
              </div>

              <div className={styles.inspectorActions}>
                {selectedEngine.catalog.isBuiltinCore ? (
                  <button type="button" className={styles.primaryBtn} onClick={onOpenArena}>
                    <Swords size={14} aria-hidden="true" />
                    Open Arena
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className={styles.primaryBtn}
                      disabled={isBusy || !selectedEngine.isAvailable}
                      onClick={() => void handleTestHandshake(selectedEngine)}
                    >
                      <CheckCircle2 size={14} aria-hidden="true" />
                      Initialize / Test Handshake
                    </button>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      disabled={isBusy || selectedEngine.assets.length === 0}
                      onClick={() => void handleVerifyIntegrity(selectedEngine)}
                    >
                      <ShieldCheck size={14} aria-hidden="true" />
                      Verify Integrity
                    </button>
                    {selectedEngine.activeInstances > 0 && (
                      <button
                        type="button"
                        className={styles.secondaryBtn}
                        onClick={() =>
                          void controller.terminateActiveInstances(
                            selectedEngine.catalog.id,
                          )
                        }
                      >
                        <Square size={13} aria-hidden="true" />
                        Stop Active
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.dangerBtn}
                      disabled={isBusy || (!selectedEngine.isInstalled && selectedEngine.assets.length === 0 && !selectedEngine.catalog.isCustomEntry)}
                      onClick={() => handleRemoveEngine(selectedEngine)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      Remove
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Availability Summary & Notes */}
            <div className={styles.inspectorSection}>
              <div className={styles.summaryStrip}>
                <strong>Status:</strong> {selectedEngine.availabilityReason}
              </div>
              <ul className={styles.noteList}>
                {selectedEngine.catalog.runtimeNotes.map((note, idx) => (
                  <li key={idx}>{note}</li>
                ))}
              </ul>
            </div>

            {/* Live Dependency Checks */}
            <div className={styles.inspectorSection}>
              <div className={styles.sectionHeadRow}>
                <h3 className={styles.sectionTitle}>Runtime & Asset Checks</h3>
                {selectedEngine.lastHandshakeAt && (
                  <span className={styles.metaText}>
                    Last UCI handshake: {new Date(selectedEngine.lastHandshakeAt).toLocaleString()}
                  </span>
                )}
              </div>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Check</th>
                      <th>Requirement</th>
                      <th>Status</th>
                      <th>Diagnostic Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedEngine.dependencyChecks.map((chk) => (
                      <tr key={chk.id}>
                        <td>{chk.label}</td>
                        <td className={styles.monoCell}>{chk.severity}</td>
                        <td
                          className={`${styles.monoCell} ${
                            chk.satisfied
                              ? styles.valOk
                              : chk.severity === 'required'
                                ? styles.valError
                                : styles.valWarn
                          }`}
                        >
                          {chk.satisfied ? 'Pass' : chk.severity === 'required' ? 'Missing' : 'Limited'}
                        </td>
                        <td>{chk.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Asset Import & Integrity Management (External engines only) */}
            {!selectedEngine.catalog.isBuiltinCore && (
              <div className={styles.inspectorSection}>
                <div className={styles.sectionHeadRow}>
                  <h3 className={styles.sectionTitle}>Local Engine Assets</h3>
                  <span className={styles.metaText}>
                    Stored locally in browser IndexedDB (never uploaded to a server)
                  </span>
                </div>

                <label className={styles.trustRow}>
                  <input
                    type="checkbox"
                    className={styles.checkbox}
                    checked={trustChecked}
                    onChange={(e) => setTrustChecked(e.target.checked)}
                  />
                  <span>
                    I understand imported JavaScript worker loaders execute locally inside an isolated browser Web Worker and should come only from trusted official releases.
                  </span>
                </label>

                {selectedEngine.catalog.id === BUNDLED_STOCKFISH_DISTRIBUTION.engineId && (
                  <div className={styles.noticeBox} style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap'}}>
                    <span>
                      <strong>Bundled Upstream Package:</strong> {BUNDLED_STOCKFISH_DISTRIBUTION.displayName} (<code>{BUNDLED_STOCKFISH_DISTRIBUTION.packageName}@{BUNDLED_STOCKFISH_DISTRIBUTION.packageVersion}</code> · {BUNDLED_STOCKFISH_DISTRIBUTION.license} · 28.4 KB JS + 1.85 MB WASM · CPU-only, no COOP/COEP required).
                    </span>
                    <button
                      type="button"
                      className={styles.primaryBtn}
                      disabled={isBusy}
                      onClick={() => void handleInstallBundledStockfish(false)}
                    >
                      <Download size={14} aria-hidden="true" />
                      {selectedEngine.isInstalled
                        ? 'Reinstall Stockfish 19 Lite WASM'
                        : 'Install Stockfish 19 Lite WASM'}
                    </button>
                  </div>
                )}

                <div className={styles.assetList}>
                  {selectedEngine.catalog.assetRequirements.map((req) => {
                    const installed = selectedEngine.assets.find((a) => a.role === req.role);
                    const hashKey = `${selectedEngine.catalog.id}:${req.role}`;
                    return (
                      <div key={req.role} className={styles.assetRow}>
                        <div className={styles.assetInfo}>
                          <div className={styles.assetLabelLine}>
                            <span>{req.label}</span>
                            <span className={styles.metaText}>
                              {req.required ? 'Required' : 'Optional'} · {req.acceptedExtensions.join(', ')} · max {formatBytes(req.maxBytes)}
                            </span>
                          </div>
                          <span className={styles.assetDesc}>{req.description}</span>
                          {installed ? (
                            <span className={styles.assetMeta}>
                              {installed.sanitizedFileName} · {formatBytes(installed.sizeBytes)} ·{' '}
                              <span
                                className={
                                  installed.verificationStatus === 'verified_reference'
                                    ? styles.valOk
                                    : installed.verificationStatus === 'hash_computed_unverified'
                                      ? styles.valMuted
                                      : styles.valError
                                }
                              >
                                {verificationLabel(installed.verificationStatus)}
                              </span>
                              <br />
                              SHA-256: {installed.sha256Hex}
                            </span>
                          ) : (
                            <span className={styles.assetMeta}>No file imported</span>
                          )}
                        </div>

                        <div className={styles.assetControls}>
                          <input
                            type="text"
                            className={styles.refHashInput}
                            placeholder="Optional reference SHA-256 (64 hex)"
                            aria-label={`Optional reference SHA-256 for ${req.label}`}
                            value={refHashes[hashKey] ?? ''}
                            onChange={(e) =>
                              setRefHashes((prev) => ({
                                ...prev,
                                [hashKey]: e.target.value,
                              }))
                            }
                          />
                          <input
                            ref={(el) => {
                              fileInputRefs.current[hashKey] = el;
                            }}
                            type="file"
                            accept={req.acceptedExtensions.join(',')}
                            className={styles.hiddenFileInput}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              void handleFileSelected(selectedEngine, req.role, file);
                            }}
                          />
                          <button
                            type="button"
                            className={styles.secondaryBtn}
                            disabled={isBusy}
                            onClick={() => fileInputRefs.current[hashKey]?.click()}
                          >
                            <Upload size={13} aria-hidden="true" />
                            {installed ? 'Replace File' : 'Import File'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Real Discovered UCI Options */}
            {!selectedEngine.catalog.isBuiltinCore && (
              <div className={styles.inspectorSection}>
                <div className={styles.sectionHeadRow}>
                  <h3 className={styles.sectionTitle}>UCI Engine Configuration</h3>
                  {selectedEngine.discoveredOptions.length > 0 && (
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      disabled={isBusy}
                      onClick={() => {
                        controller.resetEngineOptions(selectedEngine.catalog.id);
                        onNotify('Reset UCI options to defaults');
                      }}
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      Reset Defaults
                    </button>
                  )}
                </div>

                {selectedEngine.discoveredOptions.length === 0 ? (
                  <p className={styles.inspectorDesc}>
                    No UCI options discovered yet. Unsupported or speculative options are intentionally hidden until a real engine completes initialization and declares its options.
                  </p>
                ) : (
                  <div className={styles.optionGrid}>
                    {selectedEngine.discoveredOptions.map((opt) => (
                      <UciOptionEditorRow
                        key={opt.name}
                        option={opt}
                        savedValues={selectedEngine.savedOptionValues}
                        disabled={isBusy}
                        onSave={(name, value) =>
                          controller.updateEngineOption(
                            selectedEngine.catalog.id,
                            name,
                            value,
                          )
                        }
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>

      {/* Confirmation Modal (Replace / Remove) */}
      {confirmState && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="em-confirm-title"
        >
          <div className={styles.modalDialog}>
            <h2 id="em-confirm-title" className={styles.modalTitle}>
              {confirmState.title}
            </h2>
            <p className={styles.modalText}>{confirmState.message}</p>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setConfirmState(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={confirmState.isDanger ? styles.dangerBtn : styles.primaryBtn}
                onClick={confirmState.onConfirm}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Register Custom UCI Engine Modal */}
      {showCustomModal && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="em-custom-title"
        >
          <div className={styles.modalDialog}>
            <h2 id="em-custom-title" className={styles.modalTitle}>
              Register Custom UCI Engine
            </h2>
            <p className={styles.modalText}>
              Add a catalog entry for a browser-compatible UCI Web Worker engine. It stays unavailable until you import its files and pass a UCI handshake.
            </p>
            <div className={styles.modalForm}>
              <div className={styles.field}>
                <label className={styles.fieldLabel} htmlFor="em-custom-name">
                  Engine Name
                </label>
                <input
                  id="em-custom-name"
                  type="text"
                  className={styles.input}
                  placeholder="e.g. Ethereal WASM"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel} htmlFor="em-custom-author">
                  Author (Optional)
                </label>
                <input
                  id="em-custom-author"
                  type="text"
                  className={styles.input}
                  value={customAuthor}
                  onChange={(e) => setCustomAuthor(e.target.value)}
                />
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel} htmlFor="em-custom-desc">
                  Notes (Optional)
                </label>
                <input
                  id="em-custom-desc"
                  type="text"
                  className={styles.input}
                  value={customDesc}
                  onChange={(e) => setCustomDesc(e.target.value)}
                />
              </div>
              <label className={styles.trustRow}>
                <input
                  type="checkbox"
                  className={styles.checkbox}
                  checked={customNeedsSab}
                  onChange={(e) => setCustomNeedsSab(e.target.checked)}
                />
                <span>Requires SharedArrayBuffer / COOP-COEP for multi-threaded mode</span>
              </label>
              {customError && <div className={styles.errorBox}>{customError}</div>}
            </div>
            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setShowCustomModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={handleRegisterCustom}
              >
                Register Engine
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
