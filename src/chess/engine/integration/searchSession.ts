/**
 * FIREBRAND Stage 4A — Engine Search Lifecycle & Stale-Result Session Manager.
 *
 * Coordinates:
 * - Isolated Web Worker execution (non-blocking in browser; `worker.terminate()`
 *   provides genuine hard cancellation of synchronous CPU-bound searches)
 * - Direct `FirebrandEngineAdapter` fallback when no worker factory is provided
 * - Monotonic `sessionId` / `revision` tracking for strict stale-result rejection
 * - Explicit lifecycle states: uninitialized, ready, searching, stopped, error
 * - Authoritative `chess.js` legality verification via `validateEngineResult`
 *
 * Zero React, DOM, or browser storage dependencies.
 */

import type {EngineInfo, EngineLifecycleState} from '../engine.types';
import {FirebrandEngineAdapter, type FirebrandEngineAdapterOptions} from './engineAdapter';
import {
  FIREBRAND_ENGINE_INFO,
  type EnginePositionIdentity,
  type FirebrandWorkerEvent,
  type IntegrationProgressHandler,
  type IntegrationSearchRequest,
  type IntegrationSearchResult,
  type MoveAcceptanceResult,
  type ValidatedSearchConfig,
  type WorkerLike,
} from './types';
import {validateEngineResult} from './rulesValidation';
import {
  createPositionIdentity,
  isSamePositionIdentity,
} from './validation';

export interface EngineSearchSessionOptions {
  /** Optional Web Worker factory for non-blocking off-main-thread execution. */
  readonly createWorker?: () => WorkerLike;
  /** Optional adapter options used when running without a worker factory. */
  readonly adapterOptions?: FirebrandEngineAdapterOptions;
  /** Optional initial session identifier (defaults to generated unique id). */
  readonly sessionId?: string;
}

interface PendingSearch {
  readonly requestId: string;
  readonly position: EnginePositionIdentity;
  readonly onProgress?: IntegrationProgressHandler;
  readonly resolve: (result: IntegrationSearchResult) => void;
  settled: boolean;
  cancelled: boolean;
}

let sessionCounter = 0;
function nextSessionId(): string {
  sessionCounter += 1;
  return `fb-session-${sessionCounter}`;
}

export class EngineSearchSession {
  public readonly info: EngineInfo = FIREBRAND_ENGINE_INFO;

  private readonly createWorker: (() => WorkerLike) | undefined;
  private readonly directAdapter: FirebrandEngineAdapter | null;

  private worker: WorkerLike | null = null;
  private onMessageListener: ((event: {data: FirebrandWorkerEvent}) => void) | null = null;
  private onErrorListener: ((event: {message?: string}) => void) | null = null;

  private state: EngineLifecycleState = 'uninitialized';
  private disposed = false;
  private sessionId: string;
  private revision = 0;
  private requestCounter = 0;
  private currentFen: string | null = null;
  private pending: PendingSearch | null = null;
  private directStopFlag = false;
  private directSearchActive = false;

  constructor(options: EngineSearchSessionOptions = {}) {
    this.createWorker = options.createWorker;
    this.directAdapter = options.createWorker
      ? null
      : new FirebrandEngineAdapter(options.adapterOptions);
    this.sessionId = options.sessionId ?? nextSessionId();
  }

  public getState(): EngineLifecycleState {
    return this.state;
  }

  public getSessionId(): string {
    return this.sessionId;
  }

  public getRevision(): number {
    return this.revision;
  }

  public getCurrentPositionIdentity(): EnginePositionIdentity | null {
    if (this.currentFen === null) {
      return null;
    }
    return createPositionIdentity(this.currentFen, this.sessionId, this.revision);
  }

  public isUsingWorker(): boolean {
    return this.createWorker !== undefined;
  }

  private loadedBook: {readonly id: string; readonly name: string; readonly binary: Uint8Array} | null = null;

  public setBook(
    book: {readonly id: string; readonly name: string; readonly binary: Uint8Array} | null,
  ): void {
    this.loadedBook = book;
    if (this.worker) {
      this.worker.postMessage({type: 'setBook', book});
    } else if (this.directAdapter) {
      this.directAdapter.setBook(book);
    }
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) {
      return this.worker;
    }
    if (!this.createWorker) {
      throw new Error('Worker factory is not configured.');
    }

    const worker = this.createWorker();
    const onMessage = (ev: {data: FirebrandWorkerEvent}) => {
      this.handleWorkerEvent(ev.data);
    };
    const onError = (ev: {message?: string}) => {
      const msg = ev.message ?? 'Unexpected engine worker error.';
      this.state = 'error';
      if (this.pending && !this.pending.settled) {
        this.settlePending({
          ok: false,
          requestId: this.pending.requestId,
          position: this.pending.position,
          errorCode: 'worker_error',
          errorMessage: msg,
        });
      }
      this.terminateWorker();
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    this.worker = worker;
    this.onMessageListener = onMessage;
    this.onErrorListener = onError;
    if (this.loadedBook) {
      worker.postMessage({type: 'setBook', book: this.loadedBook});
    }
    return worker;
  }

  private terminateWorker(): void {
    if (!this.worker) {
      return;
    }
    if (this.onMessageListener) {
      this.worker.removeEventListener('message', this.onMessageListener);
    }
    if (this.onErrorListener) {
      this.worker.removeEventListener('error', this.onErrorListener);
    }
    this.worker.terminate();
    this.worker = null;
    this.onMessageListener = null;
    this.onErrorListener = null;
  }

  private settlePending(result: IntegrationSearchResult): void {
    const active = this.pending;
    if (!active || active.settled) {
      return;
    }
    active.settled = true;
    this.pending = null;
    active.resolve(result);
  }

  private handleWorkerEvent(event: FirebrandWorkerEvent): void {
    switch (event.type) {
      case 'ready': {
        if (!this.disposed && this.state !== 'searching') {
          this.state = 'ready';
        }
        return;
      }

      case 'state': {
        if (!this.disposed) {
          this.state = event.state;
        }
        return;
      }

      case 'progress': {
        const active = this.pending;
        if (
          !active ||
          active.settled ||
          active.cancelled ||
          event.event.requestId !== active.requestId ||
          !isSamePositionIdentity(active.position, event.event.position)
        ) {
          return;
        }
        active.onProgress?.(event.event);
        return;
      }

      case 'result': {
        const active = this.pending;
        if (!active || active.settled) {
          return;
        }
        // Reject out-of-order / stale worker responses strictly
        if (
          event.result.requestId !== active.requestId ||
          !isSamePositionIdentity(active.position, event.result.position)
        ) {
          return;
        }

        // Also reject if the session moved on before the message arrived
        const currentPos = this.getCurrentPositionIdentity();
        if (
          active.cancelled ||
          !currentPos ||
          !isSamePositionIdentity(currentPos, event.result.position)
        ) {
          this.settlePending({
            ok: false,
            requestId: active.requestId,
            position: active.position,
            errorCode: active.cancelled ? 'cancelled' : 'stale_result',
            errorMessage: active.cancelled
              ? 'Search was cancelled.'
              : 'Engine result was discarded because the position changed.',
          });
          return;
        }

        this.settlePending(event.result);
        return;
      }

      case 'error': {
        const active = this.pending;
        if (active && !active.settled) {
          if (!event.requestId || event.requestId === active.requestId) {
            this.state = 'error';
            this.settlePending({
              ok: false,
              requestId: active.requestId,
              position: active.position,
              errorCode: 'worker_error',
              errorMessage: event.message,
            });
          }
        }
        return;
      }
    }
  }

  public async initialize(): Promise<void> {
    if (this.disposed) {
      throw new Error('Cannot initialize a disposed EngineSearchSession.');
    }
    if (this.createWorker) {
      const worker = this.ensureWorker();
      worker.postMessage({type: 'init'});
    }
    this.state = 'ready';
  }

  /**
   * Notify the session that the authoritative game position changed.
   * Increments the revision counter and hard-cancels any in-flight search so
   * obsolete responses are strictly rejected.
   */
  public notifyPositionChanged(fen: string): EnginePositionIdentity {
    this.cancelInFlight('stale_result', 'Position changed during active search.');
    this.currentFen = fen.trim();
    this.revision += 1;
    return createPositionIdentity(this.currentFen, this.sessionId, this.revision);
  }

  /**
   * Notify the session that a new game has started.
   * Hard-cancels any active search, rotates `sessionId`, resets `revision`,
   * and clears engine transposition/ordering state.
   */
  public notifyNewGame(startingFen: string): EnginePositionIdentity {
    this.cancelInFlight('cancelled', 'New game started during active search.');
    this.sessionId = nextSessionId();
    this.revision = 0;
    this.currentFen = startingFen.trim();
    if (this.directAdapter) {
      this.directAdapter.reset();
    } else if (this.worker) {
      this.worker.postMessage({type: 'reset'});
    }
    if (!this.disposed) {
      this.state = 'ready';
    }
    return createPositionIdentity(this.currentFen, this.sessionId, this.revision);
  }

  private cancelInFlight(
    errorCode: 'cancelled' | 'stale_result',
    message: string,
  ): void {
    const active = this.pending;
    if ((!active || active.settled) && !this.directSearchActive) {
      return;
    }
    this.directStopFlag = true;
    if (active && !active.settled) {
      active.cancelled = true;
    }

    if (this.worker && active && !active.settled) {
      // Terminating the busy worker is required to genuinely interrupt a
      // synchronous CPU-bound search in browsers. A clean worker is respawned
      // lazily on the next search.
      this.worker.postMessage({type: 'stop', requestId: active.requestId});
      this.terminateWorker();
    }

    if (active && !active.settled) {
      this.settlePending({
        ok: false,
        requestId: active.requestId,
        position: active.position,
        errorCode,
        errorMessage: message,
      });
    }

    if (!this.disposed) {
      this.state = 'stopped';
    }
  }

  public stopSearch(): void {
    this.cancelInFlight('cancelled', 'Search stopped by caller.');
  }

  /**
   * Start a new search for `fen`. Cancels any prior in-flight search first.
   * Returned promise always resolves cleanly with a structured result and
   * never throws for invalid FENs, bad configs, or cancellation.
   */
  public startSearch(params: {
    readonly fen: string;
    readonly historyFens?: readonly string[];
    readonly config?: ValidatedSearchConfig;
    readonly onProgress?: IntegrationProgressHandler;
  }): Promise<IntegrationSearchResult> {
    const normalizedFen = params.fen.trim();

    if (this.disposed) {
      this.requestCounter += 1;
      const position = createPositionIdentity(
        normalizedFen,
        this.sessionId,
        this.revision,
      );
      return Promise.resolve({
        ok: false,
        requestId: `req-${this.requestCounter}`,
        position,
        errorCode: 'disposed',
        errorMessage: 'EngineSearchSession has been disposed.',
      });
    }

    // Cancel any existing search and advance position identity cleanly
    this.cancelInFlight('cancelled', 'Superseded by a newer search request.');
    this.currentFen = normalizedFen;
    this.revision += 1;
    this.requestCounter += 1;

    const requestId = `req-${this.requestCounter}`;
    const position = createPositionIdentity(
      normalizedFen,
      this.sessionId,
      this.revision,
    );

    const request: IntegrationSearchRequest = {
      requestId,
      position,
      historyFens: params.historyFens,
      config: params.config,
    };

    if (this.createWorker) {
      return new Promise<IntegrationSearchResult>((resolve) => {
        this.pending = {
          requestId,
          position,
          onProgress: params.onProgress,
          resolve,
          settled: false,
          cancelled: false,
        };
        this.state = 'searching';
        try {
          const worker = this.ensureWorker();
          worker.postMessage({type: 'search', request});
        } catch (error) {
          this.state = 'error';
          this.settlePending({
            ok: false,
            requestId,
            position,
            errorCode: 'worker_error',
            errorMessage:
              error instanceof Error
                ? error.message
                : 'Failed to launch engine worker.',
          });
        }
      });
    }

    // Direct synchronous fallback (used in tests or non-worker environments)
    const adapter = this.directAdapter!;
    this.directStopFlag = false;
    this.directSearchActive = true;
    this.state = 'searching';

    let result: IntegrationSearchResult;
    try {
      result = adapter.search(request, {
        shouldStop: () => this.directStopFlag,
        onProgress: params.onProgress,
      });
    } finally {
      this.directSearchActive = false;
    }

    const currentPos = this.getCurrentPositionIdentity();
    if (
      this.directStopFlag ||
      !currentPos ||
      !isSamePositionIdentity(currentPos, position)
    ) {
      this.state = 'stopped';
      return Promise.resolve({
        ok: false,
        requestId,
        position,
        errorCode: this.directStopFlag ? 'cancelled' : 'stale_result',
        errorMessage: this.directStopFlag
          ? 'Search was cancelled.'
          : 'Position changed before search completed.',
      });
    }

    this.state =
      !result.ok && result.errorCode === 'search_failed' ? 'error' : 'ready';
    return Promise.resolve(result);
  }

  /**
   * Verify a search result against BOTH this session's current position identity
   * AND the authoritative `chess.js` rules adapter (`ChessGame`).
   */
  public validateResultForCurrentPosition(
    result: IntegrationSearchResult,
  ): MoveAcceptanceResult {
    const current = this.getCurrentPositionIdentity();
    if (!current) {
      return {
        accepted: false,
        reason: 'stale_result',
        message: 'No active session position is set.',
      };
    }
    return validateEngineResult(result, current);
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.cancelInFlight('cancelled', 'EngineSearchSession disposed.');
    this.terminateWorker();
    this.directAdapter?.reset();
    this.disposed = true;
    this.state = 'stopped';
  }
}

/**
 * Convenience factory creating a browser Web Worker-backed session using Vite's
 * standard module worker bundling. Must only be called in environments that
 * support `Worker`.
 */
export function createBrowserEngineSession(): EngineSearchSession {
  return new EngineSearchSession({
    createWorker: () =>
      new Worker(new URL('./engine.worker.ts', import.meta.url), {
        type: 'module',
      }) as unknown as WorkerLike,
  });
}
