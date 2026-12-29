/**
 * FIREBRAND Stage 5 — External UCI Engine Adapter & Transport Abstraction.
 *
 * Implements the unified `ArenaEngineInstance` contract over any line-based
 * UCI transport (e.g., a Web Worker running a compliant UCI engine in future
 * Stage 7 bundles, or deterministic UCI protocol transcripts in automated tests).
 *
 * Strictly zero fake responses: if no live UCI transport responds within
 * timeouts or reports an error, the adapter surfaces real protocol/worker
 * errors honestly.
 */

import {isStartingFen} from '../../notation/FenService';
import type {
  ArenaEngineInstance,
  ArenaEngineSearchRequest,
  ArenaEngineSearchResponse,
  EngineCapability,
  EngineIdentity,
} from '../arenaTypes';
import {
  formatUciCommandInit,
  formatUciCommandIsReady,
  formatUciCommandNewGame,
  formatUciCommandQuit,
  formatUciCommandStop,
  formatUciGo,
  formatUciPosition,
  formatUciSetOption,
  parseUciLine,
  type UciInfoLine,
  type UciOptionDefinition,
} from './uciProtocol';

export interface UciTransportLike {
  send(command: string): void;
  onLine(listener: (line: string) => void): () => void;
  onError(listener: (message: string) => void): () => void;
  close(): void;
}

export interface UciEngineAdapterOptions {
  readonly id: string;
  readonly fallbackName: string;
  readonly fallbackVersion: string;
  readonly transport: UciTransportLike;
  readonly capabilities?: Partial<EngineCapability>;
  readonly initialOptions?: Readonly<Record<string, string | number | boolean>>;
  readonly initTimeoutMs?: number;
  readonly readyTimeoutMs?: number;
  readonly searchGraceMs?: number;
}

const DEFAULT_UCI_CAPABILITIES: EngineCapability = {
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
};

export class UciEngineAdapter implements ArenaEngineInstance {
  public identity: EngineIdentity;
  public readonly capabilities: EngineCapability;

  private readonly transport: UciTransportLike;
  private readonly initialOptions: Readonly<Record<string, string | number | boolean>>;
  private readonly initTimeoutMs: number;
  private readonly readyTimeoutMs: number;
  private readonly searchGraceMs: number;

  private discoveredOptions = new Map<string, UciOptionDefinition>();
  private recentInfoStrings: string[] = [];
  private initialized = false;
  private disposed = false;

  private unsubLine: (() => void) | null = null;
  private unsubError: (() => void) | null = null;

  private pendingUciOk: {resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout>} | null = null;
  private pendingReadyOk: {resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout>} | null = null;
  private activeSearchRequestId: string | null = null;
  private cancelledSearchRequestId: string | null = null;
  private pendingStoppedBestmoves = 0;
  private pendingSearch: {
    request: ArenaEngineSearchRequest;
    latestInfo: UciInfoLine | null;
    startedAtMs: number;
    cancelled: boolean;
    resolve: (res: ArenaEngineSearchResponse) => void;
    timer: ReturnType<typeof setTimeout> | null;
  } | null = null;

  constructor(options: UciEngineAdapterOptions) {
    this.identity = {
      id: options.id,
      name: options.fallbackName,
      author: 'External UCI',
      version: options.fallbackVersion,
      kind: 'uci_external',
      protocol: 'uci',
    };
    this.capabilities = {
      ...DEFAULT_UCI_CAPABILITIES,
      ...options.capabilities,
    };
    this.transport = options.transport;
    this.initialOptions = options.initialOptions ?? {};
    this.initTimeoutMs = options.initTimeoutMs ?? 5000;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 5000;
    this.searchGraceMs = options.searchGraceMs ?? 5000;

    this.unsubLine = this.transport.onLine((line) => this.handleLine(line));
    this.unsubError = this.transport.onError((msg) => this.handleTransportError(msg));
  }

  public getDiscoveredOptions(): readonly UciOptionDefinition[] {
    return Array.from(this.discoveredOptions.values());
  }

  private formatDiagnosticSuffix(): string {
    if (this.recentInfoStrings.length === 0) return '';
    return ` Engine info: ${this.recentInfoStrings.slice(-3).join(' | ')}`;
  }

  private rejectPendingHandshakes(err: Error): void {
    if (this.pendingUciOk) {
      clearTimeout(this.pendingUciOk.timer);
      const pending = this.pendingUciOk;
      this.pendingUciOk = null;
      pending.reject(err);
    }
    if (this.pendingReadyOk) {
      clearTimeout(this.pendingReadyOk.timer);
      const pending = this.pendingReadyOk;
      this.pendingReadyOk = null;
      pending.reject(err);
    }
  }

  private handleTransportError(message: string): void {
    const err = new Error(
      `${message || 'UCI transport error.'}${this.formatDiagnosticSuffix()}`,
    );
    this.rejectPendingHandshakes(err);
    if (this.pendingSearch) {
      if (this.pendingSearch.timer) clearTimeout(this.pendingSearch.timer);
      const active = this.pendingSearch;
      this.pendingSearch = null;
      this.activeSearchRequestId = null;
      active.resolve({
        ok: false,
        requestId: active.request.requestId,
        failureKind: 'worker_error',
        errorMessage: err.message,
      });
    }
  }

  private handleLine(rawLine: string): void {
    const parsed = parseUciLine(rawLine);
    switch (parsed.kind) {
      case 'id': {
        if (parsed.field === 'name') {
          this.identity = {...this.identity, name: parsed.value};
        } else {
          this.identity = {...this.identity, author: parsed.value};
        }
        return;
      }

      case 'option': {
        this.discoveredOptions.set(parsed.option.name, parsed.option);
        return;
      }

      case 'uciok': {
        if (this.pendingUciOk) {
          clearTimeout(this.pendingUciOk.timer);
          const pending = this.pendingUciOk;
          this.pendingUciOk = null;
          pending.resolve();
        }
        return;
      }

      case 'readyok': {
        if (this.pendingReadyOk) {
          clearTimeout(this.pendingReadyOk.timer);
          const pending = this.pendingReadyOk;
          this.pendingReadyOk = null;
          pending.resolve();
        }
        return;
      }

      case 'info': {
        if (parsed.info.stringMessage) {
          this.recentInfoStrings.push(parsed.info.stringMessage);
          if (this.recentInfoStrings.length > 8) {
            this.recentInfoStrings.shift();
          }
        }
        const active = this.pendingSearch;
        if (!active || active.cancelled) return;
        const prev = active.latestInfo;
        const p = parsed.info;
        const nextInfo: UciInfoLine = {
          depth: p.depth ?? prev?.depth,
          selectiveDepth: p.selectiveDepth ?? prev?.selectiveDepth,
          multipv: p.multipv ?? prev?.multipv,
          score: p.score ?? prev?.score,
          nodes: p.nodes ?? prev?.nodes,
          nps: p.nps ?? prev?.nps,
          timeMs: p.timeMs ?? prev?.timeMs,
          hashfullPerMille: p.hashfullPerMille ?? prev?.hashfullPerMille,
          pvUci: p.pvUci ?? prev?.pvUci,
          currmove: p.currmove ?? prev?.currmove,
          stringMessage: p.stringMessage ?? prev?.stringMessage,
        };
        active.latestInfo = nextInfo;
        if (active.request.onProgress && nextInfo.depth !== undefined) {
          const elapsedMs = nextInfo.timeMs ?? Math.max(0, Date.now() - active.startedAtMs);
          const nodes = nextInfo.nodes ?? 0;
          const nps =
            nextInfo.nps ??
            (elapsedMs > 0 ? Math.round((nodes * 1000) / elapsedMs) : 0);
          active.request.onProgress({
            depth: nextInfo.depth,
            selectiveDepth: nextInfo.selectiveDepth,
            nodes,
            qNodes: 0,
            totalNodes: nodes,
            elapsedMs,
            nodesPerSecond: nps,
            score: nextInfo.score ?? null,
            pvUci: nextInfo.pvUci ?? [],
            status: 'searching',
            ttHits: 0,
            ttCutoffs: 0,
            ttStores: 0,
            ttCollisions: 0,
          });
        }
        return;
      }

      case 'bestmove': {
        if (this.pendingStoppedBestmoves > 0) {
          this.pendingStoppedBestmoves -= 1;
          return;
        }
        const active = this.pendingSearch;
        if (!active) return;
        if (active.timer) clearTimeout(active.timer);
        this.pendingSearch = null;
        this.activeSearchRequestId = null;

        if (active.cancelled) {
          active.resolve({
            ok: false,
            requestId: active.request.requestId,
            failureKind: 'cancelled',
            errorMessage: 'UCI search was stopped.',
          });
          return;
        }

        const info = active.latestInfo;
        const elapsedMs = info?.timeMs ?? Math.max(0, Date.now() - active.startedAtMs);
        const nodes = info?.nodes ?? 0;
        const nps =
          info?.nps ?? (elapsedMs > 0 ? Math.round((nodes * 1000) / elapsedMs) : 0);

        active.resolve({
          ok: true,
          requestId: active.request.requestId,
          bestMoveUci: parsed.bestMoveUci,
          ponderMoveUci: parsed.ponderMoveUci,
          isTerminal: parsed.bestMoveUci === null,
          isAutomaticDraw: false,
          telemetry: {
            depth: info?.depth ?? 0,
            selectiveDepth: info?.selectiveDepth,
            nodes,
            qNodes: 0,
            totalNodes: nodes,
            elapsedMs,
            nodesPerSecond: nps,
            score: info?.score ?? null,
            pvUci: info?.pvUci ?? (parsed.bestMoveUci ? [parsed.bestMoveUci] : []),
            status: parsed.bestMoveUci ? 'completed' : 'no_legal_moves',
            ttHits: 0,
            ttCutoffs: 0,
            ttStores: 0,
            ttCollisions: 0,
          },
        });
        return;
      }

      default:
        return;
    }
  }

  private waitForUciOk(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingUciOk) {
          this.pendingUciOk = null;
          reject(
            new Error(
              `UCI initialization timed out after ${this.initTimeoutMs}ms.${this.formatDiagnosticSuffix()}`,
            ),
          );
        }
      }, this.initTimeoutMs);
      this.pendingUciOk = {resolve, reject, timer};
      try {
        this.transport.send(formatUciCommandInit());
      } catch (err) {
        if (this.pendingUciOk) {
          clearTimeout(this.pendingUciOk.timer);
          this.pendingUciOk = null;
        }
        reject(
          err instanceof Error
            ? err
            : new Error('Failed to send "uci" command over transport.'),
        );
      }
    });
  }

  public waitForReady(): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingReadyOk) {
          this.pendingReadyOk = null;
          reject(
            new Error(
              `UCI readiness check timed out after ${this.readyTimeoutMs}ms.${this.formatDiagnosticSuffix()}`,
            ),
          );
        }
      }, this.readyTimeoutMs);
      this.pendingReadyOk = {resolve, reject, timer};
      try {
        this.transport.send(formatUciCommandIsReady());
      } catch (err) {
        if (this.pendingReadyOk) {
          clearTimeout(this.pendingReadyOk.timer);
          this.pendingReadyOk = null;
        }
        reject(
          err instanceof Error
            ? err
            : new Error('Failed to send "isready" command over transport.'),
        );
      }
    });
  }

  public setOption(name: string, value?: string | number | boolean): void {
    if (this.disposed) return;
    this.transport.send(formatUciSetOption(name, value));
  }

  public async initialize(): Promise<void> {
    if (this.disposed) {
      throw new Error('Cannot initialize a disposed UCI adapter.');
    }
    if (this.initialized) return;

    await this.waitForUciOk();
    for (const [optName, optValue] of Object.entries(this.initialOptions)) {
      this.setOption(optName, optValue);
    }
    await this.waitForReady();
    this.initialized = true;
  }

  public async notifyNewGame(_startingFen: string): Promise<void> {
    if (this.disposed) return;
    if (!this.initialized) {
      await this.initialize();
    }
    this.transport.send(formatUciCommandNewGame());
    await this.waitForReady();
  }

  public async search(request: ArenaEngineSearchRequest): Promise<ArenaEngineSearchResponse> {
    if (this.disposed) {
      return {
        ok: false,
        requestId: request.requestId,
        failureKind: 'cancelled',
        errorMessage: 'UCI adapter has been disposed.',
      };
    }

    this.activeSearchRequestId = request.requestId;
    this.cancelledSearchRequestId = null;

    try {
      if (!this.initialized) {
        await this.initialize();
      }
      await this.waitForReady();
    } catch (error) {
      if (this.activeSearchRequestId === request.requestId) {
        this.activeSearchRequestId = null;
      }
      return {
        ok: false,
        requestId: request.requestId,
        failureKind: 'protocol_error',
        errorMessage:
          error instanceof Error ? error.message : 'UCI engine failed readiness check.',
      };
    }

    if (this.disposed || this.cancelledSearchRequestId === request.requestId) {
      if (this.activeSearchRequestId === request.requestId) {
        this.activeSearchRequestId = null;
      }
      return {
        ok: false,
        requestId: request.requestId,
        failureKind: 'cancelled',
        errorMessage: 'UCI search was cancelled.',
      };
    }

    return new Promise<ArenaEngineSearchResponse>((resolve) => {
      const budgetMs =
        request.config.maxTimeMs ??
        (request.clock
          ? request.clock.sideToMove === 'w'
            ? request.clock.whiteTimeMs
            : request.clock.blackTimeMs
          : 15_000);
      const timeoutMs = budgetMs + this.searchGraceMs;

      const timer = setTimeout(() => {
        const active = this.pendingSearch;
        if (!active || active.request.requestId !== request.requestId) return;
        this.pendingSearch = null;
        this.activeSearchRequestId = null;
        this.pendingStoppedBestmoves += 1;
        try {
          this.transport.send(formatUciCommandStop());
        } catch {
          // Ignore send failures on timeout.
        }
        active.resolve({
          ok: false,
          requestId: request.requestId,
          failureKind: 'timeout',
          errorMessage: `UCI engine did not respond with bestmove within ${timeoutMs}ms.${this.formatDiagnosticSuffix()}`,
        });
      }, timeoutMs);

      this.pendingSearch = {
        request,
        latestInfo: null,
        startedAtMs: Date.now(),
        cancelled: false,
        resolve,
        timer,
      };

      const positionCmd = formatUciPosition({
        startingFen: request.startingFen,
        movesUci: request.movesUci,
        isStandardStart: isStartingFen(request.startingFen),
      });
      const goCmd = formatUciGo({
        config: request.config,
        clock: request.clock
          ? {
              whiteTimeMs: request.clock.whiteTimeMs,
              blackTimeMs: request.clock.blackTimeMs,
              whiteIncrementMs: request.clock.whiteIncrementMs,
              blackIncrementMs: request.clock.blackIncrementMs,
            }
          : undefined,
      });

      try {
        this.transport.send(positionCmd);
        this.transport.send(goCmd);
      } catch (err) {
        if (this.pendingSearch?.request.requestId === request.requestId) {
          if (this.pendingSearch.timer) clearTimeout(this.pendingSearch.timer);
          this.pendingSearch = null;
          this.activeSearchRequestId = null;
        }
        resolve({
          ok: false,
          requestId: request.requestId,
          failureKind: 'worker_error',
          errorMessage:
            err instanceof Error
              ? err.message
              : 'Failed to send position/go commands over UCI transport.',
        });
      }
    });
  }

  public async stop(): Promise<void> {
    if (this.activeSearchRequestId) {
      this.cancelledSearchRequestId = this.activeSearchRequestId;
    }
    const active = this.pendingSearch;
    if (active) {
      active.cancelled = true;
      if (active.timer) {
        clearTimeout(active.timer);
      }
      this.pendingSearch = null;
      this.activeSearchRequestId = null;
      this.pendingStoppedBestmoves += 1;
      try {
        this.transport.send(formatUciCommandStop());
      } catch {
        // Ignore transport write failures while stopping.
      }
      active.resolve({
        ok: false,
        requestId: active.request.requestId,
        failureKind: 'cancelled',
        errorMessage: 'UCI search was cancelled.',
      });
    }
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.rejectPendingHandshakes(new Error('UCI adapter was disposed.'));
    await this.stop();
    try {
      this.transport.send(formatUciCommandQuit());
    } catch {
      // Ignore send failures while shutting down.
    }
    this.unsubLine?.();
    this.unsubError?.();
    this.unsubLine = null;
    this.unsubError = null;
    this.transport.close();
  }
}

/**
 * Wrap a plain string-based Web Worker (such as a future Stage 7 UCI WASM
 * build) into a `UciTransportLike`.
 */
export function createWorkerUciTransport(worker: {
  postMessage(data: string): void;
  addEventListener(type: 'message', fn: (ev: {data: unknown}) => void): void;
  addEventListener(
    type: 'error',
    fn: (ev: {message?: string; filename?: string; lineno?: number}) => void,
  ): void;
  addEventListener(type: 'messageerror', fn: () => void): void;
  removeEventListener(type: 'message', fn: (ev: {data: unknown}) => void): void;
  removeEventListener(
    type: 'error',
    fn: (ev: {message?: string; filename?: string; lineno?: number}) => void,
  ): void;
  removeEventListener(type: 'messageerror', fn: () => void): void;
  terminate(): void;
}): UciTransportLike {
  return {
    send(command: string) {
      worker.postMessage(command);
    },
    onLine(listener: (line: string) => void) {
      const handler = (ev: {data: unknown}) => {
        if (typeof ev.data === 'string') {
          for (const part of ev.data.split(/\r?\n/)) {
            if (part.trim().length > 0) listener(part);
          }
        }
      };
      worker.addEventListener('message', handler);
      return () => worker.removeEventListener('message', handler);
    },
    onError(listener: (message: string) => void) {
      const handler = (ev: {message?: string; filename?: string; lineno?: number}) => {
        const base = ev.message?.trim();
        const location =
          ev.filename || ev.lineno
            ? ` (${ev.filename ?? 'worker'}${ev.lineno ? `:${ev.lineno}` : ''})`
            : '';
        listener(
          base
            ? `${base}${location}`
            : `Worker script failed to load or threw an uncaught exception${location}. Check that the JS loader supports Web Worker messaging and loads paired WASM/network assets without relative fetch failures.`,
        );
      };
      const messageErrorHandler = () => {
        listener('Worker message deserialization failed (messageerror).');
      };
      worker.addEventListener('error', handler);
      worker.addEventListener('messageerror', messageErrorHandler);
      return () => {
        worker.removeEventListener('error', handler);
        worker.removeEventListener('messageerror', messageErrorHandler);
      };
    },
    close() {
      worker.terminate();
    },
  };
}
