/**
 * FIREBRAND — Quality Filtering & Game-Level Duplicate Detection (Phase D).
 *
 * Strictly separates chess legality validation from dataset quality filtering:
 * a legal game rejected by rating, time-control, date, or duplicate filters is
 * never mislabelled as chess-invalid. Preserves missing metadata honestly
 * (never coercing absent Elo/dates to 0) and allows explicit missing-value
 * policies per filter category.
 */

import {normalizePlayerName} from './validator';
import type {
  DuplicateClassification,
  DuplicateMatchInfo,
  MissingValuePolicy,
  QualityFilterAudit,
  QualityFilterConfig,
  QualityFilterDecision,
  RejectedFilteredGame,
  ValidatedGameRecord,
} from './types';

interface SeenLineRecord {
  readonly gameId: string;
  readonly sourceId: string;
  readonly normalizedWhite: string;
  readonly normalizedBlack: string;
  readonly moveUcis: readonly string[];
}

export class GameDuplicateTracker {
  private readonly rawShaIndex = new Map<string, {gameId: string; sourceId: string}>();
  private readonly moveLineIndex = new Map<string, SeenLineRecord[]>();
  private readonly prefixBuckets = new Map<string, SeenLineRecord[]>();
  private readonly maxBucketEntries: number;

  public constructor(maxBucketEntries: number = 16) {
    this.maxBucketEntries = Math.max(1, maxBucketEntries);
  }

  /**
   * Inspect `game` against previously seen games without merging unrelated
   * games, and register its digests for future comparisons.
   */
  public checkAndRegister(game: ValidatedGameRecord): DuplicateMatchInfo {
    if (!game.isValid || game.moveCount === 0) {
      // Do not falsely mark unparseable/empty invalid PGNs as move-sequence duplicates;
      // exact raw digest check still catches literal identical raw PGN chunks.
      if (game.sourceRecordSha256) {
        const seenRaw = this.rawShaIndex.get(game.sourceRecordSha256);
        if (seenRaw) {
          return {
            classification: 'exact_pgn_duplicate',
            referenceGameId: seenRaw.gameId,
            referenceSourceId: seenRaw.sourceId,
            similarityScore: 1,
          };
        }
        this.rawShaIndex.set(game.sourceRecordSha256, {
          gameId: game.gameId,
          sourceId: game.sourceId,
        });
      }
      return {classification: 'unique'};
    }

    // 1. Identical original PGN content
    const exactRaw = this.rawShaIndex.get(game.sourceRecordSha256);
    if (exactRaw) {
      return {
        classification: 'exact_pgn_duplicate',
        referenceGameId: exactRaw.gameId,
        referenceSourceId: exactRaw.sourceId,
        similarityScore: 1,
      };
    }

    // 2 & 3. Identical move sequence (different formatting/metadata OR reversed player colours)
    const sameLineCandidates = this.moveLineIndex.get(game.canonicalMoveLineSha256);
    if (sameLineCandidates && sameLineCandidates.length > 0) {
      const reversedMatch = sameLineCandidates.find(
        (prior) =>
          prior.normalizedWhite !== '' &&
          prior.normalizedBlack !== '' &&
          prior.normalizedWhite !== prior.normalizedBlack &&
          game.normalizedWhiteName === prior.normalizedBlack &&
          game.normalizedBlackName === prior.normalizedWhite,
      );
      if (reversedMatch) {
        return {
          classification: 'identical_moves_reversed_players',
          referenceGameId: reversedMatch.gameId,
          referenceSourceId: reversedMatch.sourceId,
          similarityScore: 1,
        };
      }

      const firstMatch = sameLineCandidates[0];
      return {
        classification: 'identical_moves_different_metadata',
        referenceGameId: firstMatch.gameId,
        referenceSourceId: firstMatch.sourceId,
        similarityScore: 1,
      };
    }

    // 4. Similar / near-duplicate game check (>= 12 plies, >= 85% move-by-move agreement)
    const moveUcis = game.moves.map((m) => m.uci);
    let nearMatch: DuplicateMatchInfo | null = null;
    if (game.prefixMoveDigest && moveUcis.length >= 12) {
      const bucket = this.prefixBuckets.get(game.prefixMoveDigest);
      if (bucket) {
        for (const candidate of bucket) {
          const maxLen = Math.max(candidate.moveUcis.length, moveUcis.length);
          const minLen = Math.min(candidate.moveUcis.length, moveUcis.length);
          if (minLen / maxLen < 0.85) continue;

          let exactMatches = 0;
          for (let i = 0; i < minLen; i += 1) {
            if (candidate.moveUcis[i] === moveUcis[i]) {
              exactMatches += 1;
            }
          }
          const similarity = exactMatches / maxLen;
          if (similarity >= 0.85) {
            nearMatch = {
              classification: 'near_duplicate_similar_game',
              referenceGameId: candidate.gameId,
              referenceSourceId: candidate.sourceId,
              similarityScore: Number(similarity.toFixed(4)),
            };
            break;
          }
        }
      }
    }

    // Register record digests
    this.rawShaIndex.set(game.sourceRecordSha256, {
      gameId: game.gameId,
      sourceId: game.sourceId,
    });

    const entry: SeenLineRecord = {
      gameId: game.gameId,
      sourceId: game.sourceId,
      normalizedWhite: game.normalizedWhiteName,
      normalizedBlack: game.normalizedBlackName,
      moveUcis,
    };

    const existingLineList = this.moveLineIndex.get(game.canonicalMoveLineSha256);
    if (existingLineList) {
      existingLineList.push(entry);
    } else {
      this.moveLineIndex.set(game.canonicalMoveLineSha256, [entry]);
    }

    if (game.prefixMoveDigest) {
      const existingBucket = this.prefixBuckets.get(game.prefixMoveDigest);
      if (existingBucket) {
        if (existingBucket.length < this.maxBucketEntries) {
          existingBucket.push(entry);
        }
      } else {
        this.prefixBuckets.set(game.prefixMoveDigest, [entry]);
      }
    }

    return nearMatch ?? {classification: 'unique'};
  }
}

function parseSortableDateBound(raw: string | undefined): {
  readonly year?: number;
  readonly month?: number;
  readonly day?: number;
} | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const m = /^(\d{4})(?:[.\-/](\d{2}|\?\?)(?:[.\-/](\d{2}|\?\?))?)?$/.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  if (!Number.isInteger(year) || year < 1000 || year > 2999) return null;
  const month = m[2] && m[2] !== '??' ? Number(m[2]) : undefined;
  const day = m[3] && m[3] !== '??' ? Number(m[3]) : undefined;
  return {year, month, day};
}

function compareDateAgainstBound(
  gameDate: NonNullable<ReturnType<typeof parseSortableDateBound>>,
  bound: NonNullable<ReturnType<typeof parseSortableDateBound>>,
  direction: 'from' | 'to',
): boolean {
  if (gameDate.year !== undefined && bound.year !== undefined) {
    if (gameDate.year < bound.year) return direction === 'to';
    if (gameDate.year > bound.year) return direction === 'from';
  }
  if (bound.month !== undefined) {
    if (gameDate.month === undefined) {
      // Unknown month inside boundary year cannot be proven inside range unless conservative
      return false;
    }
    if (gameDate.month < bound.month) return direction === 'to';
    if (gameDate.month > bound.month) return direction === 'from';
  }
  if (bound.day !== undefined) {
    if (gameDate.day === undefined) {
      return false;
    }
    if (gameDate.day < bound.day) return direction === 'to';
    if (gameDate.day > bound.day) return direction === 'from';
  }
  return true;
}

function handleMissing<T>(
  value: T | undefined,
  policy: MissingValuePolicy = 'exclude',
  missingReasonCode: string,
  presentCheck: (presentValue: T) => string | null,
): string | null {
  const isMissing =
    value === undefined ||
    value === null ||
    (typeof value === 'string' && (value.trim() === '' || value.trim() === '?'));

  if (isMissing) {
    if (policy === 'include' || policy === 'only_missing') {
      return null;
    }
    return missingReasonCode;
  }

  if (policy === 'only_missing') {
    return `${missingReasonCode}:expected_missing_only`;
  }
  return presentCheck(value as T);
}

export function evaluateGameQualityFilter(
  game: ValidatedGameRecord,
  duplicateInfo: DuplicateMatchInfo,
  config: QualityFilterConfig,
): QualityFilterDecision {
  const reasons: string[] = [];

  // 1. Validation status remains distinct from quality filters
  if (!game.isValid) {
    reasons.push(`VALIDATION_FAILED:${game.validationStatus}`);
    return {
      gameId: game.gameId,
      accepted: false,
      duplicateInfo,
      exclusionReasons: reasons,
    };
  }

  if (config.allowIncompleteGames === false && game.validationStatus === 'valid_incomplete') {
    reasons.push('FILTER_INCOMPLETE_GAME');
  }

  // 2. Duplicate filter
  const dupMode = config.duplicateMode ?? 'keep_all';
  if (dupMode === 'exclude_exact_pgn' && duplicateInfo.classification === 'exact_pgn_duplicate') {
    reasons.push('FILTER_DUPLICATE_EXACT_PGN');
  } else if (
    dupMode === 'exclude_identical_moves' &&
    (duplicateInfo.classification === 'exact_pgn_duplicate' ||
      duplicateInfo.classification === 'identical_moves_different_metadata' ||
      duplicateInfo.classification === 'identical_moves_reversed_players')
  ) {
    reasons.push(`FILTER_DUPLICATE:${duplicateInfo.classification}`);
  } else if (dupMode === 'exclude_all_duplicates' && duplicateInfo.classification !== 'unique') {
    reasons.push(`FILTER_DUPLICATE:${duplicateInfo.classification}`);
  }

  // 3. Explicit required non-empty fields
  if (config.requireNonEmptyFields) {
    for (const field of config.requireNonEmptyFields) {
      const val = game.metadata[field];
      const empty =
        val === undefined ||
        val === null ||
        (typeof val === 'string' && (val.trim() === '' || val.trim() === '?'));
      if (empty) {
        reasons.push(`FILTER_MISSING_REQUIRED_FIELD:${field}`);
      }
    }
  }

  // 4. Ratings (never coerce missing to 0)
  const ratingMissingPolicy = config.ratingMissingPolicy ?? 'exclude';
  if (config.minWhiteElo !== undefined) {
    const r = handleMissing(
      game.metadata.whiteElo,
      ratingMissingPolicy,
      'FILTER_MISSING_WHITE_ELO',
      (elo) => (elo < config.minWhiteElo! ? 'FILTER_MIN_WHITE_ELO' : null),
    );
    if (r) reasons.push(r);
  }
  if (config.minBlackElo !== undefined) {
    const r = handleMissing(
      game.metadata.blackElo,
      ratingMissingPolicy,
      'FILTER_MISSING_BLACK_ELO',
      (elo) => (elo < config.minBlackElo! ? 'FILTER_MIN_BLACK_ELO' : null),
    );
    if (r) reasons.push(r);
  }
  if (config.minCombinedElo !== undefined) {
    const combined =
      game.metadata.whiteElo !== undefined && game.metadata.blackElo !== undefined
        ? game.metadata.whiteElo + game.metadata.blackElo
        : undefined;
    const r = handleMissing(
      combined,
      ratingMissingPolicy,
      'FILTER_MISSING_COMBINED_ELO',
      (sum) => (sum < config.minCombinedElo! ? 'FILTER_MIN_COMBINED_ELO' : null),
    );
    if (r) reasons.push(r);
  }

  // 5. Game length in plies
  if (config.minPlyCount !== undefined && game.moveCount < config.minPlyCount) {
    reasons.push('FILTER_MIN_PLY_COUNT');
  }
  if (config.maxPlyCount !== undefined && game.moveCount > config.maxPlyCount) {
    reasons.push('FILTER_MAX_PLY_COUNT');
  }

  // 6. Time control categories
  if (config.allowedTimeControlCategories && config.allowedTimeControlCategories.length > 0) {
    const tcPolicy = config.timeControlMissingPolicy ?? 'exclude';
    const isUnknown = game.metadata.timeControlCategory === 'unknown';
    if (isUnknown) {
      if (tcPolicy === 'exclude' && !config.allowedTimeControlCategories.includes('unknown')) {
        reasons.push('FILTER_MISSING_TIME_CONTROL');
      }
    } else if (tcPolicy === 'only_missing') {
      reasons.push('FILTER_TIME_CONTROL_NOT_MISSING');
    } else if (!config.allowedTimeControlCategories.includes(game.metadata.timeControlCategory)) {
      reasons.push(`FILTER_TIME_CONTROL_CATEGORY:${game.metadata.timeControlCategory}`);
    }
  }

  // 7. Result filter
  if (config.allowedResults && config.allowedResults.length > 0) {
    const resPolicy = config.resultMissingPolicy ?? 'exclude';
    const r = handleMissing(
      game.metadata.result,
      resPolicy,
      'FILTER_MISSING_RESULT',
      (res) => (config.allowedResults!.includes(res) ? null : `FILTER_RESULT:${res}`),
    );
    if (r) reasons.push(r);
  }

  // 8. Date range filter
  if (config.dateFrom !== undefined || config.dateTo !== undefined) {
    const datePolicy = config.dateMissingPolicy ?? 'exclude';
    const parsedGameDate = parseSortableDateBound(game.metadata.date ?? game.metadata.utcDate);
    const fromBound = parseSortableDateBound(config.dateFrom);
    const toBound = parseSortableDateBound(config.dateTo);

    if (!parsedGameDate) {
      if (datePolicy === 'exclude') {
        reasons.push('FILTER_MISSING_DATE');
      }
    } else if (datePolicy === 'only_missing') {
      reasons.push('FILTER_DATE_NOT_MISSING');
    } else {
      if (fromBound && !compareDateAgainstBound(parsedGameDate, fromBound, 'from')) {
        reasons.push('FILTER_DATE_BEFORE_RANGE');
      }
      if (toBound && !compareDateAgainstBound(parsedGameDate, toBound, 'to')) {
        reasons.push('FILTER_DATE_AFTER_RANGE');
      }
    }
  }

  // 9. Player identity filter (matches White or Black)
  if (config.players && config.players.length > 0) {
    const playerPolicy = config.playerMissingPolicy ?? 'exclude';
    const matchMode = config.playerMatchMode ?? 'substring';
    const targets = config.players.map((p) => normalizePlayerName(p)).filter(Boolean);
    const w = game.normalizedWhiteName;
    const b = game.normalizedBlackName;

    if ((!w || w === '?') && (!b || b === '?')) {
      if (playerPolicy === 'exclude') {
        reasons.push('FILTER_MISSING_PLAYER');
      }
    } else if (playerPolicy === 'only_missing') {
      reasons.push('FILTER_PLAYER_NOT_MISSING');
    } else {
      const matched = targets.some((t) =>
        matchMode === 'exact' ? w === t || b === t : w.includes(t) || b.includes(t),
      );
      if (!matched) {
        reasons.push('FILTER_PLAYER_MISMATCH');
      }
    }
  }

  // 10. Event / Tournament filter
  if (config.events && config.events.length > 0) {
    const eventPolicy = config.eventMissingPolicy ?? 'exclude';
    const matchMode = config.eventMatchMode ?? 'substring';
    const targets = config.events.map((e) => e.trim().toLowerCase()).filter(Boolean);
    const r = handleMissing(
      game.metadata.event,
      eventPolicy,
      'FILTER_MISSING_EVENT',
      (ev) => {
        const lower = ev.trim().toLowerCase();
        const ok = targets.some((t) => (matchMode === 'exact' ? lower === t : lower.includes(t)));
        return ok ? null : 'FILTER_EVENT_MISMATCH';
      },
    );
    if (r) reasons.push(r);
  }

  // 11. ECO & Opening filters
  if (config.ecos && config.ecos.length > 0) {
    const openPolicy = config.openingMissingPolicy ?? 'exclude';
    const allowedEcos = config.ecos.map((e) => e.trim().toUpperCase());
    const r = handleMissing(
      game.metadata.eco,
      openPolicy,
      'FILTER_MISSING_ECO',
      (eco) => (allowedEcos.includes(eco.trim().toUpperCase()) ? null : 'FILTER_ECO_MISMATCH'),
    );
    if (r) reasons.push(r);
  }
  if (config.openings && config.openings.length > 0) {
    const openPolicy = config.openingMissingPolicy ?? 'exclude';
    const targets = config.openings.map((o) => o.trim().toLowerCase()).filter(Boolean);
    const r = handleMissing(
      game.metadata.opening,
      openPolicy,
      'FILTER_MISSING_OPENING',
      (opening) => {
        const lower = opening.trim().toLowerCase();
        return targets.some((t) => lower.includes(t)) ? null : 'FILTER_OPENING_MISMATCH';
      },
    );
    if (r) reasons.push(r);
  }

  // 12. Variant filter
  if (config.allowedVariants && config.allowedVariants.length > 0) {
    const varPolicy = config.variantMissingPolicy ?? 'include';
    const allowed = config.allowedVariants.map((v) => v.trim().toLowerCase());
    if (!game.metadata.variant || !game.metadata.variant.trim()) {
      // Standard PGN omits Variant tag when Standard
      if (varPolicy === 'exclude' && !allowed.includes('standard')) {
        reasons.push('FILTER_MISSING_VARIANT');
      }
    } else if (varPolicy === 'only_missing') {
      reasons.push('FILTER_VARIANT_NOT_MISSING');
    } else if (!allowed.includes(game.metadata.variant.trim().toLowerCase())) {
      reasons.push(`FILTER_VARIANT:${game.metadata.variant}`);
    }
  }

  return {
    gameId: game.gameId,
    accepted: reasons.length === 0,
    duplicateInfo,
    exclusionReasons: reasons,
  };
}

export class QualityFilterRunner {
  private readonly config: QualityFilterConfig;
  private readonly sourceDatasetVersion: string;
  private readonly duplicateTracker: GameDuplicateTracker;
  private readonly reasonCounts: Record<string, number> = {};
  private readonly duplicateCounts: Record<DuplicateClassification, number> = {
    unique: 0,
    exact_pgn_duplicate: 0,
    identical_moves_different_metadata: 0,
    identical_moves_reversed_players: 0,
    near_duplicate_similar_game: 0,
  };
  private inputCount = 0;
  private acceptedCount = 0;
  private rejectedCount = 0;

  public constructor(
    config: QualityFilterConfig = {},
    options?: {
      readonly sourceDatasetVersion?: string;
      readonly duplicateTracker?: GameDuplicateTracker;
    },
  ) {
    this.config = config;
    this.sourceDatasetVersion = options?.sourceDatasetVersion ?? 'unspecified';
    this.duplicateTracker = options?.duplicateTracker ?? new GameDuplicateTracker();
  }

  public evaluate(game: ValidatedGameRecord): {
    readonly decision: QualityFilterDecision;
    readonly rejected?: RejectedFilteredGame;
  } {
    this.inputCount += 1;
    const duplicateInfo = this.duplicateTracker.checkAndRegister(game);
    this.duplicateCounts[duplicateInfo.classification] += 1;

    const decision = evaluateGameQualityFilter(game, duplicateInfo, this.config);
    if (decision.accepted) {
      this.acceptedCount += 1;
      return {decision};
    }

    this.rejectedCount += 1;
    for (const reason of decision.exclusionReasons) {
      this.reasonCounts[reason] = (this.reasonCounts[reason] ?? 0) + 1;
    }

    return {
      decision,
      rejected: {
        gameId: game.gameId,
        sourceId: game.sourceId,
        sourceRecordIndex: game.sourceRecordIndex,
        validationStatus: game.validationStatus,
        duplicateInfo,
        exclusionReasons: decision.exclusionReasons,
        game,
      },
    };
  }

  public buildAudit(): QualityFilterAudit {
    return {
      config: this.config,
      sourceDatasetVersion: this.sourceDatasetVersion,
      timestamp: new Date().toISOString(),
      inputRecordCount: this.inputCount,
      acceptedRecordCount: this.acceptedCount,
      rejectedRecordCount: this.rejectedCount,
      exclusionReasonCounts: {...this.reasonCounts},
      duplicateCounts: {...this.duplicateCounts},
    };
  }
}
