/**
 * Quiescence search to reduce horizon-effect blunders at leaf nodes.
 *
 * Guarantees:
 * - When NOT in check: uses stand-pat evaluation and searches only legal
 *   captures and promotions.
 * - When IN check: NEVER uses stand-pat; searches ALL legal check evasions
 *   and returns exact mate score (-SCORE_MATE + ply) if no evasion exists.
 * - Bounded by MAX_QUIESCENCE_DEPTH and MAX_SEARCH_PLY safeguards.
 */

import {
  NO_SQUARE,
  generatePseudoLegalMovesInto,
  isCaptureMove,
  isInCheck,
  isPromotionMove,
  makeMove,
  unmakeMove,
} from '../core';
import {
  MAX_QUIESCENCE_DEPTH,
  MAX_SEARCH_PLY,
  SCORE_DRAW,
  SCORE_MATE,
} from './constants';
import {isFiftyMoveRule, isInsufficientMaterial} from './draws';
import {defaultEvaluator} from './evaluation';
import {pickBestMove, type MoveOrderingTables} from './moveOrdering';
import {STATIC_EVAL_NONE, type TranspositionTable} from './transpositionTable';
import type {Evaluator} from './types';
import {
  getEffectiveEnPassantFile,
  updateZobristAfterMoveInto,
  type MutableZobristKey,
} from './zobrist';
import type {EnginePosition} from '../core';

export interface QuiescenceState {
  pos: EnginePosition;
  ordering: MoveOrderingTables;
  evaluator?: Evaluator;
  tt?: TranspositionTable;
  useTT?: boolean;
  tempKey?: MutableZobristKey;
  moveBuffers: Int32Array[];
  scoreBuffers: Int32Array[];
  qNodes: number;
  evalCalls?: number;
  evalCacheHits?: number;
  drawTainted: boolean;
  shouldAbort: () => boolean;
  isAborted: () => boolean;
}

function hasAnyLegalMove(
  pos: EnginePosition,
  moves: Int32Array,
  mover: number,
): boolean {
  const pseudoCount = generatePseudoLegalMovesInto(pos, moves);
  for (let i = 0; i < pseudoCount; i += 1) {
    makeMove(pos, moves[i]);
    const illegal = isInCheck(pos, mover);
    unmakeMove(pos);
    if (!illegal) {
      return true;
    }
  }
  return false;
}

function evaluateWithOptionalCache(
  state: QuiescenceState,
  pos: EnginePosition,
  hasKey: boolean,
  keyHi: number,
  keyLo: number,
): number {
  const tt = state.tt;
  if (hasKey && state.useTT && tt !== undefined) {
    const cached = tt.probeStaticEval(keyHi, keyLo);
    if (cached !== STATIC_EVAL_NONE) {
      if (state.evalCacheHits !== undefined) {
        state.evalCacheHits += 1;
      }
      return cached;
    }
    const val = (state.evaluator ?? defaultEvaluator).evaluate(pos);
    if (state.evalCalls !== undefined) {
      state.evalCalls += 1;
    }
    tt.storeStaticEval(keyHi, keyLo, val);
    return val;
  }

  if (state.evalCalls !== undefined) {
    state.evalCalls += 1;
  }
  return (state.evaluator ?? defaultEvaluator).evaluate(pos);
}

export function quiescenceSearch(
  state: QuiescenceState,
  alpha: number,
  beta: number,
  ply: number,
  qPly: number,
  keyHi?: number,
  keyLo?: number,
): number {
  state.qNodes += 1;

  if (state.shouldAbort()) {
    return 0;
  }

  const pos = state.pos;
  const mover = pos.sideToMove;
  const inCheck = isInCheck(pos, mover);

  if (!inCheck && isInsufficientMaterial(pos)) {
    return SCORE_DRAW;
  }

  const bufIdx = ply;
  const moves = state.moveBuffers[bufIdx];

  // Ensure checkmate takes precedence over draw thresholds at the depth cap
  // and whenever halfMoveClock >= 100 (50-move claimable / 75-move automatic).
  if (inCheck && isFiftyMoveRule(pos)) {
    if (!hasAnyLegalMove(pos, moves, mover)) {
      return -SCORE_MATE + ply;
    }
    state.drawTainted = true;
    return SCORE_DRAW;
  }

  const hasKey = keyHi !== undefined && keyLo !== undefined;
  const curHi = hasKey ? keyHi : 0;
  const curLo = hasKey ? keyLo : 0;

  if (ply >= MAX_SEARCH_PLY || qPly >= MAX_QUIESCENCE_DEPTH) {
    if (inCheck && !hasAnyLegalMove(pos, moves, mover)) {
      return -SCORE_MATE + ply;
    }
    if (!inCheck && isFiftyMoveRule(pos)) {
      state.drawTainted = true;
      return SCORE_DRAW;
    }
    return evaluateWithOptionalCache(state, pos, hasKey, curHi, curLo);
  }

  if (!inCheck && isFiftyMoveRule(pos)) {
    state.drawTainted = true;
    return SCORE_DRAW;
  }

  let currentAlpha = alpha;

  if (!inCheck) {
    const standPat = evaluateWithOptionalCache(state, pos, hasKey, curHi, curLo);
    if (standPat >= beta) {
      return beta;
    }
    if (standPat > currentAlpha) {
      currentAlpha = standPat;
    }
  }

  const scores = state.scoreBuffers[bufIdx];
  const pseudoCount = generatePseudoLegalMovesInto(pos, moves);

  // Filter moves to tactical continuations (captures/promotions) unless in check
  let candidateCount = 0;
  if (inCheck) {
    candidateCount = pseudoCount;
  } else {
    for (let i = 0; i < pseudoCount; i += 1) {
      const m = moves[i];
      if (isCaptureMove(m) || isPromotionMove(m)) {
        moves[candidateCount] = m;
        candidateCount += 1;
      }
    }
  }

  state.ordering.scoreMovesInto(moves, scores, candidateCount, mover, ply, 0, 0, pos, !inCheck);

  const trackKeys = hasKey && state.useTT === true && state.tt !== undefined && state.tempKey !== undefined;
  let legalSearched = 0;

  for (let i = 0; i < candidateCount; i += 1) {
    const move = pickBestMove(moves, scores, i, candidateCount);
    const prevEpFile =
      trackKeys && pos.enPassantSq !== NO_SQUARE
        ? getEffectiveEnPassantFile(pos)
        : -1;
    const undo = makeMove(pos, move);

    if (isInCheck(pos, mover)) {
      unmakeMove(pos);
      continue;
    }

    legalSearched += 1;
    let rawScore: number;
    if (trackKeys) {
      const tempKey = state.tempKey!;
      updateZobristAfterMoveInto(tempKey, curHi, curLo, pos, undo, prevEpFile);
      const childHi = tempKey.hi;
      const childLo = tempKey.lo;
      rawScore = -quiescenceSearch(
        state,
        -beta,
        -currentAlpha,
        ply + 1,
        qPly + 1,
        childHi,
        childLo,
      );
    } else {
      rawScore = -quiescenceSearch(
        state,
        -beta,
        -currentAlpha,
        ply + 1,
        qPly + 1,
      );
    }
    const score = rawScore === 0 ? 0 : rawScore;
    unmakeMove(pos);

    if (state.isAborted()) {
      return 0;
    }

    if (score >= beta) {
      return beta;
    }
    if (score > currentAlpha) {
      currentAlpha = score;
    }
  }

  // If in check and zero legal evasions exist, this is checkmate!
  if (inCheck && legalSearched === 0) {
    return -SCORE_MATE + ply;
  }

  return currentAlpha;
}
