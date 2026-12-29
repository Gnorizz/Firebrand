/**
 * FIREBRAND — Historical Chess Dataset Pipeline (Phases B & C Foundations).
 *
 * Shared pure-TypeScript data contracts for source provenance, licence
 * gating, decompression bounds, streaming PGN/JSONL ingestion, cancellation,
 * progress reporting, and resumable checkpoints.
 *
 * Zero dependencies on React, DOM, Node built-ins, or external chess libraries.
 */

export type DatasetCompressionFormat = 'none' | 'gzip' | 'deflate' | 'deflate-raw' | 'zstd';

export type DatasetContentFormat = 'pgn' | 'jsonl';

export type LicenceClass =
  | 'cc0_public_domain'
  | 'open_with_attribution'
  | 'open_with_attribution_share_alike'
  | 'internal_research_only'
  | 'unclear_unverified';

export type ExportScope =
  | 'distributable_unrestricted'
  | 'distributable_attribution_share_alike'
  | 'internal_research_only';

export type RedistributionPolicy =
  | 'allowed_unrestricted'
  | 'allowed_with_attribution'
  | 'allowed_with_attribution_and_share_alike'
  | 'blocked_internal_research_only'
  | 'blocked_unclear_licence';

export interface KnownDatasetSourceTemplate {
  readonly templateId: string;
  readonly sourceName: string;
  readonly publisher: string;
  readonly homepageUrl: string;
  readonly expectedFormats: readonly string[];
  readonly licenceClass: LicenceClass;
  readonly spdxLicence: string;
  readonly attributionRequired: boolean;
  readonly attributionNotice?: string;
  readonly shareAlikeRequired: boolean;
  readonly commercialUseAllowed: boolean;
  readonly automatedBulkDownloadAllowed: boolean;
  readonly notes: string;
}

export interface DatasetSourceInput {
  readonly sourceId?: string;
  readonly templateId?: string;
  readonly sourceName: string;
  readonly publisher: string;
  readonly url: string;
  readonly retrievedAt: string;
  readonly originalFilename: string;
  readonly compression: DatasetCompressionFormat;
  readonly contentFormat: DatasetContentFormat;
  readonly compressedBytes: number;
  readonly sha256: string;
  readonly licenceClass: LicenceClass;
  readonly spdxLicence: string;
  readonly attributionRequired: boolean;
  readonly attributionNotice?: string;
  readonly shareAlikeRequired: boolean;
  readonly commercialUseAllowed: boolean;
  readonly notes?: string;
}

export interface DatasetSourceRecord {
  readonly sourceId: string;
  readonly templateId?: string;
  readonly sourceName: string;
  readonly publisher: string;
  readonly url: string;
  readonly retrievedAt: string;
  readonly originalFilename: string;
  readonly compression: DatasetCompressionFormat;
  readonly contentFormat: DatasetContentFormat;
  readonly compressedBytes: number;
  readonly sha256: string;
  readonly licenceClass: LicenceClass;
  readonly spdxLicence: string;
  readonly attributionRequired: boolean;
  readonly attributionNotice?: string;
  readonly shareAlikeRequired: boolean;
  readonly commercialUseAllowed: boolean;
  readonly redistributionPolicy: RedistributionPolicy;
  readonly allowedExportScopes: readonly ExportScope[];
  readonly notes?: string;
}

export interface ExportCompatibilitySourceDecision {
  readonly sourceId: string;
  readonly sourceName: string;
  readonly licenceClass: LicenceClass;
  readonly spdxLicence: string;
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface ExportCompatibilityReport {
  readonly targetScope: ExportScope;
  readonly allowed: boolean;
  readonly resultingBundleLicence: string;
  readonly attributionRequired: boolean;
  readonly attributionNotices: readonly string[];
  readonly shareAlikeRequired: boolean;
  readonly commercialUseAllowed: boolean;
  readonly blockedSources: readonly ExportCompatibilitySourceDecision[];
  readonly decisions: readonly ExportCompatibilitySourceDecision[];
  readonly warnings: readonly string[];
}

export interface ResourceLimits {
  /** Maximum permitted compressed input bytes (bytes read prior to decompression). */
  readonly maxCompressedBytes: number;
  /** Maximum permitted decompressed output bytes from a stream. */
  readonly maxDecompressedBytes: number;
  /**
   * Maximum allowed expansion ratio (decompressedBytes / max(compressedBytes, 1)).
   * Combined with `ratioToleranceBytes` so tiny valid gzip headers do not false-trigger.
   */
  readonly maxExpansionRatio: number;
  /** Constant slack bytes before enforcing expansion ratio (e.g. 64 KiB). */
  readonly ratioToleranceBytes: number;
  /** Maximum size in bytes of a single PGN game chunk or JSONL line. */
  readonly maxRecordBytes: number;
  /** Maximum size in bytes allowed for a single PGN header block. */
  readonly maxHeaderBytes: number;
  /** Optional safety cap on number of records processed in one run (undefined = unbounded). */
  readonly maxRecords?: number;
}

export interface IngestionProgress {
  readonly phase: 'initializing' | 'hashing' | 'decompressing' | 'parsing' | 'completed' | 'cancelled' | 'failed';
  readonly sourceId: string;
  readonly compressedBytesRead: number;
  readonly decompressedBytesRead: number;
  readonly recordsDetected: number;
  readonly validRecords: number;
  readonly malformedRecords: number;
  readonly skippedResumedRecords: number;
  readonly elapsedMs: number;
}

export interface IngestionCheckpoint {
  readonly schemaVersion: 1;
  readonly sourceId: string;
  readonly sourceSha256: string;
  readonly contentFormat: DatasetContentFormat;
  readonly compression: DatasetCompressionFormat;
  /** Exact decoded UTF-8 byte offset reached so far (for diagnostics & verification). */
  readonly decompressedByteOffset: number;
  /** 1-based record index to resume emitting from (> last processed index). */
  readonly nextRecordIndex: number;
  readonly totalDetectedBeforeResume: number;
  readonly validCount: number;
  readonly errorCount: number;
  readonly lastRecordDigest?: string;
  readonly updatedAt: string;
}

export interface MalformedRecordEntry {
  readonly sourceId: string;
  readonly recordIndex: number;
  readonly startByteOffset: number;
  readonly endByteOffset: number;
  readonly startLine: number;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly rawExcerpt: string;
  readonly truncated: boolean;
}

export type DecompressionErrorCode =
  | 'UNSUPPORTED_COMPRESSION'
  | 'BROWSER_ZSTD_NOT_YET_BENCHMARKED'
  | 'ZSTD_BINARY_UNAVAILABLE'
  | 'ZSTD_PROCESS_FAILED'
  | 'COMPRESSED_SIZE_LIMIT_EXCEEDED'
  | 'DECOMPRESSED_SIZE_LIMIT_EXCEEDED'
  | 'DECOMPRESSION_RATIO_LIMIT_EXCEEDED'
  | 'CHECKSUM_MISMATCH'
  | 'ABORTED'
  | 'INVALID_STREAM_INPUT'
  | 'DECOMPRESSION_FAILED';

export interface StreamByteMetrics {
  readonly compressedBytesRead: number;
  readonly decompressedBytesRead: number;
  readonly computedCompressedSha256?: string;
}

export interface ZstdStreamDecoderRequest {
  readonly inputPath?: string;
  readonly byteStream?: ReadableStream<Uint8Array>;
  readonly limits: ResourceLimits;
  readonly signal?: AbortSignal;
  readonly expectedSha256?: string;
}

export interface ZstdStreamDecoderHandle {
  readonly stream: ReadableStream<Uint8Array>;
  readonly getMetrics: () => StreamByteMetrics;
}

export interface ZstdStreamDecoderAdapter {
  readonly adapterId: string;
  readonly supportsBrowserWorkers: boolean;
  readonly supportsStreaming: boolean;
  readonly benchmarkVerified: boolean;
  openDecompressedStream(request: ZstdStreamDecoderRequest): Promise<ZstdStreamDecoderHandle>;
}

// ---------------------------------------------------------------------------
// Phase D — Game Validation, Quality Filtering & Initial Duplicate Detection
// ---------------------------------------------------------------------------

export const DATASET_VALIDATION_SCHEMA_VERSION = 1 as const;
export const DATASET_POSITION_SCHEMA_VERSION = 1 as const;

export type GameValidationStatus =
  | 'valid_complete'
  | 'valid_incomplete'
  | 'invalid_pgn'
  | 'illegal_move'
  | 'invalid_starting_position'
  | 'contradictory_result'
  | 'unsupported_variant'
  | 'incomplete_or_truncated'
  | 'validation_error';

export type GameTerminalState =
  | 'checkmate'
  | 'stalemate'
  | 'insufficient_material'
  | 'fivefold_repetition'
  | 'seventy_five_move_rule'
  | 'ongoing';

export interface GameValidationDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly ply?: number;
  readonly fullmoveNumber?: number;
  readonly token?: string;
  readonly byteOffset?: number;
}

export interface ValidatedMoveStep {
  readonly ply: number;
  readonly fullmoveNumber: number;
  readonly sideToMove: 'w' | 'b';
  readonly rawSan: string;
  readonly canonicalSan: string;
  readonly uci: string;
  readonly encodedMove: number;
  readonly isCapture: boolean;
  readonly isCastleKingside: boolean;
  readonly isCastleQueenside: boolean;
  readonly isEnPassant: boolean;
  readonly isPromotion: boolean;
  readonly isCheck: boolean;
  readonly isCheckmate: boolean;
  readonly resultingFen: string;
  readonly positionKeyHex: string;
  readonly nags: readonly string[];
  readonly evalComment?: string;
  readonly clockComment?: string;
}

export type TimeControlCategory =
  | 'classical'
  | 'rapid'
  | 'blitz'
  | 'bullet'
  | 'correspondence'
  | 'unknown';

export type HistoricalPeriodBucket =
  | 'pre_1950'
  | 'era_1950_1989'
  | 'era_1990_2009'
  | 'era_2010_plus'
  | 'unknown';

export type EventTierCategory =
  | 'world_championship'
  | 'candidates'
  | 'international_tournament'
  | 'online_rated'
  | 'unclassified';

export interface ValidatedGameMetadata {
  readonly event?: string;
  readonly site?: string;
  readonly date?: string;
  readonly utcDate?: string;
  readonly utcTime?: string;
  readonly round?: string;
  readonly white?: string;
  readonly black?: string;
  readonly result?: '1-0' | '0-1' | '1/2-1/2' | '*';
  readonly whiteElo?: number;
  readonly blackElo?: number;
  readonly eco?: string;
  readonly opening?: string;
  readonly variation?: string;
  readonly timeControl?: string;
  readonly timeControlCategory: TimeControlCategory;
  readonly estimatedInitialSeconds?: number;
  readonly estimatedIncrementSeconds?: number;
  readonly historicalPeriod: HistoricalPeriodBucket;
  readonly parsedYear?: number;
  readonly eventTier: EventTierCategory;
  readonly termination?: string;
  readonly variant?: string;
  readonly fen?: string;
  readonly setUp?: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface ValidatedGameRecord {
  readonly schemaVersion: typeof DATASET_VALIDATION_SCHEMA_VERSION;
  readonly gameId: string;
  readonly sourceId: string;
  readonly sourceRecordIndex: number;
  readonly sourceRecordSha256: string;
  readonly startByteOffset: number;
  readonly endByteOffset: number;
  readonly startLine: number;
  readonly licenceClass: LicenceClass;
  readonly spdxLicence: string;
  readonly attributionRequired: boolean;
  readonly attributionNotice?: string;
  readonly shareAlikeRequired: boolean;
  readonly commercialUseAllowed: boolean;
  readonly validationStatus: GameValidationStatus;
  readonly isValid: boolean;
  readonly isComplete: boolean;
  readonly startingFen: string;
  readonly finalFen: string;
  readonly finalTerminalState: GameTerminalState;
  readonly moveCount: number;
  readonly moves: readonly ValidatedMoveStep[];
  readonly metadata: ValidatedGameMetadata;
  readonly diagnostics: readonly GameValidationDiagnostic[];
  readonly canonicalMoveLineSha256: string;
  readonly normalizedWhiteName: string;
  readonly normalizedBlackName: string;
  readonly prefixMoveDigest?: string;
  readonly rawPgnExcerpt: string;
  readonly rawPgn?: string;
}

export type DuplicateClassification =
  | 'unique'
  | 'exact_pgn_duplicate'
  | 'identical_moves_different_metadata'
  | 'identical_moves_reversed_players'
  | 'near_duplicate_similar_game';

export interface DuplicateMatchInfo {
  readonly classification: DuplicateClassification;
  readonly referenceGameId?: string;
  readonly referenceSourceId?: string;
  readonly similarityScore?: number;
}

export type MissingValuePolicy = 'exclude' | 'include' | 'only_missing';

export type DuplicateFilterMode =
  | 'keep_all'
  | 'exclude_exact_pgn'
  | 'exclude_identical_moves'
  | 'exclude_all_duplicates';

export interface QualityFilterConfig {
  readonly minWhiteElo?: number;
  readonly minBlackElo?: number;
  readonly minCombinedElo?: number;
  readonly ratingMissingPolicy?: MissingValuePolicy;
  readonly minPlyCount?: number;
  readonly maxPlyCount?: number;
  readonly allowedTimeControlCategories?: readonly TimeControlCategory[];
  readonly timeControlMissingPolicy?: MissingValuePolicy;
  readonly allowedResults?: readonly ('1-0' | '0-1' | '1/2-1/2' | '*')[];
  readonly resultMissingPolicy?: MissingValuePolicy;
  /** Inclusive ISO/PGN date prefix or `YYYY` / `YYYY.MM.DD` bounds. */
  readonly dateFrom?: string;
  readonly dateTo?: string;
  readonly dateMissingPolicy?: MissingValuePolicy;
  /** Case-insensitive exact or substring match for either White or Black player. */
  readonly players?: readonly string[];
  readonly playerMatchMode?: 'exact' | 'substring';
  readonly playerMissingPolicy?: MissingValuePolicy;
  readonly events?: readonly string[];
  readonly eventMatchMode?: 'exact' | 'substring';
  readonly eventMissingPolicy?: MissingValuePolicy;
  readonly ecos?: readonly string[];
  readonly openings?: readonly string[];
  readonly openingMissingPolicy?: MissingValuePolicy;
  readonly allowedVariants?: readonly string[];
  readonly variantMissingPolicy?: MissingValuePolicy;
  readonly allowIncompleteGames?: boolean;
  readonly requireNonEmptyFields?: readonly (
    | 'white'
    | 'black'
    | 'whiteElo'
    | 'blackElo'
    | 'date'
    | 'event'
    | 'eco'
    | 'timeControl'
    | 'result'
  )[];
  readonly duplicateMode?: DuplicateFilterMode;
}

export interface QualityFilterDecision {
  readonly gameId: string;
  readonly accepted: boolean;
  readonly duplicateInfo: DuplicateMatchInfo;
  readonly exclusionReasons: readonly string[];
}

export interface RejectedFilteredGame {
  readonly gameId: string;
  readonly sourceId: string;
  readonly sourceRecordIndex: number;
  readonly validationStatus: GameValidationStatus;
  readonly duplicateInfo: DuplicateMatchInfo;
  readonly exclusionReasons: readonly string[];
  readonly game: ValidatedGameRecord;
}

export interface QualityFilterAudit {
  readonly config: QualityFilterConfig;
  readonly sourceDatasetVersion: string;
  readonly timestamp: string;
  readonly inputRecordCount: number;
  readonly acceptedRecordCount: number;
  readonly rejectedRecordCount: number;
  readonly exclusionReasonCounts: Readonly<Record<string, number>>;
  readonly duplicateCounts: Readonly<Record<DuplicateClassification, number>>;
}

// ---------------------------------------------------------------------------
// Phase E — Position Extraction, Phase Classification, Sampling & Diversity
// ---------------------------------------------------------------------------

export type GamePhaseLabel =
  | 'opening'
  | 'middlegame'
  | 'endgame'
  | 'transitional_uncertain';

export interface PhaseClassificationEvidence {
  readonly isAutomatedHeuristic: true;
  readonly ruleVersion: 'firebrand-phase-heuristic-v1';
  readonly totalNonPawnMaterialPoints: number;
  readonly whiteNonPawnMaterialPoints: number;
  readonly blackNonPawnMaterialPoints: number;
  readonly queensRemaining: number;
  readonly rooksRemaining: number;
  readonly minorPiecesRemaining: number;
  readonly pawnsRemaining: number;
  readonly minorPiecesOnBackRank: number;
  readonly rooksOnBackRank: number;
  readonly reason: string;
}

export type PositionTacticalPositionalCategory = 'unknown_unclassified';

export interface ObservableBoardFeatures {
  readonly classificationOrigin: 'deterministic_board_state';
  readonly ruleVersion: 'firebrand-board-features-v1';
  readonly inCheck: boolean;
  readonly isDoubleCheck: boolean;
  readonly legalMoveCount: number;
  readonly forcedSingleReply: boolean;
  readonly isCheckmate: boolean;
  readonly isStalemate: boolean;
  readonly whitePassedPawns: number;
  readonly blackPassedPawns: number;
  readonly openFiles: number;
  readonly halfOpenFilesWhite: number;
  readonly halfOpenFilesBlack: number;
  readonly whiteIsolatedPawns: number;
  readonly blackIsolatedPawns: number;
  readonly whiteDoubledPawns: number;
  readonly blackDoubledPawns: number;
  readonly whiteBishopPair: boolean;
  readonly blackBishopPair: boolean;
  readonly isOppositeColouredBishops: boolean;
  readonly isPawnEndgame: boolean;
  readonly isRookEndgame: boolean;
  /** Standard material balance (Q=9, R=5, B=3, N=3, P=1), White minus Black. Pure counting, not engine eval weights. */
  readonly materialBalanceWhiteUnits: number;
  readonly totalPieces: number;
  readonly nonPawnPieces: number;
}

export type PositionSamplingStrategy =
  | 'every_legal_position'
  | 'fixed_interval'
  | 'full_game_strided'
  | 'endgame_weighted'
  | 'opening_focused'
  | 'middlegame_focused'
  | 'endgame_focused'
  | 'deterministic_random'
  | 'balanced_by_phase'
  | 'opening_family_quota';

export interface PositionExtractionConfig {
  readonly strategy: PositionSamplingStrategy;
  /** Interval between plies for `fixed_interval` (default 1). */
  readonly plyInterval?: number;
  /** Earliest ply index to consider (0 = starting position before move 1). */
  readonly minPly?: number;
  /** Latest ply index to consider. */
  readonly maxPly?: number;
  /** Include starting position ply 0 (default false unless requested). */
  readonly includeStartingPosition?: boolean;
  /** Include final terminal/leaf position with `nextMove = undefined` (default false unless requested). */
  readonly includeTerminalPosition?: boolean;
  /** Hard cap on extracted positions per single game (prevents huge-game domination). */
  readonly maxPositionsPerGame?: number;
  /** Max identical Zobrist position keys extracted within one game (default 1). */
  readonly maxRepeatsPerPositionInGame?: number;
  /** Explicit PRNG seed for `deterministic_random` and tie-breaking. */
  readonly seed?: number;
  /** Sampling probability (0..1) for `deterministic_random` (default 0.25). */
  readonly sampleProbability?: number;
  /** Target cap per game phase across the run (`balanced_by_phase`) or per ECO family (`opening_family_quota`). */
  readonly quotaPerBucket?: number;
  /** Attach strictly deterministic observable board-state features (default true). */
  readonly includeObservableFeatures?: boolean;
  /** Source dataset identifier/version stamp recorded in audit logs. */
  readonly sourceDatasetVersion?: string;
}

export interface ExtractedPositionRecord {
  readonly schemaVersion: typeof DATASET_POSITION_SCHEMA_VERSION;
  readonly positionId: string;
  readonly canonicalFen: string;
  readonly firebrandPositionKey: string;
  readonly gameId: string;
  readonly sourceGameId: string;
  readonly sourceRecordIndex: number;
  readonly ply: number;
  readonly fullmoveNumber: number;
  readonly sideToMove: 'w' | 'b';
  readonly playerToMove?: string;
  readonly playerRating?: number;
  readonly opponentRating?: number;
  readonly gameResult?: '1-0' | '0-1' | '1/2-1/2' | '*';
  readonly event?: string;
  readonly tournament?: string;
  readonly date?: string;
  readonly opening?: string;
  readonly eco?: string;
  readonly timeControl?: string;
  readonly timeControlCategory: TimeControlCategory;
  readonly previousMoveSan?: string;
  readonly previousMoveUci?: string;
  readonly nextMoveSan?: string;
  readonly nextMoveUci?: string;
  readonly phase: GamePhaseLabel;
  readonly phaseEvidence: PhaseClassificationEvidence;
  readonly tacticalPositionalCategory: PositionTacticalPositionalCategory;
  readonly observableFeatures?: ObservableBoardFeatures;
  readonly sourceId: string;
  readonly licenceClass: LicenceClass;
  readonly spdxLicence: string;
  readonly attributionRequired: boolean;
  readonly attributionNotice?: string;
  readonly shareAlikeRequired: boolean;
  readonly commercialUseAllowed: boolean;
  readonly validationStatus: GameValidationStatus;
  readonly extractionConfigDigest: string;
}

export interface ExtractionAuditReport {
  readonly config: PositionExtractionConfig;
  readonly configDigest: string;
  readonly seed?: number;
  readonly sourceDatasetVersion: string;
  readonly timestamp: string;
  readonly inputGameCount: number;
  readonly candidatePositionsCount: number;
  readonly acceptedPositionsCount: number;
  readonly rejectedPositionsCount: number;
  readonly exclusionReasonCounts: Readonly<Record<string, number>>;
  readonly samplingPhaseCounts: Readonly<Record<GamePhaseLabel, number>>;
}

export interface DatasetCompositionReport {
  readonly totalGames: number;
  readonly totalExtractedPositions: number;
  readonly timeControlCounts: Readonly<Record<TimeControlCategory, number>>;
  readonly eventTierCounts: Readonly<Record<EventTierCategory, number>>;
  readonly historicalPeriodCounts: Readonly<Record<HistoricalPeriodBucket, number>>;
  readonly phaseDistribution: Readonly<Record<GamePhaseLabel, number>>;
  readonly tacticalPositionalCounts: Readonly<Record<PositionTacticalPositionalCategory, number>>;
  readonly uniquePlayerCount: number;
  readonly uniqueEventCount: number;
  readonly uniqueEcoCount: number;
  readonly topPlayers: readonly {readonly player: string; readonly games: number}[];
  readonly topEcos: readonly {readonly eco: string; readonly games: number}[];
  readonly classicalShare: number;
  readonly onlineBlitzRapidShare: number;
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------------------
// Phase F — Teacher Evaluations (UCI Acquisition & Verified External Imports)
// ---------------------------------------------------------------------------

export const DATASET_TEACHER_EVAL_SCHEMA_VERSION = 1 as const;
export const DATASET_SPLIT_MANIFEST_SCHEMA_VERSION = 1 as const;
export const DATASET_ANALYTICS_SCHEMA_VERSION = 1 as const;
export const DATASET_MANIFEST_SCHEMA_VERSION = 1 as const;

export type ScorePerspective = 'side_to_move' | 'white';
export type ScoreBound = 'exact' | 'lowerbound' | 'upperbound';

export type TeacherRawScore =
  | {
      readonly type: 'centipawns';
      readonly centipawns: number;
      readonly perspective: ScorePerspective;
      readonly bound: ScoreBound;
    }
  | {
      readonly type: 'mate';
      /** Mate distance in full moves (>0 delivering mate, <0 getting mated, 0 checkmated). */
      readonly mateInMoves: number;
      readonly perspective: ScorePerspective;
      readonly bound: ScoreBound;
    };

export type NormalisedWhiteScore =
  | {
      readonly type: 'centipawns';
      /** Centipawns strictly from White's perspective (+ = White advantage, - = Black advantage). */
      readonly whiteRelativeCentipawns: number;
      readonly bound: ScoreBound;
      readonly originalSideToMove: 'w' | 'b';
      readonly originalPerspective: ScorePerspective;
      readonly originalCentipawns: number;
    }
  | {
      readonly type: 'mate';
      /**
       * White-relative mate distance in full moves:
       * - positive N => White delivers forced mate in N moves
       * - negative N => Black delivers forced mate in N moves
       * - 0 => terminal checkmate position on board (loser flagged in `matedSide`)
       */
      readonly whiteRelativeMateInMoves: number;
      readonly matedSide?: 'w' | 'b';
      readonly bound: ScoreBound;
      readonly originalSideToMove: 'w' | 'b';
      readonly originalPerspective: ScorePerspective;
      readonly originalMateInMoves: number;
    };

export interface TeacherEngineMetadata {
  readonly engineId: string;
  readonly engineName: string;
  readonly engineAuthor?: string;
  readonly engineVersion: string;
  readonly engineFamily: 'stockfish' | 'lc0' | 'custom_uci' | 'external_imported';
  readonly binaryOrAssetSha256?: string;
  readonly configuredOptions: Readonly<Record<string, string | number | boolean>>;
  readonly declaredOptionsCount?: number;
}

export interface TeacherSearchLimits {
  readonly mode: 'fixed_depth' | 'fixed_nodes' | 'fixed_time';
  readonly depth?: number;
  readonly nodes?: number;
  readonly timeMs?: number;
}

export type TeacherEvaluationOrigin =
  | 'acquired_uci_engine'
  | 'imported_external_annotation';

export type TeacherEvaluationStatus =
  | 'valid'
  | 'failed'
  | 'unavailable'
  | 'timeout'
  | 'cancelled'
  | 'invalid_pv'
  | 'invalid_score';

export type TeacherQualityStatus =
  | 'accepted'
  | 'excluded_low_depth'
  | 'excluded_low_nodes'
  | 'excluded_stale_age'
  | 'excluded_mate_policy'
  | 'excluded_extreme_score'
  | 'excluded_incomplete_pv'
  | 'rejected_invalid_pv'
  | 'rejected_invalid_evaluation'
  | 'flagged_conflicting_teacher'
  | 'flagged_duplicate_evaluation';

export interface TeacherEvaluationRecord {
  readonly schemaVersion: typeof DATASET_TEACHER_EVAL_SCHEMA_VERSION;
  readonly evaluationId: string;
  readonly origin: TeacherEvaluationOrigin;
  readonly datasetPositionId: string;
  readonly canonicalFen: string;
  readonly canonicalPositionKey: string;
  readonly firebrandPositionKey: string;
  readonly sideToMove: 'w' | 'b';
  readonly engine: TeacherEngineMetadata;
  readonly searchLimits?: TeacherSearchLimits;
  readonly depth: number;
  readonly selectiveDepth?: number;
  readonly nodes?: number;
  readonly timeMs?: number;
  readonly nodesPerSecond?: number;
  readonly rawScore?: TeacherRawScore;
  readonly whiteScore?: NormalisedWhiteScore;
  readonly pvUci: readonly string[];
  readonly pvSan: readonly string[];
  readonly evaluatedAt: string;
  readonly sourceId: string;
  readonly sourceGameId?: string;
  readonly licenceClass: LicenceClass;
  readonly spdxLicence: string;
  readonly attributionRequired: boolean;
  readonly attributionNotice?: string;
  readonly shareAlikeRequired: boolean;
  readonly commercialUseAllowed: boolean;
  /** Preserved separately so original PGN `[%eval ...]` never contaminates teacher labels. */
  readonly originalPgnEvalComment?: string;
  readonly status: TeacherEvaluationStatus;
  readonly diagnostics: readonly string[];
  readonly attemptNumber: number;
}

export interface TeacherQualityFilterConfig {
  readonly minDepth?: number;
  readonly minNodes?: number;
  readonly maxAgeDays?: number;
  readonly referenceTimestamp?: string;
  readonly matePolicy?: 'include' | 'exclude' | 'only_mate';
  readonly maxAbsCentipawns?: number;
  readonly minPvMoves?: number;
  readonly rejectInvalidPv?: boolean;
  /** Centipawn spread above which two evaluations of the same position are flagged conflicting. */
  readonly conflictCentipawnThreshold?: number;
  readonly deduplicateMode?: 'keep_all' | 'flag_duplicates';
}

export interface TeacherQualityAssessment {
  readonly evaluationId: string;
  readonly datasetPositionId: string;
  readonly qualityStatus: TeacherQualityStatus;
  readonly accepted: boolean;
  readonly reasons: readonly string[];
  readonly conflictingEvaluationIds: readonly string[];
  readonly duplicateOfEvaluationId?: string;
  readonly record: TeacherEvaluationRecord;
}

export interface TeacherEvaluationProgress {
  readonly phase: 'initializing' | 'evaluating' | 'completed' | 'cancelled' | 'failed';
  readonly totalPositions: number;
  readonly completedPositions: number;
  readonly validEvaluations: number;
  readonly failedEvaluations: number;
  readonly skippedFromCheckpoint: number;
  readonly elapsedMs: number;
  readonly currentPositionId?: string;
}

export interface TeacherEvaluationCheckpoint {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly engineName: string;
  readonly searchLimits: TeacherSearchLimits;
  readonly nextPositionIndex: number;
  readonly completedPositionIds: readonly string[];
  readonly validCount: number;
  readonly failedCount: number;
  readonly updatedAt: string;
}

// ---------------------------------------------------------------------------
// Phase G — Deduplication & Leakage-Proof Splitting
// ---------------------------------------------------------------------------

export interface GameSourceReference {
  readonly gameId: string;
  readonly sourceId: string;
  readonly sourceRecordIndex: number;
  readonly sourceRecordSha256: string;
  readonly licenceClass: LicenceClass;
  readonly spdxLicence: string;
  readonly attributionRequired: boolean;
  readonly attributionNotice?: string;
  readonly shareAlikeRequired: boolean;
  readonly commercialUseAllowed: boolean;
  readonly event?: string;
  readonly date?: string;
}

export interface CanonicalGameGroup {
  readonly canonicalGroupId: string;
  readonly representativeGameId: string;
  readonly clusterKind:
    | 'unique'
    | 'exact_pgn_duplicate'
    | 'identical_moves_different_metadata'
    | 'identical_moves_reversed_players'
    | 'near_duplicate_similar_game';
  readonly memberCount: number;
  readonly memberGameIds: readonly string[];
  readonly sourceReferences: readonly GameSourceReference[];
  readonly canonicalMoveLineSha256: string;
  readonly normalizedPlayers: readonly string[];
  readonly earliestYear?: number;
  readonly latestYear?: number;
  readonly events: readonly string[];
}

export interface PositionOccurrenceRef {
  readonly positionId: string;
  readonly gameId: string;
  readonly canonicalGroupId: string;
  readonly sourceId: string;
  readonly ply: number;
  readonly previousMoveUci?: string;
  readonly nextMoveUci?: string;
}

export interface CanonicalPositionRecord {
  /** Exact 4-field canonical FEN (piece placement, active color, castling, effective EP). */
  readonly canonicalPositionKey: string;
  readonly firebrandZobristHex: string;
  readonly canonicalFen: string;
  readonly representativePositionId: string;
  readonly occurrenceCount: number;
  readonly distinctGameCount: number;
  readonly intraGameRepeatCount: number;
  readonly distinctMoveOrderCount: number;
  readonly reachingMoveLines: readonly string[];
  readonly occurrences: readonly PositionOccurrenceRef[];
}

export interface DeduplicationSummary {
  readonly inputGames: number;
  readonly canonicalGameGroups: number;
  readonly duplicateGamesCollapsed: number;
  readonly classificationCounts: Readonly<Record<DuplicateClassification, number>>;
  readonly crossSourceDuplicates: number;
  readonly inputPositions: number;
  readonly canonicalPositions: number;
  readonly intraGameRepeatPositions: number;
  readonly crossGameRepeatedPositions: number;
  readonly transpositionPositions: number;
}

export type DatasetSplitName = 'train' | 'validation' | 'test';

export type SplitStrategy =
  | 'random_grouped'
  | 'chronological'
  | 'tournament_grouped'
  | 'player_grouped'
  | 'historical_era_aware';

export interface SplitRatios {
  readonly train: number;
  readonly validation: number;
  readonly test: number;
}

export interface SplittingConfig {
  readonly datasetId: string;
  readonly strategy: SplitStrategy;
  readonly seed: number;
  readonly ratios?: SplitRatios;
  /** Keep duplicate & near-duplicate game clusters inside one split (default true). */
  readonly groupByCanonicalCluster?: boolean;
  /**
   * When true, prevent identical 4-field canonical position keys from appearing
   * in multiple splits (useful for strict opening-memorisation audits, though
   * intentionally drops cross-split shared opening/transposition positions).
   */
  readonly strictCanonicalPositionIsolation?: boolean;
  readonly shuffleSeedSalt?: string;
}

export interface SplitLeakageReport {
  readonly duplicateGamesAcrossSplits: number;
  readonly reversedColourGamesAcrossSplits: number;
  readonly nearDuplicateGamesAcrossSplits: number;
  readonly sharedGameLineageAcrossSplits: number;
  readonly sharedPlayersAcrossSplits: readonly string[];
  readonly sharedTournamentsAcrossSplits: readonly string[];
  readonly playerIndependenceGuaranteed: boolean;
  readonly tournamentIndependenceGuaranteed: boolean;
  readonly chronologicalOrderingEnforced: boolean;
  readonly canonicalPositionsCrossingSplits: number;
  readonly crossSplitOpeningRecurrencesExplained: boolean;
  readonly strictPositionExclusionsCount: number;
  readonly strictIsolationApplied?: boolean;
  readonly excludedByPhase?: Readonly<Record<GamePhaseLabel, number>>;
  readonly retentionRatio?: number;
  readonly leakedGroupIds: readonly string[];
  readonly passed: boolean;
  readonly warnings: readonly string[];
}

export interface SplitManifest {
  readonly schemaVersion: typeof DATASET_SPLIT_MANIFEST_SCHEMA_VERSION;
  readonly datasetId: string;
  readonly splitAlgorithm: SplitStrategy;
  readonly splitAlgorithmVersion: 'firebrand-split-v1';
  readonly seed: number;
  readonly requestedRatios: SplitRatios;
  readonly actualGameProportions: SplitRatios;
  readonly actualPositionProportions: SplitRatios;
  readonly canonicalGameCounts: Readonly<Record<DatasetSplitName, number>>;
  readonly totalGamesCounts: Readonly<Record<DatasetSplitName, number>>;
  readonly positionCounts: Readonly<Record<DatasetSplitName, number>>;
  readonly sourceCounts: number;
  readonly duplicateGroupCounts: Readonly<Record<DatasetSplitName, number>>;
  readonly leakageCheck: SplitLeakageReport;
  readonly warnings: readonly string[];
  readonly createdAt: string;
  readonly datasetDigestSha256: string;
  readonly configDigestSha256: string;
  readonly assignmentsByGroupId: Readonly<Record<string, DatasetSplitName>>;
}

// ---------------------------------------------------------------------------
// Phase H — Dataset Analytics, Concentration & Balancing Proposals
// ---------------------------------------------------------------------------

export type ExtendedEventCategory =
  | 'world_championship'
  | 'candidates'
  | 'major_international'
  | 'elite_tournament'
  | 'other_tournament'
  | 'online_event'
  | 'unknown';

export type GameResultOutcomeBucket =
  | 'white_win'
  | 'black_win'
  | 'draw'
  | 'unfinished'
  | 'unknown';

export interface EvaluationCoverageAnalytics {
  readonly totalPositions: number;
  readonly teacherLabelledPositions: number;
  readonly pgnAnnotatedPositions: number;
  readonly bothTeacherAndPgnPositions: number;
  readonly unlabelledPositions: number;
  readonly failedTeacherEvaluations: number;
  readonly conflictingTeacherEvaluations: number;
  readonly mateEvaluations: number;
  readonly positiveMateEvaluations: number;
  readonly negativeMateEvaluations: number;
  readonly depthHistogram: Readonly<Record<string, number>>;
  readonly meanTeacherDepth: number | null;
}

export interface ConcentrationMetrics {
  readonly topPlayerShare: number;
  readonly top5PlayersShare: number;
  readonly top10PlayersShare: number;
  readonly playerHerfindahlIndex: number;
  readonly topTournamentShare: number;
  readonly topEcoShare: number;
  readonly maxCanonicalPositionShare: number;
}

export interface DatasetAnalyticsReport {
  readonly schemaVersion: typeof DATASET_ANALYTICS_SCHEMA_VERSION;
  readonly datasetId: string;
  readonly datasetVersion: string;
  readonly sourceManifestSha256?: string;
  readonly analysisConfigDigest: string;
  readonly generatedAt: string;
  readonly totalGames: number;
  readonly totalPositions: number;
  readonly uniqueCanonicalPositions: number;
  readonly historicalCoverage: Readonly<Record<HistoricalPeriodBucket, number>>;
  readonly timeControlCoverage: Readonly<Record<TimeControlCategory, number>>;
  readonly tournamentCoverage: Readonly<Record<ExtendedEventCategory, number>>;
  readonly phaseCoverage: Readonly<Record<GamePhaseLabel, number>>;
  readonly resultCoverage: Readonly<Record<GameResultOutcomeBucket, number>>;
  readonly strategicTacticalCounts: {
    readonly unknown_unclassified: number;
    readonly verifiedSourceAnnotated: number;
    readonly modelPredictedSeparated: number;
  };
  readonly uniquePlayers: number;
  readonly gamesWithUnknownWhiteOrBlack: number;
  readonly historicalFiguresRepresentation: Readonly<Record<string, number>>;
  readonly modernPlayerShare: number;
  readonly topPlayers: readonly {readonly player: string; readonly games: number; readonly share: number}[];
  readonly uniqueEcos: number;
  readonly gamesWithUnknownEco: number;
  readonly ecoDistribution: Readonly<Record<string, number>>;
  readonly openingFamilyDistribution: Readonly<Record<string, number>>;
  readonly evaluationCoverage: EvaluationCoverageAnalytics;
  readonly concentration: ConcentrationMetrics;
  readonly observableFeatureCounts?: Readonly<Record<string, number>>;
  readonly gameLengthHistogram?: Readonly<Record<string, number>>;
  readonly sourceReconciliation?: SourceRecordReconciliation;
  readonly splitLeakageSummary?: {
    readonly strategy: SplitStrategy;
    readonly strictIsolationApplied: boolean;
    readonly canonicalPositionsCrossingSplits: number;
    readonly strictPositionExclusionsCount: number;
    readonly sharedGameLineageAcrossSplits: number;
  };
  readonly biasWarnings: readonly string[];
  readonly missingMetadataSummary: Readonly<Record<string, number>>;
}

export interface SourceRecordReconciliation {
  readonly totalParsedEvents: number;
  readonly acceptedValidGames: number;
  readonly filterRejectedValidGames: number;
  readonly illegalMoveGames: number;
  readonly malformedRecords: number;
  readonly duplicateGamesCollapsed: number;
  readonly balanced: boolean;
}

export interface BalancingTargetConfig {
  readonly targetPeriodShares?: Partial<Record<HistoricalPeriodBucket, number>>;
  readonly targetTimeControlShares?: Partial<Record<TimeControlCategory, number>>;
  readonly targetPhaseShares?: Partial<Record<GamePhaseLabel, number>>;
  readonly maxGamesPerPlayer?: number;
  readonly maxPositionsPerEcoFamily?: number;
  readonly minTeacherDepth?: number;
  readonly targetTotalPositions?: number;
}

export interface ProposedSamplingConfig {
  readonly schemaVersion: 1;
  readonly sourceDatasetId: string;
  readonly sourceDatasetVersion: string;
  readonly nonDestructive: true;
  readonly applied: false;
  readonly targets: BalancingTargetConfig;
  readonly eraMultipliers: Readonly<Record<HistoricalPeriodBucket, number>>;
  readonly timeControlMultipliers: Readonly<Record<TimeControlCategory, number>>;
  readonly phaseMultipliers: Readonly<Record<GamePhaseLabel, number>>;
  readonly cappedPlayers: readonly string[];
  readonly cappedEcoFamilies: readonly string[];
  readonly estimatedResultingPositions: number;
  readonly estimatedRetentionRatio: number;
  readonly explanations: readonly string[];
  readonly warnings: readonly string[];
}

// ---------------------------------------------------------------------------
// Phase I — Dataset Storage, Versioning & Multi-Format Export
// ---------------------------------------------------------------------------

export interface DatasetSchemaVersionsSnapshot {
  readonly manifest: typeof DATASET_MANIFEST_SCHEMA_VERSION;
  readonly validation: typeof DATASET_VALIDATION_SCHEMA_VERSION;
  readonly position: typeof DATASET_POSITION_SCHEMA_VERSION;
  readonly teacherEvaluation: typeof DATASET_TEACHER_EVAL_SCHEMA_VERSION;
  readonly splitManifest: typeof DATASET_SPLIT_MANIFEST_SCHEMA_VERSION;
  readonly analytics: typeof DATASET_ANALYTICS_SCHEMA_VERSION;
}

export interface DatasetShardDescriptor {
  readonly shardName: string;
  readonly kind: 'games' | 'positions' | 'teacher_evals' | 'rejected_games' | 'rejected_evals';
  readonly format: 'jsonl' | 'pgn' | 'csv' | 'epd';
  readonly recordCount: number;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface DatasetManifest {
  readonly schemaVersion: typeof DATASET_MANIFEST_SCHEMA_VERSION;
  readonly datasetId: string;
  readonly version: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly softwareName: 'FIREBRAND';
  readonly softwareVersion: string;
  readonly schemaVersions: DatasetSchemaVersionsSnapshot;
  readonly sources: readonly DatasetSourceRecord[];
  readonly sourceLicenceSummary: {
    readonly resultingBundleLicence: string;
    readonly attributionRequired: boolean;
    readonly attributionNotices: readonly string[];
    readonly shareAlikeRequired: boolean;
    readonly commercialUseAllowed: boolean;
    readonly exportScope: ExportScope;
  };
  readonly counts: {
    readonly importedGames: number;
    readonly validGames: number;
    readonly rejectedGames: number;
    readonly filterRejectedGames?: number;
    readonly illegalGames?: number;
    readonly malformedRecords?: number;
    readonly duplicateGamesCollapsed: number;
    readonly extractedPositions: number;
    readonly canonicalPositions: number;
    readonly teacherEvaluations: number;
    readonly failedTeacherEvaluations: number;
  };
  readonly shards: readonly DatasetShardDescriptor[];
  readonly splitManifestSha256?: string;
  readonly analyticsReportSha256?: string;
  readonly filterConfig?: QualityFilterConfig;
  readonly extractionConfig?: PositionExtractionConfig;
  readonly balancingConfig?: BalancingTargetConfig;
  readonly reproducibilityDigestSha256: string;
}

export interface DatasetStorageIntegrityReport {
  readonly ok: boolean;
  readonly datasetId: string;
  readonly version: string;
  readonly checkedAt: string;
  readonly manifestValid: boolean;
  readonly verifiedShards: number;
  readonly corruptedShards: readonly string[];
  readonly missingShards: readonly string[];
  readonly checksumMismatches: readonly {
    readonly shardName: string;
    readonly expectedSha256: string;
    readonly observedSha256: string;
  }[];
  readonly danglingTempFiles: readonly string[];
  readonly errors: readonly string[];
}

export type DatasetExportFormat = 'pgn' | 'jsonl' | 'csv' | 'epd';

export interface ExportLossReportEntry {
  readonly format: DatasetExportFormat;
  readonly lossless: boolean;
  readonly lostFields: readonly string[];
  readonly note: string;
}

export interface ExportedDatasetPackage {
  readonly manifest: DatasetManifest;
  readonly compatibilityReport: ExportCompatibilityReport;
  readonly lossNotes: readonly ExportLossReportEntry[];
  readonly files: Readonly<Record<string, string>>;
  readonly checksumsTxt: string;
}

export interface RoundTripVerificationReport {
  readonly ok: boolean;
  readonly manifestValid: boolean;
  readonly schemaValid: boolean;
  readonly gamesCountMatched: boolean;
  readonly positionsCountMatched: boolean;
  readonly teacherEvalsCountMatched: boolean;
  readonly hashesMatched: boolean;
  readonly splitManifestMatched: boolean;
  readonly licenceMetadataPreserved: boolean;
  readonly observedCounts: {
    readonly games: number;
    readonly positions: number;
    readonly teacherEvaluations: number;
  };
  readonly formatLossReports: readonly ExportLossReportEntry[];
  readonly errors: readonly string[];
}


