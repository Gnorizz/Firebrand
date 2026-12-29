/**
 * FIREBRAND Stage 8 — Standalone UCI CLI Executable Entrypoint.
 *
 * Dual-mode (`isMainThread`) single-file entrypoint for both:
 * - Node.js ESM bundle (`dist-standalone/firebrand-uci.mjs`)
 * - Compiled native single-file executables (`bun build --compile`)
 *
 * Architecture:
 * - Main thread: reads UCI commands from stdin, routes responses exclusively
 *   to stdout, routes all diagnostics/errors exclusively to stderr.
 * - Worker thread: executes Stage 3 `FirebrandSearchEngine` searches while
 *   polling a lock-free `SharedArrayBuffer` cancellation generation counter
 *   via `Atomics.load`, guaranteeing immediate non-blocking `stop` and `quit`
 *   even during `go infinite`.
 *
 * Zero dependencies on React, browser APIs, chess.js, network, API keys, or
 * external chess engines.
 */

import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {
  FirebrandSearchEngine,
  type SearchIterationProgress,
  type SearchResult,
} from '../engine/search';
import {
  DEFAULT_STANDALONE_OPTIONS,
  hashMbToSizeBits,
  type StandaloneEngineOptions,
} from './standaloneConstants';
import {
  UciEngineServer,
  type StandaloneSearchBackend,
  type StandaloneSearchRequest,
} from './uciEngineServer';

type WorkerInboundMessage =
  | {readonly type: 'configure'; readonly options: StandaloneEngineOptions}
  | {readonly type: 'clearHash'}
  | {readonly type: 'newGame'}
  | {readonly type: 'search'; readonly request: StandaloneSearchRequest};

type WorkerOutboundMessage =
  | {readonly type: 'info'; readonly searchId: number; readonly progress: SearchIterationProgress}
  | {readonly type: 'done'; readonly searchId: number; readonly result: SearchResult}
  | {readonly type: 'error'; readonly searchId: number; readonly message: string};

interface WorkerInitData {
  readonly stopBuffer: SharedArrayBuffer;
}

class ThreadedSearchBackend implements StandaloneSearchBackend {
  private readonly worker: Worker;
  private readonly stopFlag: Int32Array;
  private readonly pending = new Map<
    number,
    {
      onInfo: (progress: SearchIterationProgress) => void;
      onDone: (result: SearchResult) => void;
      onError: (message: string) => void;
    }
  >();
  private disposed = false;

  constructor(writeDebug: (line: string) => void) {
    const stopBuffer = new SharedArrayBuffer(4);
    this.stopFlag = new Int32Array(stopBuffer);

    const isBun = typeof (globalThis as {Bun?: unknown}).Bun !== 'undefined';
    const workerTarget = isBun
      ? new URL(import.meta.url).pathname
      : fileURLToPath(import.meta.url);

    this.worker = new Worker(workerTarget, {
      workerData: {stopBuffer} satisfies WorkerInitData,
    });

    this.worker.on('message', (msg: WorkerOutboundMessage) => {
      const handler = this.pending.get(msg.searchId);
      if (!handler) return;

      if (msg.type === 'info') {
        handler.onInfo(msg.progress);
      } else if (msg.type === 'done') {
        this.pending.delete(msg.searchId);
        handler.onDone(msg.result);
      } else if (msg.type === 'error') {
        this.pending.delete(msg.searchId);
        handler.onError(msg.message);
      }
    });

    this.worker.on('error', (error: Error) => {
      writeDebug(`[FIREBRAND] Search worker error: ${error.message}`);
      for (const [, handler] of this.pending) {
        handler.onError(error.message);
      }
      this.pending.clear();
    });

    this.worker.on('exit', (code: number) => {
      if (!this.disposed && code !== 0) {
        writeDebug(`[FIREBRAND] Search worker exited unexpectedly with code ${code}.`);
      }
    });
  }

  public configure(options: StandaloneEngineOptions): void {
    if (this.disposed) return;
    this.worker.postMessage({type: 'configure', options} satisfies WorkerInboundMessage);
  }

  public clearHash(): void {
    if (this.disposed) return;
    this.worker.postMessage({type: 'clearHash'} satisfies WorkerInboundMessage);
  }

  public newGame(): void {
    if (this.disposed) return;
    this.worker.postMessage({type: 'newGame'} satisfies WorkerInboundMessage);
  }

  public startSearch(
    request: StandaloneSearchRequest,
    callbacks: {
      onInfo: (progress: SearchIterationProgress) => void;
      onDone: (result: SearchResult) => void;
      onError: (message: string) => void;
    },
  ): void {
    if (this.disposed) {
      callbacks.onError('Engine backend has been disposed.');
      return;
    }
    this.pending.set(request.searchId, callbacks);
    this.worker.postMessage({type: 'search', request} satisfies WorkerInboundMessage);
  }

  public stopSearch(searchId: number): void {
    // Monotonic cancellation ID avoids races between rapid stop + go sequences.
    const current = Atomics.load(this.stopFlag, 0);
    if (searchId > current) {
      Atomics.store(this.stopFlag, 0, searchId);
    }
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    Atomics.store(this.stopFlag, 0, 0x7fffffff);
    this.pending.clear();
    await this.worker.terminate();
  }
}

function runWorkerThread(): void {
  const init = workerData as WorkerInitData;
  const stopFlag = new Int32Array(init.stopBuffer);
  let currentSizeBits = hashMbToSizeBits(DEFAULT_STANDALONE_OPTIONS.hashMb);
  let engine = new FirebrandSearchEngine(currentSizeBits);

  parentPort?.on('message', (msg: WorkerInboundMessage) => {
    switch (msg.type) {
      case 'configure': {
        const nextBits = hashMbToSizeBits(msg.options.hashMb);
        if (nextBits !== currentSizeBits) {
          currentSizeBits = nextBits;
          engine = new FirebrandSearchEngine(nextBits);
        }
        return;
      }

      case 'clearHash':
      case 'newGame': {
        engine.clearState();
        return;
      }

      case 'search': {
        const {searchId, fen, historyFens, limits, useTranspositionTable} = msg.request;
        try {
          const result = engine.searchFen(fen, {
            limits,
            historyFens,
            useTranspositionTable,
            shouldStop: () => Atomics.load(stopFlag, 0) >= searchId,
            onIterationComplete: (progress) => {
              parentPort?.postMessage({
                type: 'info',
                searchId,
                progress,
              } satisfies WorkerOutboundMessage);
            },
          });
          parentPort?.postMessage({
            type: 'done',
            searchId,
            result,
          } satisfies WorkerOutboundMessage);
        } catch (error) {
          parentPort?.postMessage({
            type: 'error',
            searchId,
            message: error instanceof Error ? error.message : 'Search failed unexpectedly.',
          } satisfies WorkerOutboundMessage);
        }
        return;
      }
    }
  });
}

function runMainThread(): void {
  const writeLine = (line: string): void => {
    try {
      process.stdout.write(`${line}\n`);
    } catch {
      // Ignore broken stdout pipe during GUI disconnect.
    }
  };

  const writeDebug = (line: string): void => {
    try {
      process.stderr.write(`${line}\n`);
    } catch {
      // Ignore stderr write errors.
    }
  };

  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') {
      process.exit(0);
    }
  });

  const backend = new ThreadedSearchBackend(writeDebug);
  let exited = false;

  const exitCleanly = (code: number): void => {
    if (exited) return;
    exited = true;
    process.exit(code);
  };

  const server = new UciEngineServer(backend, {
    writeLine,
    writeDebug,
    onQuit: exitCleanly,
    loadBookFile: (filePath: string): Uint8Array | null => {
      const buf = fs.readFileSync(filePath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    },
  });

  let remainder = '';
  process.stdin.setEncoding('utf8');

  process.stdin.on('data', (chunk: string) => {
    remainder += chunk;
    let nlIdx = remainder.indexOf('\n');
    while (nlIdx !== -1) {
      const line = remainder.slice(0, nlIdx).replace(/\r$/, '');
      remainder = remainder.slice(nlIdx + 1);
      server.handleCommand(line);
      nlIdx = remainder.indexOf('\n');
    }
  });

  process.stdin.on('end', () => {
    if (remainder.trim().length > 0) {
      server.handleCommand(remainder.replace(/\r$/, ''));
      remainder = '';
    }
    server.handleCommand('quit');
  });

  process.on('SIGINT', () => server.handleCommand('quit'));
  process.on('SIGTERM', () => server.handleCommand('quit'));
}

if (isMainThread) {
  runMainThread();
} else {
  runWorkerThread();
}
