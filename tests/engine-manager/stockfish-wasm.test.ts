import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  ArenaGameRunner,
  STOCKFISH_ENGINE_ID,
  createArenaEngineInstanceFactory,
  createDefaultArenaProfiles,
  type UciTransportLike,
} from '../../src/chess/arena';
import {EngineSearchSession} from '../../src/chess/engine/integration';
import {
  BUNDLED_STOCKFISH_DISTRIBUTION,
  EngineManagerController,
  MemoryEngineAssetStore,
  computeSha256Hex,
  usesStockfishCommaHash,
  type BundledFetchLike,
  type RuntimeCapabilitiesSnapshot,
} from '../../src/chess/engineManager';
import {STARTING_FEN} from '../../src/chess/notation/FenService';
import {parsePgnString} from '../../src/chess/notation/PgnService';

const BROWSER_CAPS_NO_COOP: RuntimeCapabilitiesSnapshot = {
  checkedAt: '2026-12-27T00:00:00.000Z',
  environment: 'browser',
  webAssemblySupported: true,
  webAssemblySimdSupported: true,
  webWorkerSupported: true,
  sharedArrayBufferSupported: false,
  crossOriginIsolated: false,
  webCryptoDigestSupported: true,
  indexedDbSupported: true,
  localStorageSupported: true,
  hardwareConcurrency: 4,
  webGpuApiPresent: false,
  webGpuAdapterAvailable: false,
  webGpuNote: 'WebGPU unavailable in test host.',
  multiThreadWasmReady: false,
  multiThreadBlocker: 'Missing crossOriginIsolated and SharedArrayBuffer.',
};

function createPublicAssetFetcher(): BundledFetchLike {
  return async (url: string) => {
    const cleanRel = url.replace(/^\/+/, '');
    const fullPath = resolve(process.cwd(), 'public', cleanRel);
    const buf = readFileSync(fullPath);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      async arrayBuffer() {
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
    };
  };
}

function createRealStockfishProcessTransport(scriptPath: string): UciTransportLike & {
  exited: Promise<number | null>;
} {
  const cjsBootstrap = [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const vm = require('node:vm');",
    `const target = ${JSON.stringify(scriptPath)};`,
    'const code = fs.readFileSync(target, "utf8");',
    'const fn = vm.runInThisContext("(function(exports, require, module, __filename, __dirname) {" + code + "\\n})", {filename: target});',
    'module.filename = target;',
    'require.main = module;',
    'fn(exports, require, module, target, path.dirname(target));',
  ].join('\n');
  const child = spawn(process.execPath, ['--input-type=commonjs', '-e', cjsBootstrap], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lineListeners = new Set<(line: string) => void>();
  const errorListeners = new Set<(message: string) => void>();

  const rl = createInterface({input: child.stdout});
  rl.on('line', (line) => {
    for (const listener of lineListeners) {
      listener(line);
    }
  });

  child.stderr.on('data', (chunk: Buffer) => {
    const msg = chunk.toString('utf8').trim();
    if (msg) {
      for (const listener of errorListeners) {
        listener(msg);
      }
    }
  });

  child.on('error', (err) => {
    for (const listener of errorListeners) {
      listener(err.message);
    }
  });

  const exited = new Promise<number | null>((res) => {
    child.on('exit', (code) => res(code));
  });

  return {
    exited,
    send(command: string) {
      if (child.killed || !child.stdin.writable) return;
      child.stdin.write(`${command}\n`);
    },
    onLine(listener: (line: string) => void) {
      lineListeners.add(listener);
      return () => lineListeners.delete(listener);
    },
    onError(listener: (message: string) => void) {
      errorListeners.add(listener);
      return () => errorListeners.delete(listener);
    },
    close() {
      rl.close();
      if (!child.killed) {
        child.kill('SIGTERM');
      }
    },
  };
}

describe('FIREBRAND Stockfish 19 Lite WASM Integration', () => {
  const mockLocalStorage = new Map<string, string>();
  let hadWindow = false;
  let originalWindow: unknown;

  beforeEach(() => {
    mockLocalStorage.clear();
    hadWindow = 'window' in globalThis;
    originalWindow = (globalThis as {window?: unknown}).window;
    (globalThis as {window: unknown}).window = {
      localStorage: {
        getItem: (key: string) => mockLocalStorage.get(key) ?? null,
        setItem: (key: string, value: string) => mockLocalStorage.set(key, value),
        removeItem: (key: string) => mockLocalStorage.delete(key),
        clear: () => mockLocalStorage.clear(),
      },
    };
  });

  afterEach(() => {
    if (hadWindow) {
      (globalThis as {window: unknown}).window = originalWindow;
    } else {
      delete (globalThis as {window?: unknown}).window;
    }
  });

  it('ships valid, SHA-256-verified upstream Stockfish 19 Lite single-threaded assets and detects Stockfish hash convention', async () => {
    for (const spec of BUNDLED_STOCKFISH_DISTRIBUTION.assets) {
      const fullPath = resolve(
        process.cwd(),
        'public',
        spec.publicUrl.replace(/^\/+/, ''),
      );
      const bytes = new Uint8Array(readFileSync(fullPath));
      expect(bytes.byteLength).toBe(spec.expectedBytes);
      const digest = await computeSha256Hex(bytes);
      expect(digest).toBe(spec.sha256Hex);

      if (spec.role === 'wasm_binary') {
        expect(WebAssembly.validate(bytes)).toBe(true);
      }
      if (spec.role === 'js_loader') {
        expect(usesStockfishCommaHash(bytes)).toBe(true);
      }
    }

    const customLoader = new TextEncoder().encode(
      'const params = new URLSearchParams(self.location.hash.slice(1));\n',
    );
    expect(usesStockfishCommaHash(customLoader)).toBe(false);
  });

  it('installs bundled Stockfish honestly (Registered -> Available -> Initialized), executes real UCI search, and completes White & Black Arena games against FIREBRAND', async () => {
    const jsPath = resolve(
      process.cwd(),
      'public/engines/stockfish/stockfish-19-lite-single.js',
    );
    const spawnedTransports: Array<ReturnType<typeof createRealStockfishProcessTransport>> = [];

    const store = new MemoryEngineAssetStore();
    const manager = new EngineManagerController({
      assetStore: store,
      initialCapabilities: BROWSER_CAPS_NO_COOP,
      skipStorageLoad: true,
      handshakeTimeoutMs: 15_000,
      transportFactory: async () => {
        const proc = createRealStockfishProcessTransport(jsPath);
        spawnedTransports.push(proc);
        return proc;
      },
    });

    // Starts honestly Registered (not available)
    expect(manager.getEngineStatus(STOCKFISH_ENGINE_ID)!.lifecycle).toBe('registered');
    expect(manager.syncArenaRegistry().get(STOCKFISH_ENGINE_ID)!.available).toBe(false);

    // Requires trust acknowledgment
    const deniedTrust = await manager.installBundledStockfish({
      acknowledgeWorkerTrust: false,
      fetchFn: createPublicAssetFetcher(),
    });
    expect(deniedTrust.ok).toBe(false);

    // Installs & verifies SHA-256 -> Available (still NOT Initialized)
    const installed = await manager.installBundledStockfish({
      acknowledgeWorkerTrust: true,
      fetchFn: createPublicAssetFetcher(),
    });
    expect(installed.ok).toBe(true);
    const afterInstall = manager.getEngineStatus(STOCKFISH_ENGINE_ID)!;
    expect(afterInstall.lifecycle).toBe('available');
    expect(afterInstall.isInstalled).toBe(true);
    expect(afterInstall.isAvailable).toBe(true);
    expect(afterInstall.isInitialized).toBe(false);
    expect(afterInstall.assets.every((a) => a.verificationStatus === 'verified_reference')).toBe(true);

    // Genuine UCI handshake with Stockfish 19 Lite WASM
    const handshake = await manager.testAndInitializeEngine(STOCKFISH_ENGINE_ID);
    expect(handshake.ok, handshake.error ?? '').toBe(true);
    expect(handshake.detectedName).toBe('Stockfish 19 Lite WASM');
    expect(handshake.detectedVersion).toBe('19');
    expect(handshake.discoveredOptions.map((o) => o.name)).toEqual(
      expect.arrayContaining(['Threads', 'Hash', 'Skill Level', 'EvalFile']),
    );
    const threadsOpt = handshake.discoveredOptions.find((o) => o.name === 'Threads');
    expect(threadsOpt?.max).toBe(1);

    const afterHandshake = manager.getEngineStatus(STOCKFISH_ENGINE_ID)!;
    expect(afterHandshake.lifecycle).toBe('initialized');
    expect(afterHandshake.isInitialized).toBe(true);

    // Conservative Hash option persistence check
    expect(manager.updateEngineOption(STOCKFISH_ENGINE_ID, 'Hash', 16).ok).toBe(true);

    const registry = manager.syncArenaRegistry();
    expect(registry.get(STOCKFISH_ENGINE_ID)!.available).toBe(true);
    const factory = createArenaEngineInstanceFactory({
      registry,
      customRunners: manager.createArenaCustomRunners(),
      createFirebrandSession: () => new EngineSearchSession(),
    });
    const profiles = createDefaultArenaProfiles();

    const sfProfile = {
      profileId: 'sf-19-lite-d3',
      label: 'Stockfish 19 Lite (D3)',
      engineId: STOCKFISH_ENGINE_ID,
      presetId: 'custom' as const,
      searchConfig: {
        maxDepth: 3,
        maxTimeMs: 1000,
        maxNodes: 40_000,
        useTranspositionTable: true,
        clearTable: false,
      },
    };
    const fbProfile = {
      ...profiles[0],
      profileId: 'fb-d1',
      label: 'FIREBRAND (D1)',
      searchConfig: {
        maxDepth: 1,
        maxTimeMs: 1000,
        maxNodes: 20_000,
        useTranspositionTable: true,
        clearTable: false,
      },
    };

    // Game 1: Stockfish White vs FIREBRAND Black
    const runnerWhite = new ArenaGameRunner({
      gameId: 'sf-vs-fb-white',
      gameIndex: 1,
      roundLabel: '1',
      eventTitle: 'Stockfish 19 Lite vs FIREBRAND (White)',
      whiteParticipantId: 'sf',
      blackParticipantId: 'fb',
      whiteProfile: sfProfile,
      blackProfile: fbProfile,
      opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Standard'},
      timeControl: {kind: 'none'},
      maxPlies: 6,
      createEngineInstance: factory,
    });
    const stateWhite = await runnerWhite.run();
    await runnerWhite.dispose();

    expect(stateWhite.failureKind, stateWhite.failureMessage ?? '').toBeNull();
    expect(stateWhite.status).toBe('completed');
    expect(stateWhite.moves).toHaveLength(6);
    expect(stateWhite.whiteTelemetry?.engineName).toBe('Stockfish 19 Lite WASM');
    expect(stateWhite.whiteTelemetry?.nodes).toBeGreaterThan(0);
    expect(parsePgnString(stateWhite.pgn).success).toBe(true);

    // Game 2: FIREBRAND White vs Stockfish Black
    const runnerBlack = new ArenaGameRunner({
      gameId: 'fb-vs-sf-black',
      gameIndex: 2,
      roundLabel: '2',
      eventTitle: 'FIREBRAND vs Stockfish 19 Lite (Black)',
      whiteParticipantId: 'fb',
      blackParticipantId: 'sf',
      whiteProfile: fbProfile,
      blackProfile: sfProfile,
      opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Standard'},
      timeControl: {kind: 'none'},
      maxPlies: 6,
      createEngineInstance: factory,
    });
    const stateBlack = await runnerBlack.run();
    await runnerBlack.dispose();

    expect(stateBlack.failureKind, stateBlack.failureMessage ?? '').toBeNull();
    expect(stateBlack.status).toBe('completed');
    expect(stateBlack.moves).toHaveLength(6);
    expect(stateBlack.blackTelemetry?.engineName).toBe('Stockfish 19 Lite WASM');
    expect(parsePgnString(stateBlack.pgn).success).toBe(true);

    // Simulate reload: persisted IndexedDB assets + localStorage survive, requires fresh handshake
    const reloaded = new EngineManagerController({
      assetStore: store,
      initialCapabilities: BROWSER_CAPS_NO_COOP,
      transportFactory: async () => {
        const proc = createRealStockfishProcessTransport(jsPath);
        spawnedTransports.push(proc);
        return proc;
      },
    });
    const postReload = reloaded.getEngineStatus(STOCKFISH_ENGINE_ID)!;
    expect(postReload.isInstalled).toBe(true);
    expect(postReload.isAvailable).toBe(true);
    expect(postReload.isInitialized).toBe(false);
    expect(postReload.identity.name).toBe('Stockfish 19 Lite WASM');

    expect(manager.getEngineStatus(STOCKFISH_ENGINE_ID)!.activeInstances).toBe(0);
    await Promise.all(
      spawnedTransports.map(async (t) => {
        t.close();
        await t.exited;
      }),
    );
  }, 45_000);
});
