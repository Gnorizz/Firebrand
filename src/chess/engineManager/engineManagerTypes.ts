/**
 * FIREBRAND Stage 7 — Engine Manager Domain Types (Framework-Free).
 *
 * Strictly distinguishes:
 * - registered: known catalog metadata (may have no files)
 * - installed: required binary/runtime assets validated & stored locally
 * - available: installed + current browser runtime satisfies requirements
 * - initialized (ready): engine process/worker actually completed uci/uciok/isready/readyok
 * - running: actively executing a search or handshake probe
 * - error: explicit failure state with diagnostic message
 */

import type {EngineCapability, EngineIdentity} from '../arena/arenaTypes';
import type {UciOptionDefinition} from '../arena/uci/uciProtocol';

export type EngineLifecycleState =
  | 'registered'
  | 'installed'
  | 'available'
  | 'initialized'
  | 'running'
  | 'error';

export type AssetRole =
  | 'wasm_binary'
  | 'js_loader'
  | 'nnue_network'
  | 'onnx_model'
  | 'weights_pb'
  | 'manifest_json';

export type AssetVerificationStatus =
  | 'missing'
  | 'verified_reference'
  | 'hash_computed_unverified'
  | 'mismatch'
  | 'corrupted';

export interface EngineAssetRequirement {
  readonly role: AssetRole;
  readonly label: string;
  readonly required: boolean;
  readonly acceptedExtensions: readonly string[];
  readonly maxBytes: number;
  readonly description: string;
  /**
   * Optional genuine reference SHA-256 hex digest (lowercase, 64 hex chars).
   * MUST remain undefined unless sourced from a verified upstream release artifact.
   */
  readonly referenceSha256?: string;
}

export interface ManagedEngineCatalogEntry {
  readonly id: string;
  readonly name: string;
  readonly author: string;
  readonly catalogVersion: string;
  readonly kind: 'firebrand' | 'uci_external';
  readonly protocol: 'internal_worker' | 'uci';
  readonly engineFamily: 'firebrand' | 'stockfish' | 'lc0' | 'custom_uci';
  readonly licenseNote: string;
  readonly description: string;
  readonly capabilities: EngineCapability;
  readonly assetRequirements: readonly EngineAssetRequirement[];
  readonly requiresSharedArrayBufferForMultiThread: boolean;
  readonly requiresWebGpuOrOnnx: boolean;
  readonly runtimeNotes: readonly string[];
  readonly isBuiltinCore: boolean;
  readonly isCustomEntry?: boolean;
}

export interface InstalledAssetRecord {
  readonly assetKey: string;
  readonly engineId: string;
  readonly role: AssetRole;
  readonly sanitizedFileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly sha256Hex: string;
  readonly referenceSha256?: string;
  readonly verificationStatus: AssetVerificationStatus;
  readonly magicValid: boolean;
  readonly validationNote: string;
  readonly importedAt: string;
  readonly lastVerifiedAt: string;
}

export type UciOptionValue = string | number | boolean;

export interface PersistedEngineRecord {
  readonly engineId: string;
  readonly installedAt: string;
  readonly updatedAt: string;
  readonly assets: readonly InstalledAssetRecord[];
  readonly detectedName?: string;
  readonly detectedAuthor?: string;
  readonly detectedVersion?: string;
  readonly lastHandshakeAt?: string;
  readonly discoveredOptions: readonly UciOptionDefinition[];
  readonly savedOptionValues: Readonly<Record<string, UciOptionValue>>;
  readonly trustAcknowledgedAt?: string;
}

export interface RuntimeCapabilitiesSnapshot {
  readonly checkedAt: string;
  readonly environment: 'browser' | 'node' | 'unknown';
  readonly webAssemblySupported: boolean;
  readonly webAssemblySimdSupported: boolean;
  readonly webWorkerSupported: boolean;
  readonly sharedArrayBufferSupported: boolean;
  readonly crossOriginIsolated: boolean;
  readonly webCryptoDigestSupported: boolean;
  readonly indexedDbSupported: boolean;
  readonly localStorageSupported: boolean;
  readonly hardwareConcurrency: number | null;
  readonly webGpuApiPresent: boolean;
  readonly webGpuAdapterAvailable: boolean | null;
  readonly webGpuNote: string;
  readonly multiThreadWasmReady: boolean;
  readonly multiThreadBlocker: string | null;
}

export interface EngineDependencyCheck {
  readonly id: string;
  readonly label: string;
  readonly satisfied: boolean;
  readonly severity: 'required' | 'optional' | 'info';
  readonly detail: string;
}

export interface ManagedEngineStatus {
  readonly catalog: ManagedEngineCatalogEntry;
  readonly identity: EngineIdentity;
  readonly lifecycle: EngineLifecycleState;
  readonly isRegistered: boolean;
  readonly isInstalled: boolean;
  readonly isAvailable: boolean;
  readonly isInitialized: boolean;
  readonly isRunning: boolean;
  readonly activeInstances: number;
  readonly availabilityReason: string;
  readonly lastError: string | null;
  readonly lastVerifiedAt: string | null;
  readonly lastHandshakeAt: string | null;
  readonly assets: readonly InstalledAssetRecord[];
  readonly missingRequiredRoles: readonly AssetRole[];
  readonly corruptedOrMismatchedRoles: readonly AssetRole[];
  readonly dependencyChecks: readonly EngineDependencyCheck[];
  readonly discoveredOptions: readonly UciOptionDefinition[];
  readonly savedOptionValues: Readonly<Record<string, UciOptionValue>>;
  readonly trustAcknowledged: boolean;
}

export interface EngineManagerState {
  readonly capabilities: RuntimeCapabilitiesSnapshot;
  readonly engines: readonly ManagedEngineStatus[];
  readonly storageBackend: 'indexeddb' | 'memory' | 'unavailable';
  readonly busyEngineId: string | null;
  readonly statusMessage: string | null;
  readonly errorMessage: string | null;
  readonly updatedAt: string;
}

export interface ImportAssetFileInput {
  readonly role: AssetRole;
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly referenceSha256?: string;
}

export interface AssetValidationResult {
  readonly ok: boolean;
  readonly sanitizedFileName: string;
  readonly role: AssetRole;
  readonly sizeBytes: number;
  readonly magicValid: boolean;
  readonly sha256Hex: string | null;
  readonly verificationStatus: AssetVerificationStatus;
  readonly message: string;
}

export interface InstallEngineResult {
  readonly ok: boolean;
  readonly engineId: string;
  readonly requiresConfirmation?: boolean;
  readonly error?: string;
  readonly assets?: readonly InstalledAssetRecord[];
}

export interface IntegrityCheckResult {
  readonly ok: boolean;
  readonly engineId: string;
  readonly checkedAt: string;
  readonly results: readonly {
    readonly role: AssetRole;
    readonly fileName: string;
    readonly status: AssetVerificationStatus;
    readonly sha256Hex: string | null;
    readonly message: string;
  }[];
  readonly error?: string;
}

export interface HandshakeResult {
  readonly ok: boolean;
  readonly engineId: string;
  readonly detectedName?: string;
  readonly detectedAuthor?: string;
  readonly detectedVersion?: string;
  readonly discoveredOptions: readonly UciOptionDefinition[];
  readonly appliedOptions: readonly string[];
  readonly rejectedOptions: readonly {readonly name: string; readonly reason: string}[];
  readonly error?: string;
  readonly elapsedMs: number;
}

export interface OptionUpdateResult {
  readonly ok: boolean;
  readonly engineId: string;
  readonly optionName: string;
  readonly normalizedValue?: UciOptionValue;
  readonly error?: string;
}

export interface CustomUciEngineInput {
  readonly name: string;
  readonly author?: string;
  readonly description?: string;
  readonly requiresSharedArrayBufferForMultiThread?: boolean;
  readonly requiresWebGpuOrOnnx?: boolean;
}
