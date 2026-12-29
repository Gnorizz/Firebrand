/**
 * FIREBRAND — Game & Canonical Position Deduplication (Phase G).
 *
 * Extends Phase D's `GameDuplicateTracker` to build lossless multi-source
 * `CanonicalGameGroup` clusters (never deleting original source records) and
 * deduplicates extracted positions by exact 4-field canonical FEN verified
 * alongside FIREBRAND's 64-bit Zobrist hash.
 */

import {GameDuplicateTracker} from './filtering';
import {StreamingSha256} from './sha256';
import {resolveCanonicalPositionIdentity} from './teacherEvaluation';
import {
  type CanonicalGameGroup,
  type CanonicalPositionRecord,
  type DeduplicationSummary,
  type DuplicateClassification,
  type ExtractedPositionRecord,
  type GameSourceReference,
  type PositionOccurrenceRef,
  type ValidatedGameRecord,
} from './types';

function extractYearFromGame(game: ValidatedGameRecord): number | undefined {
  if (game.metadata.parsedYear !== undefined && Number.isInteger(game.metadata.parsedYear)) {
    return game.metadata.parsedYear;
  }
  const raw = game.metadata.date ?? game.metadata.utcDate;
  if (!raw) return undefined;
  const m = /^(\d{4})/.exec(raw.trim());
  if (!m) return undefined;
  const year = Number(m[1]);
  return Number.isInteger(year) && year >= 1000 && year <= 2999 ? year : undefined;
}

function buildSourceReference(game: ValidatedGameRecord): GameSourceReference {
  return {
    gameId: game.gameId,
    sourceId: game.sourceId,
    sourceRecordIndex: game.sourceRecordIndex,
    sourceRecordSha256: game.sourceRecordSha256,
    licenceClass: game.licenceClass,
    spdxLicence: game.spdxLicence,
    attributionRequired: game.attributionRequired,
    attributionNotice: game.attributionNotice,
    shareAlikeRequired: game.shareAlikeRequired,
    commercialUseAllowed: game.commercialUseAllowed,
    event: game.metadata.event,
    date: game.metadata.date ?? game.metadata.utcDate,
  };
}

function severityRank(kind: DuplicateClassification): number {
  switch (kind) {
    case 'exact_pgn_duplicate':
      return 4;
    case 'identical_moves_different_metadata':
      return 3;
    case 'identical_moves_reversed_players':
      return 2;
    case 'near_duplicate_similar_game':
      return 1;
    case 'unique':
    default:
      return 0;
  }
}

export class DatasetDeduplicator {
  private readonly tracker: GameDuplicateTracker;
  private readonly classificationCounts: Record<DuplicateClassification, number> = {
    unique: 0,
    exact_pgn_duplicate: 0,
    identical_moves_different_metadata: 0,
    identical_moves_reversed_players: 0,
    near_duplicate_similar_game: 0,
  };
  private readonly gameIdToGroupId = new Map<string, string>();
  private readonly groupsById = new Map<
    string,
    {
      canonicalGroupId: string;
      representativeGameId: string;
      clusterKind: CanonicalGameGroup['clusterKind'];
      memberGameIds: string[];
      sourceReferences: GameSourceReference[];
      canonicalMoveLineSha256: string;
      normalizedPlayers: Set<string>;
      years: number[];
      events: Set<string>;
    }
  >();

  private inputGames = 0;

  public constructor(tracker?: GameDuplicateTracker) {
    this.tracker = tracker ?? new GameDuplicateTracker();
  }

  public addGame(game: ValidatedGameRecord): {
    readonly canonicalGroupId: string;
    readonly classification: DuplicateClassification;
  } {
    this.inputGames += 1;
    const match = this.tracker.checkAndRegister(game);
    this.classificationCounts[match.classification] += 1;

    const existingGroupId =
      match.classification !== 'unique' && match.referenceGameId
        ? this.gameIdToGroupId.get(match.referenceGameId)
        : undefined;

    const year = extractYearFromGame(game);
    const ref = buildSourceReference(game);

    if (existingGroupId) {
      const group = this.groupsById.get(existingGroupId)!;
      group.memberGameIds.push(game.gameId);
      group.sourceReferences.push(ref);
      if (severityRank(match.classification) > severityRank(group.clusterKind)) {
        group.clusterKind = match.classification;
      }
      if (game.normalizedWhiteName && game.normalizedWhiteName !== '?') {
        group.normalizedPlayers.add(game.normalizedWhiteName);
      }
      if (game.normalizedBlackName && game.normalizedBlackName !== '?') {
        group.normalizedPlayers.add(game.normalizedBlackName);
      }
      if (year !== undefined) {
        group.years.push(year);
      }
      if (game.metadata.event && game.metadata.event.trim() && game.metadata.event.trim() !== '?') {
        group.events.add(game.metadata.event.trim());
      }
      this.gameIdToGroupId.set(game.gameId, existingGroupId);
      return {canonicalGroupId: existingGroupId, classification: match.classification};
    }

    const digest = new StreamingSha256()
      .updateUtf8(`${game.gameId}|${game.canonicalMoveLineSha256}`)
      .digestHex()
      .slice(0, 16);
    const canonicalGroupId = `grp_${digest}`;

    const players = new Set<string>();
    if (game.normalizedWhiteName && game.normalizedWhiteName !== '?') {
      players.add(game.normalizedWhiteName);
    }
    if (game.normalizedBlackName && game.normalizedBlackName !== '?') {
      players.add(game.normalizedBlackName);
    }

    const events = new Set<string>();
    if (game.metadata.event && game.metadata.event.trim() && game.metadata.event.trim() !== '?') {
      events.add(game.metadata.event.trim());
    }

    this.groupsById.set(canonicalGroupId, {
      canonicalGroupId,
      representativeGameId: game.gameId,
      clusterKind: 'unique',
      memberGameIds: [game.gameId],
      sourceReferences: [ref],
      canonicalMoveLineSha256: game.canonicalMoveLineSha256,
      normalizedPlayers: players,
      years: year !== undefined ? [year] : [],
      events,
    });
    this.gameIdToGroupId.set(game.gameId, canonicalGroupId);

    return {canonicalGroupId, classification: match.classification};
  }

  public getGroupIdForGame(gameId: string): string | undefined {
    return this.gameIdToGroupId.get(gameId);
  }

  public getCanonicalGroups(): CanonicalGameGroup[] {
    const out: CanonicalGameGroup[] = [];
    for (const g of this.groupsById.values()) {
      out.push({
        canonicalGroupId: g.canonicalGroupId,
        representativeGameId: g.representativeGameId,
        clusterKind: g.clusterKind,
        memberCount: g.memberGameIds.length,
        memberGameIds: [...g.memberGameIds],
        sourceReferences: [...g.sourceReferences],
        canonicalMoveLineSha256: g.canonicalMoveLineSha256,
        normalizedPlayers: Array.from(g.normalizedPlayers).sort(),
        earliestYear: g.years.length > 0 ? Math.min(...g.years) : undefined,
        latestYear: g.years.length > 0 ? Math.max(...g.years) : undefined,
        events: Array.from(g.events).sort(),
      });
    }
    return out;
  }

  public getSummaryStats(): {
    readonly inputGames: number;
    readonly canonicalGameGroups: number;
    readonly duplicateGamesCollapsed: number;
    readonly classificationCounts: Readonly<Record<DuplicateClassification, number>>;
    readonly crossSourceDuplicates: number;
  } {
    let crossSourceDuplicates = 0;
    for (const g of this.groupsById.values()) {
      const distinctSources = new Set(g.sourceReferences.map((s) => s.sourceId));
      if (distinctSources.size > 1 && g.memberGameIds.length > 1) {
        crossSourceDuplicates += 1;
      }
    }
    return {
      inputGames: this.inputGames,
      canonicalGameGroups: this.groupsById.size,
      duplicateGamesCollapsed: Math.max(0, this.inputGames - this.groupsById.size),
      classificationCounts: {...this.classificationCounts},
      crossSourceDuplicates,
    };
  }
}

interface CanonicalPositionMutable {
  readonly canonicalPositionKey: string;
  readonly firebrandZobristHex: string;
  readonly canonicalFen: string;
  readonly representativePositionId: string;
  occurrenceCount: number;
  readonly gameIds: Set<string>;
  intraGameRepeatCount: number;
  readonly reachingMoveLines: Set<string>;
  readonly occurrences: PositionOccurrenceRef[];
}

export class PositionDeduplicator {
  private readonly identityCache = new Map<
    string,
    {
      readonly canonicalPositionKey: string;
      readonly canonicalFen: string;
      readonly firebrandPositionKey: string;
    }
  >();
  private readonly positionsByCanonicalKey = new Map<string, CanonicalPositionMutable>();
  private readonly gamesById?: ReadonlyMap<string, ValidatedGameRecord>;
  private inputPositions = 0;

  public constructor(games?: readonly ValidatedGameRecord[] | ReadonlyMap<string, ValidatedGameRecord>) {
    if (games instanceof Map) {
      this.gamesById = games;
    } else if (Array.isArray(games)) {
      const map = new Map<string, ValidatedGameRecord>();
      for (const g of games) {
        map.set(g.gameId, g);
      }
      this.gamesById = map;
    }
  }

  private resolveKey(rawFen: string): {
    readonly canonicalPositionKey: string;
    readonly canonicalFen: string;
    readonly firebrandPositionKey: string;
  } {
    const cached = this.identityCache.get(rawFen);
    if (cached) return cached;
    const resolved = resolveCanonicalPositionIdentity(rawFen);
    const compact = {
      canonicalPositionKey: resolved.canonicalPositionKey,
      canonicalFen: resolved.canonicalFen,
      firebrandPositionKey: resolved.firebrandPositionKey,
    };
    this.identityCache.set(rawFen, compact);
    return compact;
  }

  private resolveMoveOrderSignature(position: ExtractedPositionRecord): string {
    const parentGame = this.gamesById?.get(position.gameId);
    if (parentGame && position.ply <= parentGame.moves.length) {
      const line = parentGame.moves
        .slice(0, position.ply)
        .map((m) => m.uci)
        .join(' ');
      return `${parentGame.startingFen}|${line}`;
    }
    return `ply:${position.ply}|prev:${position.previousMoveUci ?? 'none'}`;
  }

  public addPosition(
    position: ExtractedPositionRecord,
    canonicalGroupId: string = position.gameId,
  ): string {
    this.inputPositions += 1;
    const identity = this.resolveKey(position.canonicalFen);
    const moveOrderLine = this.resolveMoveOrderSignature(position);

    const existing = this.positionsByCanonicalKey.get(identity.canonicalPositionKey);
    const occRef: PositionOccurrenceRef = {
      positionId: position.positionId,
      gameId: position.gameId,
      canonicalGroupId,
      sourceId: position.sourceId,
      ply: position.ply,
      previousMoveUci: position.previousMoveUci,
      nextMoveUci: position.nextMoveUci,
    };

    if (existing) {
      if (existing.gameIds.has(position.gameId)) {
        existing.intraGameRepeatCount += 1;
      } else {
        existing.gameIds.add(position.gameId);
      }
      existing.occurrenceCount += 1;
      existing.reachingMoveLines.add(moveOrderLine);
      existing.occurrences.push(occRef);
      return identity.canonicalPositionKey;
    }

    this.positionsByCanonicalKey.set(identity.canonicalPositionKey, {
      canonicalPositionKey: identity.canonicalPositionKey,
      firebrandZobristHex: identity.firebrandPositionKey,
      canonicalFen: identity.canonicalFen,
      representativePositionId: position.positionId,
      occurrenceCount: 1,
      gameIds: new Set([position.gameId]),
      intraGameRepeatCount: 0,
      reachingMoveLines: new Set([moveOrderLine]),
      occurrences: [occRef],
    });

    return identity.canonicalPositionKey;
  }

  public getCanonicalPositions(): CanonicalPositionRecord[] {
    const out: CanonicalPositionRecord[] = [];
    for (const p of this.positionsByCanonicalKey.values()) {
      out.push({
        canonicalPositionKey: p.canonicalPositionKey,
        firebrandZobristHex: p.firebrandZobristHex,
        canonicalFen: p.canonicalFen,
        representativePositionId: p.representativePositionId,
        occurrenceCount: p.occurrenceCount,
        distinctGameCount: p.gameIds.size,
        intraGameRepeatCount: p.intraGameRepeatCount,
        distinctMoveOrderCount: p.reachingMoveLines.size,
        reachingMoveLines: Array.from(p.reachingMoveLines),
        occurrences: [...p.occurrences],
      });
    }
    return out;
  }

  public getSummaryStats(): {
    readonly inputPositions: number;
    readonly canonicalPositions: number;
    readonly intraGameRepeatPositions: number;
    readonly crossGameRepeatedPositions: number;
    readonly transpositionPositions: number;
  } {
    let intraGameRepeatPositions = 0;
    let crossGameRepeatedPositions = 0;
    let transpositionPositions = 0;

    for (const p of this.positionsByCanonicalKey.values()) {
      if (p.intraGameRepeatCount > 0) {
        intraGameRepeatPositions += 1;
      }
      if (p.gameIds.size > 1) {
        crossGameRepeatedPositions += 1;
      }
      if (p.reachingMoveLines.size > 1) {
        transpositionPositions += 1;
      }
    }

    return {
      inputPositions: this.inputPositions,
      canonicalPositions: this.positionsByCanonicalKey.size,
      intraGameRepeatPositions,
      crossGameRepeatedPositions,
      transpositionPositions,
    };
  }
}

export interface DatasetDeduplicationResult {
  readonly gameGroups: readonly CanonicalGameGroup[];
  readonly canonicalPositions: readonly CanonicalPositionRecord[];
  readonly groupIdByGameId: ReadonlyMap<string, string>;
  readonly canonicalKeyByPositionId: ReadonlyMap<string, string>;
  readonly summary: DeduplicationSummary;
}

export function deduplicateDataset(
  games: readonly ValidatedGameRecord[],
  positions: readonly ExtractedPositionRecord[],
): DatasetDeduplicationResult {
  const gameDeduplicator = new DatasetDeduplicator();
  const groupIdByGameId = new Map<string, string>();
  const gamesById = new Map<string, ValidatedGameRecord>();

  for (const game of games) {
    gamesById.set(game.gameId, game);
    const {canonicalGroupId} = gameDeduplicator.addGame(game);
    groupIdByGameId.set(game.gameId, canonicalGroupId);
  }

  const posDeduplicator = new PositionDeduplicator(gamesById);
  const canonicalKeyByPositionId = new Map<string, string>();

  for (const pos of positions) {
    const grpId = groupIdByGameId.get(pos.gameId) ?? pos.gameId;
    const key = posDeduplicator.addPosition(pos, grpId);
    canonicalKeyByPositionId.set(pos.positionId, key);
  }

  const gameStats = gameDeduplicator.getSummaryStats();
  const posStats = posDeduplicator.getSummaryStats();

  return {
    gameGroups: gameDeduplicator.getCanonicalGroups(),
    canonicalPositions: posDeduplicator.getCanonicalPositions(),
    groupIdByGameId,
    canonicalKeyByPositionId,
    summary: {
      ...gameStats,
      ...posStats,
    },
  };
}
