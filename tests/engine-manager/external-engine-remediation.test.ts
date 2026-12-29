import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  ArenaEngineRegistry,
  ArenaGameRunner,
  ArenaMatchController,
  ArenaTournamentController,
  FIREBRAND_ENGINE_ID,
  LC0_ENGINE_ID,
  STOCKFISH_ENGINE_ID,
  UciEngineAdapter,
  createArenaEngineInstanceFactory,
  createDefaultArenaProfiles,
  createWorkerUciTransport,
  type UciTransportLike,
} from '../../src/chess/arena';
import {
  EngineManagerController,
  MemoryEngineAssetStore,
  checkAssetMagicBytes,
  validateEngineAsset,
  type RuntimeCapabilitiesSnapshot,
} from '../../src/chess/engineManager';
import {EngineSearchSession} from '../../src/chess/engine/integration';
import {STARTING_FEN} from '../../src/chess/notation/FenService';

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

const VALID_JS_LOADER = new TextEncoder().encode(
  'self.onmessage = () => { self.postMessage("uciok"); };\n',
);
const VALID_MINIMAL_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

class ControlledUciTransport implements UciTransportLike {
  public sentCommands: string[] = [];
  public closed = false;
  public throwOnSendMatch: string | null = null;
  private lineListeners = new Set<(line: string) => void>();
  private errorListeners = new Set<(message: string) => void>();

  public send(command: string): void {
    this.sentCommands.push(command);
    if (this.throwOnSendMatch && command.startsWith(this.throwOnSendMatch)) {
      throw new Error(`Injected send failure for "${command}"`);
    }
  }

  public emitLine(line: string): void {
    for (const listener of this.lineListeners) {
      listener(line);
    }
  }

  public emitError(message: string): void {
    for (const listener of this.errorListeners) {
      listener(message);
    }
  }

  public onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }

  public onError(listener: (message: string) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  public close(): void {
    this.closed = true;
  }
}

function createNodeProcessUciTransport(entryScriptPath: string): UciTransportLike & {
  exited: Promise<number | null>;
} {
  const child = spawn(process.execPath, [entryScriptPath], {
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

describe('External engine remediation & regression suite', () => {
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

  it('rejects Mach-O binaries disguised as JS loaders and gives clear native-executable hints', async () => {
    const machO64 = new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01]);
    const fatMachO = new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x02]);

    const res1 = checkAssetMagicBytes('js_loader', 'stockfish.js', machO64);
    expect(res1.valid).toBe(false);
    expect(res1.detail).toContain('Native desktop executables cannot run');

    const res2 = checkAssetMagicBytes('js_loader', 'lc0.js', fatMachO);
    expect(res2.valid).toBe(false);
    expect(res2.detail).toContain('Native desktop executables cannot run');

    const exeResult = await validateEngineAsset({
      requirement: {
        role: 'js_loader',
        label: 'UCI Web Worker JS Loader',
        description: 'Browser worker loader script',
        acceptedExtensions: ['.js', '.mjs'],
        required: true,
        maxBytes: 10_000_000,
      },
      fileName: 'stockfish-windows-x86-64.exe',
      bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]),
    });
    expect(exeResult.ok).toBe(false);
    expect(exeResult.message).toContain('Native desktop executables cannot execute inside a browser Web Worker');
  });

  it('reports accurate Lc0 missing-weights label and honest post-reload re-handshake reason', async () => {
    const store = new MemoryEngineAssetStore();
    const controller = new EngineManagerController({
      assetStore: store,
      initialCapabilities: BROWSER_CAPS_NO_COOP,
      handshakeTimeoutMs: 500,
      transportFactory: async () => {
        const t = new ControlledUciTransport();
        const origSend = t.send.bind(t);
        t.send = (cmd: string) => {
          origSend(cmd);
          queueMicrotask(() => {
            if (cmd === 'uci') {
              t.emitLine('id name Stockfish-Fixture 1.0');
              t.emitLine('uciok');
            } else if (cmd === 'isready') {
              t.emitLine('readyok');
            }
          });
        };
        return t;
      },
    });

    const lc0Status = controller.getEngineStatus(LC0_ENGINE_ID)!;
    expect(lc0Status.isAvailable).toBe(false);
    expect(lc0Status.availabilityReason).toContain(
      'Neural Network Weights (.onnx, .pb, or .pb.gz)',
    );

    await controller.importEngineAssets({
      engineId: STOCKFISH_ENGINE_ID,
      files: [
        {role: 'js_loader', fileName: 'sf.js', mimeType: 'application/javascript', bytes: VALID_JS_LOADER},
        {role: 'wasm_binary', fileName: 'sf.wasm', mimeType: 'application/wasm', bytes: VALID_MINIMAL_WASM},
      ],
      acknowledgeWorkerTrust: true,
    });
    const probe = await controller.testAndInitializeEngine(STOCKFISH_ENGINE_ID);
    expect(probe.ok).toBe(true);

    // Simulate full page reload: same asset store + persisted localStorage, fresh controller instance
    const reloaded = new EngineManagerController({
      assetStore: store,
      initialCapabilities: BROWSER_CAPS_NO_COOP,
    });
    const postReload = reloaded.getEngineStatus(STOCKFISH_ENGINE_ID)!;
    expect(postReload.isInstalled).toBe(true);
    expect(postReload.isInitialized).toBe(false);
    expect(postReload.availabilityReason).toContain(
      're-verify live UCI readiness in this session',
    );
  });

  it('discards stale bestmove after stop(), includes info string on timeout, cleans send throws, and rejects pending handshake on dispose()', async () => {
    const transport = new ControlledUciTransport();
    const adapter = new UciEngineAdapter({
      id: 'uci-test',
      fallbackName: 'UCI Test',
      fallbackVersion: '1.0',
      transport,
      initTimeoutMs: 250,
      readyTimeoutMs: 250,
      searchGraceMs: 40,
    });

    // Handshake
    const initPromise = adapter.initialize();
    transport.emitLine('id name ControlledUCI 1.0');
    transport.emitLine('uciok');
    await Promise.resolve();
    await Promise.resolve();
    transport.emitLine('readyok');
    await initPromise;

    // Start search #1 and stop it before bestmove arrives
    const search1Promise = adapter.search({
      requestId: 's1',
      startingFen: STARTING_FEN,
      movesUci: [],
      currentFen: STARTING_FEN,
      historyFens: [STARTING_FEN],
      config: {maxDepth: 2, maxTimeMs: 500},
    });
    await Promise.resolve();
    transport.emitLine('readyok');
    await Promise.resolve();
    await adapter.stop();
    const res1 = await search1Promise;
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.failureKind).toBe('cancelled');

    // Start search #2, emit stale bestmove from s1 first, then real bestmove for s2
    const search2Promise = adapter.search({
      requestId: 's2',
      startingFen: STARTING_FEN,
      movesUci: [],
      currentFen: STARTING_FEN,
      historyFens: [STARTING_FEN],
      config: {maxDepth: 2, maxTimeMs: 500},
    });
    await Promise.resolve();
    transport.emitLine('readyok');
    await Promise.resolve();
    transport.emitLine('bestmove a2a3'); // stale from s1
    transport.emitLine('bestmove e2e4'); // real for s2
    const res2 = await search2Promise;
    expect(res2.ok).toBe(true);
    if (res2.ok) expect(res2.bestMoveUci).toBe('e2e4');

    // Info string captured on search timeout
    const search3Promise = adapter.search({
      requestId: 's3',
      startingFen: STARTING_FEN,
      movesUci: [],
      currentFen: STARTING_FEN,
      historyFens: [STARTING_FEN],
      config: {maxDepth: 2, maxTimeMs: 30},
    });
    await Promise.resolve();
    transport.emitLine('readyok');
    await Promise.resolve();
    transport.emitLine('info string failed to load nnue file');
    const res3 = await search3Promise;
    expect(res3.ok).toBe(false);
    if (!res3.ok) {
      expect(res3.failureKind).toBe('timeout');
      expect(res3.errorMessage).toContain('failed to load nnue file');
    }

    await adapter.dispose();

    // Synchronous send() throw during init rejects cleanly without leaking timer
    const throwTransport = new ControlledUciTransport();
    throwTransport.throwOnSendMatch = 'uci';
    const throwAdapter = new UciEngineAdapter({
      id: 'throw-test',
      fallbackName: 'ThrowTest',
      fallbackVersion: '1.0',
      transport: throwTransport,
      initTimeoutMs: 1000,
    });
    await expect(throwAdapter.initialize()).rejects.toThrow('Injected send failure');
    await throwAdapter.dispose();

    // dispose() during pending handshake rejects immediately
    const hangTransport = new ControlledUciTransport();
    const hangAdapter = new UciEngineAdapter({
      id: 'hang-test',
      fallbackName: 'HangTest',
      fallbackVersion: '1.0',
      transport: hangTransport,
      initTimeoutMs: 10_000,
    });
    const pendingInit = hangAdapter.initialize();
    await hangAdapter.dispose();
    await expect(pendingInit).rejects.toThrow(/disposed/i);
  });

  it('surfaces worker messageerror and empty ErrorEvent details via createWorkerUciTransport', () => {
    const handlers: Record<string, Array<(ev: unknown) => void>> = {
      message: [],
      error: [],
      messageerror: [],
    };
    const fakeWorker = {
      postMessage: () => {},
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        handlers[type]?.push(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        handlers[type] = (handlers[type] ?? []).filter((h) => h !== fn);
      },
      terminate: () => {},
    };
    const transport = createWorkerUciTransport(
      fakeWorker as Parameters<typeof createWorkerUciTransport>[0],
    );
    const errors: string[] = [];
    transport.onError((msg) => errors.push(msg));

    handlers.error[0]?.({message: '', filename: 'blob:worker.js', lineno: 42});
    handlers.messageerror[0]?.({});

    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('blob:worker.js:42');
    expect(errors[1]).toContain('messageerror');
    transport.close();
  });

  it('updates ArenaMatchController and ArenaTournamentController runtime context via setRuntimeContext without disposing', async () => {
    const registry1 = new ArenaEngineRegistry();
    const registry2 = new ArenaEngineRegistry();
    const profiles = createDefaultArenaProfiles();
    const factory1 = createArenaEngineInstanceFactory({registry: registry1});
    const factory2 = createArenaEngineInstanceFactory({registry: registry2});

    const mc = new ArenaMatchController({
      config: {
        name: 'Context Update Test',
        whiteProfile: profiles[0],
        blackProfile: profiles[1],
        gameCount: 1,
        alternateColors: false,
        opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Standard'},
        timeControl: {kind: 'none'},
        maxConcurrency: 1,
      },
      registry: registry1,
      createEngineInstance: factory1,
    });
    const tc = new ArenaTournamentController({
      config: {
        name: 'Tourney Context Test',
        participants: [
          {
            participantId: 'p1',
            profile: profiles[0],
            identity: registry1.get(FIREBRAND_ENGINE_ID)!.identity,
          },
          {
            participantId: 'p2',
            profile: profiles[1],
            identity: registry1.get(FIREBRAND_ENGINE_ID)!.identity,
          },
        ],
        gamesPerPairing: 1,
        alternateColors: false,
        opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Standard'},
        timeControl: {kind: 'none'},
        maxConcurrency: 1,
      },
      registry: registry1,
      createEngineInstance: factory1,
    });

    mc.setRuntimeContext(registry2, factory2);
    tc.setRuntimeContext(registry2, factory2);

    expect(mc.getState().status).toBe('configured');
    expect(tc.getState().status).toBe('configured');

    await mc.dispose();
    await tc.dispose();
  });

  it('executes a real OS-process UCI Arena game using dist-standalone/firebrand-uci.mjs (FIREBRAND vs standalone-FIREBRAND over stdio, NOT Stockfish or Lc0)', async () => {
    const standaloneScript = resolve(process.cwd(), 'dist-standalone/firebrand-uci.mjs');
    const spawnedTransports: Array<ReturnType<typeof createNodeProcessUciTransport>> = [];

    const store = new MemoryEngineAssetStore();
    const manager = new EngineManagerController({
      assetStore: store,
      initialCapabilities: BROWSER_CAPS_NO_COOP,
      skipStorageLoad: true,
      handshakeTimeoutMs: 10_000,
      transportFactory: async () => {
        const proc = createNodeProcessUciTransport(standaloneScript);
        spawnedTransports.push(proc);
        return proc;
      },
    });

    // Register a custom entry explicitly named Standalone FIREBRAND UCI (never masquerade as Stockfish/Lc0)
    const registered = manager.registerCustomEngine({
      name: 'Standalone FIREBRAND UCI (stdio test)',
      author: 'M. Gnorizz',
      description: 'Real OS child-process UCI verification using dist-standalone/firebrand-uci.mjs',
    });
    expect(registered.ok).toBe(true);
    if (!registered.ok) return;

    const extId = registered.entry.id;
    await manager.importEngineAssets({
      engineId: extId,
      files: [
        {role: 'js_loader', fileName: 'firebrand-uci.mjs', mimeType: 'application/javascript', bytes: VALID_JS_LOADER},
      ],
      acknowledgeWorkerTrust: true,
    });

    const handshake = await manager.testAndInitializeEngine(extId);
    expect(handshake.ok).toBe(true);
    expect(handshake.detectedName).toMatch(/FIREBRAND/i);

    const registry = manager.syncArenaRegistry();
    expect(registry.get(extId)?.available).toBe(true);

    const factory = createArenaEngineInstanceFactory({
      registry,
      customRunners: manager.createArenaCustomRunners(),
      createFirebrandSession: () => new EngineSearchSession(),
    });
    const profiles = createDefaultArenaProfiles();

    const runner = new ArenaGameRunner({
      gameId: 'stdio-uci-game-1',
      gameIndex: 1,
      roundLabel: '1',
      eventTitle: 'FIREBRAND vs Standalone FIREBRAND UCI (stdio)',
      whiteParticipantId: 'ext-standalone',
      blackParticipantId: 'builtin-fb',
      whiteProfile: {
        profileId: 'standalone-uci-d1',
        label: 'Standalone UCI (D1)',
        engineId: extId,
        presetId: 'custom',
        searchConfig: {
          maxDepth: 1,
          maxTimeMs: 1500,
          maxNodes: 20_000,
          useTranspositionTable: true,
          clearTable: false,
        },
      },
      blackProfile: {
        ...profiles[0],
        profileId: 'builtin-fb-d1',
        label: 'Built-in FIREBRAND (D1)',
        searchConfig: {
          maxDepth: 1,
          maxTimeMs: 1000,
          maxNodes: 20_000,
          useTranspositionTable: true,
          clearTable: false,
        },
      },
      opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Standard'},
      timeControl: {kind: 'none'},
      maxPlies: 6,
      createEngineInstance: factory,
    });

    const finalState = await runner.run();
    await runner.dispose();

    expect(finalState.failureKind, finalState.failureMessage ?? '').toBeNull();
    expect(finalState.status).toBe('completed');
    expect(finalState.moves.length).toBe(6);
    expect(finalState.moveTelemetry.length).toBe(6);
    expect(finalState.pgn).toContain('[Site "FIREBRAND Engine Arena"]');

    // Confirm manager returned cleanly to zero active instances and every child exited
    expect(manager.getEngineStatus(extId)?.activeInstances).toBe(0);
    await Promise.all(
      spawnedTransports.map(async (t) => {
        t.close();
        await t.exited;
      }),
    );
  }, 30_000);
});
