/**
 * FIREBRAND Stage 4A — Direct Engine Adapter (Framework-Free).
 *
 * Bridges FEN positions into the independent `FirebrandCore` and invokes the
 * existing `FirebrandSearchEngine` without duplicating move generation,
 * evaluation, or search logic.
 *
 * Zero dependencies on React, DOM, browser storage, Node/Electron APIs, or
 * external chess engines.
 */

import {CoreColor, FirebrandCore} from '../core';
import type {EngineInfo} from '../engine.types';
import {FirebrandSearchEngine, type ClockFn} from '../search';
import {
  createSeededPrng,
  generateEntropySeed,
  normalizeSeed,
  selectBookMove,
  type SeededPrng,
} from '../../book/bookPolicy';
import {verifyBookMoveSafety} from '../../book/bookSafety';
import {getBundledMasterBookReader} from '../../book/defaultRepertoire';
import {classifyOpening} from '../../book/openingClassification';
import {PolyglotReader} from '../../book/polyglotReader';
import {
  FIREBRAND_ENGINE_INFO,
  type BookExitReason,
  type IntegrationBookDiagnostics,
  type IntegrationProgressHandler,
  type IntegrationSearchRequest,
  type IntegrationSearchResult,
} from './types';
import {
  mapScore,
  mapSearchResultToDiagnostics,
  validateSearchConfig,
} from './validation';

const BUNDLED_BOOK_ID = 'bundled-master';
const BUNDLED_BOOK_NAME = 'FIREBRAND Master Repertoire';

interface LoadedBookEntry {
  readonly id: string;
  readonly name: string;
  readonly reader: PolyglotReader;
}

export interface FirebrandEngineAdapterOptions {
  readonly ttSizeBits?: number;
  readonly nowMs?: ClockFn;
  /** Optional custom search runner hook strictly for failure-handling tests. */
  readonly searchRunner?: (
    core: FirebrandCore,
    request: IntegrationSearchRequest,
    engine: FirebrandSearchEngine,
    shouldStop: () => boolean,
    onProgress?: IntegrationProgressHandler,
  ) => IntegrationSearchResult;
}

export class FirebrandEngineAdapter {
  public readonly info: EngineInfo = FIREBRAND_ENGINE_INFO;
  private readonly engine: FirebrandSearchEngine;
  private readonly nowMs: ClockFn | undefined;
  private readonly customRunner: FirebrandEngineAdapterOptions['searchRunner'];
  private customBook: LoadedBookEntry | null = null;
  private bookPrng: SeededPrng | null = null;
  private bookPrngSeed: number | null = null;

  constructor(options: FirebrandEngineAdapterOptions = {}) {
    this.engine = new FirebrandSearchEngine(options.ttSizeBits);
    this.nowMs = options.nowMs;
    this.customRunner = options.searchRunner;
  }

  public setBook(
    book: {readonly id: string; readonly name: string; readonly binary: Uint8Array} | null,
  ): void {
    if (!book) {
      this.customBook = null;
      return;
    }
    try {
      const reader = new PolyglotReader(book.binary);
      this.customBook = {
        id: book.id,
        name: book.name,
        reader,
      };
    } catch {
      this.customBook = null;
    }
  }

  public reset(): void {
    this.engine.clearState();
    this.bookPrng = null;
    this.bookPrngSeed = null;
  }

  /**
   * Execute a search over `request.position.fen` using `FirebrandCore` and
   * `FirebrandSearchEngine`. Invalid FENs, invalid configuration, and runtime
   * errors are returned cleanly as structured failure results.
   */
  public search(
    request: IntegrationSearchRequest,
    options?: {
      shouldStop?: () => boolean;
      onProgress?: IntegrationProgressHandler;
    },
  ): IntegrationSearchResult {
    const shouldStop = options?.shouldStop ?? (() => false);
    const onProgress = options?.onProgress;

    const configValidation = validateSearchConfig(request.config);
    if (!configValidation.ok) {
      return {
        ok: false,
        requestId: request.requestId,
        position: request.position,
        errorCode: 'invalid_config',
        errorMessage: configValidation.error,
      };
    }

    let core: FirebrandCore;
    try {
      core = FirebrandCore.fromFen(request.position.fen, {strict: true});
    } catch (error) {
      return {
        ok: false,
        requestId: request.requestId,
        position: request.position,
        errorCode: 'invalid_fen',
        errorMessage:
          error instanceof Error ? error.message : 'Invalid FEN position.',
      };
    }

    if (this.customRunner) {
      try {
        return this.customRunner(core, request, this.engine, shouldStop, onProgress);
      } catch (error) {
        return {
          ok: false,
          requestId: request.requestId,
          position: request.position,
          errorCode: 'search_failed',
          errorMessage:
            error instanceof Error ? error.message : 'Engine search failed.',
        };
      }
    }

    const cfg = configValidation.value;
    let bookDiagnostics: IntegrationBookDiagnostics | undefined;

    // Optional native opening book probe (opt-in via cfg.openingBook.enabled)
    if (cfg.openingBook && !cfg.openingBook.enabled) {
      bookDiagnostics = {
        enabled: false,
        seedUsed: cfg.openingBook.seed !== undefined ? normalizeSeed(cfg.openingBook.seed) : undefined,
        policy: cfg.openingBook.policy,
        maxPly: cfg.openingBook.maxPly,
        minWeight: cfg.openingBook.minWeight,
        variety: cfg.openingBook.variety,
        safetyCheck: cfg.openingBook.safetyCheck,
        rawEntriesCount: 0,
        candidateCount: 0,
        filteredOutCount: 0,
        rejectedBySafetyCount: 0,
        rejectedMoves: [],
        bookExitReason: 'disabled',
      };
    } else if (cfg.openingBook?.enabled) {
      const bookStartMs = this.nowMs ? this.nowMs() : Date.now();
      const maxPly = cfg.openingBook.maxPly ?? 16;
      const minWeight = cfg.openingBook.minWeight ?? 1;
      const policy = cfg.openingBook.policy ?? 'weighted';
      const variety = cfg.openingBook.variety ?? 3;
      const safetyCheck = cfg.openingBook.safetyCheck ?? true;

      if (cfg.openingBook.seed !== undefined) {
        const requestedSeed = normalizeSeed(cfg.openingBook.seed);
        if (!this.bookPrng || this.bookPrngSeed !== requestedSeed) {
          this.bookPrng = createSeededPrng(requestedSeed);
          this.bookPrngSeed = requestedSeed;
        }
      } else if (!this.bookPrng) {
        const freshSeed = generateEntropySeed();
        this.bookPrng = createSeededPrng(freshSeed);
        this.bookPrngSeed = freshSeed;
      }
      const seedUsed = this.bookPrngSeed!;
      const rng = this.bookPrng.next;

      const currentPly =
        (core.getFullMoveNumber() - 1) * 2 +
        (core.getSideToMove() === CoreColor.Black ? 1 : 0);

      if (currentPly >= maxPly) {
        bookDiagnostics = {
          enabled: true,
          seedUsed,
          policy,
          maxPly,
          minWeight,
          variety,
          safetyCheck,
          rawEntriesCount: 0,
          candidateCount: 0,
          filteredOutCount: 0,
          rejectedBySafetyCount: 0,
          rejectedMoves: [],
          bookExitReason: 'max_ply',
        };
      } else {
        const activeBook: LoadedBookEntry = this.customBook ?? {
          id: BUNDLED_BOOK_ID,
          name: BUNDLED_BOOK_NAME,
          reader: getBundledMasterBookReader(),
        };

        const allLegalCandidates = activeBook.reader.getCandidates(core, 0);
        const filteredRaw =
          minWeight > 0
            ? allLegalCandidates.filter((c) => c.weight >= minWeight)
            : allLegalCandidates;
        const filteredTotalWeight = filteredRaw.reduce((sum, c) => sum + c.weight, 0);
        const candidates =
          minWeight > 0 && filteredRaw.length !== allLegalCandidates.length
            ? filteredRaw.map((c) => ({
                ...c,
                percentage:
                  filteredTotalWeight > 0
                    ? Math.round((c.weight / filteredTotalWeight) * 1000) / 10
                    : 0,
              }))
            : filteredRaw;
        const rawEntriesCount = allLegalCandidates.length;
        const filteredOutCount = Math.max(0, rawEntriesCount - candidates.length);
        const remaining = [...candidates];
        const legalUcis = core.getLegalMovesUci();
        const rejectedMoves: string[] = [];
        let rejectedBySafetyCount = 0;

        while (remaining.length > 0) {
          const picked = selectBookMove(remaining, policy, rng, variety);
          if (!picked) break;

          if (!legalUcis.includes(picked.uci)) {
            const idx = remaining.indexOf(picked);
            if (idx >= 0) remaining.splice(idx, 1);
            continue;
          }

          let safetyEvalCp: number | undefined;
          let isSafe = true;
          if (safetyCheck) {
            const check = verifyBookMoveSafety(core, picked.uci, {
              maxDepth: 2,
              maxNodes: 800,
              maxEvalDropCp: 250,
            });
            isSafe = check.safe;
            safetyEvalCp = check.evalCp;
          }

          if (!isSafe) {
            rejectedBySafetyCount += 1;
            rejectedMoves.push(picked.uci);
            const idx = remaining.indexOf(picked);
            if (idx >= 0) remaining.splice(idx, 1);
            continue;
          }

          const nextCore = core.clone();
          nextCore.makeUciMove(picked.uci);
          const opening = classifyOpening(nextCore);
          const elapsedMs = Math.max(
            0,
            (this.nowMs ? this.nowMs() : Date.now()) - bookStartMs,
          );

          const playedDiag: IntegrationBookDiagnostics = {
            enabled: true,
            seedUsed,
            policy,
            maxPly,
            minWeight,
            variety,
            safetyCheck,
            rawEntriesCount,
            candidateCount: candidates.length,
            filteredOutCount,
            rejectedBySafetyCount,
            rejectedMoves,
            bookExitReason: 'played',
          };

          return {
            ok: true,
            requestId: request.requestId,
            position: request.position,
            bestMoveUci: picked.uci,
            diagnostics: {
              completedDepth: 0,
              nodes: 0,
              qNodes: 0,
              totalNodes: 0,
              elapsedMs,
              nodesPerSecond: 0,
              score: {
                kind: 'centipawns',
                value: safetyEvalCp ?? 0,
                perspective: 'side_to_move',
              },
              pvUci: [picked.uci],
              ttStats: {
                hits: 0,
                cutoffs: 0,
                stores: 0,
                collisions: this.engine.getTranspositionTable().collisions,
              },
              betaCutoffs: 0,
              stoppedReason: 'depth_limit',
              status: 'completed',
              isTerminal: false,
              isAutomaticDraw: false,
              claimableDraws: [],
              terminalKind: 'none',
              source: 'book',
              bookExitReason: 'played',
              bookDiagnostics: playedDiag,
              bookInfo: {
                bookId: activeBook.id,
                bookName: activeBook.name,
                weight: picked.weight,
                percentage: picked.percentage,
                candidateCount: candidates.length,
                policy,
                eco: opening.eco,
                openingName: opening.name,
                variation: opening.variation,
                safetyChecked: safetyCheck,
                safetyEvalCp,
                seedUsed,
                rawEntriesCount,
                rejectedBySafetyCount,
                rejectedMoves,
                bookExitReason: 'played',
              },
            },
          };
        }

        const exitReason: BookExitReason =
          rawEntriesCount === 0
            ? 'out_of_book'
            : candidates.length === 0
              ? 'min_weight_filtered'
              : rejectedBySafetyCount > 0
                ? 'safety_rejected'
                : 'illegal_candidates';

        bookDiagnostics = {
          enabled: true,
          seedUsed,
          policy,
          maxPly,
          minWeight,
          variety,
          safetyCheck,
          rawEntriesCount,
          candidateCount: candidates.length,
          filteredOutCount,
          rejectedBySafetyCount,
          rejectedMoves,
          bookExitReason: exitReason,
        };
      }
    }

    try {
      const result = this.engine.searchCore(core, {
        limits: {
          maxDepth: cfg.maxDepth,
          maxTimeMs: cfg.maxTimeMs,
          maxNodes: cfg.maxNodes,
        },
        historyFens: request.historyFens,
        clearTable: cfg.clearTable,
        useTranspositionTable: cfg.useTranspositionTable,
        shouldStop,
        nowMs: this.nowMs,
        onIterationComplete: onProgress
          ? (progress) => {
              const tt = this.engine.getTranspositionTable();
              onProgress({
                requestId: request.requestId,
                position: request.position,
                depth: progress.depth,
                bestMoveUci: progress.bestMoveUci,
                score: mapScore(progress.scoreCp, progress.mateIn),
                pvUci: [...progress.pvUci],
                nodes: progress.stats.nodes,
                qNodes: progress.stats.qNodes,
                totalNodes: progress.stats.totalNodes,
                elapsedMs: progress.stats.elapsedMs,
                nodesPerSecond: progress.stats.nodesPerSecond,
                ttStats: {
                  hits: progress.stats.ttHits,
                  cutoffs: progress.stats.ttCutoffs,
                  stores: progress.stats.ttStores,
                  collisions: tt.collisions,
                },
                betaCutoffs: progress.stats.betaCutoffs,
              });
            }
          : undefined,
      });

      const tt = this.engine.getTranspositionTable();
      const diagnostics = {
        ...mapSearchResultToDiagnostics(result, tt.collisions),
        source: 'search' as const,
        bookExitReason: bookDiagnostics?.bookExitReason,
        bookDiagnostics,
      };

      // Internal self-check: ensure any returned move is legal in FirebrandCore
      if (result.bestMoveUci !== null) {
        const coreLegal = core.getLegalMovesUci();
        if (!coreLegal.includes(result.bestMoveUci)) {
          return {
            ok: false,
            requestId: request.requestId,
            position: request.position,
            errorCode: 'illegal_move',
            errorMessage: `Engine produced a move not legal in FirebrandCore: "${result.bestMoveUci}".`,
            diagnostics,
          };
        }
      }

      return {
        ok: true,
        requestId: request.requestId,
        position: request.position,
        bestMoveUci: result.bestMoveUci,
        diagnostics,
      };
    } catch (error) {
      return {
        ok: false,
        requestId: request.requestId,
        position: request.position,
        errorCode: 'search_failed',
        errorMessage:
          error instanceof Error ? error.message : 'Engine search failed.',
      };
    }
  }
}
