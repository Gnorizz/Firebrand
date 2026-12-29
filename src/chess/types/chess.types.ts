export type PieceColor = 'w' | 'b';

export type PieceType = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';

export type PromotionPieceType = 'q' | 'r' | 'b' | 'n';

export type BoardOrientation = 'white' | 'black';

export type BoardFile = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h';

export type BoardRank = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8';

export type SquareName = `${BoardFile}${BoardRank}`;

export interface PiecePlacement {
  square: SquareName;
  type: PieceType;
  color: PieceColor;
}

export interface LegalMoveOption {
  from: SquareName;
  to: SquareName;
  san: string;
  uci: string;
  isCapture: boolean;
  isEnPassant: boolean;
  isCastleKingside: boolean;
  isCastleQueenside: boolean;
  isPromotion: boolean;
  promotion?: PromotionPieceType;
}

export interface MoveRecord {
  ply: number;
  moveNumber: number;
  color: PieceColor;
  from: SquareName;
  to: SquareName;
  san: string;
  uci: string;
  piece: PieceType;
  captured?: PieceType;
  promotion?: PromotionPieceType;
  isCapture: boolean;
  isEnPassant: boolean;
  isCastleKingside: boolean;
  isCastleQueenside: boolean;
  isCheck: boolean;
  isCheckmate: boolean;
  fenAfter: string;
}

export interface LastMoveHighlight {
  from: SquareName;
  to: SquareName;
}

export type ClaimableDrawReason = 'threefold' | 'fifty_move';

export type GameStatusKind =
  | 'active'
  | 'check'
  | 'checkmate'
  | 'stalemate'
  | 'resignation'
  | 'draw_agreed'
  | 'draw_threefold'
  | 'draw_insufficient'
  | 'draw_fifty_move'
  | 'draw_seventy_five_move'
  | 'draw_fivefold'
  | 'draw_other';

export interface DrawClassification {
  readonly isAutomaticDraw: boolean;
  readonly automaticReason:
    | 'stalemate'
    | 'draw_insufficient'
    | 'draw_seventy_five_move'
    | 'draw_fivefold'
    | null;
  readonly claimableReasons: readonly ClaimableDrawReason[];
  readonly halfMoveClock: number;
  readonly repetitionCount: number;
}

export interface GameStatusInfo {
  kind: GameStatusKind;
  isGameOver: boolean;
  isCheck: boolean;
  isCheckmate: boolean;
  isStalemate: boolean;
  isDraw: boolean;
  winner: PieceColor | null;
  sideToMove: PieceColor;
  result: '*' | '1-0' | '0-1' | '1/2-1/2';
  label: string;
  detail: string;
  termination?: string;
}

export interface CapturedPiecesSummary {
  whiteCaptured: PieceType[];
  blackCaptured: PieceType[];
  whiteMaterial: number;
  blackMaterial: number;
  /** Positive means White has more material on the board; negative means Black. Pure piece sum, not an engine evaluation. */
  materialDelta: number;
}

export interface GameMetadata {
  event: string;
  site: string;
  date: string;
  round: string;
  white: string;
  black: string;
}

export interface FenComponents {
  placement: string;
  activeColor: PieceColor;
  castling: string;
  enPassant: string;
  halfMoveClock: number;
  fullMoveNumber: number;
}

export interface FenValidationResult {
  valid: boolean;
  normalizedFen?: string;
  error?: string;
  components?: FenComponents;
}

export interface MoveInput {
  from: SquareName;
  to: SquareName;
  promotion?: PromotionPieceType;
}

export interface MoveExecutionResult {
  success: boolean;
  move?: MoveRecord;
  error?: string;
}

export type SavedGameMode = 'human_vs_engine' | 'local' | 'imported' | 'unknown';

export interface GameSnapshot {
  fen: string;
  startingFen: string;
  isCustomStart: boolean;
  board: (PiecePlacement | null)[][];
  sideToMove: PieceColor;
  status: GameStatusInfo;
  moves: MoveRecord[];
  /** Currently viewed ply (0 = starting position, moves.length = latest move). */
  currentPly: number;
  totalPlies: number;
  lastMove: LastMoveHighlight | null;
  checkedKingSquare: SquareName | null;
  captured: CapturedPiecesSummary;
  legalMoveCount: number;
  orientation: BoardOrientation;
  canUndo: boolean;
  canRedo: boolean;
  metadata: GameMetadata;
  extraHeaders: Record<string, string>;
  commentsByPly: Record<number, string>;
  termination?: string;
  fenComponents: FenComponents;
  pgn: string;
}

export interface SavedGameRecord {
  id: string;
  savedAt: string;
  updatedAt?: string;
  schemaVersion?: number;
  title: string;
  startingFen: string;
  finalFen: string;
  pgn: string;
  metadata: GameMetadata;
  result: GameStatusInfo['result'];
  plyCount: number;
  movesSan: string[];
  gameMode?: SavedGameMode;
  humanColor?: PieceColor;
  termination?: string;
  extraHeaders?: Record<string, string>;
  commentsByPly?: Record<number, string>;
}

export type BoardThemeId = 'slate' | 'walnut' | 'forest';

export interface StudioPreferences {
  boardTheme: BoardThemeId;
  showCoordinates: boolean;
  highlightLegalMoves: boolean;
  highlightLastMove: boolean;
  soundEnabled: boolean;
  defaultOrientation: BoardOrientation;
}
