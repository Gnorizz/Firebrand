/**
 * FIREBRAND Stage 5 — Unified FIREBRAND Engine Runner & Factory.
 *
 * Wraps an isolated `EngineSearchSession` into the unified `ArenaEngineInstance`
 * execution contract. Each player in each concurrent game gets its own
 * independent `EngineSearchSession` (and Web Worker / FirebrandSearchEngine +
 * Zobrist/TT + MoveOrderingTables), ensuring strictly zero shared mutable search
 * state between White and Black or across concurrent games.
 */

import {
  createBrowserEngineSession,
  EngineSearchSession,
  FIREBRAND_ENGINE_INFO,
  type ValidatedSearchConfig,
} from '../engine/integration';
import type {
  ArenaEngineInstance,
  ArenaEngineInstanceFactory,
  ArenaEngineSearchRequest,
  ArenaEngineSearchResponse,
  EngineCapability,
  EngineIdentity,
  EngineProfileConfig,
} from './arenaTypes';
import {
  ArenaEngineRegistry,
  FIREBRAND_ENGINE_ID,
} from './engineRegistry';

const FIREBRAND_IDENTITY: EngineIdentity = {
  id: FIREBRAND_ENGINE_ID,
  name: FIREBRAND_ENGINE_INFO.name,
  author: FIREBRAND_ENGINE_INFO.author,
  version: FIREBRAND_ENGINE_INFO.version,
  kind: 'firebrand',
  protocol: 'internal_worker',
};

function computeClockAwareSearchConfig(
  base: ValidatedSearchConfig,
  clock: ArenaEngineSearchRequest['clock'],
): ValidatedSearchConfig {
  if (!clock) {
    return {...base};
  }
  const remaining =
    clock.sideToMove === 'w' ? clock.whiteTimeMs : clock.blackTimeMs;
  const inc =
    clock.sideToMove === 'w' ? clock.whiteIncrementMs : clock.blackIncrementMs;

  // Conservative browser-safe Fischer budget: fraction of clock + increment,
  // capped well below remaining clock so synchronous worker search finishes cleanly.
  const targetClockMs = Math.max(
    80,
    Math.min(Math.floor(remaining * 0.7), Math.floor(remaining / 20 + inc * 0.75)),
  );
  const maxTimeMs =
    base.maxTimeMs !== undefined
      ? Math.max(50, Math.min(base.maxTimeMs, Math.max(50, remaining - 50)))
      : targetClockMs;

  return {
    ...base,
    maxTimeMs,
  };
}

export class FirebrandArenaEngineInstance implements ArenaEngineInstance {
  public readonly identity: EngineIdentity = FIREBRAND_IDENTITY;
  public readonly capabilities: EngineCapability;
  private readonly session: EngineSearchSession;
  private initialized = false;
  private disposed = false;
  private bookLoadedId: string | null = null;

  constructor(
    capabilities: EngineCapability,
    createSession: () => EngineSearchSession = () => createBrowserEngineSession(),
  ) {
    this.capabilities = capabilities;
    this.session = createSession();
  }

  public async initialize(): Promise<void> {
    if (this.disposed) {
      throw new Error('Cannot initialize a disposed FIREBRAND Arena engine instance.');
    }
    if (this.initialized) return;
    await this.session.initialize();
    this.initialized = true;
  }

  public async notifyNewGame(startingFen: string): Promise<void> {
    if (this.disposed) return;
    if (!this.initialized) {
      await this.initialize();
    }
    this.bookLoadedId = null;
    this.session.notifyNewGame(startingFen);
  }

  public async search(
    request: ArenaEngineSearchRequest,
  ): Promise<ArenaEngineSearchResponse> {
    if (this.disposed) {
      return {
        ok: false,
        requestId: request.requestId,
        failureKind: 'cancelled',
        errorMessage: 'Engine instance has been disposed.',
      };
    }

    if (!this.initialized) {
      await this.initialize();
    }

    const effectiveConfig = computeClockAwareSearchConfig(
      request.config,
      request.clock,
    );

    if (effectiveConfig.openingBook?.enabled) {
      try {
        const {getSharedOpeningBookManager} = await import('../book/openingBookManager');
        const manager = getSharedOpeningBookManager();
        const activeBookId = manager.getSettings().activeBookId;
        if (this.bookLoadedId !== activeBookId) {
          const payload = await manager.getActiveBookPayload();
          this.session.setBook(payload);
          this.bookLoadedId = activeBookId;
        }
      } catch {
        // Fall back to bundled book inside worker
      }
    }

    const result = await this.session.startSearch({
      fen: request.currentFen,
      historyFens: request.historyFens,
      config: effectiveConfig,
      onProgress: request.onProgress
        ? (ev) => {
            request.onProgress!({
              depth: ev.depth,
              nodes: ev.nodes,
              qNodes: ev.qNodes,
              totalNodes: ev.totalNodes,
              elapsedMs: ev.elapsedMs,
              nodesPerSecond: ev.nodesPerSecond,
              score: ev.score,
              pvUci: ev.pvUci,
              status: 'searching',
              ttHits: ev.ttStats.hits,
              ttCutoffs: ev.ttStats.cutoffs,
              ttStores: ev.ttStats.stores,
              ttCollisions: ev.ttStats.collisions,
            });
          }
        : undefined,
    });

    if (!result.ok) {
      const failureKind =
        result.errorCode === 'cancelled' || result.errorCode === 'stale_result'
          ? 'cancelled'
          : result.errorCode === 'illegal_move'
            ? 'illegal_move'
            : result.errorCode === 'worker_error'
              ? 'worker_error'
              : 'engine_error';
      return {
        ok: false,
        requestId: request.requestId,
        failureKind,
        errorMessage: result.errorMessage,
      };
    }

    const d = result.diagnostics;
    return {
      ok: true,
      requestId: request.requestId,
      bestMoveUci: result.bestMoveUci,
      ponderMoveUci: null,
      isTerminal: d.isTerminal,
      isAutomaticDraw: d.isAutomaticDraw,
      telemetry: {
        depth: d.completedDepth,
        nodes: d.nodes,
        qNodes: d.qNodes,
        totalNodes: d.totalNodes,
        elapsedMs: d.elapsedMs,
        nodesPerSecond: d.nodesPerSecond,
        score: d.score,
        pvUci: d.pvUci,
        status: d.status,
        ttHits: d.ttStats.hits,
        ttCutoffs: d.ttStats.cutoffs,
        ttStores: d.ttStats.stores,
        ttCollisions: d.ttStats.collisions,
        source: d.source,
        bookInfo: d.bookInfo,
        bookExitReason: d.bookExitReason,
        bookDiagnostics: d.bookDiagnostics,
      },
    };
  }

  public async stop(): Promise<void> {
    this.session.stopSearch();
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.session.dispose();
  }
}

export function createArenaEngineInstanceFactory(options?: {
  readonly registry?: ArenaEngineRegistry;
  readonly createFirebrandSession?: (
    profile: EngineProfileConfig,
  ) => EngineSearchSession;
  readonly customRunners?: Readonly<
    Record<string, ArenaEngineInstanceFactory>
  >;
}): ArenaEngineInstanceFactory {
  const registry = options?.registry ?? new ArenaEngineRegistry();

  return (profile: EngineProfileConfig): ArenaEngineInstance => {
    const customFactory = options?.customRunners?.[profile.engineId];
    if (customFactory) {
      return customFactory(profile);
    }

    const reg = registry.get(profile.engineId);
    if (!reg) {
      throw new Error(`Engine "${profile.engineId}" is not registered.`);
    }
    if (!reg.available) {
      throw new Error(
        `Engine "${reg.identity.name}" is unavailable: ${reg.availabilityReason}`,
      );
    }

    if (profile.engineId === FIREBRAND_ENGINE_ID) {
      return new FirebrandArenaEngineInstance(
        reg.capabilities,
        options?.createFirebrandSession
          ? () => options.createFirebrandSession!(profile)
          : () => createBrowserEngineSession(),
      );
    }

    throw new Error(
      `No runtime adapter is connected for external engine "${reg.identity.name}".`,
    );
  };
}
