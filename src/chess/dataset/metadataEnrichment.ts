/**
 * FIREBRAND — Non-Destructive Historical Metadata Enrichment Sidecar.
 *
 * Pure TypeScript, browser/Worker-safe (zero `node:*` imports).
 * Recovers verifiable metadata ONLY from authoritative raw headers or documented
 * sources without mutating `games.jsonl`, chess moves, results, or original PGNs.
 * Never fabricates historical Elo ratings, dates, or time controls.
 */

import type {TimeControlCategory, ValidatedGameRecord} from './types';

export interface ParsedProseTimeControl {
  readonly normalizedPgnSpec: string;
  readonly category: TimeControlCategory;
  readonly truncationCaveat: boolean;
  readonly matchBasis: string;
}

export interface MetadataEnrichmentRecord {
  readonly schemaVersion: 1;
  readonly gameId: string;
  readonly sourceId: string;
  readonly enrichmentSource: string;
  readonly retrievedAt: string;
  readonly matchBasis: string;
  readonly enrichedTimeControl?: {
    readonly rawHeader: string;
    readonly normalizedPgnSpec: string;
    readonly category: TimeControlCategory;
    readonly truncationCaveat: boolean;
  };
  readonly verifiedPlayerIds?: {
    readonly whiteFideId?: string;
    readonly blackFideId?: string;
    readonly whiteTitle?: string;
    readonly blackTitle?: string;
  };
  readonly verifiedEventClassification?: {
    readonly eventTier: string;
    readonly isOnlineEvent: boolean;
  };
  readonly rejectedStaticRatingsNote?: string;
  readonly unknownFieldsPreserved: readonly string[];
}

export interface MetadataEnrichmentSummary {
  readonly generatedAt: string;
  readonly totalGamesInspected: number;
  readonly totalEnrichmentRecords: number;
  readonly recoveredTimeControls: number;
  readonly recoveredTimeControlsWithTruncationCaveat: number;
  readonly verifiedFideIdPairs: number;
  readonly verifiedTitlesGames: number;
  readonly gamesMissingEloBefore: number;
  readonly gamesMissingEloAfter: number;
  readonly gamesMissingTimeControlBefore: number;
  readonly gamesMissingTimeControlAfter: number;
  readonly rejectedSnapshotRatingsCount: number;
  readonly rejectedSnapshotRatingsPolicy: string;
}

export function parseAuthoritativeProseTimeControl(
  rawHeader: string | undefined,
): ParsedProseTimeControl | null {
  if (!rawHeader || !rawHeader.trim()) return null;
  const s = rawHeader.trim();

  const fullMatch =
    /(\d+)\s+minutes?\s+for\s+the\s+first\s+(\d+)\s+moves?,\s+followed\s+by\s+(\d+)\s+minutes?\s+for\s+the\s+rest\s+of\s+the\s+game\s+with\s+an\s+increment\s+of\s+(\d+)\s+seconds?/i.exec(
      s,
    );
  if (fullMatch) {
    const firstMin = Number(fullMatch[1]);
    const moves = Number(fullMatch[2]);
    const restMin = Number(fullMatch[3]);
    const incSec = Number(fullMatch[4]);
    const firstSec = firstMin * 60;
    const restSec = restMin * 60;
    if (
      Number.isFinite(firstSec) &&
      Number.isFinite(moves) &&
      Number.isFinite(restSec) &&
      Number.isFinite(incSec) &&
      moves > 0
    ) {
      return {
        normalizedPgnSpec: `${moves}/${firstSec}:${restSec}+${incSec}`,
        category: 'classical',
        truncationCaveat: false,
        matchBasis: 'raw_pgn_prose_timecontrol_header',
      };
    }
  }

  const truncMatch =
    /(\d+)\s+minutes?\s+for\s+the\s+first\s+(\d+)\s+moves?,\s+followed\s+by\s+(\d+)\s+minutes?\s+for\s+the\s+rest\s+of\s+the\s+game\s+with\s+an\s+increment\s+of\s+(\d+)\s*$/i.exec(
      s,
    );
  if (truncMatch) {
    const firstMin = Number(truncMatch[1]);
    const moves = Number(truncMatch[2]);
    const restMin = Number(truncMatch[3]);
    const incVal = Number(truncMatch[4]);
    return {
      normalizedPgnSpec: `${moves}/${firstMin * 60}:${restMin * 60}+${incVal}`,
      category: 'classical',
      truncationCaveat: true,
      matchBasis: 'raw_pgn_prose_timecontrol_header_truncated_seconds_unit',
    };
  }

  return null;
}

export interface BuildMetadataEnrichmentOptions {
  readonly games: readonly ValidatedGameRecord[];
  readonly retrievedAt: string;
  readonly rejectedStaticRatingsSourceCount?: number;
}

export function buildNonDestructiveMetadataEnrichment(
  options: BuildMetadataEnrichmentOptions,
): {
  readonly records: readonly MetadataEnrichmentRecord[];
  readonly summary: MetadataEnrichmentSummary;
} {
  const records: MetadataEnrichmentRecord[] = [];
  let recoveredTimeControls = 0;
  let recoveredTimeControlsWithTruncationCaveat = 0;
  let verifiedFideIdPairs = 0;
  let verifiedTitlesGames = 0;
  let gamesMissingEloBefore = 0;
  let gamesMissingTimeControlBefore = 0;
  let gamesMissingTimeControlAfter = 0;

  for (const g of options.games) {
    const headers = g.metadata.headers ?? {};
    const missingElo = g.metadata.whiteElo == null || g.metadata.blackElo == null;
    if (missingElo) gamesMissingEloBefore += 1;

    const tcMissingBefore =
      g.metadata.timeControlCategory === 'unknown' || !g.metadata.timeControl;
    if (tcMissingBefore) gamesMissingTimeControlBefore += 1;

    let enrichedTc: MetadataEnrichmentRecord['enrichedTimeControl'] | undefined;
    const rawTcHeader = headers['TimeControl'] ?? g.metadata.timeControl;
    if (tcMissingBefore && rawTcHeader) {
      const parsed = parseAuthoritativeProseTimeControl(rawTcHeader);
      if (parsed) {
        enrichedTc = {
          rawHeader: rawTcHeader,
          normalizedPgnSpec: parsed.normalizedPgnSpec,
          category: parsed.category,
          truncationCaveat: parsed.truncationCaveat,
        };
        recoveredTimeControls += 1;
        if (parsed.truncationCaveat) recoveredTimeControlsWithTruncationCaveat += 1;
      }
    }

    if (tcMissingBefore && !enrichedTc) {
      gamesMissingTimeControlAfter += 1;
    }

    const whiteFideId = headers['WhiteFideId']?.trim() || undefined;
    const blackFideId = headers['BlackFideId']?.trim() || undefined;
    const whiteTitle = headers['WhiteTitle']?.trim() || undefined;
    const blackTitle = headers['BlackTitle']?.trim() || undefined;

    if (whiteFideId && blackFideId) verifiedFideIdPairs += 1;
    if (whiteTitle || blackTitle) verifiedTitlesGames += 1;

    const unknownFields: string[] = [];
    if (g.metadata.whiteElo == null) unknownFields.push('whiteElo');
    if (g.metadata.blackElo == null) unknownFields.push('blackElo');
    if (tcMissingBefore && !enrichedTc) unknownFields.push('timeControl');
    if (!g.metadata.date || g.metadata.date.includes('?')) unknownFields.push('exactDate');
    if (!g.metadata.round || g.metadata.round === '?') unknownFields.push('round');
    if (!g.metadata.eco) unknownFields.push('eco');

    const hasEnrichment =
      Boolean(enrichedTc) ||
      Boolean(whiteFideId || blackFideId || whiteTitle || blackTitle);

    if (hasEnrichment) {
      const basisParts: string[] = [];
      if (enrichedTc) {
        basisParts.push(
          enrichedTc.truncationCaveat
            ? 'raw_pgn_prose_timecontrol_truncated'
            : 'raw_pgn_prose_timecontrol',
        );
      }
      if (whiteFideId || blackFideId) basisParts.push('raw_pgn_fide_ids');
      if (whiteTitle || blackTitle) basisParts.push('raw_pgn_titles');

      records.push({
        schemaVersion: 1,
        gameId: g.gameId,
        sourceId: g.sourceId,
        enrichmentSource: `raw_pgn_headers:${g.sourceId}`,
        retrievedAt: options.retrievedAt,
        matchBasis: basisParts.join('+'),
        ...(enrichedTc ? {enrichedTimeControl: enrichedTc} : {}),
        ...(whiteFideId || blackFideId || whiteTitle || blackTitle
          ? {
              verifiedPlayerIds: {
                ...(whiteFideId ? {whiteFideId} : {}),
                ...(blackFideId ? {blackFideId} : {}),
                ...(whiteTitle ? {whiteTitle} : {}),
                ...(blackTitle ? {blackTitle} : {}),
              },
            }
          : {}),
        verifiedEventClassification: {
          eventTier: g.metadata.eventTier,
          isOnlineEvent: g.metadata.eventTier === 'online_rated',
        },
        ...(g.sourceId === 'wcc_1886_2008_mit' && missingElo
          ? {
              rejectedStaticRatingsNote:
                'jessupthefish/chess-game-db Player.rating stores a static snapshot rather than per-game contemporary Elo and was intentionally not backfilled.',
            }
          : {}),
        unknownFieldsPreserved: unknownFields,
      });
    }
  }

  return {
    records,
    summary: {
      generatedAt: options.retrievedAt,
      totalGamesInspected: options.games.length,
      totalEnrichmentRecords: records.length,
      recoveredTimeControls,
      recoveredTimeControlsWithTruncationCaveat,
      verifiedFideIdPairs,
      verifiedTitlesGames,
      gamesMissingEloBefore,
      gamesMissingEloAfter: gamesMissingEloBefore,
      gamesMissingTimeControlBefore,
      gamesMissingTimeControlAfter,
      rejectedSnapshotRatingsCount: options.rejectedStaticRatingsSourceCount ?? 0,
      rejectedSnapshotRatingsPolicy:
        'Static player-table ratings without match-date provenance are never substituted for per-game WhiteElo/BlackElo.',
    },
  };
}
