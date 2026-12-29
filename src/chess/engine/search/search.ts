/**
 * FIREBRAND Stage 3 — Negamax Alpha-Beta Search with Iterative Deepening.
 *
 * Features:
 * - Negamax with Principal Variation Search (PVS) & fail-soft alpha-beta pruning
 * - Iterative deepening preserving the last FULLY completed iteration on abort
 * - Triangular PV table (guaranteed uncorrupted PV from completed iterations)
 * - Transposition table with full 64-bit Zobrist key verification & mate scaling
 * - Move ordering (PV, TT, promotions, SEE captures + MVV-LVA fallback, killers, history)
 * - Quiescence search with proper in-check evasion handling
 * - Terminal detection (checkmate, stalemate, insufficient material, 50-move, repetition)
 * - Injectable clock and cancellation callback for deterministic testing
 * - Pure TypeScript: zero React, DOM, browser, network, or chess.js dependencies.
 */

import {
  ALL_SQUARES_0X88,
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  EnginePosition,
  FirebrandCore,
  NO_SQUARE,
  generateLegalMoves,
  generatePseudoLegalMovesInto,
  getPieceColor,
  getPieceType,
  isCaptureMove,
  isCastleKingsideMove,
  isCastleQueensideMove,
  isInCheck,
  isPromotionMove,
  loadFenIntoPosition,
  makeMove,
  makeNullMove,
  movePiece,
  moveTo,
  moveToUci,
  oppositeColor,
  squareRank,
  unmakeMove,
  unmakeNullMove,
  type EncodedMove,
} from '../core';
import {
  DEFAULT_TT_SIZE_BITS,
  FIFTY_MOVE_HALF_MOVES,
  MAX_QUIESCENCE_DEPTH,
  MAX_SEARCH_DEPTH,
  MAX_SEARCH_PLY,
  PHASE_WEIGHTS,
  SCORE_DRAW,
  SCORE_INFINITE,
  SCORE_MATE,
  SCORE_MATE_THRESHOLD,
  TIME_CHECK_NODE_MASK,
} from './constants';
import {
  classifyRepetition,
  countHistoryRepetitions,
  isFiftyMoveClaimable,
  isFiftyMoveRule,
  isInsufficientMaterial,
  isSeventyFiveMoveRule,
} from './draws';
import {classifySpecialEndgame, type SpecialEndgameKind} from './endgame';
import {defaultEvaluator} from './evaluation';
import {MoveOrderingTables, pickBestMove} from './moveOrdering';
import {quiescenceSearch, type QuiescenceState} from './quiescence';
import {STATIC_EVAL_NONE, TranspositionTable} from './transpositionTable';
import {
  BoundType,
  type ClaimableDrawKind,
  type ClockFn,
  type Evaluator,
  type SearchOptions,
  type SearchResult,
  type SearchStats,
  type SearchStopReason,
  type ZobristKey,
} from './types';
import {
  computeZobristKey,
  getEffectiveEnPassantFile,
  updateZobristAfterMoveInto,
  updateZobristAfterNullMoveInto,
  type MutableZobristKey,
} from './zobrist';

const MAX_MOVES = 256;
const MAX_HISTORY_CAPACITY = 1024;

function defaultClockMs(): number {
  if (
    typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
  ) {
    return performance.now();
  }
  return Date.now();
}

/**
 * Convert a mate search score into full-move mate distance:
 *   +1 = mate in 1 move (1 ply)
 *   -1 = get mated in 1 move
 * Returns null if `score` is not a mate score.
 */
export function scoreToMateInMoves(score: number): number | null {
  if (score >= SCORE_MATE_THRESHOLD) {
    const pliesToMate = SCORE_MATE - score;
    return Math.ceil(pliesToMate / 2);
  }
  if (score <= -SCORE_MATE_THRESHOLD) {
    const pliesToMate = SCORE_MATE + score;
    return -Math.ceil(pliesToMate / 2);
  }
  return null;
}

/**
 * Conservative Futility Pruning margins (centipawns; Pawn = 100, Knight = 320, Rook = 500).
 * Depth 1 covers PST/mobility/tempo/passed-pawn swings; Depth 2 (> Knight/Bishop)
 * covers minor-piece-scale quiet shifts at 2 plies from the quiescence horizon.
 */
const FUTILITY_MARGIN_BY_DEPTH: readonly number[] = [0, 180, 360];

class SearchRunner {
  private readonly pos: EnginePosition;
  private readonly tt: TranspositionTable;
  private readonly ordering: MoveOrderingTables;
  private readonly evaluator: Evaluator;
  private readonly moveBuffers: Int32Array[] = [];
  private readonly scoreBuffers: Int32Array[] = [];

  // Triangular PV table
  private readonly pvTable: Int32Array[] = [];
  private readonly pvLength = new Int32Array(MAX_SEARCH_PLY + 1);

  // Full Zobrist path history (prior game history + search stack)
  private readonly historyHi = new Uint32Array(MAX_HISTORY_CAPACITY);
  private readonly historyLo = new Uint32Array(MAX_HISTORY_CAPACITY);
  private historyBaseIndex = 0;

  // Counters & limits
  private readonly nowMs: ClockFn;
  private readonly startTimeMs: number;
  private readonly maxDepth: number;
  private readonly maxTimeMs: number | undefined;
  private readonly maxNodes: number | undefined;
  private readonly externalStop: (() => boolean) | undefined;
  private readonly useTT: boolean;
  private readonly useLmr: boolean;
  private readonly useNmp: boolean;
  private readonly useFutility: boolean;

  private nodes = 0;
  private qState: QuiescenceState;
  private aborted = false;
  private stopReason: SearchStopReason = 'depth_limit';
  private betaCutoffs = 0;
  private nullWindowSearches = 0;
  private pvsScoutSearches = 0;
  private pvsReSearches = 0;
  private lmrReductions = 0;
  private lmrResearches = 0;
  private lmrResearchFailHigh = 0;
  private readonly lmrReductionCounts = new Int32Array(8);
  private nullMoveAttempts = 0;
  private nullMoveCutoffs = 0;
  private nullMoveVerificationSearches = 0;
  private nullMoveVerificationFailures = 0;
  private nullMoveEligibilityRejections = 0;
  private futilityPruningAttempts = 0;
  private futilityPrunedMoves = 0;
  private readonly futilityPrunedCounts = new Int32Array(4);
  private evalCalls = 0;
  private evalCacheHits = 0;
  private zobristRecomputations = 0;
  private endgameClassifications = 0;
  private readonly tempKey: MutableZobristKey = {hi: 0, lo: 0};
  /** Minimum history index visible for repetition detection (isolates subtrees below synthetic null moves). */
  private repetitionFloor = 0;
  private prevBestPvMove: EncodedMove = 0;
  /** True when the last returned negamax node depended on a cycle or 50/75-move threshold. */
  private lastNodeDrawTainted = false;

  constructor(
    position: EnginePosition,
    tt: TranspositionTable,
    ordering: MoveOrderingTables,
    options: SearchOptions,
    evaluator: Evaluator = defaultEvaluator,
  ) {
    this.pos = position;
    this.tt = tt;
    this.ordering = ordering;
    this.evaluator = options.evaluator ?? evaluator;

    const totalBuffers = MAX_SEARCH_PLY + 4;
    for (let i = 0; i < totalBuffers; i += 1) {
      this.moveBuffers.push(new Int32Array(MAX_MOVES));
      this.scoreBuffers.push(new Int32Array(MAX_MOVES));
    }
    for (let i = 0; i < MAX_SEARCH_PLY + 1; i += 1) {
      this.pvTable.push(new Int32Array(MAX_SEARCH_PLY + 1));
    }

    const limits = options.limits ?? {};
    const hasTimeOrNodeLimit =
      limits.maxTimeMs !== undefined || limits.maxNodes !== undefined;
    const requestedDepth =
      limits.maxDepth ?? (hasTimeOrNodeLimit ? MAX_SEARCH_DEPTH : 4);
    this.maxDepth = Math.max(
      1,
      Math.min(MAX_SEARCH_DEPTH, Math.trunc(requestedDepth)),
    );
    this.maxTimeMs =
      limits.maxTimeMs !== undefined ? Math.max(0, limits.maxTimeMs) : undefined;
    this.maxNodes =
      limits.maxNodes !== undefined ? Math.max(1, Math.trunc(limits.maxNodes)) : undefined;

    this.nowMs = options.nowMs ?? defaultClockMs;
    this.startTimeMs = this.nowMs();
    this.externalStop = options.shouldStop;
    this.useTT = options.useTranspositionTable !== false;
    this.useLmr = options.enableLmr !== false;
    this.useNmp = options.enableNullMovePruning !== false;
    this.useFutility = options.enableFutilityPruning !== false;

    if (this.useTT) {
      this.tt.bindStaticEvalOwner(this.evaluator);
    }

    this.seedHistory(options.historyKeys, options.historyFens);

    this.qState = {
      pos: this.pos,
      ordering: this.ordering,
      evaluator: this.evaluator,
      tt: this.tt,
      useTT: this.useTT,
      tempKey: this.tempKey,
      moveBuffers: this.moveBuffers,
      scoreBuffers: this.scoreBuffers,
      qNodes: 0,
      evalCalls: 0,
      evalCacheHits: 0,
      drawTainted: false,
      shouldAbort: () => this.checkLimits(),
      isAborted: () => this.aborted,
    };
  }

  private seedHistory(
    historyKeys?: readonly ZobristKey[],
    historyFens?: readonly string[],
  ): void {
    let idx = 0;

    if (historyKeys && historyKeys.length > 0) {
      for (let i = 0; i < historyKeys.length && idx < MAX_HISTORY_CAPACITY - MAX_SEARCH_PLY - 4; i += 1) {
        this.historyHi[idx] = historyKeys[i].hi >>> 0;
        this.historyLo[idx] = historyKeys[i].lo >>> 0;
        idx += 1;
      }
    } else if (historyFens && historyFens.length > 0) {
      const temp = new EnginePosition();
      for (let i = 0; i < historyFens.length && idx < MAX_HISTORY_CAPACITY - MAX_SEARCH_PLY - 4; i += 1) {
        const res = loadFenIntoPosition(temp, historyFens[i], {strict: false});
        if (res.ok) {
          this.zobristRecomputations += 1;
          const key = computeZobristKey(temp);
          this.historyHi[idx] = key.hi;
          this.historyLo[idx] = key.lo;
          idx += 1;
        }
      }
    }

    this.zobristRecomputations += 1;
    const rootKey = computeZobristKey(this.pos);
    // Avoid duplicating rootKey if the caller included the current position
    // at the end of historyFens / historyKeys (which would misalign parity).
    if (
      idx > 0 &&
      this.historyHi[idx - 1] === rootKey.hi &&
      this.historyLo[idx - 1] === rootKey.lo
    ) {
      idx -= 1;
    }
    this.historyHi[idx] = rootKey.hi;
    this.historyLo[idx] = rootKey.lo;
    this.historyBaseIndex = idx;
  }

  private checkLimits(): boolean {
    if (this.aborted) {
      return true;
    }

    const totalNodes = this.nodes + this.qState.qNodes;
    if (this.maxNodes !== undefined && totalNodes >= this.maxNodes) {
      this.aborted = true;
      this.stopReason = 'node_limit';
      return true;
    }

    if ((totalNodes & TIME_CHECK_NODE_MASK) === 0 || totalNodes === 1) {
      if (this.externalStop && this.externalStop()) {
        this.aborted = true;
        this.stopReason = 'cancelled';
        return true;
      }
      if (this.maxTimeMs !== undefined && this.nowMs() - this.startTimeMs >= this.maxTimeMs) {
        this.aborted = true;
        this.stopReason = 'time_limit';
        return true;
      }
    }

    return false;
  }

  private buildStats(completedDepth: number): SearchStats {
    const elapsedMs = Math.max(0, this.nowMs() - this.startTimeMs);
    const totalNodes = this.nodes + this.qState.qNodes;
    const nodesPerSecond =
      elapsedMs > 0 ? Math.round((totalNodes * 1000) / elapsedMs) : totalNodes;

    const lmrReductionByDepth: Record<number, number> = {};
    for (let r = 1; r < this.lmrReductionCounts.length; r += 1) {
      if (this.lmrReductionCounts[r] > 0) {
        lmrReductionByDepth[r] = this.lmrReductionCounts[r];
      }
    }

    const futilityPrunedByDepth: Record<number, number> = {};
    for (let d = 1; d < this.futilityPrunedCounts.length; d += 1) {
      if (this.futilityPrunedCounts[d] > 0) {
        futilityPrunedByDepth[d] = this.futilityPrunedCounts[d];
      }
    }

    return {
      completedDepth,
      nodes: this.nodes,
      qNodes: this.qState.qNodes,
      totalNodes,
      elapsedMs,
      nodesPerSecond,
      ttHits: this.tt.hits,
      ttCutoffs: this.tt.cutoffs,
      ttStores: this.tt.stores,
      betaCutoffs: this.betaCutoffs,
      nullWindowSearches: this.nullWindowSearches,
      pvsScoutSearches: this.pvsScoutSearches,
      pvsReSearches: this.pvsReSearches,
      lmrReductions: this.lmrReductions,
      lmrResearches: this.lmrResearches,
      lmrResearchFailHigh: this.lmrResearchFailHigh,
      lmrReductionByDepth,
      nullMoveAttempts: this.nullMoveAttempts,
      nullMoveCutoffs: this.nullMoveCutoffs,
      nullMoveVerificationSearches: this.nullMoveVerificationSearches,
      nullMoveVerificationFailures: this.nullMoveVerificationFailures,
      nullMoveEligibilityRejections: this.nullMoveEligibilityRejections,
      futilityPruningAttempts: this.futilityPruningAttempts,
      futilityPrunedMoves: this.futilityPrunedMoves,
      futilityPrunedByDepth,
      evalCalls: this.evalCalls + (this.qState.evalCalls ?? 0),
      evalCacheHits: this.evalCacheHits + (this.qState.evalCacheHits ?? 0),
      zobristRecomputations: this.zobristRecomputations,
      endgameClassifications: this.endgameClassifications,
    };
  }

  /**
   * Compute conservative Late Move Reduction depth (0 = no reduction).
   * Never reduces: first searched move, check evasions, checking moves,
   * captures, promotions, castling, PV/TT/killer moves, 7th-rank pawn pushes,
   * or searches near mate-score boundaries.
   */
  private computeLmrReduction(
    effectiveDepth: number,
    legalCount: number,
    isPvNode: boolean,
    inCheck: boolean,
    givesCheck: boolean,
    move: EncodedMove,
    mover: CoreColor,
    ply: number,
    pvMove: EncodedMove,
    ttMove: EncodedMove,
    currentAlpha: number,
    beta: number,
  ): number {
    if (!this.useLmr) return 0;
    if (effectiveDepth < 3 || legalCount <= 1) return 0;
    if (inCheck || givesCheck) return 0;
    if (isCaptureMove(move) || isPromotionMove(move)) return 0;
    if (isCastleKingsideMove(move) || isCastleQueensideMove(move)) return 0;
    if (pvMove !== 0 && move === pvMove) return 0;
    if (ttMove !== 0 && move === ttMove) return 0;
    if (this.ordering.isKillerMove(ply, move)) return 0;
    const isMateAlpha =
      currentAlpha <= -SCORE_MATE_THRESHOLD && currentAlpha >= -SCORE_MATE;
    const isMateBeta = beta >= SCORE_MATE_THRESHOLD && beta <= SCORE_MATE;
    if (isMateAlpha || isMateBeta) {
      return 0;
    }

    if (movePiece(move) === CorePieceType.Pawn) {
      const destRank = squareRank(moveTo(move));
      const relRank = mover === CoreColor.White ? destRank : 7 - destRank;
      if (relRank >= 6) return 0;
    }

    const minMoveIndex = isPvNode ? 4 : 3;
    if (legalCount < minMoveIndex) return 0;

    let reduction = 1;
    if (!isPvNode && effectiveDepth >= 5 && legalCount >= 6) {
      reduction = 2;
    }

    if (this.ordering.getHistoryScore(mover, move) >= 1024 && reduction > 1) {
      reduction -= 1;
    }

    const maxReduction = effectiveDepth - 2;
    if (reduction > maxReduction) {
      reduction = maxReduction;
    }

    return reduction > 0 ? reduction : 0;
  }

  private evaluateCached(keyHi: number, keyLo: number): number {
    if (this.useTT) {
      const cached = this.tt.probeStaticEval(keyHi, keyLo);
      if (cached !== STATIC_EVAL_NONE) {
        this.evalCacheHits += 1;
        return cached;
      }
      const val = this.evaluator.evaluate(this.pos);
      this.evalCalls += 1;
      this.tt.storeStaticEval(keyHi, keyLo, val);
      return val;
    }
    this.evalCalls += 1;
    return this.evaluator.evaluate(this.pos);
  }

  private extractRootPv(): EncodedMove[] {
    const len = this.pvLength[0];
    const pv: EncodedMove[] = new Array(len);
    for (let i = 0; i < len; i += 1) {
      pv[i] = this.pvTable[0][i];
    }
    return pv;
  }

  private negamax(
    depth: number,
    alpha: number,
    beta: number,
    ply: number,
    allowNullMove: boolean,
    keyHi: number,
    keyLo: number,
  ): number {
    this.pvLength[ply] = 0;
    this.lastNodeDrawTainted = false;

    if (this.checkLimits()) {
      return 0;
    }

    const pos = this.pos;
    const histIdx = this.historyBaseIndex + ply;
    this.historyHi[histIdx] = keyHi;
    this.historyLo[histIdx] = keyLo;

    // Non-root draw checks:
    // - Search-path cycle (priorReps >= 1, including twofold cycle): prevents
    //   endless loops and marks node tainted so TT never caches it as universal.
    //   Bounded below by `this.repetitionFloor` so positions prior to a synthetic
    //   null move can never collide with positions inside a null-move subtree.
    // - Insufficient material: position-intrinsic automatic draw (safe for TT).
    if (ply > 0) {
      const repLookback = Math.min(
        pos.halfMoveClock,
        Math.max(0, histIdx - this.repetitionFloor),
      );
      const reps = countHistoryRepetitions(
        this.historyHi,
        this.historyLo,
        histIdx,
        keyHi,
        keyLo,
        repLookback,
      );
      if (reps >= 1) {
        this.lastNodeDrawTainted = true;
        return SCORE_DRAW;
      }
      if (isInsufficientMaterial(pos)) {
        return SCORE_DRAW;
      }
    }

    if (ply >= MAX_SEARCH_PLY) {
      this.qState.drawTainted = false;
      const qScore = quiescenceSearch(
        this.qState,
        alpha,
        beta,
        ply,
        0,
        keyHi,
        keyLo,
      );
      this.lastNodeDrawTainted = this.qState.drawTainted;
      return qScore;
    }

    // Quiescence leaf (check extension of +1 ply prevents stopping in check)
    const mover = pos.sideToMove;
    const inCheck = isInCheck(pos, mover);
    const effectiveDepth = inCheck && depth === 0 ? 1 : depth;

    if (effectiveDepth <= 0) {
      this.qState.drawTainted = false;
      const qScore = quiescenceSearch(
        this.qState,
        alpha,
        beta,
        ply,
        0,
        keyHi,
        keyLo,
      );
      this.lastNodeDrawTainted = this.qState.drawTainted;
      return qScore;
    }

    this.nodes += 1;

    // Conservative TT draw-context safety gate:
    // Bypass TT cutoffs & stores whenever the halfmove clock could interact
    // with the 50-move / 75-move thresholds within the remaining search depth
    // (including up to MAX_QUIESCENCE_DEPTH quiet check evasions).
    const halfMoveTtUnsafe =
      pos.halfMoveClock + effectiveDepth + MAX_QUIESCENCE_DEPTH >=
      FIFTY_MOVE_HALF_MOVES;

    const ttEntry = this.useTT
      ? this.tt.probe(keyHi, keyLo, ply)
      : null;
    // TT move ordering remains safe even when a score/bound cutoff is rejected,
    // because move selection only ever picks from legally generated moves.
    const ttMove = ttEntry && ttEntry.hit ? ttEntry.bestMove : 0;

    let ttCutoffUnsafe = halfMoveTtUnsafe;
    if (!ttCutoffUnsafe && ttEntry && ttEntry.hit) {
      let remainingMatePlies = 0;
      if (ttEntry.score >= SCORE_MATE_THRESHOLD) {
        remainingMatePlies = Math.max(0, SCORE_MATE - ttEntry.score - ply);
      } else if (ttEntry.score <= -SCORE_MATE_THRESHOLD) {
        remainingMatePlies = Math.max(0, SCORE_MATE + ttEntry.score - ply);
      }
      const cutoffHorizon = Math.max(
        effectiveDepth,
        ttEntry.depth,
        remainingMatePlies,
      );
      ttCutoffUnsafe =
        pos.halfMoveClock + cutoffHorizon + MAX_QUIESCENCE_DEPTH >=
        FIFTY_MOVE_HALF_MOVES;
    }

    if (
      this.useTT &&
      ply > 0 &&
      !ttCutoffUnsafe &&
      ttEntry &&
      ttEntry.hit &&
      ttEntry.depth >= effectiveDepth
    ) {
      if (ttEntry.bound === BoundType.Exact) {
        this.tt.cutoffs += 1;
        return ttEntry.score;
      }
      if (ttEntry.bound === BoundType.Lower && ttEntry.score >= beta) {
        this.tt.cutoffs += 1;
        return ttEntry.score;
      }
      if (ttEntry.bound === BoundType.Upper && ttEntry.score <= alpha) {
        this.tt.cutoffs += 1;
        return ttEntry.score;
      }
    }

    const isPvNode = beta - alpha > 1;
    const isMateBeta = beta >= SCORE_MATE_THRESHOLD && beta <= SCORE_MATE;
    // Per-node lazy cache for `classifySpecialEndgame(pos)` (valid only while `pos`
    // is restored to this node's exact state before reading).
    let nodeEndgameKind: SpecialEndgameKind | null = null;

    // Conservative Null-Move Pruning (NMP) at non-PV cut nodes:
    // Excluded at root, consecutive null moves, in check, near 50/75-move draw
    // horizons, mate-proving bounds, pawn-only/low-material zugzwang endings,
    // all special corrective endgame classes, and when static eval < beta.
    if (ply > 0 && !isPvNode && effectiveDepth >= 3) {
      if (!this.useNmp || !allowNullMove || inCheck || halfMoveTtUnsafe || isMateBeta) {
        if (this.useNmp) {
          this.nullMoveEligibilityRejections += 1;
        }
      } else {
        const board = pos.board;
        let ownNonPawnCount = 0;
        let ownPhase = 0;
        let totalPhase = 0;
        for (let sqIdx = 0; sqIdx < ALL_SQUARES_0X88.length; sqIdx += 1) {
          const code = board[ALL_SQUARES_0X88[sqIdx]];
          if (code === EMPTY_SQUARE) continue;
          const pw = PHASE_WEIGHTS[getPieceType(code)];
          if (pw === 0) continue;
          totalPhase += pw;
          if (getPieceColor(code) === mover) {
            ownNonPawnCount += 1;
            ownPhase += pw;
          }
        }

        let isZugzwangProne =
          ownNonPawnCount === 0 || ownPhase < 2 || totalPhase <= 2;
        if (!isZugzwangProne) {
          if (nodeEndgameKind === null) {
            this.endgameClassifications += 1;
            nodeEndgameKind = classifySpecialEndgame(pos);
          }
          isZugzwangProne = nodeEndgameKind !== 'none';
        }

        let staticEvalOk = false;
        if (!isZugzwangProne) {
          staticEvalOk = this.evaluateCached(keyHi, keyLo) >= beta;
        }

        if (isZugzwangProne || !staticEvalOk) {
          this.nullMoveEligibilityRejections += 1;
        } else {
          this.nullMoveAttempts += 1;
          const reduction = effectiveDepth >= 6 ? 3 : 2;
          const nullDepth = Math.max(0, effectiveDepth - 1 - reduction);
          const savedFloor = this.repetitionFloor;
          this.repetitionFloor = histIdx + 1;
          const prevNullEpFile =
            pos.enPassantSq !== NO_SQUARE ? getEffectiveEnPassantFile(pos) : -1;
          makeNullMove(pos);
          updateZobristAfterNullMoveInto(this.tempKey, keyHi, keyLo, prevNullEpFile);
          const nullHi = this.tempKey.hi;
          const nullLo = this.tempKey.lo;
          let rawNullScore = 0;
          let nullTainted = false;
          try {
            rawNullScore = -this.negamax(
              nullDepth,
              -beta,
              -beta + 1,
              ply + 1,
              false,
              nullHi,
              nullLo,
            );
            nullTainted = this.lastNodeDrawTainted;
          } finally {
            unmakeNullMove(pos);
            this.repetitionFloor = savedFloor;
          }

          if (this.aborted) {
            this.lastNodeDrawTainted = true;
            return 0;
          }

          const nullScore = rawNullScore === 0 ? 0 : rawNullScore;
          if (nullScore >= beta) {
            let verified = true;
            if (effectiveDepth >= 5 || totalPhase <= 6) {
              this.nullMoveVerificationSearches += 1;
              const verifyDepth = Math.max(1, effectiveDepth - reduction);
              const verifyRaw = this.negamax(
                verifyDepth,
                beta - 1,
                beta,
                ply,
                false,
                keyHi,
                keyLo,
              );
              const verifyTainted = this.lastNodeDrawTainted;
              this.pvLength[ply] = 0;

              if (this.aborted) {
                this.lastNodeDrawTainted = true;
                return 0;
              }

              if (verifyRaw < beta) {
                verified = false;
                this.nullMoveVerificationFailures += 1;
              } else if (verifyTainted) {
                nullTainted = true;
              }
            }

            if (verified) {
              this.nullMoveCutoffs += 1;
              this.lastNodeDrawTainted = nullTainted;
              return beta;
            }
          }
        }
      }
    }

    const alphaOrig = alpha;
    let currentAlpha = alpha;
    let bestScore = -SCORE_INFINITE;
    let bestMove: EncodedMove = 0;
    let nodeTainted = false;

    const moves = this.moveBuffers[ply];
    const scores = this.scoreBuffers[ply];
    const pseudoCount = generatePseudoLegalMovesInto(pos, moves);
    const pvMove = ply === 0 ? this.prevBestPvMove : 0;
    this.ordering.scoreMovesInto(moves, scores, pseudoCount, mover, ply, pvMove, ttMove, pos, !inCheck);

    const isMateAlpha =
      currentAlpha <= -SCORE_MATE_THRESHOLD && currentAlpha >= -SCORE_MATE;
    let canTryFutility =
      this.useFutility &&
      ply > 0 &&
      !isPvNode &&
      effectiveDepth >= 1 &&
      effectiveDepth <= 2 &&
      !inCheck &&
      !halfMoveTtUnsafe &&
      !isMateAlpha &&
      !isMateBeta;
    if (canTryFutility) {
      if (nodeEndgameKind === null) {
        this.endgameClassifications += 1;
        nodeEndgameKind = classifySpecialEndgame(pos);
      }
      if (nodeEndgameKind !== 'none') {
        canTryFutility = false;
      }
    }
    const futilityMargin = canTryFutility
      ? FUTILITY_MARGIN_BY_DEPTH[effectiveDepth]
      : 0;
    let nodeStaticEval: number | null = null;

    let legalCount = 0;

    for (let i = 0; i < pseudoCount; i += 1) {
      const move = pickBestMove(moves, scores, i, pseudoCount);

      if (canTryFutility && legalCount >= 1 && nodeStaticEval === null) {
        if (bestScore <= -SCORE_MATE_THRESHOLD) {
          canTryFutility = false;
        } else {
          nodeStaticEval = this.evaluateCached(keyHi, keyLo);
        }
      }

      const prevEpFile =
        pos.enPassantSq !== NO_SQUARE ? getEffectiveEnPassantFile(pos) : -1;
      const undo = makeMove(pos, move);

      if (isInCheck(pos, mover)) {
        unmakeMove(pos);
        continue;
      }

      legalCount += 1;

      if (
        canTryFutility &&
        legalCount >= 2 &&
        nodeStaticEval !== null &&
        !isCaptureMove(move) &&
        !isPromotionMove(move) &&
        !isCastleKingsideMove(move) &&
        !isCastleQueensideMove(move) &&
        move !== pvMove &&
        move !== ttMove &&
        !this.ordering.isKillerMove(ply, move)
      ) {
        const isSeventhRankPawnPush =
          movePiece(move) === CorePieceType.Pawn &&
          (mover === CoreColor.White
            ? squareRank(moveTo(move)) >= 6
            : 7 - squareRank(moveTo(move)) >= 6);
        const givesCheck = isInCheck(pos, oppositeColor(mover));

        if (!isSeventhRankPawnPush && !givesCheck) {
          this.futilityPruningAttempts += 1;
          const futilityBound = nodeStaticEval + futilityMargin;
          if (futilityBound <= currentAlpha) {
            this.futilityPrunedMoves += 1;
            this.futilityPrunedCounts[effectiveDepth] += 1;
            if (futilityBound > bestScore) {
              bestScore = futilityBound;
            }
            unmakeMove(pos);
            continue;
          }
        }
      }

      updateZobristAfterMoveInto(this.tempKey, keyHi, keyLo, pos, undo, prevEpFile);
      const childHi = this.tempKey.hi;
      const childLo = this.tempKey.lo;

      let score: number;
      let searchedAtFullDepth = true;

      if (legalCount === 1) {
        const rawScore = -this.negamax(
          effectiveDepth - 1,
          -beta,
          -currentAlpha,
          ply + 1,
          true,
          childHi,
          childLo,
        );
        score = rawScore === 0 ? 0 : rawScore;
      } else {
        const isOpenWindow = beta - currentAlpha > 1;
        const givesCheck = isInCheck(pos, oppositeColor(mover));
        const reduction = this.computeLmrReduction(
          effectiveDepth,
          legalCount,
          isOpenWindow,
          inCheck,
          givesCheck,
          move,
          mover,
          ply,
          pvMove,
          ttMove,
          currentAlpha,
          beta,
        );

        if (reduction > 0) {
          this.lmrReductions += 1;
          const bucket =
            reduction < this.lmrReductionCounts.length
              ? reduction
              : this.lmrReductionCounts.length - 1;
          this.lmrReductionCounts[bucket] += 1;

          this.nullWindowSearches += 1;
          const rawReduced = -this.negamax(
            effectiveDepth - 1 - reduction,
            -currentAlpha - 1,
            -currentAlpha,
            ply + 1,
            true,
            childHi,
            childLo,
          );
          score = rawReduced === 0 ? 0 : rawReduced;

          if (!this.aborted && score > currentAlpha) {
            this.lmrResearches += 1;
            this.nullWindowSearches += 1;
            if (isOpenWindow) {
              this.pvsScoutSearches += 1;
            }
            const rawFullZws = -this.negamax(
              effectiveDepth - 1,
              -currentAlpha - 1,
              -currentAlpha,
              ply + 1,
              true,
              childHi,
              childLo,
            );
            score = rawFullZws === 0 ? 0 : rawFullZws;

            if (!this.aborted && score > currentAlpha) {
              this.lmrResearchFailHigh += 1;
              if (isOpenWindow && score < beta) {
                this.pvsReSearches += 1;
                const rawFull = -this.negamax(
                  effectiveDepth - 1,
                  -beta,
                  -currentAlpha,
                  ply + 1,
                  true,
                  childHi,
                  childLo,
                );
                score = rawFull === 0 ? 0 : rawFull;
              }
            }
          } else {
            searchedAtFullDepth = false;
          }
        } else {
          this.nullWindowSearches += 1;
          if (isOpenWindow) {
            this.pvsScoutSearches += 1;
          }
          const rawZws = -this.negamax(
            effectiveDepth - 1,
            -currentAlpha - 1,
            -currentAlpha,
            ply + 1,
            true,
            childHi,
            childLo,
          );
          score = rawZws === 0 ? 0 : rawZws;

          if (!this.aborted && isOpenWindow && score > currentAlpha && score < beta) {
            this.pvsReSearches += 1;
            const rawFull = -this.negamax(
              effectiveDepth - 1,
              -beta,
              -currentAlpha,
              ply + 1,
              true,
              childHi,
              childLo,
            );
            score = rawFull === 0 ? 0 : rawFull;
          }
        }
      }
      const childTainted = this.lastNodeDrawTainted;
      unmakeMove(pos);

      if (this.aborted) {
        this.lastNodeDrawTainted = true;
        return 0;
      }

      if (childTainted) {
        nodeTainted = true;
      }

      if (searchedAtFullDepth && score > bestScore) {
        bestScore = score;
        bestMove = move;
      }

      if (score > currentAlpha) {
        currentAlpha = score;
        // Update triangular PV
        this.pvTable[ply][0] = move;
        const childLen = this.pvLength[ply + 1];
        for (let j = 0; j < childLen; j += 1) {
          this.pvTable[ply][j + 1] = this.pvTable[ply + 1][j];
        }
        this.pvLength[ply] = childLen + 1;
      }

      if (currentAlpha >= beta) {
        this.betaCutoffs += 1;
        this.ordering.recordBetaCutoff(mover, ply, move, effectiveDepth);
        break;
      }
    }

    // Terminal position check (checkmate takes precedence over 50/75-move rules!)
    if (legalCount === 0) {
      this.lastNodeDrawTainted = false;
      return inCheck ? -SCORE_MATE + ply : SCORE_DRAW;
    }

    // Inside search, once >= 100 half-moves (50-move claimable / 75-move auto)
    // is reached without checkmate, evaluate as draw and mark tainted so no
    // ancestor caches this draw-clock-dependent bound in the TT.
    if (ply > 0 && isFiftyMoveRule(pos)) {
      this.lastNodeDrawTainted = true;
      return SCORE_DRAW;
    }

    this.lastNodeDrawTainted = nodeTainted;

    // Store result in transposition table ONLY if free of repetition / draw-clock taint
    if (this.useTT && !nodeTainted && !halfMoveTtUnsafe) {
      let bound = BoundType.Exact;
      if (bestScore <= alphaOrig) {
        bound = BoundType.Upper;
      } else if (bestScore >= beta) {
        bound = BoundType.Lower;
      }
      this.tt.store(keyHi, keyLo, effectiveDepth, bestScore, bound, bestMove, ply);
    }

    return bestScore;
  }

  public run(options: SearchOptions): SearchResult {
    const pos = this.pos;
    const rootLegal = generateLegalMoves(pos);

    // 1. Immediate automatic terminal check at root: checkmate or stalemate
    if (rootLegal.length === 0) {
      const checkmated = isInCheck(pos, pos.sideToMove);
      const score = checkmated ? -SCORE_MATE : SCORE_DRAW;
      return {
        bestMove: null,
        bestMoveUci: null,
        pv: [],
        pvUci: [],
        scoreCp: score,
        mateIn: checkmated ? 0 : null,
        isTerminal: true,
        isAutomaticDraw: !checkmated,
        claimableDraws: [],
        terminalKind: checkmated ? 'checkmate' : 'stalemate',
        completedDepth: 0,
        stats: this.buildStats(0),
        stoppedReason: 'no_legal_moves',
      };
    }

    // 2. Automatic draw checks at root (checkmate already took precedence above)
    if (isInsufficientMaterial(pos)) {
      return {
        bestMove: null,
        bestMoveUci: null,
        pv: [],
        pvUci: [],
        scoreCp: SCORE_DRAW,
        mateIn: null,
        isTerminal: true,
        isAutomaticDraw: true,
        claimableDraws: [],
        terminalKind: 'draw_insufficient',
        completedDepth: 0,
        stats: this.buildStats(0),
        stoppedReason: 'draw',
      };
    }

    if (isSeventyFiveMoveRule(pos)) {
      return {
        bestMove: null,
        bestMoveUci: null,
        pv: [],
        pvUci: [],
        scoreCp: SCORE_DRAW,
        mateIn: null,
        isTerminal: true,
        isAutomaticDraw: true,
        claimableDraws: [],
        terminalKind: 'draw_seventy_five_move',
        completedDepth: 0,
        stats: this.buildStats(0),
        stoppedReason: 'draw',
      };
    }

    const rootKeyHi = this.historyHi[this.historyBaseIndex];
    const rootKeyLo = this.historyLo[this.historyBaseIndex];
    const rootReps = countHistoryRepetitions(
      this.historyHi,
      this.historyLo,
      this.historyBaseIndex,
      rootKeyHi,
      rootKeyLo,
      pos.halfMoveClock,
    );
    const rootRepStatus = classifyRepetition(rootReps);

    if (rootRepStatus === 'fivefold_automatic') {
      return {
        bestMove: null,
        bestMoveUci: null,
        pv: [],
        pvUci: [],
        scoreCp: SCORE_DRAW,
        mateIn: null,
        isTerminal: true,
        isAutomaticDraw: true,
        claimableDraws: [],
        terminalKind: 'draw_fivefold',
        completedDepth: 0,
        stats: this.buildStats(0),
        stoppedReason: 'draw',
      };
    }

    // 3. Claimable draws at root do NOT automatically end the game:
    // record them in `claimableDraws` while still searching and returning a legal move.
    const claimableDraws: ClaimableDrawKind[] = [];
    if (isFiftyMoveClaimable(pos)) {
      claimableDraws.push('fifty_move');
    }
    if (rootRepStatus === 'threefold_claimable') {
      claimableDraws.push('threefold_repetition');
    }

    // 4. Iterative deepening
    if (this.useTT) {
      this.tt.nextGeneration();
    }
    this.ordering.decayHistory();

    let completedDepth = 0;
    let bestMove: EncodedMove = rootLegal[0];
    let bestPv: EncodedMove[] = [rootLegal[0]];
    let bestScore = 0;
    let finalReason: SearchStopReason = 'depth_limit';

    for (let depth = 1; depth <= this.maxDepth; depth += 1) {
      this.pvLength[0] = 0;
      const score = this.negamax(
        depth,
        -SCORE_INFINITE,
        SCORE_INFINITE,
        0,
        true,
        rootKeyHi,
        rootKeyLo,
      );

      if (this.aborted) {
        finalReason = this.stopReason;
        break;
      }

      const pv = this.extractRootPv();
      if (pv.length > 0) {
        bestMove = pv[0];
        bestPv = pv;
        this.prevBestPvMove = pv[0];
      }
      bestScore = score;
      completedDepth = depth;

      const iterationStats = this.buildStats(completedDepth);
      const mateIn = scoreToMateInMoves(bestScore);

      if (options.onIterationComplete) {
        options.onIterationComplete({
          depth: completedDepth,
          bestMove,
          bestMoveUci: moveToUci(bestMove),
          scoreCp: bestScore,
          mateIn,
          pv: [...bestPv],
          pvUci: bestPv.map(moveToUci),
          stats: iterationStats,
        });
      }

      // Stop early if forced mate has been proved within the searched depth
      if (mateIn !== null && Math.abs(mateIn) * 2 <= depth) {
        finalReason = 'forced_mate';
        break;
      }

      // Check if time budget is already consumed before starting next iteration
      if (
        this.maxTimeMs !== undefined &&
        this.nowMs() - this.startTimeMs >= this.maxTimeMs
      ) {
        finalReason = 'time_limit';
        break;
      }
      if (this.externalStop && this.externalStop()) {
        finalReason = 'cancelled';
        break;
      }
    }

    const normalizedScore = bestScore === 0 ? 0 : bestScore;
    return {
      bestMove,
      bestMoveUci: moveToUci(bestMove),
      pv: [...bestPv],
      pvUci: bestPv.map(moveToUci),
      scoreCp: normalizedScore,
      mateIn: scoreToMateInMoves(normalizedScore),
      isTerminal: false,
      isAutomaticDraw: false,
      claimableDraws,
      terminalKind: 'none',
      completedDepth,
      stats: this.buildStats(completedDepth),
      stoppedReason: finalReason,
    };
  }
}

/**
 * Stateless convenience helper searching an EnginePosition clone.
 * Guarantees the caller's position is never mutated.
 */
export function searchPosition(
  position: EnginePosition,
  options: SearchOptions = {},
): SearchResult {
  const tt = new TranspositionTable(options.ttSizeBits ?? DEFAULT_TT_SIZE_BITS);
  const ordering = new MoveOrderingTables();
  const runner = new SearchRunner(
    position.clone(),
    tt,
    ordering,
    options,
    options.evaluator ?? defaultEvaluator,
  );
  return runner.run(options);
}

/**
 * Reusable synchronous FIREBRAND search engine instance maintaining its own
 * transposition table and move-ordering tables across searches.
 * Completely independent of React, DOM, browser APIs, and chess.js.
 */
export class FirebrandSearchEngine {
  private readonly tt: TranspositionTable;
  private readonly ordering: MoveOrderingTables;
  private readonly evaluator: Evaluator;

  constructor(
    ttSizeBits: number = DEFAULT_TT_SIZE_BITS,
    evaluator: Evaluator = defaultEvaluator,
  ) {
    this.tt = new TranspositionTable(ttSizeBits);
    this.ordering = new MoveOrderingTables();
    this.evaluator = evaluator;
  }

  public clearState(): void {
    this.tt.clear();
    this.ordering.clear();
  }

  public getTranspositionTable(): TranspositionTable {
    return this.tt;
  }

  public getEvaluator(): Evaluator {
    return this.evaluator;
  }

  /** Search a FirebrandCore position without mutating it. */
  public searchCore(core: FirebrandCore, options: SearchOptions = {}): SearchResult {
    const pos = new EnginePosition();
    const res = loadFenIntoPosition(pos, core.toFen(), {strict: true});
    if (!res.ok) {
      throw new Error(`Invalid position in searchCore: ${res.error}`);
    }
    return this.searchPosition(pos, options);
  }

  /** Search a FEN string directly. */
  public searchFen(fen: string, options: SearchOptions = {}): SearchResult {
    const pos = new EnginePosition();
    const res = loadFenIntoPosition(pos, fen, {strict: true});
    if (!res.ok) {
      throw new Error(`Invalid FEN in searchFen: ${res.error}`);
    }
    return this.searchPosition(pos, options);
  }

  /** Search an EnginePosition clone without mutating the supplied instance. */
  public searchPosition(
    position: EnginePosition,
    options: SearchOptions = {},
  ): SearchResult {
    if (options.clearTable) {
      this.tt.clear();
      this.ordering.clear();
    } else {
      this.tt.resetStats();
    }
    const runner = new SearchRunner(
      position.clone(),
      this.tt,
      this.ordering,
      options,
      this.evaluator,
    );
    return runner.run(options);
  }
}
