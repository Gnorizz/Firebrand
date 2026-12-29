/**
 * FIREBRAND — Native Game Validation Engine (Phase D).
 *
 * Consumes streaming PGN records from Phase C (and direct UCI game sequences)
 * and validates every starting FEN, every legal move, castling/EP/promotion
 * semantics, check/checkmate suffixes, terminal state transitions, and result
 * consistency strictly using FIREBRAND's own `FirebrandCore` and `draws.ts` —
 * zero `chess.js` usage, zero fabricated metadata, preserving all rejected
 * records with structured diagnostics.
 */

import {FirebrandCore} from '../engine/core/FirebrandCore';
import {CORE_STARTING_FEN} from '../engine/core/fen';
import type {EnginePosition} from '../engine/core/position';
import {CoreColor} from '../engine/core/types';
import {
  classifyRepetition,
  countHistoryRepetitions,
  isInsufficientMaterial,
  isSeventyFiveMoveRule,
} from '../engine/search/draws';
import {computeZobristKey, zobristKeyToHex} from '../engine/search/zobrist';
import {resolveSanMove, resolveUciMove} from './san';
import {StreamingSha256} from './sha256';
import type {ParsedStreamingPgnGame, RawPgnMetadata, StreamingPgnEvent} from './streamingPgn';
import {
  DATASET_VALIDATION_SCHEMA_VERSION,
  type DatasetSourceRecord,
  type EventTierCategory,
  type GameTerminalState,
  type GameValidationDiagnostic,
  type GameValidationStatus,
  type HistoricalPeriodBucket,
  type TimeControlCategory,
  type ValidatedGameMetadata,
  type ValidatedGameRecord,
  type ValidatedMoveStep,
} from './types';

export interface GameValidationOptions {
  /** Require `x` iff move is a capture in SAN (default true). */
  readonly strictSanCaptureFlag?: boolean;
  /** How to treat `+` / `#` SAN suffixes (default `'reject_false_claims'`). */
  readonly checkSuffixMode?: 'none' | 'reject_false_claims' | 'strict_exact';
  /** Retain full raw PGN text on validated records (default false to keep memory bounded). */
  readonly retainRawPgn?: boolean;
}

const SUPPORTED_VARIANTS = new Set(['', 'standard', 'from position']);

export function normalizePlayerName(name: string | undefined): string {
  if (!name) return '';
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function parseTimeControlDetails(rawTimeControl?: string): {
  readonly category: TimeControlCategory;
  readonly initialSeconds?: number;
  readonly incrementSeconds?: number;
} {
  if (!rawTimeControl) {
    return {category: 'unknown'};
  }
  const trimmed = rawTimeControl.trim();
  if (!trimmed || trimmed === '-' || trimmed === '?' || trimmed.toLowerCase() === 'unknown') {
    return {category: 'unknown'};
  }

  // Correspondence format: "1/86400" (moves/seconds) when seconds >= 3600 per day or small ratio
  const corrMatch = /^(\d+)\/(\d+)$/.exec(trimmed);
  if (corrMatch) {
    const moves = Number(corrMatch[1]);
    const periodSec = Number(corrMatch[2]);
    if (moves <= 10 && periodSec >= 3600 * 12) {
      return {category: 'correspondence', initialSeconds: periodSec, incrementSeconds: 0};
    }
    // Classic multi-stage e.g. 40/5400:1800+30 handled below
  }

  // Take first time control stage if separated by ':'
  const firstStage = trimmed.split(':')[0].trim();
  // Support "40/5400+30" or "5400+30" or "300"
  const stageMatch = /^(?:(\d+)\/)?(\d+)(?:\+(\d+))?$/.exec(firstStage);
  if (!stageMatch) {
    return {category: 'unknown'};
  }

  const movesInPeriod = stageMatch[1] ? Number(stageMatch[1]) : undefined;
  const initialSeconds = Number(stageMatch[2]);
  const incrementSeconds = stageMatch[3] ? Number(stageMatch[3]) : 0;

  if (!Number.isFinite(initialSeconds) || initialSeconds < 0) {
    return {category: 'unknown'};
  }
  if (movesInPeriod !== undefined && initialSeconds >= 86400 && movesInPeriod <= 5) {
    return {category: 'correspondence', initialSeconds, incrementSeconds};
  }

  // Standard estimated duration = initial + 40 * increment
  const estimatedTotal = initialSeconds + 40 * incrementSeconds;
  let category: TimeControlCategory;
  if (estimatedTotal < 180) {
    category = 'bullet';
  } else if (estimatedTotal < 600) {
    category = 'blitz';
  } else if (estimatedTotal < 1800) {
    category = 'rapid';
  } else {
    category = 'classical';
  }

  return {
    category,
    initialSeconds,
    incrementSeconds,
  };
}

export function parseHistoricalYearAndPeriod(
  dateStr?: string,
  utcDateStr?: string,
): {readonly year?: number; readonly period: HistoricalPeriodBucket} {
  for (const candidate of [dateStr, utcDateStr]) {
    if (!candidate) continue;
    const match = /^(\d{4})(?:[.\-/]|$)/.exec(candidate.trim());
    if (match) {
      const year = Number(match[1]);
      if (Number.isInteger(year) && year >= 1400 && year <= 2100) {
        if (year < 1950) return {year, period: 'pre_1950'};
        if (year <= 1989) return {year, period: 'era_1950_1989'};
        if (year <= 2009) return {year, period: 'era_1990_2009'};
        return {year, period: 'era_2010_plus'};
      }
    }
  }
  return {period: 'unknown'};
}

export function classifyEventTier(event?: string, site?: string): EventTierCategory {
  const ev = (event ?? '').trim();
  const st = (site ?? '').trim();

  if (/\b(world\s*(chess\s*)?championship|fide\s*wch)\b/i.test(ev)) {
    return 'world_championship';
  }
  if (/\bcandidates\b/i.test(ev)) {
    return 'candidates';
  }
  if (
    /lichess\.org|chess\.com|freechess\.org|fics|playchess/i.test(st) ||
    /\b(rated\s+(bullet|blitz|rapid|classical|correspondence)\s+(game|arena|swiss)|titled\s+tuesday)\b/i.test(
      ev,
    )
  ) {
    return 'online_rated';
  }
  if (
    /\b(international|invitational|super[\s-]?tournament|olympiad|grand\s*prix|tata\s*steel|wijk\s*aan\s*zee|linares|sinquefield|grand\s*swiss|world\s*cup|superbet|memorial|interzonal|hastings|zurich|avro|bled|tilburg|dortmund|biel|reykjavik|nottingham|san\s*remo|london\s+\d{4}|moscow\s+\d{4}|championship|open|masters)\b/i.test(
      ev,
    )
  ) {
    return 'international_tournament';
  }
  return 'unclassified';
}

function buildValidatedMetadata(raw: RawPgnMetadata, startingFen?: string): ValidatedGameMetadata {
  const tc = parseTimeControlDetails(raw.timeControl);
  const era = parseHistoricalYearAndPeriod(raw.date, raw.utcDate);
  const tier = classifyEventTier(raw.event, raw.site);

  return {
    event: raw.event,
    site: raw.site,
    date: raw.date,
    utcDate: raw.utcDate,
    utcTime: raw.utcTime,
    round: raw.round,
    white: raw.white,
    black: raw.black,
    result: raw.result,
    whiteElo: raw.whiteElo,
    blackElo: raw.blackElo,
    eco: raw.eco,
    opening: raw.opening,
    variation: raw.variation,
    timeControl: raw.timeControl,
    timeControlCategory: tc.category,
    estimatedInitialSeconds: tc.initialSeconds,
    estimatedIncrementSeconds: tc.incrementSeconds,
    historicalPeriod: era.period,
    parsedYear: era.year,
    eventTier: tier,
    termination: raw.termination,
    variant: raw.variant,
    fen: raw.fen ?? (startingFen && startingFen !== CORE_STARTING_FEN ? startingFen : undefined),
    setUp: raw.setUp,
    headers: raw.headers,
  };
}

function computeCanonicalMoveLineHash(startingFen: string, uciMoves: readonly string[]): string {
  return new StreamingSha256()
    .updateUtf8(`${startingFen}|${uciMoves.join(' ')}`)
    .digestHex();
}

function computePrefixDigest(startingFen: string, uciMoves: readonly string[]): string | undefined {
  if (uciMoves.length < 6) return undefined;
  return new StreamingSha256()
    .updateUtf8(`${startingFen}|${uciMoves.slice(0, 10).join(' ')}`)
    .digestHex()
    .slice(0, 24);
}

function detectTerminalStateForCore(
  core: FirebrandCore,
  historyHi: Uint32Array,
  historyLo: Uint32Array,
  historyLen: number,
  currentHi: number,
  currentLo: number,
): GameTerminalState {
  const legalCount = core.getLegalMoves().length;
  if (legalCount === 0) {
    return core.isInCheck() ? 'checkmate' : 'stalemate';
  }
  const snap = core.snapshot();
  // EnginePosition-compatible lightweight checks reusing search/draws rules
  const posProxy = {
    board: snap.board as unknown as Int8Array,
    halfMoveClock: snap.halfMoveClock,
  } as unknown as Parameters<typeof isInsufficientMaterial>[0];

  if (isInsufficientMaterial(posProxy)) {
    return 'insufficient_material';
  }
  if (isSeventyFiveMoveRule(posProxy)) {
    return 'seventy_five_move_rule';
  }
  const priorReps = countHistoryRepetitions(
    historyHi,
    historyLo,
    historyLen,
    currentHi,
    currentLo,
    snap.halfMoveClock,
  );
  if (classifyRepetition(priorReps) === 'fivefold_automatic') {
    return 'fivefold_repetition';
  }
  return 'ongoing';
}

function mapParseFailureToStatus(errorCode: string): GameValidationStatus {
  switch (errorCode) {
    case 'PGN_UNCLOSED_COMMENT':
    case 'PGN_UNCLOSED_VARIATION':
    case 'PGN_RECORD_SIZE_LIMIT_EXCEEDED':
      return 'incomplete_or_truncated';
    case 'PGN_RESULT_CONFLICT':
      return 'contradictory_result';
    case 'PGN_MALFORMED_HEADER':
    case 'PGN_MISSING_FEN_FOR_SETUP':
    case 'PGN_INVALID_RESULT_TAG':
    case 'PGN_EMPTY_RECORD':
    case 'PGN_TOKENS_AFTER_RESULT':
    case 'PGN_UNMATCHED_VARIATION':
    case 'PGN_HEADER_LIMIT_EXCEEDED':
      return 'invalid_pgn';
    default:
      return 'validation_error';
  }
}

export function validateStreamingPgnEvent(
  event: StreamingPgnEvent,
  source: DatasetSourceRecord,
  options: GameValidationOptions = {},
): ValidatedGameRecord {
  const retainRawPgn = options.retainRawPgn ?? false;

  if (!event.ok) {
    const err = event.error;
    const gameId = `${source.sourceId}#${err.recordIndex}`;
    return {
      schemaVersion: DATASET_VALIDATION_SCHEMA_VERSION,
      gameId,
      sourceId: source.sourceId,
      sourceRecordIndex: err.recordIndex,
      sourceRecordSha256: new StreamingSha256().updateUtf8(err.rawExcerpt).digestHex(),
      startByteOffset: err.startByteOffset,
      endByteOffset: err.endByteOffset,
      startLine: err.startLine,
      licenceClass: source.licenceClass,
      spdxLicence: source.spdxLicence,
      attributionRequired: source.attributionRequired,
      attributionNotice: source.attributionNotice,
      shareAlikeRequired: source.shareAlikeRequired,
      commercialUseAllowed: source.commercialUseAllowed,
      validationStatus: mapParseFailureToStatus(err.errorCode),
      isValid: false,
      isComplete: false,
      startingFen: CORE_STARTING_FEN,
      finalFen: CORE_STARTING_FEN,
      finalTerminalState: 'ongoing',
      moveCount: 0,
      moves: [],
      metadata: {
        timeControlCategory: 'unknown',
        historicalPeriod: 'unknown',
        eventTier: 'unclassified',
        headers: {},
      },
      diagnostics: [
        {
          severity: 'error',
          code: err.errorCode,
          message: err.errorMessage,
          byteOffset: err.startByteOffset,
        },
      ],
      canonicalMoveLineSha256: '',
      normalizedWhiteName: '',
      normalizedBlackName: '',
      rawPgnExcerpt: err.rawExcerpt,
    };
  }

  return validateParsedPgnGame(event, source, options, retainRawPgn);
}

function validateParsedPgnGame(
  game: ParsedStreamingPgnGame,
  source: DatasetSourceRecord,
  options: GameValidationOptions,
  retainRawPgn: boolean,
): ValidatedGameRecord {
  const gameId = `${source.sourceId}#${game.recordIndex}:${game.rawSha256.slice(0, 12)}`;
  const diagnostics: GameValidationDiagnostic[] = [];
  const rawMetadata = buildValidatedMetadata(game.metadata);
  const rawExcerpt = game.rawPgn ? game.rawPgn.slice(0, 512) : '';

  const baseRecordFields = {
    schemaVersion: DATASET_VALIDATION_SCHEMA_VERSION,
    gameId,
    sourceId: source.sourceId,
    sourceRecordIndex: game.recordIndex,
    sourceRecordSha256: game.rawSha256,
    startByteOffset: game.startByteOffset,
    endByteOffset: game.endByteOffset,
    startLine: game.startLine,
    licenceClass: source.licenceClass,
    spdxLicence: source.spdxLicence,
    attributionRequired: source.attributionRequired,
    attributionNotice: source.attributionNotice,
    shareAlikeRequired: source.shareAlikeRequired,
    commercialUseAllowed: source.commercialUseAllowed,
    normalizedWhiteName: normalizePlayerName(rawMetadata.white),
    normalizedBlackName: normalizePlayerName(rawMetadata.black),
    rawPgnExcerpt: rawExcerpt,
    rawPgn: retainRawPgn ? game.rawPgn : undefined,
  } as const;

  for (const w of game.warnings) {
    diagnostics.push({severity: 'warning', code: 'PGN_WARNING', message: w});
  }

  // 1. Variant support check
  const variantNormalized = (rawMetadata.variant ?? '').trim().toLowerCase();
  if (!SUPPORTED_VARIANTS.has(variantNormalized)) {
    diagnostics.push({
      severity: 'error',
      code: 'UNSUPPORTED_VARIANT',
      message: `Unsupported chess variant "${rawMetadata.variant}". Only Standard chess is supported by FIREBRAND.`,
    });
    return {
      ...baseRecordFields,
      validationStatus: 'unsupported_variant',
      isValid: false,
      isComplete: false,
      startingFen: rawMetadata.fen ?? CORE_STARTING_FEN,
      finalFen: rawMetadata.fen ?? CORE_STARTING_FEN,
      finalTerminalState: 'ongoing',
      moveCount: 0,
      moves: [],
      metadata: rawMetadata,
      diagnostics,
      canonicalMoveLineSha256: '',
    };
  }

  // 2. Starting FEN integrity & strict FirebrandCore legality check
  let core: FirebrandCore;
  let startingFen: string;
  if (rawMetadata.fen) {
    try {
      core = FirebrandCore.fromFen(rawMetadata.fen, {strict: true});
      startingFen = core.toFen();
    } catch (err) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_STARTING_FEN',
        message: err instanceof Error ? err.message : 'Invalid starting FEN.',
      });
      return {
        ...baseRecordFields,
        validationStatus: 'invalid_starting_position',
        isValid: false,
        isComplete: false,
        startingFen: rawMetadata.fen,
        finalFen: rawMetadata.fen,
        finalTerminalState: 'ongoing',
        moveCount: 0,
        moves: [],
        metadata: rawMetadata,
        diagnostics,
        canonicalMoveLineSha256: '',
      };
    }
  } else {
    core = FirebrandCore.fromStartPosition();
    startingFen = CORE_STARTING_FEN;
  }

  // Track Zobrist repetition history along the game cleanly
  const maxHist = game.moves.length + 2;
  const historyHi = new Uint32Array(maxHist);
  const historyLo = new Uint32Array(maxHist);
  const initialKey = computeZobristKey(core.snapshot() as unknown as EnginePosition);
  historyHi[0] = initialKey.hi;
  historyLo[0] = initialKey.lo;

  let currentTerminal = detectTerminalStateForCore(
    core,
    historyHi,
    historyLo,
    0,
    initialKey.hi,
    initialKey.lo,
  );

  const strictSanCaptureFlag = options.strictSanCaptureFlag ?? true;
  const checkSuffixMode = options.checkSuffixMode ?? 'reject_false_claims';
  const validatedMoves: ValidatedMoveStep[] = [];
  const uciList: string[] = [];

  for (let idx = 0; idx < game.moves.length; idx += 1) {
    const token = game.moves[idx];
    const fullmoveBefore = core.getFullMoveNumber();
    const sideBefore = core.getSideToMove() === CoreColor.White ? 'w' : 'b';

    if (currentTerminal === 'checkmate' || currentTerminal === 'stalemate') {
      diagnostics.push({
        severity: 'error',
        code: 'MOVE_AFTER_TERMINAL_POSITION',
        message: `Illegal move "${token.san}" at ply ${token.ply}: game had already terminated with ${currentTerminal}.`,
        ply: token.ply,
        fullmoveNumber: fullmoveBefore,
        token: token.san,
      });
      return {
        ...baseRecordFields,
        validationStatus: 'illegal_move',
        isValid: false,
        isComplete: false,
        startingFen,
        finalFen: core.toFen(),
        finalTerminalState: currentTerminal,
        moveCount: validatedMoves.length,
        moves: validatedMoves,
        metadata: rawMetadata,
        diagnostics,
        canonicalMoveLineSha256: computeCanonicalMoveLineHash(startingFen, uciList),
      };
    }

    const res = resolveSanMove(core, token.san, {
      strictCaptureFlag: strictSanCaptureFlag,
      checkSuffixMode,
    });
    if (!res.ok || !res.move || !res.canonicalSan) {
      diagnostics.push({
        severity: 'error',
        code: res.checkSuffixMismatch ? 'INVALID_SAN_CHECK_SUFFIX' : 'ILLEGAL_SAN_MOVE',
        message: `Ply ${token.ply} (${fullmoveBefore}${sideBefore === 'w' ? '.' : '...'} ${token.san}): ${res.error ?? 'Illegal move.'}`,
        ply: token.ply,
        fullmoveNumber: fullmoveBefore,
        token: token.san,
      });
      return {
        ...baseRecordFields,
        validationStatus: 'illegal_move',
        isValid: false,
        isComplete: false,
        startingFen,
        finalFen: core.toFen(),
        finalTerminalState: currentTerminal,
        moveCount: validatedMoves.length,
        moves: validatedMoves,
        metadata: rawMetadata,
        diagnostics,
        canonicalMoveLineSha256: computeCanonicalMoveLineHash(startingFen, uciList),
      };
    }

    if (
      res.checkSuffixMismatch === 'missing_check_suffix' ||
      res.checkSuffixMismatch === 'missing_checkmate_suffix'
    ) {
      diagnostics.push({
        severity: 'warning',
        code: 'MISSING_CHECK_SUFFIX',
        message: `Ply ${token.ply}: "${token.san}" omits check/mate indicator (canonical "${res.canonicalSan}").`,
        ply: token.ply,
        fullmoveNumber: fullmoveBefore,
        token: token.san,
      });
    }

    core.makeMove(res.move.encoded);
    const resultingFen = core.toFen();
    const zKey = computeZobristKey(core.snapshot() as unknown as EnginePosition);
    const histIdx = idx + 1;
    historyHi[histIdx] = zKey.hi;
    historyLo[histIdx] = zKey.lo;

    const inCheckAfter = core.isInCheck();
    currentTerminal = detectTerminalStateForCore(
      core,
      historyHi,
      historyLo,
      histIdx,
      zKey.hi,
      zKey.lo,
    );

    validatedMoves.push({
      ply: token.ply,
      fullmoveNumber: fullmoveBefore,
      sideToMove: sideBefore,
      rawSan: token.san,
      canonicalSan: res.canonicalSan,
      uci: res.move.uci,
      encodedMove: res.move.encoded,
      isCapture: res.move.isCapture,
      isCastleKingside: res.move.isCastleKingside,
      isCastleQueenside: res.move.isCastleQueenside,
      isEnPassant: res.move.isEnPassant,
      isPromotion: res.move.isPromotion,
      isCheck: inCheckAfter,
      isCheckmate: currentTerminal === 'checkmate',
      resultingFen,
      positionKeyHex: zobristKeyToHex(zKey),
      nags: token.nags,
      evalComment: token.evalComment,
      clockComment: token.clockComment,
    });
    uciList.push(res.move.uci);
  }

  // 3. Result & terminal consistency check
  const effectiveResult = rawMetadata.result ?? game.explicitMovetextResult;
  const finalFen = core.toFen();

  if (currentTerminal === 'checkmate') {
    const winnerResult = core.getSideToMove() === CoreColor.White ? '0-1' : '1-0';
    if (effectiveResult && effectiveResult !== '*' && effectiveResult !== winnerResult) {
      diagnostics.push({
        severity: 'error',
        code: 'RESULT_CONTRADICTS_CHECKMATE',
        message: `Recorded result "${effectiveResult}" contradicts checkmate on board (expected "${winnerResult}").`,
      });
      return {
        ...baseRecordFields,
        validationStatus: 'contradictory_result',
        isValid: false,
        isComplete: false,
        startingFen,
        finalFen,
        finalTerminalState: currentTerminal,
        moveCount: validatedMoves.length,
        moves: validatedMoves,
        metadata: rawMetadata,
        diagnostics,
        canonicalMoveLineSha256: computeCanonicalMoveLineHash(startingFen, uciList),
      };
    }
  } else if (
    currentTerminal === 'stalemate' ||
    currentTerminal === 'insufficient_material' ||
    currentTerminal === 'fivefold_repetition' ||
    currentTerminal === 'seventy_five_move_rule'
  ) {
    if (effectiveResult && effectiveResult !== '*' && effectiveResult !== '1/2-1/2') {
      diagnostics.push({
        severity: 'error',
        code: 'RESULT_CONTRADICTS_AUTOMATIC_DRAW',
        message: `Recorded result "${effectiveResult}" contradicts automatic draw state "${currentTerminal}".`,
      });
      return {
        ...baseRecordFields,
        validationStatus: 'contradictory_result',
        isValid: false,
        isComplete: false,
        startingFen,
        finalFen,
        finalTerminalState: currentTerminal,
        moveCount: validatedMoves.length,
        moves: validatedMoves,
        metadata: rawMetadata,
        diagnostics,
        canonicalMoveLineSha256: computeCanonicalMoveLineHash(startingFen, uciList),
      };
    }
  }

  // Distinguish complete vs incomplete (without rejecting missing Result!)
  if (!rawMetadata.result && !game.explicitMovetextResult) {
    diagnostics.push({
      severity: 'warning',
      code: 'MISSING_RESULT_HEADER',
      message: 'Game has no [Result] header or movetext termination marker.',
    });
  }

  const terminationLower = (rawMetadata.termination ?? '').trim().toLowerCase();
  const isDeclaredIncomplete =
    effectiveResult === '*' ||
    !effectiveResult ||
    terminationLower === 'unterminated' ||
    terminationLower === 'abandoned';

  const isBoardComplete =
    currentTerminal === 'checkmate' ||
    currentTerminal === 'stalemate' ||
    currentTerminal === 'insufficient_material' ||
    currentTerminal === 'fivefold_repetition' ||
    currentTerminal === 'seventy_five_move_rule';

  const validationStatus: GameValidationStatus =
    isBoardComplete || !isDeclaredIncomplete ? 'valid_complete' : 'valid_incomplete';

  return {
    ...baseRecordFields,
    validationStatus,
    isValid: true,
    isComplete: validationStatus === 'valid_complete',
    startingFen,
    finalFen,
    finalTerminalState: currentTerminal,
    moveCount: validatedMoves.length,
    moves: validatedMoves,
    metadata: {
      ...rawMetadata,
      result: effectiveResult,
    },
    diagnostics,
    canonicalMoveLineSha256: computeCanonicalMoveLineHash(startingFen, uciList),
    prefixMoveDigest: computePrefixDigest(startingFen, uciList),
  };
}

/**
 * Validate a sequence of UCI moves directly using FirebrandCore.
 */
export function validateUciGameSequence(input: {
  readonly source: DatasetSourceRecord;
  readonly recordIndex: number;
  readonly startingFen?: string;
  readonly uciMoves: readonly string[];
  readonly metadata?: Partial<RawPgnMetadata>;
}): ValidatedGameRecord {
  const rawMeta: RawPgnMetadata = {
    event: input.metadata?.event,
    site: input.metadata?.site,
    date: input.metadata?.date,
    utcDate: input.metadata?.utcDate,
    utcTime: input.metadata?.utcTime,
    round: input.metadata?.round,
    white: input.metadata?.white,
    black: input.metadata?.black,
    result: input.metadata?.result,
    whiteElo: input.metadata?.whiteElo,
    blackElo: input.metadata?.blackElo,
    eco: input.metadata?.eco,
    opening: input.metadata?.opening,
    variation: input.metadata?.variation,
    timeControl: input.metadata?.timeControl,
    termination: input.metadata?.termination,
    variant: input.metadata?.variant,
    fen: input.startingFen,
    setUp: input.startingFen && input.startingFen !== CORE_STARTING_FEN ? '1' : undefined,
    headers: input.metadata?.headers ?? {},
  };

  const metadata = buildValidatedMetadata(rawMeta, input.startingFen);
  const rawLineDigest = computeCanonicalMoveLineHash(
    input.startingFen ?? CORE_STARTING_FEN,
    input.uciMoves,
  );
  const gameId = `${input.source.sourceId}#uci:${input.recordIndex}:${rawLineDigest.slice(0, 12)}`;
  const baseFields = {
    schemaVersion: DATASET_VALIDATION_SCHEMA_VERSION,
    gameId,
    sourceId: input.source.sourceId,
    sourceRecordIndex: input.recordIndex,
    sourceRecordSha256: rawLineDigest,
    startByteOffset: 0,
    endByteOffset: 0,
    startLine: 1,
    licenceClass: input.source.licenceClass,
    spdxLicence: input.source.spdxLicence,
    attributionRequired: input.source.attributionRequired,
    attributionNotice: input.source.attributionNotice,
    shareAlikeRequired: input.source.shareAlikeRequired,
    commercialUseAllowed: input.source.commercialUseAllowed,
    normalizedWhiteName: normalizePlayerName(metadata.white),
    normalizedBlackName: normalizePlayerName(metadata.black),
    rawPgnExcerpt: input.uciMoves.slice(0, 16).join(' '),
  } as const;

  let core: FirebrandCore;
  let startingFen: string;
  if (input.startingFen) {
    try {
      core = FirebrandCore.fromFen(input.startingFen, {strict: true});
      startingFen = core.toFen();
    } catch (err) {
      return {
        ...baseFields,
        validationStatus: 'invalid_starting_position',
        isValid: false,
        isComplete: false,
        startingFen: input.startingFen,
        finalFen: input.startingFen,
        finalTerminalState: 'ongoing',
        moveCount: 0,
        moves: [],
        metadata,
        diagnostics: [
          {
            severity: 'error',
            code: 'INVALID_STARTING_FEN',
            message: err instanceof Error ? err.message : 'Invalid starting FEN.',
          },
        ],
        canonicalMoveLineSha256: rawLineDigest,
      };
    }
  } else {
    core = FirebrandCore.fromStartPosition();
    startingFen = CORE_STARTING_FEN;
  }

  const maxHist = input.uciMoves.length + 2;
  const historyHi = new Uint32Array(maxHist);
  const historyLo = new Uint32Array(maxHist);
  const initKey = computeZobristKey(core.snapshot() as unknown as EnginePosition);
  historyHi[0] = initKey.hi;
  historyLo[0] = initKey.lo;

  let currentTerminal = detectTerminalStateForCore(
    core,
    historyHi,
    historyLo,
    0,
    initKey.hi,
    initKey.lo,
  );
  const steps: ValidatedMoveStep[] = [];
  const validUcis: string[] = [];

  for (let i = 0; i < input.uciMoves.length; i += 1) {
    const rawUci = input.uciMoves[i];
    const ply = i + 1;
    const fullmoveBefore = core.getFullMoveNumber();
    const sideBefore = core.getSideToMove() === CoreColor.White ? 'w' : 'b';

    if (currentTerminal === 'checkmate' || currentTerminal === 'stalemate') {
      return {
        ...baseFields,
        validationStatus: 'illegal_move',
        isValid: false,
        isComplete: false,
        startingFen,
        finalFen: core.toFen(),
        finalTerminalState: currentTerminal,
        moveCount: steps.length,
        moves: steps,
        metadata,
        diagnostics: [
          {
            severity: 'error',
            code: 'MOVE_AFTER_TERMINAL_POSITION',
            message: `Illegal UCI move "${rawUci}" after terminal ${currentTerminal}.`,
            ply,
            fullmoveNumber: fullmoveBefore,
            token: rawUci,
          },
        ],
        canonicalMoveLineSha256: computeCanonicalMoveLineHash(startingFen, validUcis),
      };
    }

    const res = resolveUciMove(core, rawUci);
    if (!res.ok || !res.move || !res.canonicalSan) {
      return {
        ...baseFields,
        validationStatus: 'illegal_move',
        isValid: false,
        isComplete: false,
        startingFen,
        finalFen: core.toFen(),
        finalTerminalState: currentTerminal,
        moveCount: steps.length,
        moves: steps,
        metadata,
        diagnostics: [
          {
            severity: 'error',
            code: 'ILLEGAL_UCI_MOVE',
            message: res.error ?? `Illegal UCI move "${rawUci}".`,
            ply,
            fullmoveNumber: fullmoveBefore,
            token: rawUci,
          },
        ],
        canonicalMoveLineSha256: computeCanonicalMoveLineHash(startingFen, validUcis),
      };
    }

    core.makeMove(res.move.encoded);
    const zKey = computeZobristKey(core.snapshot() as unknown as EnginePosition);
    historyHi[ply] = zKey.hi;
    historyLo[ply] = zKey.lo;
    const inCheck = core.isInCheck();
    currentTerminal = detectTerminalStateForCore(core, historyHi, historyLo, ply, zKey.hi, zKey.lo);

    steps.push({
      ply,
      fullmoveNumber: fullmoveBefore,
      sideToMove: sideBefore,
      rawSan: res.canonicalSan,
      canonicalSan: res.canonicalSan,
      uci: res.move.uci,
      encodedMove: res.move.encoded,
      isCapture: res.move.isCapture,
      isCastleKingside: res.move.isCastleKingside,
      isCastleQueenside: res.move.isCastleQueenside,
      isEnPassant: res.move.isEnPassant,
      isPromotion: res.move.isPromotion,
      isCheck: inCheck,
      isCheckmate: currentTerminal === 'checkmate',
      resultingFen: core.toFen(),
      positionKeyHex: zobristKeyToHex(zKey),
      nags: [],
    });
    validUcis.push(res.move.uci);
  }

  const isIncomplete =
    currentTerminal === 'ongoing' && (!metadata.result || metadata.result === '*');

  return {
    ...baseFields,
    validationStatus: isIncomplete ? 'valid_incomplete' : 'valid_complete',
    isValid: true,
    isComplete: !isIncomplete,
    startingFen,
    finalFen: core.toFen(),
    finalTerminalState: currentTerminal,
    moveCount: steps.length,
    moves: steps,
    metadata,
    diagnostics: [],
    canonicalMoveLineSha256: computeCanonicalMoveLineHash(startingFen, validUcis),
    prefixMoveDigest: computePrefixDigest(startingFen, validUcis),
  };
}
