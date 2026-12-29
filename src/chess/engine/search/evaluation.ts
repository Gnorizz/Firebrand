/**
 * FIREBRAND — Tapered Static Position Evaluator (Unified & Pluggable).
 *
 * Score convention:
 * - Units: centipawns (100 = 1 pawn).
 * - `evaluate(pos)` returns the score from the **side-to-move** perspective
 *   (positive = good for mover) for direct negamax compatibility.
 * - `evaluateBreakdown(pos)` exposes every component from White's perspective
 *   plus `totalSideToMove` and the interpolated game `phase` in [0, maxGamePhase].
 * - Pure & side-effect-free: never mutates `pos`.
 *
 * Architecture:
 * - `HandcraftedEvaluator` implements the pluggable `Evaluator` interface and
 *   compiles an immutable `EvalWeights` config once at construction time into
 *   flat scalar/typed-array fields.
 * - Both `evaluate(pos)` and `evaluateBreakdown(pos)` delegate to the **single**
 *   internal `computeEvaluation()` routine, guaranteeing they cannot drift apart.
 * - All scratch buffers live on the evaluator instance (zero heap allocations
 *   inside `evaluate(pos)` — no closures, no arrays, no objects created).
 */

import {
  ALL_SQUARES_0X88,
  BISHOP_OFFSETS,
  CoreColor,
  CorePieceType,
  EMPTY_SQUARE,
  KING_OFFSETS,
  KNIGHT_OFFSETS,
  PIECE_BP,
  PIECE_WP,
  ROOK_OFFSETS,
  getPieceColor,
  getPieceType,
  isOnBoard,
  makeSquare,
  squareFile,
  squareRank,
  type EnginePosition,
} from '../core';
import {scaleEndgameScore, type EvalEndgameWeights} from './endgame';
import {DEFAULT_EVAL_WEIGHTS, type EvalWeights} from './evalWeights';
import type {EvaluationBreakdown, EvaluationTermPair, Evaluator} from './types';

/**
 * Pre-flattened, allocation-free representation of `EvalWeights` compiled once
 * when constructing a `HandcraftedEvaluator`. Never mutated after creation.
 */
interface CompiledEvalWeights {
  readonly maxGamePhase: number;
  readonly phaseWeights: Int8Array;
  readonly materialMg: Int16Array;
  readonly materialEg: Int16Array;
  readonly pstMg: readonly (Readonly<Int16Array> | null)[];
  readonly pstEg: readonly (Readonly<Int16Array> | null)[];

  readonly bishopPairMg: number;
  readonly bishopPairEg: number;

  readonly doubledPawnMg: number;
  readonly doubledPawnEg: number;
  readonly isolatedPawnMg: number;
  readonly isolatedPawnEg: number;
  readonly backwardPawnMg: number;
  readonly backwardPawnEg: number;
  readonly protectedPawnMg: number;
  readonly protectedPawnEg: number;
  readonly connectedPassedMg: number;
  readonly connectedPassedEg: number;
  readonly passedPawnMg: Int16Array;
  readonly passedPawnEg: Int16Array;

  readonly rookOpenFileMg: number;
  readonly rookOpenFileEg: number;
  readonly rookSemiOpenFileMg: number;
  readonly rookSemiOpenFileEg: number;
  readonly rookSeventhRankMg: number;
  readonly rookSeventhRankEg: number;

  readonly mobKnightMg: number;
  readonly mobKnightEg: number;
  readonly mobKnightOffset: number;
  readonly mobKnightCenterMg: number;
  readonly mobBishopMg: number;
  readonly mobBishopEg: number;
  readonly mobBishopOffset: number;
  readonly mobRookMg: number;
  readonly mobRookEg: number;
  readonly mobRookOffset: number;
  readonly mobQueenMg: number;
  readonly mobQueenEg: number;
  readonly mobQueenOffset: number;

  readonly shieldPawnCloseMg: number;
  readonly shieldPawnFarMg: number;
  readonly kingOpenFilePenaltyMg: number;
  readonly kingSemiOpenFilePenaltyMg: number;
  readonly kingZoneAttackWeight: Int8Array;
  readonly kingAttackSingleMultiplierMg: number;
  readonly kingAttackMultiFactorMg: number;
  readonly kingAttackMaxMg: number;

  readonly centerPawnMg: number;
  readonly centerPawnEg: number;
  readonly extendedCenterSpaceMg: number;
  readonly minorUndevelopedPenaltyMg: number;

  readonly tempoBonusMg: number;
  readonly tempoBonusEg: number;

  readonly endgame: EvalEndgameWeights;
}

/**
 * Instance-scoped reusable scratch buffers and breakdown output slots.
 * Sized to 64 squares for pawn/rook lists so even unusual multi-promoted
 * test boards never truncate.
 */
interface EvalScratch {
  readonly wpByFile: Uint8Array;
  readonly bpByFile: Uint8Array;
  readonly wMinRank: Int8Array;
  readonly bMaxRank: Int8Array;
  readonly wPawns: Int8Array;
  readonly bPawns: Int8Array;
  readonly wRooks: Int8Array;
  readonly bRooks: Int8Array;
  readonly passedFiles: Uint8Array;

  phase: number;
  matMg: number;
  matEg: number;
  pstMg: number;
  pstEg: number;
  pawnMg: number;
  pawnEg: number;
  mobMg: number;
  mobEg: number;
  bpMg: number;
  bpEg: number;
  rookMg: number;
  rookEg: number;
  kingSafetyMg: number;
  centerMg: number;
  centerEg: number;
  devMg: number;
  tempoMg: number;
  tempoEg: number;
  totalWhitePerspective: number;
  totalSideToMove: number;
}

function createEvalScratch(): EvalScratch {
  return {
    wpByFile: new Uint8Array(8),
    bpByFile: new Uint8Array(8),
    wMinRank: new Int8Array(8),
    bMaxRank: new Int8Array(8),
    wPawns: new Int8Array(64),
    bPawns: new Int8Array(64),
    wRooks: new Int8Array(64),
    bRooks: new Int8Array(64),
    passedFiles: new Uint8Array(8),

    phase: 0,
    matMg: 0,
    matEg: 0,
    pstMg: 0,
    pstEg: 0,
    pawnMg: 0,
    pawnEg: 0,
    mobMg: 0,
    mobEg: 0,
    bpMg: 0,
    bpEg: 0,
    rookMg: 0,
    rookEg: 0,
    kingSafetyMg: 0,
    centerMg: 0,
    centerEg: 0,
    devMg: 0,
    tempoMg: 0,
    tempoEg: 0,
    totalWhitePerspective: 0,
    totalSideToMove: 0,
  };
}

function compilePieceRecord(rec: Readonly<Record<CorePieceType, number>>, out: Int8Array | Int16Array): void {
  out[CorePieceType.None] = rec[CorePieceType.None];
  out[CorePieceType.Pawn] = rec[CorePieceType.Pawn];
  out[CorePieceType.Knight] = rec[CorePieceType.Knight];
  out[CorePieceType.Bishop] = rec[CorePieceType.Bishop];
  out[CorePieceType.Rook] = rec[CorePieceType.Rook];
  out[CorePieceType.Queen] = rec[CorePieceType.Queen];
  out[CorePieceType.King] = rec[CorePieceType.King];
}

function compileEvalWeights(w: EvalWeights): CompiledEvalWeights {
  const phaseWeights = new Int8Array(7);
  compilePieceRecord(w.phaseWeights, phaseWeights);

  const materialMg = new Int16Array(7);
  compilePieceRecord(w.materialMg, materialMg);

  const materialEg = new Int16Array(7);
  compilePieceRecord(w.materialEg, materialEg);

  const kingZoneAttackWeight = new Int8Array(7);
  compilePieceRecord(w.kingSafety.zoneAttackWeights, kingZoneAttackWeight);

  return {
    maxGamePhase: w.maxGamePhase,
    phaseWeights,
    materialMg,
    materialEg,
    pstMg: [
      null,
      w.pst.pawnMg,
      w.pst.knightMg,
      w.pst.bishopMg,
      w.pst.rookMg,
      w.pst.queenMg,
      w.pst.kingMg,
    ],
    pstEg: [
      null,
      w.pst.pawnEg,
      w.pst.knightEg,
      w.pst.bishopEg,
      w.pst.rookEg,
      w.pst.queenEg,
      w.pst.kingEg,
    ],

    bishopPairMg: w.bishopPair.mg,
    bishopPairEg: w.bishopPair.eg,

    doubledPawnMg: w.pawn.doubledMg,
    doubledPawnEg: w.pawn.doubledEg,
    isolatedPawnMg: w.pawn.isolatedMg,
    isolatedPawnEg: w.pawn.isolatedEg,
    backwardPawnMg: w.pawn.backwardMg,
    backwardPawnEg: w.pawn.backwardEg,
    protectedPawnMg: w.pawn.protectedMg,
    protectedPawnEg: w.pawn.protectedEg,
    connectedPassedMg: w.pawn.connectedPassedMg,
    connectedPassedEg: w.pawn.connectedPassedEg,
    passedPawnMg: new Int16Array(w.pawn.passedMg),
    passedPawnEg: new Int16Array(w.pawn.passedEg),

    rookOpenFileMg: w.rook.openFileMg,
    rookOpenFileEg: w.rook.openFileEg,
    rookSemiOpenFileMg: w.rook.semiOpenFileMg,
    rookSemiOpenFileEg: w.rook.semiOpenFileEg,
    rookSeventhRankMg: w.rook.seventhRankMg,
    rookSeventhRankEg: w.rook.seventhRankEg,

    mobKnightMg: w.mobility.knightMg,
    mobKnightEg: w.mobility.knightEg,
    mobKnightOffset: w.mobility.knightOffset,
    mobKnightCenterMg: w.mobility.knightCenterMg,
    mobBishopMg: w.mobility.bishopMg,
    mobBishopEg: w.mobility.bishopEg,
    mobBishopOffset: w.mobility.bishopOffset,
    mobRookMg: w.mobility.rookMg,
    mobRookEg: w.mobility.rookEg,
    mobRookOffset: w.mobility.rookOffset,
    mobQueenMg: w.mobility.queenMg,
    mobQueenEg: w.mobility.queenEg,
    mobQueenOffset: w.mobility.queenOffset,

    shieldPawnCloseMg: w.kingSafety.shieldPawnCloseMg,
    shieldPawnFarMg: w.kingSafety.shieldPawnFarMg,
    kingOpenFilePenaltyMg: w.kingSafety.openFilePenaltyMg,
    kingSemiOpenFilePenaltyMg: w.kingSafety.semiOpenFilePenaltyMg,
    kingZoneAttackWeight,
    kingAttackSingleMultiplierMg: w.kingSafety.attackSingleMultiplierMg,
    kingAttackMultiFactorMg: w.kingSafety.attackMultiFactorMg,
    kingAttackMaxMg: w.kingSafety.attackMaxMg,

    centerPawnMg: w.center.pawnMg,
    centerPawnEg: w.center.pawnEg,
    extendedCenterSpaceMg: w.center.extendedSpaceMg,
    minorUndevelopedPenaltyMg: w.development.minorUndevelopedPenaltyMg,

    tempoBonusMg: w.tempo.mg,
    tempoBonusEg: w.tempo.eg,

    endgame: Object.freeze({...w.endgame}),
  };
}

function taper(mg: number, eg: number, phase: number, maxPhase: number): number {
  return Math.round((mg * phase + eg * (maxPhase - phase)) / maxPhase);
}

function makeTerm(mg: number, eg: number, phase: number, maxPhase: number): EvaluationTermPair {
  return {mg, eg, tapered: taper(mg, eg, phase, maxPhase)};
}

function isPassedPawnFast(
  board: Int8Array,
  sq: number,
  color: CoreColor,
): boolean {
  const rank = squareRank(sq);
  const file = squareFile(sq);
  const enemyPawn = color === CoreColor.White ? PIECE_BP : PIECE_WP;
  const minFile = file > 0 ? file - 1 : 0;
  const maxFile = file < 7 ? file + 1 : 7;

  if (color === CoreColor.White) {
    for (let r = rank + 1; r <= 6; r += 1) {
      for (let f = minFile; f <= maxFile; f += 1) {
        if (board[makeSquare(r, f)] === enemyPawn) return false;
      }
    }
  } else {
    for (let r = rank - 1; r >= 1; r -= 1) {
      for (let f = minFile; f <= maxFile; f += 1) {
        if (board[makeSquare(r, f)] === enemyPawn) return false;
      }
    }
  }
  return true;
}

/**
 * Evaluate one side's pawn structure (shared for White and Black — zero allocations).
 * Writes mg/eg deltas into `scratch.pawnMg` / `scratch.pawnEg`.
 */
function evaluatePawnSide(
  board: Int8Array,
  pawns: Int8Array,
  pawnCount: number,
  ownByFile: Uint8Array,
  enemyByFile: Uint8Array,
  ownMinOrMaxRank: Int8Array,
  passedFiles: Uint8Array,
  color: CoreColor,
  w: CompiledEvalWeights,
  scratch: EvalScratch,
): void {
  const isWhite = color === CoreColor.White;
  const sign = isWhite ? 1 : -1;
  const ownPawn = isWhite ? PIECE_WP : PIECE_BP;
  const enemyPawn = isWhite ? PIECE_BP : PIECE_WP;

  let mg = 0;
  let eg = 0;
  passedFiles.fill(0);

  // Doubled penalty applied once per extra pawn on a file
  for (let f = 0; f < 8; f += 1) {
    if (ownByFile[f] > 1) {
      const extra = ownByFile[f] - 1;
      mg += extra * w.doubledPawnMg;
      eg += extra * w.doubledPawnEg;
    }
  }

  for (let i = 0; i < pawnCount; i += 1) {
    const sq = pawns[i];
    const rank = squareRank(sq);
    const file = squareFile(sq);
    const relRank = isWhite ? rank : 7 - rank;

    const hasLeft = file > 0 && ownByFile[file - 1] > 0;
    const hasRight = file < 7 && ownByFile[file + 1] > 0;

    if (!hasLeft && !hasRight) {
      mg += w.isolatedPawnMg;
      eg += w.isolatedPawnEg;
    } else {
      // Backward pawn: no friendly pawn beside or behind on adjacent files
      const behindLeft =
        file > 0 &&
        (isWhite
          ? ownMinOrMaxRank[file - 1] <= rank
          : ownMinOrMaxRank[file - 1] >= rank);
      const behindRight =
        file < 7 &&
        (isWhite
          ? ownMinOrMaxRank[file + 1] <= rank
          : ownMinOrMaxRank[file + 1] >= rank);
      const stopSq = isWhite ? sq + 16 : sq - 16;
      const enemyAttackSq1 = isWhite ? stopSq + 15 : stopSq - 17;
      const enemyAttackSq2 = isWhite ? stopSq + 17 : stopSq - 15;
      const stopAttacked =
        (isOnBoard(enemyAttackSq1) && board[enemyAttackSq1] === enemyPawn) ||
        (isOnBoard(enemyAttackSq2) && board[enemyAttackSq2] === enemyPawn);

      if (!behindLeft && !behindRight && stopAttacked && enemyByFile[file] === 0) {
        mg += w.backwardPawnMg;
        eg += w.backwardPawnEg;
      }
    }

    // Pawn protection check (defended by friendly pawn from behind diagonally)
    const defLeft = isWhite ? sq - 17 : sq + 15;
    const defRight = isWhite ? sq - 15 : sq + 17;
    if (
      (isOnBoard(defLeft) && board[defLeft] === ownPawn) ||
      (isOnBoard(defRight) && board[defRight] === ownPawn)
    ) {
      mg += w.protectedPawnMg;
      eg += w.protectedPawnEg;
    }

    // Passed pawn
    if (isPassedPawnFast(board, sq, color)) {
      passedFiles[file] = 1;
      mg += w.passedPawnMg[relRank];
      eg += w.passedPawnEg[relRank];
    }
  }

  // Connected passed pawns bonus
  for (let f = 0; f < 7; f += 1) {
    if (passedFiles[f] && passedFiles[f + 1]) {
      mg += w.connectedPassedMg;
      eg += w.connectedPassedEg;
    }
  }

  scratch.pawnMg += sign * mg;
  scratch.pawnEg += sign * eg;
}

/**
 * Evaluate pawn shield and open/semi-open adjacent files for one king
 * (shared for White and Black — zero allocations).
 */
function evalKingSafetySide(
  board: Int8Array,
  kingSq: number,
  color: CoreColor,
  ownPawnsByFile: Uint8Array,
  enemyPawnsByFile: Uint8Array,
  w: CompiledEvalWeights,
): number {
  if (kingSq < 0) return 0;
  const rank = squareRank(kingSq);
  const file = squareFile(kingSq);
  const isWhite = color === CoreColor.White;
  const ownPawn = isWhite ? PIECE_WP : PIECE_BP;
  let score = 0;

  // Pawn shield when king is on its back two ranks
  const onBackRanks = isWhite ? rank <= 1 : rank >= 6;
  if (onBackRanks) {
    const dir = isWhite ? 1 : -1;
    for (let df = -1; df <= 1; df += 1) {
      const f = file + df;
      if (f < 0 || f > 7) continue;

      const r1 = rank + dir;
      const r2 = rank + dir * 2;
      if (r1 >= 0 && r1 <= 7 && board[makeSquare(r1, f)] === ownPawn) {
        score += w.shieldPawnCloseMg;
      } else if (r2 >= 0 && r2 <= 7 && board[makeSquare(r2, f)] === ownPawn) {
        score += w.shieldPawnFarMg;
      }
    }
  }

  // Open / semi-open files directly adjacent to king
  for (let df = -1; df <= 1; df += 1) {
    const f = file + df;
    if (f < 0 || f > 7) continue;
    if (ownPawnsByFile[f] === 0) {
      score +=
        enemyPawnsByFile[f] === 0
          ? w.kingOpenFilePenaltyMg
          : w.kingSemiOpenFilePenaltyMg;
    }
  }

  return score;
}

/**
 * Single authoritative static evaluation routine shared by both `evaluate()`
 * and `evaluateBreakdown()`. Zero heap allocations; never mutates `pos`.
 */
function computeEvaluation(
  pos: EnginePosition,
  w: CompiledEvalWeights,
  scratch: EvalScratch,
  recordBreakdown: boolean,
): number {
  const board = pos.board;

  const wpByFile = scratch.wpByFile;
  const bpByFile = scratch.bpByFile;
  const wMinRank = scratch.wMinRank;
  const bMaxRank = scratch.bMaxRank;
  const wPawns = scratch.wPawns;
  const bPawns = scratch.bPawns;
  const wRooks = scratch.wRooks;
  const bRooks = scratch.bRooks;

  wpByFile.fill(0);
  bpByFile.fill(0);
  wMinRank.fill(8);
  bMaxRank.fill(-1);

  let wPawnCount = 0;
  let bPawnCount = 0;
  let wRookCount = 0;
  let bRookCount = 0;
  let whiteBishops = 0;
  let blackBishops = 0;
  let phase = 0;

  let matMg = 0;
  let matEg = 0;
  let pstMg = 0;
  let pstEg = 0;
  let devMg = 0;
  let centerMg = 0;
  let centerEg = 0;

  const phaseWeights = w.phaseWeights;
  const materialMg = w.materialMg;
  const materialEg = w.materialEg;
  const pstMgTables = w.pstMg;
  const pstEgTables = w.pstEg;

  // Pass 1: material, PST, phase, pawn/rook indexes, center, development
  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq = ALL_SQUARES_0X88[i];
    const code = board[sq];
    if (code === EMPTY_SQUARE) continue;

    const color = getPieceColor(code);
    const type = getPieceType(code);
    const isWhite = color === CoreColor.White;
    const sign = isWhite ? 1 : -1;
    const rank = squareRank(sq);
    const file = squareFile(sq);

    phase += phaseWeights[type];
    matMg += sign * materialMg[type];
    matEg += sign * materialEg[type];

    const pstIdx = ((isWhite ? 7 - rank : rank) << 3) | file;
    const mgTbl = pstMgTables[type];
    const egTbl = pstEgTables[type];
    if (mgTbl !== null) pstMg += sign * mgTbl[pstIdx];
    if (egTbl !== null) pstEg += sign * egTbl[pstIdx];

    if (type === CorePieceType.Pawn) {
      const isCentral = (rank === 3 || rank === 4) && (file === 3 || file === 4);
      if (isWhite) {
        wpByFile[file] += 1;
        if (rank < wMinRank[file]) wMinRank[file] = rank;
        wPawns[wPawnCount++] = sq;
        if (isCentral) {
          centerMg += w.centerPawnMg;
          centerEg += w.centerPawnEg;
        } else if (rank >= 3 && file >= 2 && file <= 5) {
          centerMg += w.extendedCenterSpaceMg;
        }
      } else {
        bpByFile[file] += 1;
        if (rank > bMaxRank[file]) bMaxRank[file] = rank;
        bPawns[bPawnCount++] = sq;
        if (isCentral) {
          centerMg -= w.centerPawnMg;
          centerEg -= w.centerPawnEg;
        } else if (rank <= 4 && file >= 2 && file <= 5) {
          centerMg -= w.extendedCenterSpaceMg;
        }
      }
    } else if (type === CorePieceType.Bishop) {
      if (isWhite) {
        whiteBishops += 1;
        if (rank === 0 && (file === 2 || file === 5)) {
          devMg += w.minorUndevelopedPenaltyMg;
        }
      } else {
        blackBishops += 1;
        if (rank === 7 && (file === 2 || file === 5)) {
          devMg -= w.minorUndevelopedPenaltyMg;
        }
      }
    } else if (type === CorePieceType.Knight) {
      if (isWhite) {
        if (rank === 0 && (file === 1 || file === 6)) {
          devMg += w.minorUndevelopedPenaltyMg;
        }
      } else {
        if (rank === 7 && (file === 1 || file === 6)) {
          devMg -= w.minorUndevelopedPenaltyMg;
        }
      }
    } else if (type === CorePieceType.Rook) {
      if (isWhite) {
        wRooks[wRookCount++] = sq;
      } else {
        bRooks[bRookCount++] = sq;
      }
    }
  }

  if (phase > w.maxGamePhase) {
    phase = w.maxGamePhase;
  }

  // Bishop pair
  let bpMg = 0;
  let bpEg = 0;
  if (whiteBishops >= 2) {
    bpMg += w.bishopPairMg;
    bpEg += w.bishopPairEg;
  }
  if (blackBishops >= 2) {
    bpMg -= w.bishopPairMg;
    bpEg -= w.bishopPairEg;
  }

  // Pawn structure (White & Black through shared helper)
  scratch.pawnMg = 0;
  scratch.pawnEg = 0;
  evaluatePawnSide(
    board,
    wPawns,
    wPawnCount,
    wpByFile,
    bpByFile,
    wMinRank,
    scratch.passedFiles,
    CoreColor.White,
    w,
    scratch,
  );
  evaluatePawnSide(
    board,
    bPawns,
    bPawnCount,
    bpByFile,
    wpByFile,
    bMaxRank,
    scratch.passedFiles,
    CoreColor.Black,
    w,
    scratch,
  );
  const pawnMg = scratch.pawnMg;
  const pawnEg = scratch.pawnEg;

  // Rook activity: open files, semi-open files, seventh rank
  let rookMg = 0;
  let rookEg = 0;
  for (let i = 0; i < wRookCount; i += 1) {
    const sq = wRooks[i];
    const file = squareFile(sq);
    const rank = squareRank(sq);
    if (wpByFile[file] === 0) {
      if (bpByFile[file] === 0) {
        rookMg += w.rookOpenFileMg;
        rookEg += w.rookOpenFileEg;
      } else {
        rookMg += w.rookSemiOpenFileMg;
        rookEg += w.rookSemiOpenFileEg;
      }
    }
    if (rank === 6) {
      rookMg += w.rookSeventhRankMg;
      rookEg += w.rookSeventhRankEg;
    }
  }
  for (let i = 0; i < bRookCount; i += 1) {
    const sq = bRooks[i];
    const file = squareFile(sq);
    const rank = squareRank(sq);
    if (bpByFile[file] === 0) {
      if (wpByFile[file] === 0) {
        rookMg -= w.rookOpenFileMg;
        rookEg -= w.rookOpenFileEg;
      } else {
        rookMg -= w.rookSemiOpenFileMg;
        rookEg -= w.rookSemiOpenFileEg;
      }
    }
    if (rank === 1) {
      rookMg -= w.rookSeventhRankMg;
      rookEg -= w.rookSeventhRankEg;
    }
  }

  // Mobility & king-zone attacking activity
  let mobMg = 0;
  let mobEg = 0;
  let whiteAttackUnits = 0;
  let blackAttackUnits = 0;
  let whiteAttackersCount = 0;
  let blackAttackersCount = 0;

  const whiteKingSq = pos.whiteKingSq;
  const blackKingSq = pos.blackKingSq;
  const wkRank = whiteKingSq >= 0 ? squareRank(whiteKingSq) : -10;
  const wkFile = whiteKingSq >= 0 ? squareFile(whiteKingSq) : -10;
  const bkRank = blackKingSq >= 0 ? squareRank(blackKingSq) : -10;
  const bkFile = blackKingSq >= 0 ? squareFile(blackKingSq) : -10;
  const zoneWeights = w.kingZoneAttackWeight;

  for (let i = 0; i < ALL_SQUARES_0X88.length; i += 1) {
    const sq = ALL_SQUARES_0X88[i];
    const code = board[sq];
    if (code === EMPTY_SQUARE) continue;

    const color = getPieceColor(code);
    const type = getPieceType(code);
    if (type === CorePieceType.Pawn || type === CorePieceType.King) continue;

    const isWhite = color === CoreColor.White;
    const sign = isWhite ? 1 : -1;
    const enemyKingRank = isWhite ? bkRank : wkRank;
    const enemyKingFile = isWhite ? bkFile : wkFile;
    let count = 0;
    let touchesKingZone = false;

    if (type === CorePieceType.Knight) {
      for (let d = 0; d < KNIGHT_OFFSETS.length; d += 1) {
        const target = sq + KNIGHT_OFFSETS[d];
        if (!isOnBoard(target)) continue;
        const tCode = board[target];
        if (tCode === EMPTY_SQUARE || getPieceColor(tCode) !== color) {
          count += 1;
          const tr = squareRank(target);
          const tf = squareFile(target);
          if (Math.abs(tr - enemyKingRank) <= 1 && Math.abs(tf - enemyKingFile) <= 1) {
            touchesKingZone = true;
          }
          if (tr >= 2 && tr <= 5 && tf >= 2 && tf <= 5) {
            centerMg += sign * w.mobKnightCenterMg;
          }
        }
      }
      const delta = count - w.mobKnightOffset;
      mobMg += sign * delta * w.mobKnightMg;
      mobEg += sign * delta * w.mobKnightEg;
    } else {
      const offsets =
        type === CorePieceType.Bishop
          ? BISHOP_OFFSETS
          : type === CorePieceType.Rook
            ? ROOK_OFFSETS
            : KING_OFFSETS;
      for (let d = 0; d < offsets.length; d += 1) {
        const offset = offsets[d];
        let target = sq + offset;
        while (isOnBoard(target)) {
          const tCode = board[target];
          if (tCode === EMPTY_SQUARE) {
            count += 1;
            const tr = squareRank(target);
            const tf = squareFile(target);
            if (Math.abs(tr - enemyKingRank) <= 1 && Math.abs(tf - enemyKingFile) <= 1) {
              touchesKingZone = true;
            }
          } else {
            if (getPieceColor(tCode) !== color) {
              count += 1;
              const tr = squareRank(target);
              const tf = squareFile(target);
              if (Math.abs(tr - enemyKingRank) <= 1 && Math.abs(tf - enemyKingFile) <= 1) {
                touchesKingZone = true;
              }
            }
            break;
          }
          target += offset;
        }
      }
      if (type === CorePieceType.Bishop) {
        const delta = count - w.mobBishopOffset;
        mobMg += sign * delta * w.mobBishopMg;
        mobEg += sign * delta * w.mobBishopEg;
      } else if (type === CorePieceType.Rook) {
        const delta = count - w.mobRookOffset;
        mobMg += sign * delta * w.mobRookMg;
        mobEg += sign * delta * w.mobRookEg;
      } else {
        const delta = count - w.mobQueenOffset;
        mobMg += sign * delta * w.mobQueenMg;
        mobEg += sign * delta * w.mobQueenEg;
      }
    }

    if (touchesKingZone) {
      const atkWeight = zoneWeights[type];
      if (isWhite) {
        whiteAttackUnits += atkWeight;
        whiteAttackersCount += 1;
      } else {
        blackAttackUnits += atkWeight;
        blackAttackersCount += 1;
      }
    }
  }

  // King safety (MG focused — inactive in pure endgames via tapering)
  let kingSafetyMg =
    evalKingSafetySide(board, whiteKingSq, CoreColor.White, wpByFile, bpByFile, w) -
    evalKingSafetySide(board, blackKingSq, CoreColor.Black, bpByFile, wpByFile, w);

  if (whiteAttackersCount >= 2) {
    kingSafetyMg += Math.min(
      w.kingAttackMaxMg,
      whiteAttackUnits * whiteAttackUnits * w.kingAttackMultiFactorMg,
    );
  } else if (whiteAttackersCount === 1) {
    kingSafetyMg += whiteAttackUnits * w.kingAttackSingleMultiplierMg;
  }
  if (blackAttackersCount >= 2) {
    kingSafetyMg -= Math.min(
      w.kingAttackMaxMg,
      blackAttackUnits * blackAttackUnits * w.kingAttackMultiFactorMg,
    );
  } else if (blackAttackersCount === 1) {
    kingSafetyMg -= blackAttackUnits * w.kingAttackSingleMultiplierMg;
  }

  // Tempo bonus for side to move
  const tempoSign = pos.sideToMove === CoreColor.White ? 1 : -1;
  const tempoMg = tempoSign * w.tempoBonusMg;
  const tempoEg = tempoSign * w.tempoBonusEg;

  const totalMg =
    matMg + pstMg + pawnMg + mobMg + bpMg + rookMg + kingSafetyMg + centerMg + devMg + tempoMg;
  const totalEg =
    matEg + pstEg + pawnEg + mobEg + bpEg + rookEg + centerEg + tempoEg;

  const rawWhitePerspective = taper(totalMg, totalEg, phase, w.maxGamePhase);
  const totalWhitePerspective = scaleEndgameScore(
    pos,
    rawWhitePerspective,
    phase,
    w.endgame,
  );
  const totalSideToMove =
    pos.sideToMove === CoreColor.White
      ? totalWhitePerspective
      : -totalWhitePerspective;

  if (recordBreakdown) {
    scratch.phase = phase;
    scratch.matMg = matMg;
    scratch.matEg = matEg;
    scratch.pstMg = pstMg;
    scratch.pstEg = pstEg;
    scratch.mobMg = mobMg;
    scratch.mobEg = mobEg;
    scratch.bpMg = bpMg;
    scratch.bpEg = bpEg;
    scratch.rookMg = rookMg;
    scratch.rookEg = rookEg;
    scratch.kingSafetyMg = kingSafetyMg;
    scratch.centerMg = centerMg;
    scratch.centerEg = centerEg;
    scratch.devMg = devMg;
    scratch.tempoMg = tempoMg;
    scratch.tempoEg = tempoEg;
    scratch.totalWhitePerspective = totalWhitePerspective;
    scratch.totalSideToMove = totalSideToMove;
  }

  return totalSideToMove;
}

/**
 * Handcrafted tapered static evaluator implementing the pluggable `Evaluator`
 * interface. Compiles `EvalWeights` once at construction time and reuses
 * internal typed-array scratch buffers so `evaluate(pos)` stays allocation-free.
 */
export class HandcraftedEvaluator implements Evaluator {
  public readonly id: string;
  public readonly weights: EvalWeights;
  private readonly compiled: CompiledEvalWeights;
  private readonly scratch: EvalScratch;

  constructor(weights: EvalWeights = DEFAULT_EVAL_WEIGHTS) {
    this.id = weights.id;
    this.weights = weights;
    this.compiled = compileEvalWeights(weights);
    this.scratch = createEvalScratch();
  }

  public evaluate(pos: EnginePosition): number {
    return computeEvaluation(pos, this.compiled, this.scratch, false);
  }

  public evaluateBreakdown(pos: EnginePosition): EvaluationBreakdown {
    const s = this.scratch;
    computeEvaluation(pos, this.compiled, s, true);
    const phase = s.phase;
    const maxPhase = this.compiled.maxGamePhase;

    return {
      phase,
      material: makeTerm(s.matMg, s.matEg, phase, maxPhase),
      pieceSquare: makeTerm(s.pstMg, s.pstEg, phase, maxPhase),
      pawnStructure: makeTerm(s.pawnMg, s.pawnEg, phase, maxPhase),
      mobility: makeTerm(s.mobMg, s.mobEg, phase, maxPhase),
      bishopPair: makeTerm(s.bpMg, s.bpEg, phase, maxPhase),
      rookActivity: makeTerm(s.rookMg, s.rookEg, phase, maxPhase),
      kingSafety: makeTerm(s.kingSafetyMg, 0, phase, maxPhase),
      centerAndSpace: makeTerm(s.centerMg, s.centerEg, phase, maxPhase),
      development: makeTerm(s.devMg, 0, phase, maxPhase),
      tempo: makeTerm(s.tempoMg, s.tempoEg, phase, maxPhase),
      totalWhitePerspective: s.totalWhitePerspective,
      totalSideToMove: s.totalSideToMove,
    };
  }
}

export function createHandcraftedEvaluator(
  weights: EvalWeights = DEFAULT_EVAL_WEIGHTS,
): HandcraftedEvaluator {
  return new HandcraftedEvaluator(weights);
}

/** Shared default baseline handcrafted evaluator instance. */
export const defaultEvaluator: HandcraftedEvaluator = new HandcraftedEvaluator(
  DEFAULT_EVAL_WEIGHTS,
);

/**
 * Evaluate the static position and return the full component breakdown using
 * the baseline handcrafted evaluator. Does NOT mutate `pos`.
 */
export function evaluateBreakdown(pos: EnginePosition): EvaluationBreakdown {
  return defaultEvaluator.evaluateBreakdown(pos);
}

/**
 * Fast zero-allocation scalar static evaluation from the **side-to-move**
 * perspective (centipawns) using the baseline handcrafted evaluator.
 * Guaranteed identical to `evaluateBreakdown(pos).totalSideToMove` because
 * both share `computeEvaluation()`. Does NOT mutate `pos`.
 */
export function evaluate(pos: EnginePosition): number {
  return defaultEvaluator.evaluate(pos);
}
