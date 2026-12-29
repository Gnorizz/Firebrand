/**
 * FIREBRAND Stage 4C — Live Analysis & Evaluation Types (Framework-Free).
 *
 * Strictly uses genuine data produced by Stage 3 `FirebrandSearchEngine`,
 * Stage 4A `IntegrationDiagnostics` / `IntegrationProgressEvent`, and the
 * authoritative `ChessGame` (`chess.js`) rules adapter.
 *
 * Never stores fabricated win probabilities, selective depth, hashfull, or Elo.
 */

import type {IntegrationScore, ValidatedSearchConfig} from '../engine/integration';
import type {SearchLimitPresetId} from '../game/humanVsEngine';
import type {
  GameMetadata,
  GameStatusInfo,
  MoveRecord,
  PieceColor,
  PromotionPieceType,
  SquareName,
} from '../types/chess.types';

export interface WhiteRelativeEvaluation {
  readonly kind: 'centipawns' | 'mate' | 'checkmate';
  /** Signed centipawn score from White's perspective (+ = White, - = Black), or null for mate. */
  readonly whiteCp: number | null;
  /** Signed full-move mate distance from White's perspective (+N = White mates, -N = Black mates, 0 = mated). */
  readonly whiteMateIn: number | null;
  /** Winner color when kind is 'mate' or 'checkmate', else null. */
  readonly winnerColor: PieceColor | null;
  /** Full White-relative label, e.g. "+1.25", "-0.80", "0.00", "+M3", "-M2", "1-0", "0-1". */
  readonly label: string;
  /** Compact label sized for the vertical Evaluation Bar cap, e.g. "+1.2", "-0.8", "0.0", "M3", "-M2". */
  readonly barLabel: string;
  /** Plain-language summary explicitly naming the favored side (never win probability). */
  readonly summary: string;
  /** Favored side from objective board perspective, or null if equal. */
  readonly favoredColor: PieceColor | null;
}

export interface PvMoveDisplay {
  readonly index: number;
  readonly uci: string;
  readonly san: string | null;
  readonly moveNumber: number;
  readonly color: PieceColor;
  readonly movePrefix: string;
  readonly notation: string;
  readonly isFallback: boolean;
}

export interface FormattedPvLine {
  readonly fen: string;
  readonly depth: number;
  readonly bestMove: PvMoveDisplay | null;
  readonly continuation: readonly PvMoveDisplay[];
  readonly allMoves: readonly PvMoveDisplay[];
  readonly usedFallback: boolean;
}

export type EvaluationSource = 'gameplay' | 'analysis';

export interface EvaluatedPositionSnapshot {
  readonly fen: string;
  readonly positionKey: string;
  readonly ply: number;
  readonly moveNumber: number;
  readonly sideToMove: PieceColor;
  readonly depth: number;
  readonly nodes: number;
  readonly qNodes: number;
  readonly totalNodes: number;
  readonly elapsedMs: number;
  readonly nodesPerSecond: number;
  readonly ttHits: number;
  readonly ttCutoffs: number;
  readonly ttStores: number;
  readonly ttCollisions: number;
  readonly betaCutoffs: number;
  readonly score: IntegrationScore;
  readonly whiteEval: WhiteRelativeEvaluation;
  readonly pvUci: readonly string[];
  readonly status: string;
  readonly stoppedReason: string | null;
  readonly isComplete: boolean;
  readonly isTerminal: boolean;
  readonly source: EvaluationSource;
  readonly requestId: string;
}

export interface EvaluationHistoryEntry {
  readonly id: string;
  readonly fen: string;
  readonly positionKey: string;
  readonly ply: number;
  readonly moveNumber: number;
  readonly sideToMove: PieceColor;
  /** Preserved raw engine score (side-to-move perspective). */
  readonly score: IntegrationScore;
  /** Consistent White-perspective evaluation (independent of board orientation). */
  readonly whiteEval: WhiteRelativeEvaluation;
  readonly depth: number;
  readonly source: EvaluationSource;
  readonly requestId: string;
}

export type AnalysisUiStatus =
  | 'idle'
  | 'analyzing'
  | 'ready'
  | 'stopped'
  | 'error';

// ── Stage 6: Advanced Analysis Studio Contracts ───────────────────────────────

export type PlyAnalysisStatus =
  | 'not_analyzed'
  | 'analyzing'
  | 'analyzed'
  | 'interrupted'
  | 'failed'
  | 'terminal';

export interface AnalyzedPlyRecord {
  readonly ply: number;
  readonly moveNumber: number;
  readonly sideToMove: PieceColor;
  readonly fen: string;
  readonly positionKey: string;
  readonly moveSanPlayed: string | null;
  readonly moveUciPlayed: string | null;
  readonly status: PlyAnalysisStatus;
  readonly snapshot: EvaluatedPositionSnapshot | null;
  readonly errorMessage: string | null;
  readonly analyzedAt: string | null;
}

export type EvaluationSwingKind =
  | 'moderate_shift'
  | 'major_swing'
  | 'mate_change';

/**
 * Derived consecutive-ply evaluation delta strictly calculated from two
 * genuinely analyzed adjacent plies (`after.whiteEval - before.whiteEval`).
 * Never uses fabricated win probabilities, accuracies, or engine confidence.
 */
export interface EvaluationSwingRecord {
  readonly id: string;
  readonly fromPly: number;
  readonly toPly: number;
  readonly moveNumber: number;
  readonly movedColor: PieceColor;
  readonly moveSan: string | null;
  readonly beforeEval: WhiteRelativeEvaluation;
  readonly afterEval: WhiteRelativeEvaluation;
  /** White-relative centipawn delta when both positions are centipawn evals, else null. */
  readonly whiteCpDelta: number | null;
  readonly absCpDelta: number | null;
  /** Centipawn change from the moving side's perspective (negative = evaluation dropped after move). */
  readonly moverCpChange: number | null;
  readonly kind: EvaluationSwingKind;
  readonly explanation: string;
}

export interface VariationMoveNode {
  readonly id: string;
  readonly plyOffset: number;
  readonly moveNumber: number;
  readonly color: PieceColor;
  readonly uci: string;
  readonly san: string;
  readonly fenAfter: string;
  readonly from: SquareName;
  readonly to: SquareName;
  readonly promotion?: PromotionPieceType;
}

export interface VariationLineRecord {
  readonly id: string;
  readonly label: string;
  readonly anchorPly: number;
  readonly anchorFen: string;
  readonly origin: 'pv_preview' | 'manual_exploration';
  readonly moves: readonly VariationMoveNode[];
  readonly terminalFen: string;
  /** Genuine evaluation strictly for `terminalFen` (or null if unsearched). */
  readonly evaluation: EvaluatedPositionSnapshot | null;
}

export interface ActiveVariationExploration {
  readonly anchorPly: number;
  readonly anchorFen: string;
  readonly origin: 'pv_preview' | 'manual_exploration';
  readonly label: string;
  readonly moves: readonly VariationMoveNode[];
  /** Cursor index in [0..moves.length]; 0 = anchor position, moves.length = end of line. */
  readonly cursorIndex: number;
  readonly currentFen: string;
  readonly snapshot: EvaluatedPositionSnapshot | null;
}

export interface MultiPvCapabilityInfo {
  readonly supported: false;
  readonly activePvCount: 1;
  readonly title: string;
  readonly detail: string;
  readonly technicalProposal: string;
}

export type AnalysisSourceKind = 'library_game' | 'active_play' | 'fen' | 'pgn';

export interface AnalysisSourceMeta {
  readonly sourceKind: AnalysisSourceKind;
  readonly sourceGameId: string | null;
  readonly title: string;
  readonly startingFen: string;
  readonly result: GameStatusInfo['result'];
  readonly metadata: GameMetadata;
  readonly termination?: string;
}

export type GameAnalysisCompletionStatus =
  | 'not_started'
  | 'in_progress'
  | 'partial'
  | 'interrupted'
  | 'completed'
  | 'error';

export interface GameAnalysisSessionRecord {
  readonly sessionId: string;
  readonly schemaVersion: number;
  readonly savedAt: string;
  readonly updatedAt: string;
  readonly source: AnalysisSourceMeta;
  readonly movesSan: readonly string[];
  readonly searchConfig: ValidatedSearchConfig;
  readonly completionStatus: GameAnalysisCompletionStatus;
  readonly evaluationPerspective: 'white';
  readonly analyzedPlyCount: number;
  readonly totalPositions: number;
  readonly plies: readonly AnalyzedPlyRecord[];
  readonly savedVariations: readonly VariationLineRecord[];
}

export interface AnalysisStudioState {
  readonly sessionId: string;
  readonly source: AnalysisSourceMeta;
  readonly moves: readonly MoveRecord[];
  readonly timelineFens: readonly string[];
  readonly currentMainPly: number;
  readonly currentBoardFen: string;
  readonly isViewingVariation: boolean;
  readonly activeVariation: ActiveVariationExploration | null;
  readonly savedVariations: readonly VariationLineRecord[];
  readonly presetId: SearchLimitPresetId;
  readonly searchConfig: ValidatedSearchConfig;
  readonly singleStatus: AnalysisUiStatus;
  readonly isAnalyzingSingle: boolean;
  readonly batchStatus: GameAnalysisCompletionStatus;
  readonly isAnalyzingGame: boolean;
  readonly activeBatchPly: number | null;
  readonly plies: readonly AnalyzedPlyRecord[];
  readonly historyEntries: readonly EvaluationHistoryEntry[];
  readonly swings: readonly EvaluationSwingRecord[];
  readonly currentSnapshot: EvaluatedPositionSnapshot | null;
  readonly barEvaluation: WhiteRelativeEvaluation | null;
  readonly barEvaluationDepth: number | null;
  readonly multiPvCapability: MultiPvCapabilityInfo;
  readonly lastError: string | null;
  readonly lastNotice: string | null;
}

