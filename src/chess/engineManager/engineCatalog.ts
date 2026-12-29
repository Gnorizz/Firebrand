/**
 * FIREBRAND Stage 7 — Built-In & Custom Engine Catalog Definitions.
 *
 * Truthfully declares required assets and runtime expectations for:
 * - FIREBRAND (built-in independent TypeScript engine, always available)
 * - Stockfish (external UCI WASM package — NOT bundled; requires genuine user-imported assets)
 * - Leela Chess Zero / Lc0 (external UCI ONNX/WebGPU runtime + weights — NOT bundled)
 * - User-registered custom UCI Web Worker engines
 *
 * No fabricated reference checksums or fake installed version strings.
 */

import {
  FIREBRAND_ENGINE_ID,
  LC0_ENGINE_ID,
  STOCKFISH_ENGINE_ID,
} from '../arena/engineRegistry';
import {FIREBRAND_ENGINE_INFO} from '../engine/integration';
import {MAX_SEARCH_DEPTH} from '../engine/search';
import type {
  CustomUciEngineInput,
  EngineAssetRequirement,
  ManagedEngineCatalogEntry,
} from './engineManagerTypes';

const MB = 1024 * 1024;

export const STOCKFISH_ASSET_REQUIREMENTS: readonly EngineAssetRequirement[] = [
  {
    role: 'js_loader',
    label: 'Stockfish Worker JS Loader',
    required: true,
    acceptedExtensions: ['.js', '.mjs'],
    maxBytes: 12 * MB,
    description:
      'Browser Web Worker script implementing standard UCI text messaging (postMessage / onmessage) for the matching Stockfish WASM build.',
  },
  {
    role: 'wasm_binary',
    label: 'Stockfish WASM Binary',
    required: true,
    acceptedExtensions: ['.wasm'],
    maxBytes: 150 * MB,
    description:
      'Compiled WebAssembly engine module (single-threaded lite WASM for iframe/non-COOP hosts, or multi-threaded WASM when crossOriginIsolated is enabled).',
  },
  {
    role: 'nnue_network',
    label: 'NNUE Evaluation Network (Optional)',
    required: false,
    acceptedExtensions: ['.nnue'],
    maxBytes: 160 * MB,
    description:
      'Separate NNUE network file if not already embedded inside the Stockfish WASM binary.',
  },
];

export const LC0_ASSET_REQUIREMENTS: readonly EngineAssetRequirement[] = [
  {
    role: 'js_loader',
    label: 'Lc0 Runtime Worker JS Loader',
    required: true,
    acceptedExtensions: ['.js', '.mjs'],
    maxBytes: 16 * MB,
    description:
      'Browser Web Worker loader integrating an Emscripten Lc0 MCTS core with a compatible WebGPU/WASM neural inference runtime (e.g., onnxruntime-web).',
  },
  {
    role: 'wasm_binary',
    label: 'Lc0 / Inference WASM Module',
    required: true,
    acceptedExtensions: ['.wasm'],
    maxBytes: 120 * MB,
    description:
      'Compiled WebAssembly MCTS search core or ONNX Runtime WebAssembly backend module.',
  },
  {
    role: 'onnx_model',
    label: 'ONNX Neural Network Model',
    required: false,
    acceptedExtensions: ['.onnx'],
    maxBytes: 160 * MB,
    description:
      'Converted ONNX neural network weights consumed by a WebGPU/WASM ONNX inference backend.',
  },
  {
    role: 'weights_pb',
    label: 'Lc0 Protobuf Weights (Optional)',
    required: false,
    acceptedExtensions: ['.pb', '.pb.gz'],
    maxBytes: 160 * MB,
    description:
      'Raw Lc0 protobuf weights file (.pb or .pb.gz) if required by your custom WebAssembly backend build.',
  },
];

export const CUSTOM_UCI_ASSET_REQUIREMENTS: readonly EngineAssetRequirement[] = [
  {
    role: 'js_loader',
    label: 'UCI Worker JS Loader',
    required: true,
    acceptedExtensions: ['.js', '.mjs'],
    maxBytes: 16 * MB,
    description:
      'Self-contained browser Web Worker script that accepts UCI commands via postMessage(string) and posts UCI response lines via postMessage(string).',
  },
  {
    role: 'wasm_binary',
    label: 'Engine WASM Module (Optional)',
    required: false,
    acceptedExtensions: ['.wasm'],
    maxBytes: 150 * MB,
    description:
      'Optional compiled WebAssembly binary paired with the worker loader.',
  },
  {
    role: 'nnue_network',
    label: 'Evaluation / Network Asset (Optional)',
    required: false,
    acceptedExtensions: ['.nnue'],
    maxBytes: 160 * MB,
    description: 'Optional external evaluation weights file.',
  },
];

export function createBuiltinEngineCatalog(): ManagedEngineCatalogEntry[] {
  return [
    {
      id: FIREBRAND_ENGINE_ID,
      name: FIREBRAND_ENGINE_INFO.name,
      author: FIREBRAND_ENGINE_INFO.author,
      catalogVersion: FIREBRAND_ENGINE_INFO.version,
      kind: 'firebrand',
      protocol: 'internal_worker',
      engineFamily: 'firebrand',
      licenseNote: 'Built-in first-party engine (no external download required).',
      description:
        'Independent pure TypeScript 0x88 chess engine with alpha-beta search, quiescence, transposition table, and iterative deepening executed in isolated Web Workers.',
      capabilities: {
        maxDepth: true,
        maxTimeMs: true,
        maxNodes: true,
        timeControls: true,
        transpositionTableToggle: true,
        clearTableOption: true,
        multiThreadControl: false,
        uciOptions: false,
        concurrentInstances: true,
        maxSafeDepth: MAX_SEARCH_DEPTH,
      },
      assetRequirements: [],
      requiresSharedArrayBufferForMultiThread: false,
      requiresWebGpuOrOnnx: false,
      runtimeNotes: [
        'Always available offline with zero external installation.',
        'Operates independently of Stockfish, Lc0, or any external runtime.',
      ],
      isBuiltinCore: true,
    },
    {
      id: STOCKFISH_ENGINE_ID,
      name: 'Stockfish',
      author: 'Stockfish Developers',
      catalogVersion: '19.0.2 Lite WASM (Not installed)',
      kind: 'uci_external',
      protocol: 'uci',
      engineFamily: 'stockfish',
      licenseNote:
        'GPL-3.0 upstream Stockfish (stockfish@19.0.2 lite-single WASM; see /engines/stockfish/Copying.txt).',
      description:
        'High-strength classical/NNUE UCI chess engine. Install the bundled single-threaded Stockfish 19 Lite WASM build (~1.85 MB, CPU-only, no COOP/COEP needed) or import compatible WASM assets manually; native desktop executables cannot run directly inside a browser sandbox.',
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
      assetRequirements: STOCKFISH_ASSET_REQUIREMENTS,
      requiresSharedArrayBufferForMultiThread: true,
      requiresWebGpuOrOnnx: false,
      runtimeNotes: [
        'Remains unavailable until its JS loader and WASM binary are installed into IndexedDB and pass a live UCI handshake.',
        'Bundled package provides single-threaded Stockfish 19 Lite WASM (28.4 KB JS + 1.85 MB WASM with embedded NNUE), compatible without COOP/COEP headers.',
        'Bundled installs verify against measured SHA-256 checksums; manual imports compute and record SHA-256 digests automatically.',
      ],
      isBuiltinCore: false,
    },
    {
      id: LC0_ENGINE_ID,
      name: 'Leela Chess Zero (Lc0)',
      author: 'Lc0 Contributors',
      catalogVersion: 'External (not bundled)',
      kind: 'uci_external',
      protocol: 'uci',
      engineFamily: 'lc0',
      licenseNote: 'External GPL-3.0 engine — user supplies compatible runtime & network weights.',
      description:
        'Neural-network MCTS UCI chess engine. Requires an Emscripten MCTS WebAssembly runtime paired with a WebGPU/ONNX inference backend and network weights.',
      capabilities: {
        maxDepth: false,
        maxTimeMs: true,
        maxNodes: true,
        timeControls: true,
        transpositionTableToggle: false,
        clearTableOption: true,
        multiThreadControl: false,
        uciOptions: true,
        concurrentInstances: false,
        maxSafeDepth: 64,
      },
      assetRequirements: LC0_ASSET_REQUIREMENTS,
      requiresSharedArrayBufferForMultiThread: true,
      requiresWebGpuOrOnnx: true,
      runtimeNotes: [
        'Not bundled in this build; onnxruntime-web and Lc0 network weights are not installed.',
        'Requires at least one neural network asset (.onnx or .pb/.pb.gz) in addition to the JS worker loader and WASM runtime.',
        'GPU acceleration depends on live WebGPU adapter availability; without WebGPU, execution requires a pure WASM backend.',
      ],
      isBuiltinCore: false,
    },
  ];
}

export function sanitizeCustomEngineId(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const suffix = Date.now().toString(36).slice(-5);
  return `custom-uci-${slug || 'engine'}-${suffix}`;
}

export function createCustomUciCatalogEntry(
  input: CustomUciEngineInput,
): {ok: true; entry: ManagedEngineCatalogEntry} | {ok: false; error: string} {
  const cleanName = input.name.trim();
  if (cleanName.length < 2 || cleanName.length > 64) {
    return {ok: false, error: 'Engine name must be between 2 and 64 characters.'};
  }
  const cleanAuthor = (input.author ?? '').trim() || 'External Author';
  const cleanDesc =
    (input.description ?? '').trim() ||
    'User-registered external UCI Web Worker chess engine.';

  return {
    ok: true,
    entry: {
      id: sanitizeCustomEngineId(cleanName),
      name: cleanName,
      author: cleanAuthor.slice(0, 64),
      catalogVersion: 'External (not installed)',
      kind: 'uci_external',
      protocol: 'uci',
      engineFamily: 'custom_uci',
      licenseNote: 'User-provided external UCI engine.',
      description: cleanDesc.slice(0, 280),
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
        input.requiresSharedArrayBufferForMultiThread,
      ),
      requiresWebGpuOrOnnx: Boolean(input.requiresWebGpuOrOnnx),
      runtimeNotes: [
        'Expects a dedicated Web Worker script accepting plain UCI command strings via postMessage.',
        'Remains unavailable until its worker script is imported and passes UCI handshake.',
      ],
      isBuiltinCore: false,
      isCustomEntry: true,
    },
  };
}
