/**
 * FIREBRAND Stage 7 — Engine Manager Controller (Framework-Free).
 *
 * Orchestrates:
 * - Built-in + custom engine catalog registration
 * - Live browser runtime capability probing
 * - Safe, atomic asset import/install & replacement (no silent overwrite)
 * - Real SHA-256 integrity verification (never fabricates reference hashes)
 * - Safe engine removal (terminates active instances first, removes binaries & metadata)
 * - Real UCI initialization/handshake probing & version/option discovery
 * - Strict validation & persistence of supported UCI options
 * - Arena integration: syncs registry & builds real `ArenaEngineInstance` runners
 *   only for genuinely installed, available, and initialized external engines
 * - Zero impact on FIREBRAND's built-in independent engine
 */

import type {
  ArenaEngineInstance,
  ArenaEngineInstanceFactory,
  EngineIdentity,
  EngineProfileConfig,
  EngineRegistration,
} from '../arena/arenaTypes';
import {
  ArenaEngineRegistry,
  FIREBRAND_ENGINE_ID,
  STOCKFISH_ENGINE_ID,
} from '../arena/engineRegistry';
import {
  buildAssetStorageKey,
  createDefaultEngineAssetStore,
  type EngineAssetStore,
} from './assetStore';
import {
  checkAssetMagicBytes,
  computeSha256Hex,
  normalizeSha256Hex,
  validateEngineAsset,
} from './assetValidation';
import {
  createBuiltinEngineCatalog,
  createCustomUciCatalogEntry,
} from './engineCatalog';
import {
  BUNDLED_STOCKFISH_DISTRIBUTION,
  fetchBundledStockfishAssets,
  type BundledFetchLike,
} from './bundledStockfish';
import {
  loadEngineManagerStorage,
  saveEngineManagerStorage,
} from './engineManagerStorage';
import type {
  AssetRole,
  CustomUciEngineInput,
  EngineDependencyCheck,
  EngineLifecycleState,
  EngineManagerState,
  HandshakeResult,
  ImportAssetFileInput,
  InstalledAssetRecord,
  InstallEngineResult,
  IntegrityCheckResult,
  ManagedEngineCatalogEntry,
  ManagedEngineStatus,
  OptionUpdateResult,
  PersistedEngineRecord,
  RuntimeCapabilitiesSnapshot,
  UciOptionValue,
} from './engineManagerTypes';
import {
  findUciOption,
  validatePersistedOptionMap,
  validateUciOptionValue,
} from './optionManager';
import {
  probeRuntimeCapabilities,
  probeRuntimeCapabilitiesSync,
} from './runtimeCapabilities';
import {
  createBrowserBlobUciTransport,
  createManagedUciAdapter,
  parseDetectedVersionFromIdName,
  type ExternalEngineLaunchAssets,
  type UciTransportFactory,
} from './uciWorkerRuntime';

export type EngineManagerListener = (state: EngineManagerState) => void;

export interface EngineManagerControllerOptions {
  readonly assetStore?: EngineAssetStore;
  readonly transportFactory?: UciTransportFactory;
  readonly probeCapabilitiesFn?: () => Promise<RuntimeCapabilitiesSnapshot>;
  readonly initialCapabilities?: RuntimeCapabilitiesSnapshot;
  readonly skipStorageLoad?: boolean;
  readonly handshakeTimeoutMs?: number;
}

class TrackedArenaEngineInstance implements ArenaEngineInstance {
  private readonly inner: ArenaEngineInstance;
  private readonly onDispose: () => void;
  private disposed = false;

  constructor(inner: ArenaEngineInstance, onDispose: () => void) {
    this.inner = inner;
    this.onDispose = onDispose;
  }

  public get identity(): EngineIdentity {
    return this.inner.identity;
  }

  public get capabilities() {
    return this.inner.capabilities;
  }

  public initialize(): Promise<void> {
    return this.inner.initialize();
  }

  public notifyNewGame(startingFen: string): Promise<void> {
    return this.inner.notifyNewGame(startingFen);
  }

  public search(request: Parameters<ArenaEngineInstance['search']>[0]) {
    return this.inner.search(request);
  }

  public stop(): Promise<void> {
    return this.inner.stop();
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      await this.inner.dispose();
    } finally {
      this.onDispose();
    }
  }
}

export class EngineManagerController {
  private readonly assetStore: EngineAssetStore;
  private readonly transportFactory: UciTransportFactory;
  private readonly probeCapabilitiesFn: () => Promise<RuntimeCapabilitiesSnapshot>;
  private readonly handshakeTimeoutMs: number;
  private readonly listeners = new Set<EngineManagerListener>();

  private capabilities: RuntimeCapabilitiesSnapshot;
  private catalogEntries: ManagedEngineCatalogEntry[];
  private persistedRecords: Record<string, PersistedEngineRecord>;
  private customCatalogEntries: ManagedEngineCatalogEntry[];

  private runtimeErrors = new Map<string, string>();
  private initializedEngines = new Set<string>();
  private activeInstances = new Map<string, Set<ArenaEngineInstance>>();
  private probingEngines = new Set<string>();
  private busyEngineId: string | null = null;
  private statusMessage: string | null = null;
  private errorMessage: string | null = null;
  private updatedAt: string = new Date().toISOString();
  private disposed = false;

  constructor(options?: EngineManagerControllerOptions) {
    this.assetStore = options?.assetStore ?? createDefaultEngineAssetStore();
    this.transportFactory =
      options?.transportFactory ?? createBrowserBlobUciTransport;
    this.probeCapabilitiesFn =
      options?.probeCapabilitiesFn ?? probeRuntimeCapabilities;
    this.handshakeTimeoutMs = options?.handshakeTimeoutMs ?? 15_000;
    this.capabilities =
      options?.initialCapabilities ?? probeRuntimeCapabilitiesSync();

    const builtin = createBuiltinEngineCatalog();
    if (options?.skipStorageLoad) {
      this.persistedRecords = {};
      this.customCatalogEntries = [];
    } else {
      const loaded = loadEngineManagerStorage();
      this.persistedRecords = {...loaded.records};
      this.customCatalogEntries = [...loaded.customEngines];
    }
    this.catalogEntries = [...builtin, ...this.customCatalogEntries];
  }

  public subscribe(listener: EngineManagerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    if (this.disposed) return;
    this.updatedAt = new Date().toISOString();
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private persist(): void {
    const res = saveEngineManagerStorage({
      schemaVersion: 1,
      records: this.persistedRecords,
      customEngines: this.customCatalogEntries,
    });
    if (!res.ok && res.error) {
      this.errorMessage = res.error;
    }
  }

  private getCatalogEntry(engineId: string): ManagedEngineCatalogEntry | undefined {
    return this.catalogEntries.find((entry) => entry.id === engineId);
  }

  private buildDependencyChecks(
    entry: ManagedEngineCatalogEntry,
    record: PersistedEngineRecord | undefined,
  ): EngineDependencyCheck[] {
    if (entry.isBuiltinCore) {
      return [
        {
          id: 'builtin-worker',
          label: 'Browser Web Workers',
          satisfied: this.capabilities.webWorkerSupported,
          severity: 'info',
          detail: this.capabilities.webWorkerSupported
            ? 'Dedicated Web Workers available for isolated background search.'
            : 'Web Workers unavailable; falls back to synchronous search session.',
        },
      ];
    }

    const checks: EngineDependencyCheck[] = [];
    const assets = record?.assets ?? [];

    checks.push({
      id: 'wasm-runtime',
      label: 'WebAssembly Runtime',
      satisfied: this.capabilities.webAssemblySupported,
      severity: 'required',
      detail: this.capabilities.webAssemblySupported
        ? `Supported${this.capabilities.webAssemblySimdSupported ? ' (SIMD supported)' : ' (SIMD unavailable)'}.`
        : 'WebAssembly is not available in this browser/runtime.',
    });

    checks.push({
      id: 'web-worker',
      label: 'Dedicated Web Workers',
      satisfied: this.capabilities.webWorkerSupported,
      severity: 'required',
      detail: this.capabilities.webWorkerSupported
        ? 'Available for isolated external UCI engine execution.'
        : 'Web Workers are unavailable in this environment.',
    });

    for (const req of entry.assetRequirements) {
      const installed = assets.find((a) => a.role === req.role);
      const isBad =
        installed &&
        (installed.verificationStatus === 'corrupted' ||
          installed.verificationStatus === 'mismatch');
      checks.push({
        id: `asset-${req.role}`,
        label: req.label,
        satisfied: Boolean(installed) && !isBad,
        severity: req.required ? 'required' : 'optional',
        detail: installed
          ? isBad
            ? `${installed.sanitizedFileName} failed verification (${installed.verificationStatus}).`
            : `${installed.sanitizedFileName} (${(installed.sizeBytes / 1024).toFixed(1)} KB) · ${
                installed.verificationStatus === 'verified_reference'
                  ? 'SHA-256 verified'
                  : 'SHA-256 computed (no reference hash)'
              }`
          : req.required
            ? `Missing required file (${req.acceptedExtensions.join(', ')}).`
            : `Not provided (optional: ${req.acceptedExtensions.join(', ')}).`,
      });
    }

    if (entry.engineFamily === 'lc0') {
      const hasModel = assets.some(
        (a) =>
          (a.role === 'onnx_model' || a.role === 'weights_pb') &&
          a.verificationStatus !== 'corrupted' &&
          a.verificationStatus !== 'mismatch',
      );
      checks.push({
        id: 'lc0-network',
        label: 'Neural Network Weights (.onnx / .pb / .pb.gz)',
        satisfied: hasModel,
        severity: 'required',
        detail: hasModel
          ? 'Network weights asset is stored locally.'
          : 'No Lc0 neural network weights imported yet.',
      });
    }

    if (entry.requiresWebGpuOrOnnx) {
      const gpuOk = this.capabilities.webGpuAdapterAvailable === true;
      checks.push({
        id: 'webgpu',
        label: 'WebGPU Adapter',
        satisfied: gpuOk,
        severity: 'optional',
        detail: this.capabilities.webGpuNote,
      });
    }

    if (entry.requiresSharedArrayBufferForMultiThread) {
      checks.push({
        id: 'coop-coep',
        label: 'Cross-Origin Isolation (Multi-Thread WASM)',
        satisfied: this.capabilities.multiThreadWasmReady,
        severity: 'optional',
        detail: this.capabilities.multiThreadWasmReady
          ? 'crossOriginIsolated and SharedArrayBuffer active (pthread multi-threaded WASM allowed).'
          : (this.capabilities.multiThreadBlocker ??
            'Not isolated; only single-threaded WASM builds can run in this host.'),
      });
    }

    return checks;
  }

  private buildEngineStatus(entry: ManagedEngineCatalogEntry): ManagedEngineStatus {
    const record = this.persistedRecords[entry.id];
    const activeCount = this.activeInstances.get(entry.id)?.size ?? 0;
    const isProbing = this.probingEngines.has(entry.id);
    const isRunning = activeCount > 0 || isProbing;
    const lastError = this.runtimeErrors.get(entry.id) ?? null;

    if (entry.isBuiltinCore) {
      return {
        catalog: entry,
        identity: {
          id: entry.id,
          name: entry.name,
          author: entry.author,
          version: entry.catalogVersion,
          kind: 'firebrand',
          protocol: 'internal_worker',
        },
        lifecycle: isRunning ? 'running' : 'initialized',
        isRegistered: true,
        isInstalled: true,
        isAvailable: true,
        isInitialized: true,
        isRunning,
        activeInstances: activeCount,
        availabilityReason:
          'Built-in independent FIREBRAND engine is ready with zero external assets required.',
        lastError,
        lastVerifiedAt: null,
        lastHandshakeAt: null,
        assets: [],
        missingRequiredRoles: [],
        corruptedOrMismatchedRoles: [],
        dependencyChecks: this.buildDependencyChecks(entry, record),
        discoveredOptions: [],
        savedOptionValues: {},
        trustAcknowledged: true,
      };
    }

    const assets = record?.assets ?? [];
    const missingRequiredRoles: AssetRole[] = [];
    for (const req of entry.assetRequirements) {
      if (req.required && !assets.some((a) => a.role === req.role)) {
        missingRequiredRoles.push(req.role);
      }
    }
    if (
      entry.engineFamily === 'lc0' &&
      !assets.some((a) => a.role === 'onnx_model' || a.role === 'weights_pb')
    ) {
      missingRequiredRoles.push('onnx_model');
    }

    const corruptedOrMismatchedRoles: AssetRole[] = assets
      .filter(
        (a) =>
          a.verificationStatus === 'corrupted' ||
          a.verificationStatus === 'mismatch' ||
          a.verificationStatus === 'missing',
      )
      .map((a) => a.role);

    const isInstalled =
      missingRequiredRoles.length === 0 && assets.length > 0;
    const runtimeOk =
      this.capabilities.webAssemblySupported &&
      this.capabilities.webWorkerSupported;
    const isAvailable =
      isInstalled && corruptedOrMismatchedRoles.length === 0 && runtimeOk;
    const isInitialized =
      isAvailable &&
      this.initializedEngines.has(entry.id) &&
      Boolean(record?.lastHandshakeAt) &&
      !lastError;

    let lifecycle: EngineLifecycleState;
    if (isRunning) {
      lifecycle = 'running';
    } else if (lastError) {
      lifecycle = 'error';
    } else if (isInitialized) {
      lifecycle = 'initialized';
    } else if (isAvailable) {
      lifecycle = 'available';
    } else if (isInstalled) {
      lifecycle = 'installed';
    } else {
      lifecycle = 'registered';
    }

    let availabilityReason: string;
    if (lastError) {
      availabilityReason = `Last error: ${lastError}`;
    } else if (!isInstalled) {
      const labels = missingRequiredRoles.map((role) => {
        if (entry.engineFamily === 'lc0' && role === 'onnx_model') {
          return 'Neural Network Weights (.onnx, .pb, or .pb.gz)';
        }
        const found = entry.assetRequirements.find((r) => r.role === role);
        return found?.label ?? role;
      });
      availabilityReason = `Not installed — missing required asset(s): ${labels.join(', ')}.`;
    } else if (corruptedOrMismatchedRoles.length > 0) {
      availabilityReason = `Installed assets failed integrity validation (${corruptedOrMismatchedRoles.join(', ')}). Replace or re-verify before initializing.`;
    } else if (!runtimeOk) {
      availabilityReason =
        'Assets are installed, but this runtime lacks WebAssembly or Web Worker support.';
    } else if (isInitialized) {
      availabilityReason = `Ready — verified UCI handshake completed${record?.detectedName ? ` as "${record.detectedName}"` : ''}.`;
    } else if (record?.lastHandshakeAt) {
      availabilityReason =
        `Assets installed (previously verified ${new Date(record.lastHandshakeAt).toLocaleString()}). Run Initialize / Test Handshake to re-verify live UCI readiness in this session before Arena use.`;
    } else {
      availabilityReason =
        'Installed and browser runtime requirements met. Run Initialize / Test Handshake to verify UCI communication before Arena use.';
    }

    const identity: EngineIdentity = {
      id: entry.id,
      name: record?.detectedName ?? entry.name,
      author: record?.detectedAuthor ?? entry.author,
      version:
        record?.detectedVersion ??
        (isInstalled ? 'Installed (unverified handshake)' : entry.catalogVersion),
      kind: 'uci_external',
      protocol: 'uci',
    };

    const lastVerifiedAt =
      assets.length > 0
        ? assets
            .map((a) => a.lastVerifiedAt)
            .sort()
            .at(-1) ?? null
        : null;

    return {
      catalog: entry,
      identity,
      lifecycle,
      isRegistered: true,
      isInstalled,
      isAvailable,
      isInitialized,
      isRunning,
      activeInstances: activeCount,
      availabilityReason,
      lastError,
      lastVerifiedAt,
      lastHandshakeAt: record?.lastHandshakeAt ?? null,
      assets,
      missingRequiredRoles,
      corruptedOrMismatchedRoles,
      dependencyChecks: this.buildDependencyChecks(entry, record),
      discoveredOptions: record?.discoveredOptions ?? [],
      savedOptionValues: record?.savedOptionValues ?? {},
      trustAcknowledged: Boolean(record?.trustAcknowledgedAt),
    };
  }

  public getState(): EngineManagerState {
    return {
      capabilities: this.capabilities,
      engines: this.catalogEntries.map((entry) => this.buildEngineStatus(entry)),
      storageBackend: this.assetStore.backend,
      busyEngineId: this.busyEngineId,
      statusMessage: this.statusMessage,
      errorMessage: this.errorMessage,
      updatedAt: this.updatedAt,
    };
  }

  public getEngineStatus(engineId: string): ManagedEngineStatus | undefined {
    const entry = this.getCatalogEntry(engineId);
    if (!entry) return undefined;
    return this.buildEngineStatus(entry);
  }

  public async refreshCapabilities(): Promise<RuntimeCapabilitiesSnapshot> {
    this.capabilities = await this.probeCapabilitiesFn();
    this.statusMessage = 'Refreshed live browser runtime capability probes.';
    this.emit();
    return this.capabilities;
  }

  public registerCustomEngine(
    input: CustomUciEngineInput,
  ): {ok: true; entry: ManagedEngineCatalogEntry} | {ok: false; error: string} {
    const created = createCustomUciCatalogEntry(input);
    if (!created.ok) return created;
    this.customCatalogEntries = [...this.customCatalogEntries, created.entry];
    this.catalogEntries = [
      ...createBuiltinEngineCatalog(),
      ...this.customCatalogEntries,
    ];
    this.statusMessage = `Registered custom UCI engine "${created.entry.name}". Import its worker script to install.`;
    this.errorMessage = null;
    this.persist();
    this.emit();
    return created;
  }

  /**
   * Imports and validates one or more binary/script assets atomically for an
   * external engine. Refuses to silently overwrite already-installed assets
   * unless `allowReplace: true` is explicitly passed after user confirmation.
   */
  public async importEngineAssets(params: {
    readonly engineId: string;
    readonly files: readonly ImportAssetFileInput[];
    readonly allowReplace?: boolean;
    readonly acknowledgeWorkerTrust?: boolean;
  }): Promise<InstallEngineResult> {
    const entry = this.getCatalogEntry(params.engineId);
    if (!entry) {
      return {
        ok: false,
        engineId: params.engineId,
        error: `Unknown engine "${params.engineId}".`,
      };
    }
    if (entry.isBuiltinCore) {
      return {
        ok: false,
        engineId: params.engineId,
        error: 'FIREBRAND is a built-in core engine and does not accept external binary imports.',
      };
    }
    if (params.files.length === 0) {
      return {
        ok: false,
        engineId: params.engineId,
        error: 'No files were selected for import.',
      };
    }

    const existingRecord = this.persistedRecords[params.engineId];
    const replacingRoles = params.files.filter((f) =>
      existingRecord?.assets.some((a) => a.role === f.role),
    );
    if (replacingRoles.length > 0 && !params.allowReplace) {
      return {
        ok: false,
        engineId: params.engineId,
        requiresConfirmation: true,
        error: `Existing asset(s) already installed for ${replacingRoles.map((r) => r.role).join(', ')}. Confirm replacement before overwriting.`,
      };
    }

    this.busyEngineId = params.engineId;
    this.errorMessage = null;
    this.statusMessage = `Validating ${params.files.length} file(s) for ${entry.name}...`;
    this.emit();

    const stagedWrites: Array<{key: string; bytes: Uint8Array; previousBytes: Uint8Array | null}> = [];
    const newRecords: InstalledAssetRecord[] = [];
    const now = new Date().toISOString();

    try {
      // 1. Validate every file strictly before touching storage.
      for (const file of params.files) {
        const req = entry.assetRequirements.find((r) => r.role === file.role);
        if (!req) {
          throw new Error(
            `Asset role "${file.role}" is not accepted by ${entry.name}.`,
          );
        }
        const check = await validateEngineAsset({
          requirement: req,
          fileName: file.fileName,
          bytes: file.bytes,
          referenceSha256: file.referenceSha256,
        });
        if (!check.ok || !check.sha256Hex) {
          throw new Error(check.message);
        }

        const storageKey = buildAssetStorageKey(entry.id, file.role);
        const normalizedRef = normalizeSha256Hex(
          file.referenceSha256 ?? req.referenceSha256,
        );
        newRecords.push({
          assetKey: storageKey,
          engineId: entry.id,
          role: file.role,
          sanitizedFileName: check.sanitizedFileName,
          mimeType: file.mimeType || 'application/octet-stream',
          sizeBytes: check.sizeBytes,
          sha256Hex: check.sha256Hex,
          referenceSha256: normalizedRef,
          verificationStatus: check.verificationStatus,
          magicValid: check.magicValid,
          validationNote: check.message,
          importedAt: now,
          lastVerifiedAt: now,
        });
      }

      // 2. If replacing active assets, stop & dispose any running instances first.
      if (replacingRoles.length > 0) {
        await this.terminateActiveInstances(entry.id);
      }

      // 3. Stage backups for rollback and write new assets to store.
      for (const file of params.files) {
        const key = buildAssetStorageKey(entry.id, file.role);
        const previousBytes = await this.assetStore.get(key);
        await this.assetStore.put(key, file.bytes);
        stagedWrites.push({key, bytes: file.bytes, previousBytes});
      }

      // 4. Commit updated metadata record (reset handshake status since binaries changed).
      const mergedAssets = new Map<AssetRole, InstalledAssetRecord>();
      for (const prev of existingRecord?.assets ?? []) {
        mergedAssets.set(prev.role, prev);
      }
      for (const next of newRecords) {
        mergedAssets.set(next.role, next);
      }

      this.persistedRecords[entry.id] = {
        engineId: entry.id,
        installedAt: existingRecord?.installedAt ?? now,
        updatedAt: now,
        assets: Array.from(mergedAssets.values()),
        detectedName: undefined,
        detectedAuthor: undefined,
        detectedVersion: undefined,
        lastHandshakeAt: undefined,
        discoveredOptions: [],
        savedOptionValues: existingRecord?.savedOptionValues ?? {},
        trustAcknowledgedAt: params.acknowledgeWorkerTrust
          ? now
          : existingRecord?.trustAcknowledgedAt,
      };
      this.initializedEngines.delete(entry.id);
      this.runtimeErrors.delete(entry.id);
      this.persist();

      this.statusMessage = `Imported ${newRecords.length} validated asset(s) for ${entry.name}. Run Initialize / Test Handshake to verify UCI communication.`;
      return {
        ok: true,
        engineId: entry.id,
        assets: Array.from(mergedAssets.values()),
      };
    } catch (err) {
      // Atomic rollback of any writes completed before failure.
      for (const written of stagedWrites.reverse()) {
        try {
          if (written.previousBytes) {
            await this.assetStore.put(written.key, written.previousBytes);
          } else {
            await this.assetStore.delete(written.key);
          }
        } catch {
          // Best-effort rollback
        }
      }
      const message =
        err instanceof Error ? err.message : 'Asset import failed unexpectedly.';
      this.runtimeErrors.set(entry.id, message);
      this.errorMessage = message;
      return {
        ok: false,
        engineId: entry.id,
        error: message,
      };
    } finally {
      this.busyEngineId = null;
      this.emit();
    }
  }

  /**
   * Fetches and installs the genuine bundled single-threaded Stockfish 19 Lite
   * WASM distribution (`/engines/stockfish/*`), verifying both files against
   * their measured SHA-256 checksums before storing them in IndexedDB.
   *
   * Transitions lifecycle honestly to `available` (still requires a live UCI
   * handshake via `testAndInitializeEngine()` before entering Engine Arena).
   */
  public async installBundledStockfish(params?: {
    readonly allowReplace?: boolean;
    readonly acknowledgeWorkerTrust?: boolean;
    readonly fetchFn?: BundledFetchLike;
  }): Promise<InstallEngineResult> {
    const engineId = STOCKFISH_ENGINE_ID;
    const existingRecord = this.persistedRecords[engineId];
    if (!params?.acknowledgeWorkerTrust && !existingRecord?.trustAcknowledgedAt) {
      return {
        ok: false,
        engineId,
        error:
          'Acknowledge the local Web Worker execution notice before installing Stockfish.',
      };
    }

    const replacingAny = Boolean(existingRecord && existingRecord.assets.length > 0);
    if (replacingAny && !params?.allowReplace) {
      return {
        ok: false,
        engineId,
        requiresConfirmation: true,
        error:
          'Existing Stockfish assets are already installed. Confirm replacement to install the bundled Stockfish 19 Lite WASM build.',
      };
    }

    this.busyEngineId = engineId;
    this.errorMessage = null;
    this.statusMessage = `Downloading & verifying ${BUNDLED_STOCKFISH_DISTRIBUTION.displayName}...`;
    this.emit();

    try {
      const files = await fetchBundledStockfishAssets(params?.fetchFn);
      return await this.importEngineAssets({
        engineId,
        files,
        allowReplace: params?.allowReplace,
        acknowledgeWorkerTrust: params?.acknowledgeWorkerTrust,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to retrieve bundled Stockfish WASM assets.';
      this.runtimeErrors.set(engineId, message);
      this.errorMessage = message;
      this.busyEngineId = null;
      this.emit();
      return {
        ok: false,
        engineId,
        error: message,
      };
    }
  }

  /**
   * Re-reads every stored asset for an engine, validates magic bytes, recomputes
   * genuine SHA-256 digests, and compares against any stored reference digest.
   */
  public async verifyEngineIntegrity(engineId: string): Promise<IntegrityCheckResult> {
    const entry = this.getCatalogEntry(engineId);
    const checkedAt = new Date().toISOString();
    if (!entry) {
      return {
        ok: false,
        engineId,
        checkedAt,
        results: [],
        error: `Unknown engine "${engineId}".`,
      };
    }
    if (entry.isBuiltinCore) {
      return {
        ok: true,
        engineId,
        checkedAt,
        results: [],
      };
    }

    const record = this.persistedRecords[engineId];
    if (!record || record.assets.length === 0) {
      return {
        ok: false,
        engineId,
        checkedAt,
        results: [],
        error: `No assets installed for ${entry.name}.`,
      };
    }

    this.busyEngineId = engineId;
    this.errorMessage = null;
    this.statusMessage = `Verifying stored asset integrity for ${entry.name}...`;
    this.emit();

    const updatedAssets: InstalledAssetRecord[] = [];
    const results: IntegrityCheckResult['results'][number][] = [];
    let allOk = true;

    try {
      for (const asset of record.assets) {
        const bytes = await this.assetStore.get(asset.assetKey);
        if (!bytes) {
          allOk = false;
          updatedAssets.push({
            ...asset,
            verificationStatus: 'missing',
            validationNote: 'Binary payload missing from local IndexedDB storage.',
            lastVerifiedAt: checkedAt,
          });
          results.push({
            role: asset.role,
            fileName: asset.sanitizedFileName,
            status: 'missing',
            sha256Hex: null,
            message: 'Binary payload is missing from local storage.',
          });
          continue;
        }

        const magic = checkAssetMagicBytes(asset.role, asset.sanitizedFileName, bytes);
        const computedHex = await computeSha256Hex(bytes);

        if (!magic.valid) {
          allOk = false;
          updatedAssets.push({
            ...asset,
            sizeBytes: bytes.byteLength,
            magicValid: false,
            sha256Hex: computedHex ?? asset.sha256Hex,
            verificationStatus: 'corrupted',
            validationNote: magic.detail,
            lastVerifiedAt: checkedAt,
          });
          results.push({
            role: asset.role,
            fileName: asset.sanitizedFileName,
            status: 'corrupted',
            sha256Hex: computedHex,
            message: magic.detail,
          });
          continue;
        }

        const refHash = normalizeSha256Hex(asset.referenceSha256);
        if (refHash) {
          if (!computedHex || computedHex !== refHash) {
            allOk = false;
            const msg = computedHex
              ? `Reference SHA-256 mismatch (expected ${refHash.slice(0, 12)}..., got ${computedHex.slice(0, 12)}...).`
              : 'Unable to recompute SHA-256 for reference verification.';
            updatedAssets.push({
              ...asset,
              sizeBytes: bytes.byteLength,
              sha256Hex: computedHex ?? asset.sha256Hex,
              verificationStatus: 'mismatch',
              validationNote: msg,
              lastVerifiedAt: checkedAt,
            });
            results.push({
              role: asset.role,
              fileName: asset.sanitizedFileName,
              status: 'mismatch',
              sha256Hex: computedHex,
              message: msg,
            });
            continue;
          }
          updatedAssets.push({
            ...asset,
            sizeBytes: bytes.byteLength,
            sha256Hex: computedHex,
            magicValid: true,
            verificationStatus: 'verified_reference',
            validationNote: 'SHA-256 matched reference digest.',
            lastVerifiedAt: checkedAt,
          });
          results.push({
            role: asset.role,
            fileName: asset.sanitizedFileName,
            status: 'verified_reference',
            sha256Hex: computedHex,
            message: 'SHA-256 matched reference digest.',
          });
        } else if (computedHex && computedHex !== asset.sha256Hex) {
          // Stored bytes drifted from the digest captured at import time!
          allOk = false;
          const msg = `Stored bytes changed since import (import ${asset.sha256Hex.slice(0, 12)}..., current ${computedHex.slice(0, 12)}...).`;
          updatedAssets.push({
            ...asset,
            sizeBytes: bytes.byteLength,
            sha256Hex: computedHex,
            verificationStatus: 'mismatch',
            validationNote: msg,
            lastVerifiedAt: checkedAt,
          });
          results.push({
            role: asset.role,
            fileName: asset.sanitizedFileName,
            status: 'mismatch',
            sha256Hex: computedHex,
            message: msg,
          });
        } else {
          updatedAssets.push({
            ...asset,
            sizeBytes: bytes.byteLength,
            sha256Hex: computedHex ?? asset.sha256Hex,
            magicValid: true,
            verificationStatus: 'hash_computed_unverified',
            validationNote:
              'Stored bytes match import SHA-256 (no upstream reference hash provided).',
            lastVerifiedAt: checkedAt,
          });
          results.push({
            role: asset.role,
            fileName: asset.sanitizedFileName,
            status: 'hash_computed_unverified',
            sha256Hex: computedHex,
            message:
              'Matches import SHA-256 digest (no upstream reference hash provided).',
          });
        }
      }

      this.persistedRecords[engineId] = {
        ...record,
        assets: updatedAssets,
        updatedAt: checkedAt,
      };
      if (!allOk) {
        this.initializedEngines.delete(engineId);
        this.runtimeErrors.set(
          engineId,
          'One or more installed assets failed integrity verification.',
        );
      } else {
        this.runtimeErrors.delete(engineId);
      }
      this.persist();
      this.statusMessage = allOk
        ? `Integrity check passed for ${entry.name}.`
        : `Integrity check detected missing or altered assets for ${entry.name}.`;

      return {ok: allOk, engineId, checkedAt, results};
    } finally {
      this.busyEngineId = null;
      this.emit();
    }
  }

  private async loadLaunchAssets(
    entry: ManagedEngineCatalogEntry,
  ): Promise<ExternalEngineLaunchAssets> {
    const record = this.persistedRecords[entry.id];
    if (!record || record.assets.length === 0) {
      throw new Error(`${entry.name} has no installed assets.`);
    }
    const status = this.buildEngineStatus(entry);
    if (status.missingRequiredRoles.length > 0) {
      throw new Error(
        `Missing required asset(s) for ${entry.name}: ${status.missingRequiredRoles.join(', ')}.`,
      );
    }
    if (status.corruptedOrMismatchedRoles.length > 0) {
      throw new Error(
        `Cannot launch ${entry.name}: integrity check failed for ${status.corruptedOrMismatchedRoles.join(', ')}.`,
      );
    }

    const assetsByRole = new Map<
      AssetRole,
      {fileName: string; bytes: Uint8Array; mimeType: string}
    >();
    for (const asset of record.assets) {
      const bytes = await this.assetStore.get(asset.assetKey);
      if (!bytes) {
        throw new Error(
          `Asset "${asset.sanitizedFileName}" is missing from local storage. Re-import it before launching.`,
        );
      }
      assetsByRole.set(asset.role, {
        fileName: asset.sanitizedFileName,
        bytes,
        mimeType: asset.mimeType,
      });
    }

    const validatedOptions = validatePersistedOptionMap(
      record.discoveredOptions,
      record.savedOptionValues,
    );

    return {
      engineId: entry.id,
      engineName: entry.name,
      assetsByRole,
      capabilities: entry.capabilities,
      initialOptions: validatedOptions.validOptions,
      initTimeoutMs: this.handshakeTimeoutMs,
      readyTimeoutMs: this.handshakeTimeoutMs,
    };
  }

  /**
   * Executes a real UCI `uci` -> `uciok` -> `setoption` -> `isready` -> `readyok`
   * handshake against the engine's isolated worker transport, records genuine
   * `id name` / `id author` metadata and declared options, and always terminates
   * the probe worker afterwards.
   */
  public async testAndInitializeEngine(engineId: string): Promise<HandshakeResult> {
    const startMs = Date.now();
    const entry = this.getCatalogEntry(engineId);
    if (!entry) {
      return {
        ok: false,
        engineId,
        discoveredOptions: [],
        appliedOptions: [],
        rejectedOptions: [],
        error: `Unknown engine "${engineId}".`,
        elapsedMs: 0,
      };
    }
    if (entry.isBuiltinCore) {
      return {
        ok: true,
        engineId,
        detectedName: entry.name,
        detectedAuthor: entry.author,
        detectedVersion: entry.catalogVersion,
        discoveredOptions: [],
        appliedOptions: [],
        rejectedOptions: [],
        elapsedMs: Date.now() - startMs,
      };
    }

    this.busyEngineId = engineId;
    this.probingEngines.add(engineId);
    this.errorMessage = null;
    this.runtimeErrors.delete(engineId);
    this.statusMessage = `Running UCI initialization handshake for ${entry.name}...`;
    this.emit();

    let adapter: ReturnType<typeof createManagedUciAdapter> | null = null;
    let transport: Awaited<ReturnType<UciTransportFactory>> | null = null;

    try {
      const launchAssets = await this.loadLaunchAssets(entry);
      const record = this.persistedRecords[engineId]!;

      transport = await this.transportFactory(launchAssets);
      adapter = createManagedUciAdapter({
        id: entry.id,
        fallbackName: entry.name,
        fallbackVersion: 'Unknown',
        capabilities: entry.capabilities,
        transport,
        initialOptions: {}, // Apply after discovery so we validate strictly!
        initTimeoutMs: this.handshakeTimeoutMs,
        readyTimeoutMs: this.handshakeTimeoutMs,
      });

      await adapter.initialize();

      const discovered = [...adapter.getDiscoveredOptions()];
      const {validOptions, rejected} = validatePersistedOptionMap(
        discovered,
        record.savedOptionValues,
      );

      const appliedOptions: string[] = [];
      for (const [optName, optVal] of Object.entries(validOptions)) {
        adapter.setOption(optName, optVal);
        appliedOptions.push(optName);
      }
      if (appliedOptions.length > 0) {
        await adapter.waitForReady();
      }

      const detectedName = adapter.identity.name;
      const detectedAuthor = adapter.identity.author;
      const detectedVersion =
        parseDetectedVersionFromIdName(detectedName) ?? 'UCI Ready';
      const now = new Date().toISOString();

      this.persistedRecords[engineId] = {
        ...record,
        detectedName,
        detectedAuthor,
        detectedVersion,
        lastHandshakeAt: now,
        discoveredOptions: discovered,
        savedOptionValues: validOptions,
        updatedAt: now,
      };
      this.initializedEngines.add(engineId);
      this.persist();
      this.statusMessage = `UCI handshake succeeded for "${detectedName}" (${discovered.length} option(s) discovered).`;

      return {
        ok: true,
        engineId,
        detectedName,
        detectedAuthor,
        detectedVersion,
        discoveredOptions: discovered,
        appliedOptions,
        rejectedOptions: rejected,
        elapsedMs: Date.now() - startMs,
      };
    } catch (err) {
      this.initializedEngines.delete(engineId);
      const message =
        err instanceof Error
          ? err.message
          : `Failed to initialize ${entry.name} over UCI.`;
      this.runtimeErrors.set(engineId, message);
      this.errorMessage = message;
      return {
        ok: false,
        engineId,
        discoveredOptions: [],
        appliedOptions: [],
        rejectedOptions: [],
        error: message,
        elapsedMs: Date.now() - startMs,
      };
    } finally {
      if (adapter) {
        await adapter.dispose().catch(() => {});
      } else if (transport) {
        try {
          transport.close();
        } catch {
          // Ignore close error
        }
      }
      this.probingEngines.delete(engineId);
      this.busyEngineId = null;
      this.emit();
    }
  }

  public updateEngineOption(
    engineId: string,
    optionName: string,
    rawValue: unknown,
  ): OptionUpdateResult {
    const entry = this.getCatalogEntry(engineId);
    if (!entry) {
      return {
        ok: false,
        engineId,
        optionName,
        error: `Unknown engine "${engineId}".`,
      };
    }
    const record = this.persistedRecords[engineId];
    if (!record) {
      return {
        ok: false,
        engineId,
        optionName,
        error: `${entry.name} is not installed yet.`,
      };
    }
    if (record.discoveredOptions.length === 0) {
      return {
        ok: false,
        engineId,
        optionName,
        error: `No UCI options have been discovered for ${entry.name}. Complete an initialization handshake first.`,
      };
    }
    const def = findUciOption(record.discoveredOptions, optionName);
    if (!def) {
      return {
        ok: false,
        engineId,
        optionName,
        error: `Option "${optionName}" is not supported/declared by ${entry.name}.`,
      };
    }
    const checked = validateUciOptionValue(def, rawValue);
    if (!checked.ok) {
      return {
        ok: false,
        engineId,
        optionName: def.name,
        error: checked.error,
      };
    }

    const nextSaved = {
      ...record.savedOptionValues,
      [def.name]: checked.value,
    };
    this.persistedRecords[engineId] = {
      ...record,
      savedOptionValues: nextSaved,
      updatedAt: new Date().toISOString(),
    };
    this.persist();
    this.statusMessage = `Saved ${entry.name} option "${def.name}" = ${String(checked.value)}.`;
    this.emit();
    return {
      ok: true,
      engineId,
      optionName: def.name,
      normalizedValue: checked.value,
    };
  }

  public resetEngineOptions(engineId: string): {ok: boolean; error?: string} {
    const record = this.persistedRecords[engineId];
    if (!record) {
      return {ok: false, error: 'Engine has no saved configuration.'};
    }
    this.persistedRecords[engineId] = {
      ...record,
      savedOptionValues: {},
      updatedAt: new Date().toISOString(),
    };
    this.persist();
    this.statusMessage = 'Reset saved UCI options to engine defaults.';
    this.emit();
    return {ok: true};
  }

  public async terminateActiveInstances(engineId: string): Promise<void> {
    const set = this.activeInstances.get(engineId);
    if (!set || set.size === 0) return;
    const instances = Array.from(set);
    this.activeInstances.delete(engineId);
    await Promise.all(
      instances.map(async (inst) => {
        try {
          await inst.stop();
        } catch {
          // Ignore stop errors during teardown
        }
        try {
          await inst.dispose();
        } catch {
          // Ignore dispose errors during teardown
        }
      }),
    );
    this.emit();
  }

  public async removeEngine(
    engineId: string,
  ): Promise<{ok: boolean; error?: string}> {
    const entry = this.getCatalogEntry(engineId);
    if (!entry) {
      return {ok: false, error: `Unknown engine "${engineId}".`};
    }
    if (entry.isBuiltinCore) {
      return {
        ok: false,
        error: 'FIREBRAND is the built-in core engine and cannot be removed.',
      };
    }

    this.busyEngineId = engineId;
    this.errorMessage = null;
    this.emit();

    try {
      await this.terminateActiveInstances(engineId);
      await this.assetStore.deleteByPrefix(`${engineId}::`);
      delete this.persistedRecords[engineId];
      this.initializedEngines.delete(engineId);
      this.runtimeErrors.delete(engineId);

      if (entry.isCustomEntry) {
        this.customCatalogEntries = this.customCatalogEntries.filter(
          (e) => e.id !== engineId,
        );
        this.catalogEntries = [
          ...createBuiltinEngineCatalog(),
          ...this.customCatalogEntries,
        ];
      }

      this.persist();
      this.statusMessage = `Removed ${entry.name} assets and saved configuration.`;
      return {ok: true};
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : `Failed to remove ${entry.name}.`;
      this.errorMessage = msg;
      return {ok: false, error: msg};
    } finally {
      this.busyEngineId = null;
      this.emit();
    }
  }

  /**
   * Produces an `ArenaEngineRegistry` reflecting current Engine Manager state.
   * Only marks external engines `available: true` when genuinely installed,
   * integrity-valid, runtime-capable, AND verified via UCI handshake.
   */
  public syncArenaRegistry(target?: ArenaEngineRegistry): ArenaEngineRegistry {
    const registry = target ?? new ArenaEngineRegistry();
    for (const status of this.catalogEntries.map((e) => this.buildEngineStatus(e))) {
      const registration: EngineRegistration = {
        id: status.catalog.id,
        identity: status.identity,
        available: status.catalog.isBuiltinCore ? true : status.isInitialized,
        availabilityReason: status.availabilityReason,
        capabilities: status.catalog.capabilities,
        runtimeRequirements: status.catalog.runtimeNotes,
      };
      registry.register(registration);
    }
    return registry;
  }

  /**
   * Builds a map of `customRunners` compatible with `createArenaEngineInstanceFactory`
   * for every genuinely initialized external engine.
   */
  public createArenaCustomRunners(): Record<string, ArenaEngineInstanceFactory> {
    const runners: Record<string, ArenaEngineInstanceFactory> = {};

    for (const entry of this.catalogEntries) {
      if (entry.isBuiltinCore || entry.id === FIREBRAND_ENGINE_ID) continue;
      const status = this.buildEngineStatus(entry);
      if (!status.isInitialized) continue;

      runners[entry.id] = (_profile: EngineProfileConfig): ArenaEngineInstance => {
        const self = this;
        let innerAdapter: ReturnType<typeof createManagedUciAdapter> | null = null;
        let closed = false;

        const lazyInstance: ArenaEngineInstance = {
          get identity() {
            return innerAdapter?.identity ?? status.identity;
          },
          capabilities: entry.capabilities,
          async initialize() {
            if (closed) {
              throw new Error(`${entry.name} instance has been disposed.`);
            }
            if (innerAdapter) return;
            const launchAssets = await self.loadLaunchAssets(entry);
            const record = self.persistedRecords[entry.id];
            const transport = await self.transportFactory(launchAssets);
            const adapter = createManagedUciAdapter({
              id: entry.id,
              fallbackName: record?.detectedName ?? entry.name,
              fallbackVersion: record?.detectedVersion ?? 'UCI',
              capabilities: entry.capabilities,
              transport,
              initialOptions: launchAssets.initialOptions,
              initTimeoutMs: self.handshakeTimeoutMs,
              readyTimeoutMs: self.handshakeTimeoutMs,
            });
            try {
              await adapter.initialize();
              innerAdapter = adapter;
              let activeSet = self.activeInstances.get(entry.id);
              if (!activeSet) {
                activeSet = new Set();
                self.activeInstances.set(entry.id, activeSet);
              }
              activeSet.add(tracked);
              self.emit();
            } catch (err) {
              await adapter.dispose().catch(() => {});
              throw err;
            }
          },
          async notifyNewGame(startingFen: string) {
            if (!innerAdapter) await lazyInstance.initialize();
            await innerAdapter!.notifyNewGame(startingFen);
          },
          async search(request) {
            if (closed) {
              return {
                ok: false,
                requestId: request.requestId,
                failureKind: 'cancelled',
                errorMessage: `${entry.name} instance was disposed.`,
              };
            }
            if (!innerAdapter) {
              try {
                await lazyInstance.initialize();
              } catch (err) {
                return {
                  ok: false,
                  requestId: request.requestId,
                  failureKind: 'worker_error',
                  errorMessage:
                    err instanceof Error
                      ? err.message
                      : `Failed to start ${entry.name}.`,
                };
              }
            }
            return innerAdapter!.search(request);
          },
          async stop() {
            if (innerAdapter) {
              await innerAdapter.stop();
            }
          },
          async dispose() {
            if (closed) return;
            closed = true;
            if (innerAdapter) {
              const target = innerAdapter;
              innerAdapter = null;
              await target.dispose();
            }
          },
        };

        const tracked = new TrackedArenaEngineInstance(lazyInstance, () => {
          const activeSet = this.activeInstances.get(entry.id);
          if (activeSet) {
            activeSet.delete(tracked);
            if (activeSet.size === 0) {
              this.activeInstances.delete(entry.id);
            }
          }
          this.emit();
        });

        return tracked;
      };
    }

    return runners;
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const ids = Array.from(this.activeInstances.keys());
    for (const id of ids) {
      await this.terminateActiveInstances(id);
    }
    this.listeners.clear();
  }
}
