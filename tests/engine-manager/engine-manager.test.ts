/**
 * FIREBRAND Stage 7 — Engine Manager Unit & Integration Tests.
 *
 * IMPORTANT: Any UCI handshake / Arena execution tests in this file use an
 * explicit in-memory `UciTransportLike` fixture (`MockUciTransportFixture`) to
 * verify lifecycle, protocol parsing, option persistence, failure cleanup, and
 * Arena wiring. They do NOT execute real Stockfish or Lc0 binaries.
 */

import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  ArenaEngineRegistry,
  FIREBRAND_ENGINE_ID,
  LC0_ENGINE_ID,
  STOCKFISH_ENGINE_ID,
  createArenaEngineInstanceFactory,
  createDefaultArenaProfiles,
  validateMatchConfiguration,
  type UciTransportLike,
} from '../../src/chess/arena';
import {
  ENGINE_MANAGER_STORAGE_KEY,
  EngineManagerController,
  MemoryEngineAssetStore,
  buildAssetStorageKey,
  computeSha256Hex,
  createBuiltinEngineCatalog,
  sanitizeImportedFileName,
  validateEngineAsset,
  validatePersistedOptionMap,
  validateUciOptionValue,
  type RuntimeCapabilitiesSnapshot,
} from '../../src/chess/engineManager';
import {STARTING_FEN} from '../../src/chess/notation/FenService';

// Valid minimal WebAssembly module: "\0asm" + version 1 (empty module).
const VALID_MINIMAL_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const VALID_JS_LOADER = new TextEncoder().encode(
  '// Test UCI worker loader fixture\nself.onmessage = () => {};\n',
);
const VALID_NNUE_BYTES = new Uint8Array([0x4e, 0x4e, 0x55, 0x45, 0x01, 0x02, 0x03, 0x04]);
const VALID_ONNX_BYTES = new Uint8Array([0x08, 0x07, 0x12, 0x04, 0x74, 0x65, 0x73, 0x74]);
const VALID_GZIP_PB = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03]);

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

class MockUciTransportFixture implements UciTransportLike {
  public readonly sentCommands: string[] = [];
  private lineListeners = new Set<(line: string) => void>();
  private errorListeners = new Set<(msg: string) => void>();
  public closed = false;
  public idName: string;
  public idAuthor: string;
  public failOnUci = false;
  public hangOnUci = false;

  constructor(opts?: {idName?: string; idAuthor?: string; failOnUci?: boolean; hangOnUci?: boolean}) {
    this.idName = opts?.idName ?? 'FixtureUCI 2.5';
    this.idAuthor = opts?.idAuthor ?? 'Test Suite Fixture';
    this.failOnUci = Boolean(opts?.failOnUci);
    this.hangOnUci = Boolean(opts?.hangOnUci);
  }

  public emit(line: string): void {
    for (const l of this.lineListeners) l(line);
  }

  public emitError(msg: string): void {
    for (const l of this.errorListeners) l(msg);
  }

  public send(command: string): void {
    this.sentCommands.push(command);
    if (command === 'uci') {
      if (this.hangOnUci) return;
      queueMicrotask(() => {
        if (this.failOnUci) {
          this.emitError('Mock transport failed during uci init.');
          return;
        }
        this.emit(`id name ${this.idName}`);
        this.emit(`id author ${this.idAuthor}`);
        this.emit('option name Hash type spin default 16 min 1 max 2048');
        this.emit('option name Ponder type check default false');
        this.emit('option name UCI_Variant type combo default chess var chess var fischerandom');
        this.emit('option name EvalFile type string default <empty>');
        this.emit('option name Clear Hash type button');
        this.emit('uciok');
      });
    } else if (command === 'isready') {
      queueMicrotask(() => this.emit('readyok'));
    } else if (command.startsWith('go ')) {
      queueMicrotask(() => {
        this.emit('info depth 4 score cp 25 nodes 900 nps 90000 time 10 pv e2e4 e7e5');
        this.emit('bestmove e2e4 ponder e7e5');
      });
    }
  }

  public onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }

  public onError(listener: (msg: string) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  public close(): void {
    this.closed = true;
  }
}

function installMockLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  (globalThis as unknown as {window?: unknown}).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => void store.clear(),
    },
  };
  return store;
}

describe('FIREBRAND Stage 7 — Engine Manager', () => {
  let mockLocalStorage: Map<string, string>;

  beforeEach(() => {
    mockLocalStorage = installMockLocalStorage();
  });

  afterEach(() => {
    delete (globalThis as unknown as {window?: unknown}).window;
  });

  it('starts with honest catalog status: FIREBRAND ready, Stockfish and Lc0 unregistered/not installed', () => {
    const controller = new EngineManagerController({
      assetStore: new MemoryEngineAssetStore(),
      initialCapabilities: BROWSER_CAPS_NO_COOP,
      skipStorageLoad: true,
    });
    const state = controller.getState();

    const fb = state.engines.find((e) => e.catalog.id === FIREBRAND_ENGINE_ID)!;
    const sf = state.engines.find((e) => e.catalog.id === STOCKFISH_ENGINE_ID)!;
    const lc0 = state.engines.find((e) => e.catalog.id === LC0_ENGINE_ID)!;

    expect(fb.lifecycle).toBe('initialized');
    expect(fb.isAvailable).toBe(true);
    expect(fb.isInitialized).toBe(true);

    expect(sf.lifecycle).toBe('registered');
    expect(sf.isInstalled).toBe(false);
    expect(sf.isAvailable).toBe(false);
    expect(sf.isInitialized).toBe(false);
    expect(sf.missingRequiredRoles).toContain('js_loader');
    expect(sf.missingRequiredRoles).toContain('wasm_binary');
    expect(sf.discoveredOptions).toEqual([]);

    expect(lc0.lifecycle).toBe('registered');
    expect(lc0.isInstalled).toBe(false);
    expect(lc0.isAvailable).toBe(false);
    expect(lc0.isInitialized).toBe(false);
    expect(lc0.missingRequiredRoles).toContain('js_loader');
    expect(lc0.missingRequiredRoles).toContain('wasm_binary');
    expect(lc0.missingRequiredRoles).toContain('onnx_model');

    // Synced Arena registry keeps Stockfish & Lc0 unavailable honestly.
    const arenaRegistry = controller.syncArenaRegistry();
    expect(arenaRegistry.get(FIREBRAND_ENGINE_ID)!.available).toBe(true);
    expect(arenaRegistry.get(STOCKFISH_ENGINE_ID)!.available).toBe(false);
    expect(arenaRegistry.get(LC0_ENGINE_ID)!.available).toBe(false);
  });

  it('sanitizes imported file names and rejects path traversal, drive letters, and null bytes', () => {
    expect(sanitizeImportedFileName('stockfish-17.wasm')).toEqual({
      ok: true,
      fileName: 'stockfish-17.wasm',
    });
    expect(sanitizeImportedFileName('../escape.wasm').ok).toBe(false);
    expect(sanitizeImportedFileName('sub/stockfish.js').ok).toBe(false);
    expect(sanitizeImportedFileName('sub\\stockfish.js').ok).toBe(false);
    expect(sanitizeImportedFileName('C:stockfish.wasm').ok).toBe(false);
    expect(sanitizeImportedFileName('.hidden.wasm').ok).toBe(false);
    expect(sanitizeImportedFileName('bad\u0000.js').ok).toBe(false);
  });

  it('validates file extensions, size bounds, binary magic bytes, and real SHA-256 reference digests', async () => {
    const sfCatalog = createBuiltinEngineCatalog().find((c) => c.id === STOCKFISH_ENGINE_ID)!;
    const wasmReq = sfCatalog.assetRequirements.find((r) => r.role === 'wasm_binary')!;
    const jsReq = sfCatalog.assetRequirements.find((r) => r.role === 'js_loader')!;
    const nnueReq = sfCatalog.assetRequirements.find((r) => r.role === 'nnue_network')!;

    // Real SHA-256 check with no reference hash -> hash_computed_unverified
    const computed = await computeSha256Hex(VALID_MINIMAL_WASM);
    expect(computed).toMatch(/^[a-f0-9]{64}$/);

    const okNoRef = await validateEngineAsset({
      requirement: wasmReq,
      fileName: 'sf.wasm',
      bytes: VALID_MINIMAL_WASM,
    });
    expect(okNoRef.ok).toBe(true);
    expect(okNoRef.verificationStatus).toBe('hash_computed_unverified');
    expect(okNoRef.sha256Hex).toBe(computed);

    // Real matching reference hash -> verified_reference
    const okWithRef = await validateEngineAsset({
      requirement: wasmReq,
      fileName: 'sf.wasm',
      bytes: VALID_MINIMAL_WASM,
      referenceSha256: computed!,
    });
    expect(okWithRef.ok).toBe(true);
    expect(okWithRef.verificationStatus).toBe('verified_reference');

    // Wrong reference hash -> mismatch
    const badRef = await validateEngineAsset({
      requirement: wasmReq,
      fileName: 'sf.wasm',
      bytes: VALID_MINIMAL_WASM,
      referenceSha256: '0'.repeat(64),
    });
    expect(badRef.ok).toBe(false);
    expect(badRef.verificationStatus).toBe('mismatch');

    // Corrupted WASM magic bytes rejected
    const badWasm = await validateEngineAsset({
      requirement: wasmReq,
      fileName: 'sf.wasm',
      bytes: new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]),
    });
    expect(badWasm.ok).toBe(false);
    expect(badWasm.verificationStatus).toBe('corrupted');

    // Disguised ELF / EXE / WASM inside .js rejected
    const elfAsJs = await validateEngineAsset({
      requirement: jsReq,
      fileName: 'stockfish.js',
      bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]),
    });
    expect(elfAsJs.ok).toBe(false);

    const mzAsJs = await validateEngineAsset({
      requirement: jsReq,
      fileName: 'stockfish.js',
      bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
    });
    expect(mzAsJs.ok).toBe(false);

    // HTML error page disguised as .nnue rejected
    const htmlAsNnue = await validateEngineAsset({
      requirement: nnueReq,
      fileName: 'nn-test.nnue',
      bytes: new TextEncoder().encode('<!DOCTYPE html><html>404 Not Found</html>'),
    });
    expect(htmlAsNnue.ok).toBe(false);

    // Wrong extension rejected
    const wrongExt = await validateEngineAsset({
      requirement: wasmReq,
      fileName: 'sf.exe',
      bytes: VALID_MINIMAL_WASM,
    });
    expect(wrongExt.ok).toBe(false);

    // Valid empty-file rejection
    const emptyFile = await validateEngineAsset({
      requirement: wasmReq,
      fileName: 'sf.wasm',
      bytes: new Uint8Array([]),
    });
    expect(emptyFile.ok).toBe(false);
  });

  it('enforces atomic install rollback, prevents silent overwrite, detects tampering/missing files, and safely removes assets', async () => {
    const store = new MemoryEngineAssetStore();
    const controller = new EngineManagerController({
      assetStore: store,
      initialCapabilities: BROWSER_CAPS_NO_COOP,
      skipStorageLoad: true,
    });

    // Partial invalid batch rolls back cleanly (nothing stored)
    const badBatch = await controller.importEngineAssets({
      engineId: STOCKFISH_ENGINE_ID,
      files: [
        {role: 'js_loader', fileName: 'sf.js', mimeType: 'application/javascript', bytes: VALID_JS_LOADER},
        {role: 'wasm_binary', fileName: 'sf.wasm', mimeType: 'application/wasm', bytes: new Uint8Array([1, 2, 3])},
      ],
      acknowledgeWorkerTrust: true,
    });
    expect(badBatch.ok).toBe(false);
    expect(await store.listKeys(`${STOCKFISH_ENGINE_ID}::`)).toEqual([]);

    // Valid install transitions registered -> available (still NOT initialized!)
    const okInstall = await controller.importEngineAssets({
      engineId: STOCKFISH_ENGINE_ID,
      files: [
        {role: 'js_loader', fileName: 'sf.js', mimeType: 'application/javascript', bytes: VALID_JS_LOADER},
        {role: 'wasm_binary', fileName: 'sf.wasm', mimeType: 'application/wasm', bytes: VALID_MINIMAL_WASM},
        {role: 'nnue_network', fileName: 'nn-fixture.nnue', mimeType: 'application/octet-stream', bytes: VALID_NNUE_BYTES},
      ],
      acknowledgeWorkerTrust: true,
    });
    expect(okInstall.ok).toBe(true);
    const afterInstall = controller.getEngineStatus(STOCKFISH_ENGINE_ID)!;
    expect(afterInstall.isInstalled).toBe(true);
    expect(afterInstall.isAvailable).toBe(true);
    expect(afterInstall.isInitialized).toBe(false);
    expect(afterInstall.lifecycle).toBe('available');

    // Silent overwrite blocked without allowReplace: true
    const overwriteAttempt = await controller.importEngineAssets({
      engineId: STOCKFISH_ENGINE_ID,
      files: [{role: 'wasm_binary', fileName: 'sf-new.wasm', mimeType: 'application/wasm', bytes: VALID_MINIMAL_WASM}],
    });
    expect(overwriteAttempt.ok).toBe(false);
    expect(overwriteAttempt.requiresConfirmation).toBe(true);

    // Tamper stored NNUE bytes -> verifyEngineIntegrity detects mismatch!
    const nnueKey = buildAssetStorageKey(STOCKFISH_ENGINE_ID, 'nnue_network');
    await store.put(nnueKey, new Uint8Array([0xff, 0xee, 0xdd, 0xcc]));
    const tamperCheck = await controller.verifyEngineIntegrity(STOCKFISH_ENGINE_ID);
    expect(tamperCheck.ok).toBe(false);
    expect(tamperCheck.results.find((r) => r.role === 'nnue_network')?.status).toBe('mismatch');
    expect(controller.getEngineStatus(STOCKFISH_ENGINE_ID)!.isAvailable).toBe(false);

    // Explicit replace fixes the corrupted file
    const replaced = await controller.importEngineAssets({
      engineId: STOCKFISH_ENGINE_ID,
      files: [{role: 'nnue_network', fileName: 'nn-fixture.nnue', mimeType: 'application/octet-stream', bytes: VALID_NNUE_BYTES}],
      allowReplace: true,
    });
    expect(replaced.ok).toBe(true);
    const verifyOk = await controller.verifyEngineIntegrity(STOCKFISH_ENGINE_ID);
    expect(verifyOk.ok).toBe(true);

    // Delete stored binary directly -> verifyEngineIntegrity reports missing
    await store.delete(buildAssetStorageKey(STOCKFISH_ENGINE_ID, 'wasm_binary'));
    const missingCheck = await controller.verifyEngineIntegrity(STOCKFISH_ENGINE_ID);
    expect(missingCheck.ok).toBe(false);
    expect(missingCheck.results.find((r) => r.role === 'wasm_binary')?.status).toBe('missing');

    // FIREBRAND built-in engine cannot be removed
    const removeFb = await controller.removeEngine(FIREBRAND_ENGINE_ID);
    expect(removeFb.ok).toBe(false);

    // Removing Stockfish clears assets and resets state to registered
    const removeSf = await controller.removeEngine(STOCKFISH_ENGINE_ID);
    expect(removeSf.ok).toBe(true);
    expect(await store.listKeys(`${STOCKFISH_ENGINE_ID}::`)).toEqual([]);
    expect(controller.getEngineStatus(STOCKFISH_ENGINE_ID)!.lifecycle).toBe('registered');
  });

  it('tracks Lc0 neural network weight requirements honestly (.onnx or .pb.gz)', async () => {
    const store = new MemoryEngineAssetStore();
    const controller = new EngineManagerController({
      assetStore: store,
      initialCapabilities: BROWSER_CAPS_NO_COOP,
      skipStorageLoad: true,
    });

    // Import loader + wasm ONLY -> still NOT installed because weights are missing!
    const partial = await controller.importEngineAssets({
      engineId: LC0_ENGINE_ID,
      files: [
        {role: 'js_loader', fileName: 'lc0.js', mimeType: 'application/javascript', bytes: VALID_JS_LOADER},
        {role: 'wasm_binary', fileName: 'lc0.wasm', mimeType: 'application/wasm', bytes: VALID_MINIMAL_WASM},
      ],
      acknowledgeWorkerTrust: true,
    });
    expect(partial.ok).toBe(true);
    expect(controller.getEngineStatus(LC0_ENGINE_ID)!.isInstalled).toBe(false);
    expect(controller.getEngineStatus(LC0_ENGINE_ID)!.isAvailable).toBe(false);
    expect(controller.getEngineStatus(LC0_ENGINE_ID)!.missingRequiredRoles).toContain('onnx_model');

    // Bad gzip header for .pb.gz rejected
    const badGz = await controller.importEngineAssets({
      engineId: LC0_ENGINE_ID,
      files: [{role: 'weights_pb', fileName: 'net.pb.gz', mimeType: 'application/gzip', bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])}],
    });
    expect(badGz.ok).toBe(false);

    // Importing valid .pb.gz satisfies weights requirement (even without .onnx)
    const okGz = await controller.importEngineAssets({
      engineId: LC0_ENGINE_ID,
      files: [{role: 'weights_pb', fileName: 'net.pb.gz', mimeType: 'application/gzip', bytes: VALID_GZIP_PB}],
    });
    expect(okGz.ok).toBe(true);
    expect(controller.getEngineStatus(LC0_ENGINE_ID)!.isInstalled).toBe(true);
    expect(controller.getEngineStatus(LC0_ENGINE_ID)!.isAvailable).toBe(true);
    expect(controller.getEngineStatus(LC0_ENGINE_ID)!.isInitialized).toBe(false);

    // Also test valid ONNX model check directly via catalog
    const lc0Cat = createBuiltinEngineCatalog().find((c) => c.id === LC0_ENGINE_ID)!;
    const onnxReq = lc0Cat.assetRequirements.find((r) => r.role === 'onnx_model')!;
    const okOnnx = await validateEngineAsset({
      requirement: onnxReq,
      fileName: 't60.onnx',
      bytes: VALID_ONNX_BYTES,
    });
    expect(okOnnx.ok).toBe(true);
  });

  it('validates UCI options strictly by declared type, bounds, and choices', () => {
    const options = [
      {name: 'Hash', type: 'spin' as const, defaultValue: 16, min: 1, max: 2048},
      {name: 'Ponder', type: 'check' as const, defaultValue: false},
      {name: 'UCI_Variant', type: 'combo' as const, defaultValue: 'chess', vars: ['chess', 'fischerandom']},
      {name: 'EvalFile', type: 'string' as const, defaultValue: ''},
      {name: 'Clear Hash', type: 'button' as const},
    ];

    expect(validateUciOptionValue(options[0], 128)).toEqual({ok: true, value: 128});
    expect(validateUciOptionValue(options[0], 0).ok).toBe(false);
    expect(validateUciOptionValue(options[0], 4096).ok).toBe(false);
    expect(validateUciOptionValue(options[0], 32.5).ok).toBe(false);

    expect(validateUciOptionValue(options[1], true)).toEqual({ok: true, value: true});
    expect(validateUciOptionValue(options[1], 'false')).toEqual({ok: true, value: false});
    expect(validateUciOptionValue(options[1], 'maybe').ok).toBe(false);

    expect(validateUciOptionValue(options[2], 'fischerandom')).toEqual({ok: true, value: 'fischerandom'});
    expect(validateUciOptionValue(options[2], 'crazyhouse').ok).toBe(false);

    expect(validateUciOptionValue(options[3], 'nn-1234.nnue')).toEqual({ok: true, value: 'nn-1234.nnue'});
    expect(validateUciOptionValue(options[3], 'bad\nnewline').ok).toBe(false);

    expect(validateUciOptionValue(options[4], true).ok).toBe(false);

    const validatedMap = validatePersistedOptionMap(options, {
      Hash: 64,
      NonExistent: 99,
      Ponder: true,
      UCI_Variant: 'atomic',
    });
    expect(validatedMap.validOptions).toEqual({Hash: 64, Ponder: true});
    expect(validatedMap.rejected.map((r) => r.name)).toEqual(['NonExistent', 'UCI_Variant']);
  });

  it('completes handshake, persists options, handles errors/timeouts cleanly, and wires Arena runner using mock UCI transport fixture', async () => {
    const store = new MemoryEngineAssetStore();
    const createdTransports: MockUciTransportFixture[] = [];
    let failMode = false;
    let hangMode = false;

    const controller = new EngineManagerController({
      assetStore: store,
      initialCapabilities: BROWSER_CAPS_NO_COOP,
      skipStorageLoad: true,
      handshakeTimeoutMs: 120,
      transportFactory: async () => {
        const t = new MockUciTransportFixture({
          idName: 'FixtureUCI 2.5',
          idAuthor: 'Test Fixture',
          failOnUci: failMode,
          hangOnUci: hangMode,
        });
        createdTransports.push(t);
        return t;
      },
    });

    await controller.importEngineAssets({
      engineId: STOCKFISH_ENGINE_ID,
      files: [
        {role: 'js_loader', fileName: 'fixture.js', mimeType: 'application/javascript', bytes: VALID_JS_LOADER},
        {role: 'wasm_binary', fileName: 'fixture.wasm', mimeType: 'application/wasm', bytes: VALID_MINIMAL_WASM},
      ],
      acknowledgeWorkerTrust: true,
    });

    // Failure case -> honest error & transport closed
    failMode = true;
    const failedHandshake = await controller.testAndInitializeEngine(STOCKFISH_ENGINE_ID);
    expect(failedHandshake.ok).toBe(false);
    expect(controller.getEngineStatus(STOCKFISH_ENGINE_ID)!.lifecycle).toBe('error');
    expect(controller.getEngineStatus(STOCKFISH_ENGINE_ID)!.isInitialized).toBe(false);
    expect(createdTransports.at(-1)!.closed).toBe(true);

    // Timeout case -> honest error & transport closed
    failMode = false;
    hangMode = true;
    const timedOut = await controller.testAndInitializeEngine(STOCKFISH_ENGINE_ID);
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error?.toLowerCase()).toContain('timed out');
    expect(createdTransports.at(-1)!.closed).toBe(true);

    // Success handshake -> records real identity & options, closes probe transport
    hangMode = false;
    const okHandshake = await controller.testAndInitializeEngine(STOCKFISH_ENGINE_ID);
    expect(okHandshake.ok).toBe(true);
    expect(okHandshake.detectedName).toBe('FixtureUCI 2.5');
    expect(okHandshake.detectedVersion).toBe('2.5');
    expect(okHandshake.discoveredOptions.map((o) => o.name)).toContain('Hash');
    expect(createdTransports.at(-1)!.closed).toBe(true);

    // Persist validated option, reject invalid option
    expect(controller.updateEngineOption(STOCKFISH_ENGINE_ID, 'Hash', 128).ok).toBe(true);
    expect(controller.updateEngineOption(STOCKFISH_ENGINE_ID, 'Hash', 99999).ok).toBe(false);
    expect(controller.updateEngineOption(STOCKFISH_ENGINE_ID, 'FakeOption', 1).ok).toBe(false);

    // Synced Arena registry now accepts Stockfish & runs isolated Arena runner
    const registry = controller.syncArenaRegistry();
    expect(registry.get(STOCKFISH_ENGINE_ID)!.available).toBe(true);

    const profiles = createDefaultArenaProfiles();
    const matchValid = validateMatchConfiguration(
      {
        name: 'Fixture Match',
        whiteProfile: {...profiles[0], engineId: STOCKFISH_ENGINE_ID},
        blackProfile: profiles[1],
        gameCount: 1,
        alternateColors: false,
        opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Standard'},
        timeControl: {kind: 'none'},
        maxConcurrency: 1,
      },
      registry,
    );
    expect(matchValid.ok).toBe(true);

    const factory = createArenaEngineInstanceFactory({
      registry,
      customRunners: controller.createArenaCustomRunners(),
    });
    const instance = factory({...profiles[0], engineId: STOCKFISH_ENGINE_ID});
    await instance.initialize();
    expect(controller.getEngineStatus(STOCKFISH_ENGINE_ID)!.activeInstances).toBe(1);
    expect(controller.getEngineStatus(STOCKFISH_ENGINE_ID)!.lifecycle).toBe('running');

    // Persisted Hash=128 option was applied automatically on initialize()
    const runTransport = createdTransports.at(-1)!;
    expect(runTransport.sentCommands).toContain('setoption name Hash value 128');

    const res = await instance.search({
      requestId: 's1',
      startingFen: STARTING_FEN,
      movesUci: [],
      currentFen: STARTING_FEN,
      historyFens: [STARTING_FEN],
      config: {maxDepth: 4, maxTimeMs: 500},
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.bestMoveUci).toBe('e2e4');
    }

    await instance.dispose();
    expect(runTransport.closed).toBe(true);
    expect(controller.getEngineStatus(STOCKFISH_ENGINE_ID)!.activeInstances).toBe(0);
    expect(controller.getEngineStatus(STOCKFISH_ENGINE_ID)!.lifecycle).toBe('initialized');

    // Ensure metadata persisted cleanly in localStorage
    const persistedRaw = mockLocalStorage.get(ENGINE_MANAGER_STORAGE_KEY);
    expect(persistedRaw).toBeTruthy();
    expect(persistedRaw).toContain('FixtureUCI 2.5');
  });

  it('supports custom UCI engine registration and recovers gracefully from corrupted localStorage', async () => {
    mockLocalStorage.set(ENGINE_MANAGER_STORAGE_KEY, '{not valid json!!!');
    const store = new MemoryEngineAssetStore();
    const controller = new EngineManagerController({
      assetStore: store,
      initialCapabilities: BROWSER_CAPS_NO_COOP,
    });
    expect(controller.getState().engines).toHaveLength(3);

    const added = controller.registerCustomEngine({
      name: 'Ethereal WASM',
      author: 'Andy Grant',
      description: 'Custom test catalog entry',
    });
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const customStatus = controller.getEngineStatus(added.entry.id)!;
    expect(customStatus.isRegistered).toBe(true);
    expect(customStatus.isInstalled).toBe(false);
    expect(customStatus.isAvailable).toBe(false);

    const removed = await controller.removeEngine(added.entry.id);
    expect(removed.ok).toBe(true);
    expect(controller.getEngineStatus(added.entry.id)).toBeUndefined();
  });
});
