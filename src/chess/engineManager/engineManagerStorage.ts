/**
 * FIREBRAND Stage 7 — Engine Manager Metadata Persistence (`localStorage`).
 *
 * Stores only compact, strictly sanitized metadata (installed asset hashes,
 * discovered UCI options, validated option values, and custom catalog entries).
 * Binary engine assets are stored separately in IndexedDB via `assetStore.ts`.
 *
 * Isolated under `firebrand.engine_manager.v1` so Stages 1–6 storage keys are
 * never altered.
 */

import type {UciOptionDefinition} from '../arena/uci/uciProtocol';
import type {
  AssetRole,
  AssetVerificationStatus,
  InstalledAssetRecord,
  ManagedEngineCatalogEntry,
  PersistedEngineRecord,
  UciOptionValue,
} from './engineManagerTypes';
import {CUSTOM_UCI_ASSET_REQUIREMENTS} from './engineCatalog';

export const ENGINE_MANAGER_STORAGE_KEY = 'firebrand.engine_manager.v1';
const STORAGE_SCHEMA_VERSION = 1;

export interface EngineManagerStoragePayload {
  readonly schemaVersion: number;
  readonly records: Record<string, PersistedEngineRecord>;
  readonly customEngines: ManagedEngineCatalogEntry[];
}

const VALID_ROLES = new Set<AssetRole>([
  'wasm_binary',
  'js_loader',
  'nnue_network',
  'onnx_model',
  'weights_pb',
  'manifest_json',
]);

const VALID_VERIFICATION_STATUSES = new Set<AssetVerificationStatus>([
  'missing',
  'verified_reference',
  'hash_computed_unverified',
  'mismatch',
  'corrupted',
]);

function canUseStorage(): boolean {
  try {
    return (
      typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
    );
  } catch {
    return false;
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function sanitizeAssetRecord(raw: unknown): InstalledAssetRecord | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.assetKey !== 'string' ||
    typeof raw.engineId !== 'string' ||
    typeof raw.role !== 'string' ||
    !VALID_ROLES.has(raw.role as AssetRole) ||
    typeof raw.sanitizedFileName !== 'string' ||
    typeof raw.sizeBytes !== 'number' ||
    !Number.isFinite(raw.sizeBytes) ||
    typeof raw.sha256Hex !== 'string' ||
    typeof raw.verificationStatus !== 'string' ||
    !VALID_VERIFICATION_STATUSES.has(
      raw.verificationStatus as AssetVerificationStatus,
    ) ||
    typeof raw.importedAt !== 'string' ||
    typeof raw.lastVerifiedAt !== 'string'
  ) {
    return null;
  }
  return {
    assetKey: raw.assetKey,
    engineId: raw.engineId,
    role: raw.role as AssetRole,
    sanitizedFileName: raw.sanitizedFileName,
    mimeType: typeof raw.mimeType === 'string' ? raw.mimeType : 'application/octet-stream',
    sizeBytes: raw.sizeBytes,
    sha256Hex: raw.sha256Hex,
    referenceSha256:
      typeof raw.referenceSha256 === 'string' ? raw.referenceSha256 : undefined,
    verificationStatus: raw.verificationStatus as AssetVerificationStatus,
    magicValid: Boolean(raw.magicValid),
    validationNote: typeof raw.validationNote === 'string' ? raw.validationNote : '',
    importedAt: raw.importedAt,
    lastVerifiedAt: raw.lastVerifiedAt,
  };
}

function sanitizeOptionDef(raw: unknown): UciOptionDefinition | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null;
  if (
    raw.type !== 'check' &&
    raw.type !== 'spin' &&
    raw.type !== 'combo' &&
    raw.type !== 'button' &&
    raw.type !== 'string'
  ) {
    return null;
  }
  const vars = Array.isArray(raw.vars)
    ? raw.vars.filter((item): item is string => typeof item === 'string')
    : undefined;
  return {
    name: raw.name,
    type: raw.type,
    defaultValue:
      typeof raw.defaultValue === 'string' ||
      typeof raw.defaultValue === 'number' ||
      typeof raw.defaultValue === 'boolean'
        ? raw.defaultValue
        : undefined,
    min: typeof raw.min === 'number' && Number.isFinite(raw.min) ? raw.min : undefined,
    max: typeof raw.max === 'number' && Number.isFinite(raw.max) ? raw.max : undefined,
    vars: vars && vars.length > 0 ? vars : undefined,
  };
}

function sanitizeEngineRecord(raw: unknown): PersistedEngineRecord | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.engineId !== 'string' ||
    !raw.engineId.trim() ||
    typeof raw.installedAt !== 'string' ||
    typeof raw.updatedAt !== 'string'
  ) {
    return null;
  }
  const assets = Array.isArray(raw.assets)
    ? raw.assets
        .map(sanitizeAssetRecord)
        .filter((item): item is InstalledAssetRecord => item !== null)
    : [];
  const discoveredOptions = Array.isArray(raw.discoveredOptions)
    ? raw.discoveredOptions
        .map(sanitizeOptionDef)
        .filter((item): item is UciOptionDefinition => item !== null)
    : [];
  const savedOptionValues: Record<string, UciOptionValue> = {};
  if (isPlainObject(raw.savedOptionValues)) {
    for (const [k, v] of Object.entries(raw.savedOptionValues)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        savedOptionValues[k] = v;
      }
    }
  }
  return {
    engineId: raw.engineId,
    installedAt: raw.installedAt,
    updatedAt: raw.updatedAt,
    assets,
    detectedName: typeof raw.detectedName === 'string' ? raw.detectedName : undefined,
    detectedAuthor:
      typeof raw.detectedAuthor === 'string' ? raw.detectedAuthor : undefined,
    detectedVersion:
      typeof raw.detectedVersion === 'string' ? raw.detectedVersion : undefined,
    lastHandshakeAt:
      typeof raw.lastHandshakeAt === 'string' ? raw.lastHandshakeAt : undefined,
    discoveredOptions,
    savedOptionValues,
    trustAcknowledgedAt:
      typeof raw.trustAcknowledgedAt === 'string'
        ? raw.trustAcknowledgedAt
        : undefined,
  };
}

function sanitizeCustomCatalogEntry(raw: unknown): ManagedEngineCatalogEntry | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    !raw.id.startsWith('custom-uci-') ||
    typeof raw.name !== 'string' ||
    !raw.name.trim()
  ) {
    return null;
  }
  return {
    id: raw.id,
    name: raw.name.trim().slice(0, 64),
    author: typeof raw.author === 'string' ? raw.author.slice(0, 64) : 'External Author',
    catalogVersion: 'External (not installed)',
    kind: 'uci_external',
    protocol: 'uci',
    engineFamily: 'custom_uci',
    licenseNote: 'User-provided external UCI engine.',
    description:
      typeof raw.description === 'string'
        ? raw.description.slice(0, 280)
        : 'User-registered external UCI Web Worker chess engine.',
    capabilities: {
      maxDepth: true,
      maxTimeMs: true,
      maxNodes: true,
      timeControls: true,
      transpositionTableToggle: false,
      clearTableOption: true,
      multiThreadControl: false,
      uciOptions: true,
      concurrentInstances: true,
      maxSafeDepth: 64,
    },
    assetRequirements: CUSTOM_UCI_ASSET_REQUIREMENTS,
    requiresSharedArrayBufferForMultiThread: Boolean(
      raw.requiresSharedArrayBufferForMultiThread,
    ),
    requiresWebGpuOrOnnx: Boolean(raw.requiresWebGpuOrOnnx),
    runtimeNotes: [
      'Expects a dedicated Web Worker script accepting plain UCI command strings via postMessage.',
      'Remains unavailable until its worker script is imported and passes UCI handshake.',
    ],
    isBuiltinCore: false,
    isCustomEntry: true,
  };
}

export function loadEngineManagerStorage(): EngineManagerStoragePayload {
  const empty: EngineManagerStoragePayload = {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    records: {},
    customEngines: [],
  };
  if (!canUseStorage()) return empty;
  try {
    const raw = window.localStorage.getItem(ENGINE_MANAGER_STORAGE_KEY);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) return empty;
    const records: Record<string, PersistedEngineRecord> = {};
    if (isPlainObject(parsed.records)) {
      for (const [k, v] of Object.entries(parsed.records)) {
        const sanitized = sanitizeEngineRecord(v);
        if (sanitized && sanitized.engineId === k) {
          records[k] = sanitized;
        }
      }
    }
    const customEngines = Array.isArray(parsed.customEngines)
      ? parsed.customEngines
          .map(sanitizeCustomCatalogEntry)
          .filter((item): item is ManagedEngineCatalogEntry => item !== null)
      : [];
    return {
      schemaVersion: STORAGE_SCHEMA_VERSION,
      records,
      customEngines,
    };
  } catch {
    return empty;
  }
}

export function saveEngineManagerStorage(
  payload: EngineManagerStoragePayload,
): {ok: boolean; error?: string} {
  if (!canUseStorage()) {
    return {ok: false, error: 'localStorage is unavailable in this environment.'};
  }
  try {
    window.localStorage.setItem(
      ENGINE_MANAGER_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: STORAGE_SCHEMA_VERSION,
        records: payload.records,
        customEngines: payload.customEngines,
      }),
    );
    return {ok: true};
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to save Engine Manager metadata to localStorage.',
    };
  }
}
