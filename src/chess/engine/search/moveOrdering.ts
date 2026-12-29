/**
 * Move ordering heuristics for alpha-beta pruning efficiency.
 *
 * Priority tiers (highest first):
 * 1. Principal variation / previous-iteration best move
 * 2. Transposition table best move
 * 3. Non-losing promotions (SEE >= -50, queen promotion prioritized)
 * 4. Good / equal captures (SEE >= 0, ordered by SEE + MVV-LVA tiebreaker)
 * 5. Small-margin minor trades (-50 <= SEE < 0, e.g. B x N)
 * 6. Losing promotions (SEE < -50)
 * 7. Killer moves (up to 2 quiet moves per ply that recently caused beta cutoffs)
 * 8. History heuristic (quiet moves rewarded by depth^2 on beta cutoffs)
 * 9. Remaining quiet moves
 * 10. Clearly unfavourable captures (SEE < -50)
 * 11. Illegal pseudo-legal captures detected by SEE
 *
 * Move ordering strictly permutes scores/selection — it NEVER adds, removes, or
 * alters any legal move.
 */

import {
  CorePieceType,
  isCaptureMove,
  isPromotionMove,
  moveCaptured,
  moveFrom,
  movePiece,
  movePromotion,
  moveTo,
  type EncodedMove,
  type EnginePosition,
} from '../core';
import {MAX_SEARCH_PLY} from './constants';
import {SEE_ILLEGAL_CAPTURE, staticExchangeEvaluation} from './see';

const SCORE_PV_MOVE = 1_000_000;
const SCORE_TT_MOVE = 900_000;
const SCORE_PROMOTION_BASE = 800_000;
const SCORE_CAPTURE_BASE = 500_000;
const SCORE_MINOR_TRADE_BASE = 450_000;
const SCORE_BAD_PROMOTION_BASE = 400_000;
const SCORE_KILLER_1 = 300_000;
const SCORE_KILLER_2 = 290_000;
const MAX_HISTORY_SCORE = 250_000;
const SCORE_BAD_CAPTURE_BASE = -100_000;
const SCORE_ILLEGAL_CAPTURE = -2_000_000;

/** Captures losing at most 50 cp (e.g. Bishop 335 for defended Knight 320) are equal trades, not blunders. */
const SEE_UNFAVOURABLE_THRESHOLD = -50;

/** MVV-LVA victim/attacker weights (index = CorePieceType 0..6). */
const MVV_LVA_VALUE = [0, 100, 320, 330, 500, 900, 10_000];

export function scoreMvvLva(victim: CorePieceType, attacker: CorePieceType): number {
  return MVV_LVA_VALUE[victim] * 16 - MVV_LVA_VALUE[attacker];
}

function captureTiebreaker(victim: CorePieceType, attacker: CorePieceType): number {
  return MVV_LVA_VALUE[victim] - (MVV_LVA_VALUE[attacker] >> 3);
}

export class MoveOrderingTables {
  /** Two killer moves per ply (indexed as ply * 2 + slot). */
  private readonly killers = new Int32Array(MAX_SEARCH_PLY * 2);
  /** History heuristic indexed by (color * 128 * 128) -> simplified (color * 64 * 64) via 0x88 squash. */
  private readonly history = new Int32Array(2 * 64 * 64);

  public clear(): void {
    this.killers.fill(0);
    this.history.fill(0);
  }

  public decayHistory(): void {
    for (let i = 0; i < this.history.length; i += 1) {
      this.history[i] = this.history[i] >> 1;
    }
  }

  private historyIndex(color: number, move: EncodedMove): number {
    const from64 = ((moveFrom(move) >> 4) << 3) | (moveFrom(move) & 7);
    const to64 = ((moveTo(move) >> 4) << 3) | (moveTo(move) & 7);
    return (color << 12) | (from64 << 6) | to64;
  }

  public isKillerMove(ply: number, move: EncodedMove): boolean {
    if (ply < 0 || ply >= MAX_SEARCH_PLY) {
      return false;
    }
    const base = ply * 2;
    return this.killers[base] === move || this.killers[base + 1] === move;
  }

  public getHistoryScore(color: number, move: EncodedMove): number {
    return this.history[this.historyIndex(color, move)];
  }

  public recordBetaCutoff(
    color: number,
    ply: number,
    move: EncodedMove,
    depth: number,
  ): void {
    // Only record quiet moves in killer / history tables
    if (isCaptureMove(move) || isPromotionMove(move)) {
      return;
    }

    if (ply >= 0 && ply < MAX_SEARCH_PLY) {
      const base = ply * 2;
      if (this.killers[base] !== move) {
        this.killers[base + 1] = this.killers[base];
        this.killers[base] = move;
      }
    }

    const idx = this.historyIndex(color, move);
    const next = this.history[idx] + depth * depth;
    this.history[idx] = next > MAX_HISTORY_SCORE ? MAX_HISTORY_SCORE : next;
  }

  public scoreMove(
    move: EncodedMove,
    color: number,
    ply: number,
    pvMove: EncodedMove,
    ttMove: EncodedMove,
    pos?: EnginePosition,
    assumeMoverNotInCheck: boolean = false,
  ): number {
    if (pvMove !== 0 && move === pvMove) return SCORE_PV_MOVE;
    if (ttMove !== 0 && move === ttMove) return SCORE_TT_MOVE;

    if (isPromotionMove(move)) {
      const promo = movePromotion(move);
      const promoBonus = promo === CorePieceType.Queen ? 900 : promo * 100;
      const capBonus = isCaptureMove(move)
        ? scoreMvvLva(moveCaptured(move), movePiece(move))
        : 0;
      if (pos) {
        const see = staticExchangeEvaluation(pos, move, assumeMoverNotInCheck);
        if (see <= SEE_ILLEGAL_CAPTURE) {
          return SCORE_ILLEGAL_CAPTURE;
        }
        if (see < SEE_UNFAVOURABLE_THRESHOLD) {
          return SCORE_BAD_PROMOTION_BASE + promoBonus + Math.max(-20_000, see) * 4;
        }
        return SCORE_PROMOTION_BASE + promoBonus + Math.min(10_000, see) * 16 + capBonus;
      }
      return SCORE_PROMOTION_BASE + promoBonus + capBonus;
    }

    if (isCaptureMove(move)) {
      const victim = moveCaptured(move);
      const attacker = movePiece(move);
      if (pos) {
        const see = staticExchangeEvaluation(pos, move, assumeMoverNotInCheck);
        if (see <= SEE_ILLEGAL_CAPTURE) {
          return SCORE_ILLEGAL_CAPTURE;
        }
        if (see >= 0) {
          return (
            SCORE_CAPTURE_BASE +
            Math.min(15_000, see) * 32 +
            captureTiebreaker(victim, attacker)
          );
        }
        if (see >= SEE_UNFAVOURABLE_THRESHOLD) {
          return (
            SCORE_MINOR_TRADE_BASE +
            see * 32 +
            captureTiebreaker(victim, attacker)
          );
        }
        return (
          SCORE_BAD_CAPTURE_BASE +
          Math.max(-15_000, see) * 32 +
          captureTiebreaker(victim, attacker)
        );
      }
      return SCORE_CAPTURE_BASE + scoreMvvLva(victim, attacker);
    }

    if (ply >= 0 && ply < MAX_SEARCH_PLY) {
      const base = ply * 2;
      if (this.killers[base] === move) return SCORE_KILLER_1;
      if (this.killers[base + 1] === move) return SCORE_KILLER_2;
    }

    return this.history[this.historyIndex(color, move)];
  }

  /**
   * Populate parallel `scores` buffer for all `count` moves.
   * Paired with incremental selection sort (`pickBestMove`), this avoids full
   * array sorting when an early alpha-beta cutoff occurs.
   */
  public scoreMovesInto(
    moves: Int32Array | number[],
    scores: Int32Array,
    count: number,
    color: number,
    ply: number,
    pvMove: EncodedMove,
    ttMove: EncodedMove,
    pos?: EnginePosition,
    assumeMoverNotInCheck: boolean = false,
  ): void {
    for (let i = 0; i < count; i += 1) {
      scores[i] = this.scoreMove(
        moves[i],
        color,
        ply,
        pvMove,
        ttMove,
        pos,
        assumeMoverNotInCheck,
      );
    }
  }
}

/**
 * Swap the highest-scoring move in `[startIndex, count)` into `startIndex`
 * and return it (incremental selection sort).
 */
export function pickBestMove(
  moves: Int32Array | number[],
  scores: Int32Array,
  startIndex: number,
  count: number,
): EncodedMove {
  let bestIdx = startIndex;
  let bestScore = scores[startIndex];

  for (let i = startIndex + 1; i < count; i += 1) {
    if (scores[i] > bestScore) {
      bestScore = scores[i];
      bestIdx = i;
    }
  }

  if (bestIdx !== startIndex) {
    const tmpMove = moves[startIndex];
    moves[startIndex] = moves[bestIdx];
    moves[bestIdx] = tmpMove;

    const tmpScore = scores[startIndex];
    scores[startIndex] = scores[bestIdx];
    scores[bestIdx] = tmpScore;
  }

  return moves[startIndex];
}
