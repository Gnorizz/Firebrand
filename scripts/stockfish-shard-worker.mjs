/**
 * FIREBRAND — Worker Thread Runner for Genuine Bundled Stockfish 19.0.2 Lite WASM.
 */

import fs from 'node:fs';
import {parentPort, workerData} from 'node:worker_threads';
import {createBundledStockfishNodeTransport} from '../src/chess/dataset/node/uciProcessAdapter.ts';
import {acquireTeacherEvaluations} from '../src/chess/dataset/teacherEvaluation.ts';
import {createManagedUciAdapter} from '../src/chess/engineManager/uciWorkerRuntime.ts';

async function main() {
  const {
    workerId,
    inputShardPath,
    outputJsonlPath,
    checkpointPath,
    depth,
    hashMb,
    runId,
    checkpointInterval,
    repoRoot,
  } = workerData;

  const positions = fs
    .readFileSync(inputShardPath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

  let resumeCp = undefined;
  if (fs.existsSync(checkpointPath)) {
    resumeCp = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
  }

  const outMode = resumeCp ? 'a' : 'w';
  const outFd = fs.openSync(outputJsonlPath, outMode);

  const bundled = createBundledStockfishNodeTransport({repoRoot});
  const adapter = createManagedUciAdapter({
    id: 'stockfish-19-lite-wasm',
    fallbackName: 'Stockfish 19 Lite WASM',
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
    transport: bundled.transport,
    initTimeoutMs: 20_000,
    readyTimeoutMs: 20_000,
  });

  try {
    const res = await acquireTeacherEvaluations({
      positions,
      adapter,
      engineFamily: 'stockfish',
      binaryOrAssetSha256: bundled.combinedSha256,
      requestedOptions: {Hash: hashMb},
      strictOptionValidation: false,
      searchLimits: {mode: 'fixed_depth', depth},
      maxAttempts: 1,
      clearHashBetweenPositions: true,
      runId,
      resumeFromCheckpoint: resumeCp,
      checkpointInterval: checkpointInterval ?? 100,
      onEvaluation(rec) {
        fs.writeSync(outFd, `${JSON.stringify(rec)}\n`);
      },
      onCheckpoint(cp) {
        const tmp = `${checkpointPath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(cp));
        fs.renameSync(tmp, checkpointPath);
      },
      onProgress(tp) {
        if (tp.completedPositions % 250 === 0 || tp.phase === 'completed') {
          parentPort?.postMessage({
            type: 'progress',
            workerId,
            depth,
            completed: tp.completedPositions,
            total: tp.totalPositions,
            valid: tp.validEvaluations,
            failed: tp.failedEvaluations,
            elapsedMs: tp.elapsedMs,
          });
        }
      },
    });

    parentPort?.postMessage({
      type: 'done',
      workerId,
      depth,
      status: res.status,
      evaluated: res.records.length,
      validCount: res.validCount,
      failedCount: res.failedCount,
      skippedFromCheckpoint: res.skippedFromCheckpoint,
      elapsedMs: res.elapsedMs,
      combinedSha256: bundled.combinedSha256,
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    });
  } finally {
    fs.closeSync(outFd);
    adapter.dispose();
    bundled.transport.close();
  }
}

main().catch((err) => {
  parentPort?.postMessage({
    type: 'error',
    workerId: workerData?.workerId,
    error: err instanceof Error ? err.stack ?? err.message : String(err),
  });
  process.exitCode = 1;
});
