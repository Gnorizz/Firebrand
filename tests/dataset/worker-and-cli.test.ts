import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {afterEach, describe, expect, it} from 'vitest';
import {FirebrandCore} from '../../src/chess/engine/core/FirebrandCore';
import {createManagedUciAdapter} from '../../src/chess/engineManager/uciWorkerRuntime';
import {
  attachDatasetWorkerRuntime,
  buildHonestProgressPayload,
  computeProcessingConfigDigest,
  createSourceRecordFromTemplate,
  DatasetProvenanceRegistry,
  DatasetWorkerClient,
  DATASET_WORKER_PROTOCOL_VERSION,
  MemoryDatasetStore,
  StreamingSha256,
  validateCheckpointCompatibility,
  validateDatasetWorkerCommand,
  validateDatasetWorkerEvent,
  type DatasetPipelineCheckpoint,
  type DatasetSourceRecord,
  type DatasetWorkerCommand,
  type DatasetWorkerEvent,
} from '../../src/chess/dataset';
import {runDatasetCli} from '../../src/chess/dataset/node';
import type {UciTransportLike} from '../../src/chess/arena/uci/uciAdapter';

const SAMPLE_CC0_PGN = [
  '[Event "Rated Classical game"]',
  '[Site "https://lichess.org/test01"]',
  '[Date "2024.03.10"]',
  '[Round "?"]',
  '[White "AliceTest"]',
  '[Black "BobTest"]',
  '[Result "1-0"]',
  '[WhiteElo "2150"]',
  '[BlackElo "2110"]',
  '[ECO "C50"]',
  '[TimeControl "900+10"]',
  '',
  '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Bd2 Bxd2+ 8. Nbxd2 d5 9. exd5 Nxd5 10. Qb3 Na5 11. Qa4+ Nc6 1-0',
  '',
  '[Event "Rated Classical game"]',
  '[Site "https://lichess.org/test02"]',
  '[Date "2024.03.11"]',
  '[Round "?"]',
  '[White "CarolTest"]',
  '[Black "DaveTest"]',
  '[Result "1/2-1/2"]',
  '[WhiteElo "2220"]',
  '[BlackElo "2205"]',
  '[ECO "D37"]',
  '[TimeControl "900+10"]',
  '',
  '1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Nf3 Be7 5. Bf4 O-O 6. e3 c5 7. dxc5 Bxc5 8. a3 Nc6 1/2-1/2',
  '',
  '[Event "Broken Game"]',
  '[Site "https://lichess.org/bad03"]',
  '[Date "2024.03.12"]',
  '[White "BadWhite"]',
  '[Black "BadBlack"]',
  '[Result "1-0"]',
  '',
  '1. e4 e5 2. Qh5 Ke7 3. Qxe5# 1-0',
  '',
].join('\n');

const ILLEGAL_TEST_PGN = [
  '[Event "Illegal Game"]',
  '[Site "Local"]',
  '[Date "2024.01.01"]',
  '[White "X"]',
  '[Black "Y"]',
  '[Result "*"]',
  '',
  '1. e4 e5 2. Qxe8 *',
  '',
].join('\n');

function registerCc0BytesSource(filename: string, bytes: Uint8Array): DatasetSourceRecord {
  const registry = new DatasetProvenanceRegistry();
  const sha = new StreamingSha256().update(bytes).digestHex();
  return registry.register(
    createSourceRecordFromTemplate('lichess_standard_games', {
      sourceId: `src-${sha.slice(0, 8)}`,
      retrievedAt: '2026-04-01T00:00:00.000Z',
      originalFilename: filename,
      compression: filename.endsWith('.gz') ? 'gzip' : 'none',
      contentFormat: 'pgn',
      compressedBytes: bytes.byteLength,
      sha256: sha,
    }),
  );
}

function createInProcessWorkerBridge() {
  const workerListeners = new Set<(ev: {data: unknown}) => void>();
  const clientListeners = new Set<(ev: {data: unknown}) => void>();

  const workerPort = {
    postMessage(msg: DatasetWorkerEvent) {
      queueMicrotask(() => {
        for (const fn of clientListeners) fn({data: msg});
      });
    },
    addEventListener(_type: 'message', fn: (ev: {data: unknown}) => void) {
      workerListeners.add(fn);
    },
    removeEventListener(_type: 'message', fn: (ev: {data: unknown}) => void) {
      workerListeners.delete(fn);
    },
  };

  const clientEndpoint = {
    postMessage(msg: DatasetWorkerCommand) {
      queueMicrotask(() => {
        for (const fn of workerListeners) fn({data: msg});
      });
    },
    addEventListener(_type: 'message', fn: (ev: {data: unknown}) => void) {
      clientListeners.add(fn);
    },
    removeEventListener(_type: 'message', fn: (ev: {data: unknown}) => void) {
      clientListeners.delete(fn);
    },
    emitInjectedStaleEvent(ev: DatasetWorkerEvent) {
      for (const fn of clientListeners) fn({data: ev});
    },
  };

  return {workerPort, clientEndpoint};
}

function createMockUciTeacherTransport(): UciTransportLike & {readonly isClosed: () => boolean} {
  const lineListeners = new Set<(line: string) => void>();
  const errListeners = new Set<(msg: string) => void>();
  let closed = false;
  let lastBestMove = 'g1f3';

  const emitLine = (line: string) => {
    queueMicrotask(() => {
      for (const fn of lineListeners) fn(line);
    });
  };

  return {
    send(command: string) {
      if (closed) return;
      if (command === 'uci') {
        emitLine('id name Mock Stockfish Teacher 19');
        emitLine('id author T. Romstad');
        emitLine('option name Hash type spin default 16 min 1 max 2048');
        emitLine('uciok');
      } else if (command === 'isready') {
        emitLine('readyok');
      } else if (command.startsWith('position fen ')) {
        const fen = command.slice('position fen '.length).trim();
        const core = FirebrandCore.fromFen(fen, {strict: true});
        const moves = core.getDecodedLegalMoves();
        lastBestMove = moves[0]?.uci ?? '0000';
      } else if (command.startsWith('go ')) {
        emitLine(`info depth 10 seldepth 12 score cp 28 nodes 4200 nps 210000 time 20 pv ${lastBestMove}`);
        emitLine(`bestmove ${lastBestMove}`);
      } else if (command === 'quit') {
        closed = true;
      }
    },
    onLine(fn) {
      lineListeners.add(fn);
      return () => lineListeners.delete(fn);
    },
    onError(fn) {
      errListeners.add(fn);
      return () => errListeners.delete(fn);
    },
    close() {
      closed = true;
    },
    isClosed() {
      return closed;
    },
  };
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('Phase J — Browser Dataset Worker Protocol, Bridge & Checkpointing', () => {
  it('honestly documents browser DOM Worker availability vs in-process Worker runtime harness', () => {
    // In headless Node Vitest, globalThis.Worker is normally undefined.
    expect(typeof attachDatasetWorkerRuntime).toBe('function');
    expect(DATASET_WORKER_PROTOCOL_VERSION).toBe(1);
    expect(['undefined', 'function']).toContain(typeof globalThis.Worker);
  });

  it('validates commands/events and never fabricates indeterminate progress or ETAs', () => {
    const invalidCmd = validateDatasetWorkerCommand({protocolVersion: 99, operationId: 'x'});
    expect(invalidCmd.ok).toBe(false);

    const invalidEv = validateDatasetWorkerEvent({protocolVersion: 1, operationId: 'op-1', type: 'bogus'});
    expect(invalidEv.ok).toBe(false);

    const unknownTotalProgress = buildHonestProgressPayload({
      stage: 'parsing_validating',
      compressedBytesRead: 512,
      decompressedBytesRead: 1024,
      totalInputBytes: null,
      parsedGames: 3,
      validatedGames: 3,
      rejectedGames: 0,
      filteredGames: 3,
      duplicateGames: 0,
      extractedPositions: 12,
      teacherTotalPositions: 0,
      teacherCompletedPositions: 0,
      teacherValidEvaluations: 0,
      teacherFailedEvaluations: 0,
      currentBatch: 1,
      elapsedMs: 120,
    });

    expect(unknownTotalProgress.indeterminate).toBe(true);
    expect(unknownTotalProgress.estimatedRemainingMs).toBeNull();
  });

  it('runs full pipeline inside Worker runtime, rejects stale operationIds, and cleans up isolated teacher adapter', async () => {
    const store = new MemoryDatasetStore();
    const {workerPort, clientEndpoint} = createInProcessWorkerBridge();
    let teacherDisposedCount = 0;

    const runtime = attachDatasetWorkerRuntime(workerPort, {
      store,
      async createTeacherAdapter() {
        const transport = createMockUciTeacherTransport();
        const adapter = createManagedUciAdapter({
          id: 'stockfish-mock-isolated',
          fallbackName: 'Mock Stockfish Teacher 19',
          fallbackVersion: '19.0.2',
          capabilities: {
            maxDepth: true,
            maxNodes: true,
            maxTimeMs: true,
            timeControls: true,
            transpositionTableToggle: true,
            clearTableOption: true,
            multiThreadControl: false,
            uciOptions: true,
            concurrentInstances: true,
            maxSafeDepth: 20,
          },
          transport,
        });
        return {
          adapter,
          binaryOrAssetSha256: 'a'.repeat(64),
          dispose() {
            teacherDisposedCount += 1;
            adapter.dispose();
            transport.close();
          },
        };
      },
    });

    const client = new DatasetWorkerClient(clientEndpoint);
    const bytes = new TextEncoder().encode(SAMPLE_CC0_PGN);
    const source = registerCc0BytesSource('sample.pgn', bytes);

    const observedStages: string[] = [];
    const seenProgressCounts: number[] = [];

    // Inject stale progress from a non-active operationId right after start
    const jobPromise = client.runJob({
      operationId: 'op-live-1',
      datasetId: 'worker-pilot',
      version: '0.1.0',
      source,
      payload: {kind: 'bytes', bytes},
      config: {
        exportScope: 'distributable_unrestricted',
        exportFormats: ['jsonl', 'csv', 'epd'],
        persistToStore: true,
        teacherConfig: {
          enabled: true,
          engineFamily: 'stockfish',
          searchLimits: {mode: 'fixed_depth', depth: 10},
          maxPositions: 2,
          clearHashBetweenPositions: true,
        },
      },
      onStage: (s) => {
        observedStages.push(s);
        clientEndpoint.emitInjectedStaleEvent({
          protocolVersion: 1,
          operationId: 'op-stale-999',
          type: 'progress',
          timestamp: new Date().toISOString(),
          progress: buildHonestProgressPayload({
            stage: 'failed',
            compressedBytesRead: 0,
            decompressedBytesRead: 0,
            totalInputBytes: 999999,
            parsedGames: 999999,
            validatedGames: 0,
            rejectedGames: 0,
            filteredGames: 0,
            duplicateGames: 0,
            extractedPositions: 0,
            teacherTotalPositions: 0,
            teacherCompletedPositions: 0,
            teacherValidEvaluations: 0,
            teacherFailedEvaluations: 0,
            currentBatch: 99,
            elapsedMs: 1,
          }),
        });
      },
      onProgress: (p) => {
        seenProgressCounts.push(p.parsedGames);
      },
    });

    const outcome = await jobPromise;
    expect(outcome.outcome).toBe('completed');
    if (outcome.outcome === 'completed') {
      expect(outcome.result.counts.parsedGames).toBe(3);
      expect(outcome.result.counts.validGames).toBe(3);
      expect(outcome.result.counts.teacherEvaluationsValid).toBe(2);
      expect(outcome.result.roundTripReport.ok).toBe(true);
      expect(outcome.result.persistedPaths).toContain('manifest.json');
      expect(outcome.result.persistedPaths).toContain('teacher_evaluations.jsonl');
    }
    expect(seenProgressCounts.every((c) => c <= 3)).toBe(true);
    expect(observedStages).toContain('teacher_evaluation');
    expect(observedStages).toContain('completed');
    expect(teacherDisposedCount).toBe(1);

    client.dispose();
    runtime.dispose();
  });

  it('cancels active Worker stream genuinely mid-flight and enforces hash/config checkpoint checks on resume', async () => {
    const store = new MemoryDatasetStore();
    const {workerPort, clientEndpoint} = createInProcessWorkerBridge();
    const runtime = attachDatasetWorkerRuntime(workerPort, {store});
    const client = new DatasetWorkerClient(clientEndpoint);

    // Build slow multi-chunk stream of valid games so cancellation happens before completion
    const manyGames = Array.from({length: 60}, (_, idx) =>
      [
        `[Event "Stream Game ${idx + 1}"]`,
        '[Site "https://lichess.org/stream"]',
        '[Date "2024.04.01"]',
        `[White "White${idx + 1}"]`,
        `[Black "Black${idx + 1}"]`,
        '[Result "1-0"]',
        '',
        '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0',
        '',
      ].join('\n'),
    ).join('\n');

    const fullBytes = new TextEncoder().encode(manyGames);
    const source = registerCc0BytesSource('stream.pgn', fullBytes);
    const chunkSize = 200;
    let cursor = 0;

    const slowStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (cursor >= fullBytes.byteLength) {
          controller.close();
          return;
        }
        await new Promise((r) => setTimeout(r, 8));
        const end = Math.min(fullBytes.byteLength, cursor + chunkSize);
        controller.enqueue(fullBytes.subarray(cursor, end));
        cursor = end;
      },
    });

    const checkpoints: DatasetPipelineCheckpoint[] = [];
    let cancelledTriggered = false;

    const cancelOutcome = await client.runJob({
      operationId: 'op-cancel-test',
      datasetId: 'cancel-ds',
      version: '0.1.0',
      source,
      payload: {kind: 'stream', stream: slowStream},
      config: {
        progressIntervalRecords: 2,
        checkpointIntervalRecords: 5,
        persistToStore: false,
      },
      onProgress(p) {
        if (!cancelledTriggered && p.parsedGames >= 5) {
          cancelledTriggered = true;
          client.cancelActive('User clicked cancel');
        }
      },
      onCheckpoint(cp) {
        checkpoints.push(cp);
      },
    });

    expect(cancelOutcome.outcome).toBe('cancelled');
    expect(cursor).toBeLessThan(fullBytes.byteLength);

    const savedCp =
      cancelOutcome.outcome === 'cancelled' && cancelOutcome.checkpoint
        ? cancelOutcome.checkpoint
        : checkpoints[checkpoints.length - 1];
    expect(savedCp).toBeTruthy();

    // Modified source SHA-256 must fail checkpoint compatibility
    const modifiedBytes = new TextEncoder().encode(`${manyGames}\n`);
    const changedSource = registerCc0BytesSource('stream.pgn', modifiedBytes);
    const badSourceCompat = validateCheckpointCompatibility({
      checkpoint: savedCp!,
      datasetId: 'cancel-ds',
      source: changedSource,
      config: {persistToStore: false},
    });
    expect(badSourceCompat.compatible).toBe(false);
    expect(badSourceCompat.issues.some((i) => i.code === 'SOURCE_HASH_MISMATCH')).toBe(true);

    // Modified extraction config must trigger CONFIG_DIGEST_MISMATCH
    const badCfgCompat = validateCheckpointCompatibility({
      checkpoint: savedCp!,
      datasetId: 'cancel-ds',
      source,
      config: {
        extractionConfig: {strategy: 'endgame_focused'},
        persistToStore: false,
      },
    });
    expect(badCfgCompat.compatible).toBe(false);
    expect(badCfgCompat.issues.some((i) => i.code === 'CONFIG_DIGEST_MISMATCH')).toBe(true);

    // Exact config digest matches cleanly
    const goodConfig = {
      progressIntervalRecords: 2,
      checkpointIntervalRecords: 5,
      persistToStore: false,
    };
    expect(computeProcessingConfigDigest(goodConfig)).toBe(savedCp!.configDigestSha256);

    const resumedOutcome = await client.runJob({
      operationId: 'op-resume-test',
      datasetId: 'cancel-ds',
      version: '0.1.0',
      source,
      payload: {kind: 'bytes', bytes: fullBytes},
      config: goodConfig,
      resumeFromCheckpoint: savedCp!,
    });
    expect(resumedOutcome.outcome).toBe('completed');
    if (resumedOutcome.outcome === 'completed') {
      expect(resumedOutcome.result.manifest.counts.importedGames).toBeGreaterThan(0);
    }

    client.dispose();
    runtime.dispose();
  });
});

describe('Phase J — Standalone CLI, Exit Codes, Dry-Run, Streaming Gzip & Bundle Isolation', () => {
  it('supports --help, catches missing commands, and enforces licence & overwrite guards cleanly', async () => {
    const logs: string[] = [];
    const io = {
      stdout: (l: string) => logs.push(l),
      stderr: (l: string) => logs.push(l),
    };

    const helpRes = await runDatasetCli(['--help'], {io});
    expect(helpRes.exitCode).toBe(0);
    expect(logs.join('\n')).toContain('FIREBRAND Dataset Pipeline CLI');

    const emptyRes = await runDatasetCli([], {io});
    expect(emptyRes.exitCode).toBe(1);

    const tmp = makeTempDir('fb-cli-guard-');
    const pgnPath = path.join(tmp, 'sample.pgn');
    fs.writeFileSync(pgnPath, SAMPLE_CC0_PGN, 'utf8');

    // CC-BY-SA-4.0 must be blocked from distributable_unrestricted
    const blockedLic = await runDatasetCli(
      [
        'validate-source',
        '--input',
        pgnPath,
        '--template',
        'lichess_broadcasts',
        '--scope',
        'distributable_unrestricted',
        '--json',
      ],
      {io},
    );
    expect(blockedLic.exitCode).toBe(1);

    // Dry-run writes zero dataset directories
    const storeDir = path.join(tmp, 'store');
    const dryRes = await runDatasetCli(
      [
        'import',
        '--input',
        pgnPath,
        '--store-dir',
        storeDir,
        '--dataset-id',
        'dry-ds',
        '--dataset-version',
        '1.0.0',
        '--template',
        'lichess_standard_games',
        '--dry-run',
        '--json',
      ],
      {io},
    );
    expect(dryRes.exitCode).toBe(0);
    expect(dryRes.report.dryRun).toBe(true);
    expect(fs.existsSync(storeDir)).toBe(false);

    // Real import succeeds
    const imp1 = await runDatasetCli(
      [
        'import',
        '--input',
        pgnPath,
        '--store-dir',
        storeDir,
        '--dataset-id',
        'guard-ds',
        '--dataset-version',
        '1.0.0',
        '--template',
        'lichess_standard_games',
        '--json',
      ],
      {io},
    );
    expect(imp1.exitCode).toBe(0);

    // Second import without --overwrite must be blocked (exitCode 1)
    const impBlocked = await runDatasetCli(
      [
        'import',
        '--input',
        pgnPath,
        '--store-dir',
        storeDir,
        '--dataset-id',
        'guard-ds',
        '--dataset-version',
        '1.0.0',
        '--template',
        'lichess_standard_games',
        '--json',
      ],
      {io},
    );
    expect(impBlocked.exitCode).toBe(1);
    expect(impBlocked.report.errors[0]).toContain('DATASET_OVERWRITE_BLOCKED');
  });

  it('streams a 1,000-game synthetic .pgn.gz archive end-to-end with dedup, split, analytics, export, and verify', async () => {
    const tmp = makeTempDir('fb-cli-stream-');
    const storeDir = path.join(tmp, 'store');
    const exportDir = path.join(tmp, 'export');
    const gzPath = path.join(tmp, 'synthetic_1000.pgn.gz');

    const lines: string[] = [];
    for (let i = 0; i < 1000; i += 1) {
      lines.push(
        `[Event "Synthetic Event ${Math.floor(i / 25)}"]`,
        '[Site "https://lichess.org/synth"]',
        `[Date "${2015 + (i % 9)}.05.${String((i % 28) + 1).padStart(2, '0')}"]`,
        `[White "PlayerA_${i % 40}"]`,
        `[Black "PlayerB_${(i + 7) % 40}"]`,
        `[Result "${i % 3 === 0 ? '1-0' : i % 3 === 1 ? '0-1' : '1/2-1/2'}"]`,
        '[WhiteElo "2100"]',
        '[BlackElo "2080"]',
        `[ECO "${i % 2 === 0 ? 'C50' : 'B20'}"]`,
        '[TimeControl "600+5"]',
        '',
        i % 2 === 0
          ? '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. d3 Nf6 5. Nc3 d6 *'
          : '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 *',
        '',
      );
    }
    // Use valid termination matching game header
    const cleanPgn = lines
      .join('\n')
      .replace(/\[Result "1-0"\]\n([^\n]*\n){4}\n([^\n]+)\*/g, '[Result "1-0"]\n$1$21-0');
    // Actually emit clean matching results per game directly:
    const exactGames = Array.from({length: 1000}, (_, i) => {
      const res = i % 3 === 0 ? '1-0' : i % 3 === 1 ? '0-1' : '1/2-1/2';
      const body =
        i % 2 === 0
          ? `1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. d3 Nf6 5. Nc3 d6 ${res}`
          : `1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 ${res}`;
      return [
        `[Event "Synthetic Event ${Math.floor(i / 25)}"]`,
        '[Site "https://lichess.org/synth"]',
        `[Date "${2015 + (i % 9)}.05.${String((i % 28) + 1).padStart(2, '0')}"]`,
        `[White "PlayerA_${i % 40}"]`,
        `[Black "PlayerB_${(i + 7) % 40}"]`,
        `[Result "${res}"]`,
        '[WhiteElo "2100"]',
        '[BlackElo "2080"]',
        `[ECO "${i % 2 === 0 ? 'C50' : 'B20'}"]`,
        '[TimeControl "600+5"]',
        '',
        body,
        '',
      ].join('\n');
    }).join('\n');
    void cleanPgn;

    fs.writeFileSync(gzPath, gzipSync(Buffer.from(exactGames, 'utf8')));

    const silentIo = {stdout: () => {}, stderr: () => {}};
    const cpPath = path.join(tmp, 'import.cp.json');

    const imp = await runDatasetCli(
      [
        'import',
        '--input',
        gzPath,
        '--store-dir',
        storeDir,
        '--dataset-id',
        'synth-1k',
        '--dataset-version',
        '1.0.0',
        '--template',
        'lichess_standard_games',
        '--max-per-game',
        '3',
        '--checkpoint',
        cpPath,
        '--quiet',
      ],
      {io: silentIo},
    );
    expect(imp.exitCode).toBe(0);
    expect(imp.report.data?.totalStoredGames).toBe(1000);
    expect(imp.report.data?.totalStoredPositions).toBe(3000);
    expect(fs.existsSync(cpPath)).toBe(true);

    const dedup = await runDatasetCli(
      [
        'deduplicate',
        '--store-dir',
        storeDir,
        '--dataset-id',
        'synth-1k',
        '--dataset-version',
        '1.0.0',
        '--quiet',
      ],
      {io: silentIo},
    );
    expect(dedup.exitCode).toBe(0);

    const split = await runDatasetCli(
      [
        'split',
        '--store-dir',
        storeDir,
        '--dataset-id',
        'synth-1k',
        '--dataset-version',
        '1.0.0',
        '--strategy',
        'historical_era_aware',
        '--seed',
        '123',
        '--quiet',
      ],
      {io: silentIo},
    );
    expect(split.exitCode).toBe(0);

    const analytics = await runDatasetCli(
      [
        'analytics',
        '--store-dir',
        storeDir,
        '--dataset-id',
        'synth-1k',
        '--dataset-version',
        '1.0.0',
        '--quiet',
      ],
      {io: silentIo},
    );
    expect(analytics.exitCode).toBe(0);

    const exp = await runDatasetCli(
      [
        'export',
        '--store-dir',
        storeDir,
        '--dataset-id',
        'synth-1k',
        '--dataset-version',
        '1.0.0',
        '--export-dir',
        exportDir,
        '--scope',
        'distributable_unrestricted',
        '--formats',
        'jsonl,pgn,csv,epd',
        '--quiet',
      ],
      {io: silentIo},
    );
    expect(exp.exitCode).toBe(0);

    const ver = await runDatasetCli(['verify', '--export-dir', exportDir, '--quiet'], {
      io: silentIo,
    });
    expect(ver.exitCode).toBe(0);
    expect(fs.existsSync(path.join(exportDir, 'SHA256SUMS.txt'))).toBe(true);
    expect(fs.existsSync(path.join(exportDir, 'README.md'))).toBe(true);
  }, 30_000);

  it('returns exitCode 2 when illegal games are rejected during CLI import and validates Stockfish CLI evaluation', async () => {
    const tmp = makeTempDir('fb-cli-sf-');
    const storeDir = path.join(tmp, 'store');
    const pgnPath = path.join(tmp, 'mixed.pgn');
    fs.writeFileSync(pgnPath, `${SAMPLE_CC0_PGN}\n${ILLEGAL_TEST_PGN}`, 'utf8');

    const silentIo = {stdout: () => {}, stderr: () => {}};
    const imp = await runDatasetCli(
      [
        'import',
        '--input',
        pgnPath,
        '--store-dir',
        storeDir,
        '--dataset-id',
        'sf-cli-test',
        '--dataset-version',
        '1.0.0',
        '--template',
        'lichess_standard_games',
        '--max-per-game',
        '2',
        '--quiet',
      ],
      {io: silentIo},
    );
    // 1 illegal game triggers partial warning exit code 2 without dropping valid games
    expect(imp.exitCode).toBe(2);
    expect(imp.report.data?.totalStoredGames).toBe(3);

    const sf = await runDatasetCli(
      [
        'evaluate-stockfish',
        '--store-dir',
        storeDir,
        '--dataset-id',
        'sf-cli-test',
        '--dataset-version',
        '1.0.0',
        '--max-positions',
        '2',
        '--depth',
        '6',
        '--seed',
        '42',
        '--quiet',
      ],
      {io: silentIo, repoRoot: process.cwd()},
    );
    expect(sf.exitCode).toBe(0);
    expect(sf.report.data?.validCount).toBe(2);
    expect(sf.report.data?.combinedBinarySha256).toMatch(/^[a-f0-9]{64}$/);
  }, 20_000);

  it('maintains strict zero node:* leakage in browser-safe src/chess/dataset/*.ts modules', () => {
    const datasetDir = path.resolve(process.cwd(), 'src/chess/dataset');
    const entries = fs.readdirSync(datasetDir, {withFileTypes: true});
    const browserTsFiles = entries
      .filter((e) => e.isFile() && e.name.endsWith('.ts'))
      .map((e) => path.join(datasetDir, e.name));

    expect(browserTsFiles.length).toBeGreaterThan(15);
    for (const file of browserTsFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `Unexpected node: import in ${path.basename(file)}`).not.toMatch(
        /from\s+['"]node:/,
      );
      expect(content, `Unexpected child_process/fs import in ${path.basename(file)}`).not.toMatch(
        /from\s+['"](?:fs|path|child_process|crypto)['"]/,
      );
    }

    // Verify hash helper imported in test file stays consistent
    expect(createHash('sha256').update('firebrand').digest('hex')).toHaveLength(64);
  });
});
