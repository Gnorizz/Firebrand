/**
 * FIREBRAND Stage 3 Corrective Maintenance — Endgame Evaluation Scaling.
 *
 * Conservative, position-aware adjustments for non-mating / fortress minor-piece
 * endgames that raw material values drastically overstate:
 *
 * 1. `knights_vs_king` (K+2N vs K):
 *    NOT an automatic FIDE insufficient-material draw (mate is theoretically
 *    possible with cooperation), so `isInsufficientMaterial()` remains `false`.
 *    Static evaluation is heavily scaled toward zero so the engine does not
 *    treat K+2N vs K as a ~+700 cp forced win.
 *
 * 2. `knight_vs_pawn` (K+N vs K+P, single pawn, no other pieces):
 *    The knight side cannot force checkmate against correct defence; its best
 *    realistic outcome is a draw (`0`, achieved automatically if the pawn is
 *    captured cleanly). Without capping the knight side's positive material
 *    advantage, shallow searches decline safe pawn captures because raw eval
 *    prefers keeping the ~+100..200 cp knight-vs-pawn mirage over `0`.
 *    Capping positive knight-side scores at `-pawnRisk` preserves losing
 *    knight-side evaluations (e.g. unstoppable pawn) while ensuring safe
 *    drawing captures are preferred over dangerous pawn advances.
 *
 * 3. `wrong_bishop_rook_pawn_fortress` (wrong-colour K+B+rook-pawn(s) vs K):
 *    Position-aware fortress detection. Applies ONLY when:
 *    - Attacker has exactly 1 bishop, no other non-king pieces, and >= 1 pawn
 *      all located on the same single rook file (`a` or `h`).
 *    - Defender has ONLY its king.
 *    - Bishop square colour differs from the promotion corner colour.
 *    - Defender king either already occupies the 2x2 promotion-corner fortress
 *      zone (`Chebyshev distance <= 1`), OR is to move at distance 2 with at
 *      least one safe step into that 2x2 zone (not attacked by attacker's king,
 *      pawn, or bishop).
 *    Cut-off defender kings and right-colour bishops remain completely untouched.
 *
 * Pure, zero-allocation, colour-symmetric, and never mutates `pos`.
 */

import {
  ALL_SQUARES_0X88,
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  KING_OFFSETS,
  getPieceColor,
  getPieceType,
  isOnBoard,
  squareFile,
  squareRank,
  type EnginePosition,
} from '../core';

export type SpecialEndgameKind =
  | 'none'
  | 'knights_vs_king'
  | 'knight_vs_pawn'
  | 'wrong_bishop_rook_pawn_fortress';

/**
 * Configurable constants for conservative special-endgame evaluation scaling.
 * Preserves all exact baseline numeric values by default.
 */
export interface EvalEndgameWeights {
  readonly drawishScaleDivisor: number;
  readonly drawishMaxCp: number;
  readonly knightVsPawnRiskPerRankCp: number;
  readonly knightVsPawnBaseOffsetCp: number;
  readonly knightVsPawnTiebreakMaxCp: number;
  readonly knightVsPawnTiebreakDivisorCp: number;
}

export const DEFAULT_ENDGAME_WEIGHTS: EvalEndgameWeights = Object.freeze({
  drawishScaleDivisor: 32,
  drawishMaxCp: 24,
  knightVsPawnRiskPerRankCp: 6,
  knightVsPawnBaseOffsetCp: 2,
  knightVsPawnTiebreakMaxCp: 4,
  knightVsPawnTiebreakDivisorCp: 48,
});

interface EndgameScanResult {
  readonly kind: SpecialEndgameKind;
  /** Sign from White's perspective (+1 = White has the minor piece(s), -1 = Black). */
  readonly strongSign: number;
  /** Relative advancement rank (1..6) for `knight_vs_pawn` pawn pressure. */
  readonly pawnRelRank: number;
}

const NO_SPECIAL_ENDGAME: EndgameScanResult = {
  kind: 'none',
  strongSign: 0,
  pawnRelRank: 0,
};

function isBishopAttackingSquare(
  board: Int8Array,
  bishopSq: number,
  targetSq: number,
  ignoreSq: number,
): boolean {
  const br = squareRank(bishopSq);
  const bf = squareFile(bishopSq);
  const tr = squareRank(targetSq);
  const tf = squareFile(targetSq);
  const dr = tr - br;
  const df = tf - bf;
  if (dr === 0 || Math.abs(dr) !== Math.abs(df)) {
    return false;
  }

  const stepR = dr > 0 ? 1 : -1;
  const stepF = df > 0 ? 1 : -1;
  const step = stepR * 16 + stepF;
  let sq = bishopSq + step;
  while (sq !== targetSq) {
    if (sq !== ignoreSq && board[sq] !== EMPTY_SQUARE) {
      return false;
    }
    sq += step;
  }
  return true;
}

function isDefenderStepSafeForFortress(
  board: Int8Array,
  defenderKingSq: number,
  targetSq: number,
  attackerColor: CoreColor,
  attackerKingSq: number,
  attackerBishopSq: number,
): boolean {
  const tr = squareRank(targetSq);
  const tf = squareFile(targetSq);

  // Attacker king adjacency
  if (
    Math.abs(tr - squareRank(attackerKingSq)) <= 1 &&
    Math.abs(tf - squareFile(attackerKingSq)) <= 1
  ) {
    return false;
  }

  // Attacker bishop ray (ignoring defenderKingSq since the king is moving off it)
  if (isBishopAttackingSquare(board, attackerBishopSq, targetSq, defenderKingSq)) {
    return false;
  }

  // Attacker pawn diagonal attack
  const pawnDir = attackerColor === CoreColor.White ? 1 : -1;
  const pawnAttackRank = tr - pawnDir;
  if (pawnAttackRank >= 0 && pawnAttackRank <= 7) {
    for (let df = -1; df <= 1; df += 2) {
      const pf = tf + df;
      if (pf < 0 || pf > 7) continue;
      const pSq = (pawnAttackRank << 4) | pf;
      const code = board[pSq];
      if (
        code !== EMPTY_SQUARE &&
        getPieceColor(code) === attackerColor &&
        getPieceType(code) === CorePieceType.Pawn
      ) {
        return false;
      }
    }
  }

  return true;
}

function scanSpecialEndgame(pos: EnginePosition): EndgameScanResult {
  const board = pos.board;

  let wPawns = 0;
  let bPawns = 0;
  let wKnights = 0;
  let bKnights = 0;
  let wBishops = 0;
  let bBishops = 0;

  let wBishopSq = -1;
  let bBishopSq = -1;
  let wPawnSq = -1;
  let bPawnSq = -1;
  let wAllPawnsFile = -1;
  let bAllPawnsFile = -1;
  let wAllSameFile = true;
  let bAllSameFile = true;

  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq = ALL_SQUARES_0X88[i];
    const code = board[sq];
    if (code === EMPTY_SQUARE) continue;

    const type = getPieceType(code);
    if (type === CorePieceType.King) continue;

    // Rooks or queens exclude all three special minor-piece endgames
    if (type === CorePieceType.Rook || type === CorePieceType.Queen) {
      return NO_SPECIAL_ENDGAME;
    }

    const color = getPieceColor(code);
    if (type === CorePieceType.Pawn) {
      const file = squareFile(sq);
      if (color === CoreColor.White) {
        wPawns += 1;
        wPawnSq = sq;
        if (wAllPawnsFile === -1) {
          wAllPawnsFile = file;
        } else if (wAllPawnsFile !== file) {
          wAllSameFile = false;
        }
      } else {
        bPawns += 1;
        bPawnSq = sq;
        if (bAllPawnsFile === -1) {
          bAllPawnsFile = file;
        } else if (bAllPawnsFile !== file) {
          bAllSameFile = false;
        }
      }
    } else if (type === CorePieceType.Knight) {
      if (color === CoreColor.White) {
        wKnights += 1;
      } else {
        bKnights += 1;
      }
    } else if (type === CorePieceType.Bishop) {
      if (color === CoreColor.White) {
        wBishops += 1;
        wBishopSq = sq;
      } else {
        bBishops += 1;
        bBishopSq = sq;
      }
    }
  }

  // 1. K+2N vs K (neither side has pawns or bishops)
  if (wPawns === 0 && bPawns === 0 && wBishops === 0 && bBishops === 0) {
    if (wKnights === 2 && bKnights === 0) {
      return {kind: 'knights_vs_king', strongSign: 1, pawnRelRank: 0};
    }
    if (bKnights === 2 && wKnights === 0) {
      return {kind: 'knights_vs_king', strongSign: -1, pawnRelRank: 0};
    }
  }

  // 2. K+N vs K+P (single pawn, no bishops or extra knights)
  if (wBishops === 0 && bBishops === 0) {
    if (wKnights === 1 && wPawns === 0 && bKnights === 0 && bPawns === 1) {
      const relRank = 7 - squareRank(bPawnSq);
      return {kind: 'knight_vs_pawn', strongSign: 1, pawnRelRank: relRank};
    }
    if (bKnights === 1 && bPawns === 0 && wKnights === 0 && wPawns === 1) {
      const relRank = squareRank(wPawnSq);
      return {kind: 'knight_vs_pawn', strongSign: -1, pawnRelRank: relRank};
    }
  }

  // 3. Wrong-colour bishop + rook pawn(s) vs lone king (position-aware fortress)
  if (wKnights === 0 && bKnights === 0) {
    const isWhiteAttacker =
      wBishops === 1 &&
      bBishops === 0 &&
      wPawns >= 1 &&
      bPawns === 0 &&
      wAllSameFile &&
      (wAllPawnsFile === 0 || wAllPawnsFile === 7);
    const isBlackAttacker =
      bBishops === 1 &&
      wBishops === 0 &&
      bPawns >= 1 &&
      wPawns === 0 &&
      bAllSameFile &&
      (bAllPawnsFile === 0 || bAllPawnsFile === 7);

    if (isWhiteAttacker || isBlackAttacker) {
      const attackerColor = isWhiteAttacker ? CoreColor.White : CoreColor.Black;
      const defenderColor = isWhiteAttacker ? CoreColor.Black : CoreColor.White;
      const bishopSq = isWhiteAttacker ? wBishopSq : bBishopSq;
      const pawnFile = isWhiteAttacker ? wAllPawnsFile : bAllPawnsFile;
      const cornerRank = isWhiteAttacker ? 7 : 0;
      const cornerFile = pawnFile;

      const bishopParity = (squareRank(bishopSq) + squareFile(bishopSq)) & 1;
      const cornerParity = (cornerRank + cornerFile) & 1;

      if (bishopParity !== cornerParity) {
        const defenderKingSq = isWhiteAttacker ? pos.blackKingSq : pos.whiteKingSq;
        const attackerKingSq = isWhiteAttacker ? pos.whiteKingSq : pos.blackKingSq;

        if (defenderKingSq >= 0 && attackerKingSq >= 0) {
          const dkDist = Math.max(
            Math.abs(squareRank(defenderKingSq) - cornerRank),
            Math.abs(squareFile(defenderKingSq) - cornerFile),
          );

          // Zone A: defender king already holds the 2x2 promotion-corner fortress zone
          if (dkDist <= 1) {
            return {
              kind: 'wrong_bishop_rook_pawn_fortress',
              strongSign: isWhiteAttacker ? 1 : -1,
              pawnRelRank: 0,
            };
          }

          // Zone B: defender king is one step outside and to move with a safe entry step
          if (dkDist === 2 && pos.sideToMove === defenderColor) {
            for (let d = 0; d < KING_OFFSETS.length; d += 1) {
              const nextSq = defenderKingSq + KING_OFFSETS[d];
              if (!isOnBoard(nextSq)) continue;
              const nextDist = Math.max(
                Math.abs(squareRank(nextSq) - cornerRank),
                Math.abs(squareFile(nextSq) - cornerFile),
              );
              if (nextDist > 1) continue;
              const occupant = board[nextSq];
              if (occupant !== EMPTY_SQUARE && getPieceColor(occupant) === defenderColor) {
                continue;
              }
              if (
                isDefenderStepSafeForFortress(
                  board,
                  defenderKingSq,
                  nextSq,
                  attackerColor,
                  attackerKingSq,
                  bishopSq,
                )
              ) {
                return {
                  kind: 'wrong_bishop_rook_pawn_fortress',
                  strongSign: isWhiteAttacker ? 1 : -1,
                  pawnRelRank: 0,
                };
              }
            }
          }
        }
      }
    }
  }

  return NO_SPECIAL_ENDGAME;
}

/** Classify whether `pos` matches one of the recognized special minor-piece endgames. */
export function classifySpecialEndgame(pos: EnginePosition): SpecialEndgameKind {
  return scanSpecialEndgame(pos).kind;
}

/**
 * Apply conservative endgame scaling to a raw White-perspective centipawn score.
 * Fast-paths out immediately whenever `phase === 0` or `phase > 2`.
 */
export function scaleEndgameScore(
  pos: EnginePosition,
  rawWhiteScore: number,
  phase: number,
  weights: EvalEndgameWeights = DEFAULT_ENDGAME_WEIGHTS,
): number {
  if (phase === 0 || phase > 2) {
    return rawWhiteScore;
  }

  const scan = scanSpecialEndgame(pos);
  if (scan.kind === 'none') {
    return rawWhiteScore;
  }

  const strongAdv = rawWhiteScore * scan.strongSign;

  if (
    scan.kind === 'knights_vs_king' ||
    scan.kind === 'wrong_bishop_rook_pawn_fortress'
  ) {
    if (strongAdv <= 0) {
      return rawWhiteScore;
    }
    const scaledAdv = Math.min(
      weights.drawishMaxCp,
      Math.round(strongAdv / weights.drawishScaleDivisor),
    );
    const adjusted = scaledAdv * scan.strongSign;
    return adjusted === 0 ? 0 : adjusted;
  }

  // knight_vs_pawn: cap the knight side's score strictly below 0 so safe
  // pawn-capturing draws (0) always beat leaving an uncaptured pawn on the
  // board, while preserving a small positional tie-breaker (centralized king/
  // knight) and leaving already-negative scores (e.g. unstoppable pawn) intact.
  const clampedRank = Math.max(1, Math.min(6, scan.pawnRelRank));
  const baseRisk = clampedRank * weights.knightVsPawnRiskPerRankCp;
  const positionalTiebreak =
    strongAdv > 0
      ? Math.min(
          weights.knightVsPawnTiebreakMaxCp,
          Math.floor(strongAdv / weights.knightVsPawnTiebreakDivisorCp),
        )
      : 0;
  const maxAllowedStrongAdv =
    -(baseRisk + weights.knightVsPawnBaseOffsetCp) + positionalTiebreak;
  if (strongAdv > maxAllowedStrongAdv) {
    const adjusted = maxAllowedStrongAdv * scan.strongSign;
    return adjusted === 0 ? 0 : adjusted;
  }

  return rawWhiteScore;
}
