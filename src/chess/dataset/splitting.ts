/**
 * FIREBRAND — Leakage-Proof Train / Validation / Test Splitting (Phase G).
 *
 * Implements reproducible, deterministic dataset splits that keep canonical
 * duplicate / near-duplicate game clusters grouped together, support chronological,
 * tournament-grouped, player-grouped, random-grouped, and historical-era-aware
 * partitioning, perform automated leakage verification, and emit a versioned
 * SHA-256-verifiable `SplitManifest`.
 */

import {type DatasetDeduplicationResult, deduplicateDataset} from './deduplication';
import {StreamingSha256} from './sha256';
import {
  DATASET_SPLIT_MANIFEST_SCHEMA_VERSION,
  type CanonicalGameGroup,
  type DatasetSplitName,
  type ExtractedPositionRecord,
  type GamePhaseLabel,
  type HistoricalPeriodBucket,
  type SplitLeakageReport,
  type SplitManifest,
  type SplitRatios,
  type SplittingConfig,
  type ValidatedGameRecord,
} from './types';

const DEFAULT_RATIOS: SplitRatios = {
  train: 0.8,
  validation: 0.1,
  test: 0.1,
};

function normalizeRatios(raw?: SplitRatios): SplitRatios {
  const r = raw ?? DEFAULT_RATIOS;
  const values = [r.train, r.validation, r.test];
  if (values.some((v) => !Number.isFinite(v) || v < 0)) {
    throw new Error('Split ratios must be finite non-negative numbers.');
  }
  const sum = r.train + r.validation + r.test;
  if (sum <= 0) {
    throw new Error('Split ratios sum must be strictly positive.');
  }
  return {
    train: r.train / sum,
    validation: r.validation / sum,
    test: r.test / sum,
  };
}

function createSeededPrng(seed: number, salt: string): () => number {
  const digestHex = new StreamingSha256()
    .updateUtf8(`${seed}|${salt}`)
    .digestHex();
  let state = Number.parseInt(digestHex.slice(0, 8), 16) >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle<T>(items: readonly T[], rand: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

class UnionFind {
  private readonly parent: number[];

  public constructor(size: number) {
    this.parent = Array.from({length: size}, (_, i) => i);
  }

  public find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) {
      root = this.parent[root];
    }
    let curr = x;
    while (curr !== root) {
      const next = this.parent[curr];
      this.parent[curr] = root;
      curr = next;
    }
    return root;
  }

  public union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) {
      if (ra < rb) {
        this.parent[rb] = ra;
      } else {
        this.parent[ra] = rb;
      }
    }
  }
}

interface SplitUnit {
  readonly groupIds: string[];
  readonly weight: number;
  readonly era?: HistoricalPeriodBucket;
  readonly earliestYear?: number;
}

function pickDeficitSplit(
  currentWeights: Record<DatasetSplitName, number>,
  totalWeight: number,
  ratios: SplitRatios,
): DatasetSplitName {
  const splits: DatasetSplitName[] = ['train', 'validation', 'test'];
  let bestSplit: DatasetSplitName = 'train';
  let bestDeficit = -Infinity;

  for (const s of splits) {
    if (ratios[s] <= 0) continue;
    const targetWeight = ratios[s] * Math.max(1, totalWeight);
    const deficit = targetWeight - currentWeights[s];
    if (deficit > bestDeficit) {
      bestDeficit = deficit;
      bestSplit = s;
    }
  }
  return bestSplit;
}

function allocateUnitsProportionally(
  units: readonly SplitUnit[],
  ratios: SplitRatios,
  rand: () => number,
  preserveOrder: boolean,
): Map<string, DatasetSplitName> {
  const ordered = preserveOrder ? [...units] : seededShuffle(units, rand);
  const totalWeight = ordered.reduce((acc, u) => acc + u.weight, 0);
  const currentWeights: Record<DatasetSplitName, number> = {
    train: 0,
    validation: 0,
    test: 0,
  };
  const assignments = new Map<string, DatasetSplitName>();

  for (const unit of ordered) {
    const target = pickDeficitSplit(currentWeights, totalWeight, ratios);
    currentWeights[target] += unit.weight;
    for (const gid of unit.groupIds) {
      assignments.set(gid, target);
    }
  }

  return assignments;
}

function buildConnectedComponentsByKey(
  groups: readonly CanonicalGameGroup[],
  extractKeys: (group: CanonicalGameGroup) => readonly string[],
): SplitUnit[] {
  const uf = new UnionFind(groups.length);
  const keyToFirstIdx = new Map<string, number>();

  for (let i = 0; i < groups.length; i += 1) {
    const keys = extractKeys(groups[i]);
    for (const key of keys) {
      const first = keyToFirstIdx.get(key);
      if (first === undefined) {
        keyToFirstIdx.set(key, i);
      } else {
        uf.union(first, i);
      }
    }
  }

  const byRoot = new Map<number, CanonicalGameGroup[]>();
  for (let i = 0; i < groups.length; i += 1) {
    const root = uf.find(i);
    const list = byRoot.get(root);
    if (list) list.push(groups[i]);
    else byRoot.set(root, [groups[i]]);
  }

  const units: SplitUnit[] = [];
  for (const comp of byRoot.values()) {
    units.push({
      groupIds: comp.map((g) => g.canonicalGroupId),
      weight: comp.reduce((acc, g) => acc + g.memberCount, 0),
    });
  }
  return units;
}

export interface SplitDatasetInput {
  readonly games: readonly ValidatedGameRecord[];
  readonly positions?: readonly ExtractedPositionRecord[];
  readonly deduplication?: DatasetDeduplicationResult;
  readonly config: SplittingConfig;
}

export interface SplitDatasetResult {
  readonly manifest: SplitManifest;
  readonly deduplication: DatasetDeduplicationResult;
  readonly gamesBySplit: Readonly<Record<DatasetSplitName, readonly ValidatedGameRecord[]>>;
  readonly positionsBySplit: Readonly<Record<DatasetSplitName, readonly ExtractedPositionRecord[]>>;
  readonly excludedPositions: readonly ExtractedPositionRecord[];
}

export function splitDatasetLeakageProof(input: SplitDatasetInput): SplitDatasetResult {
  const ratios = normalizeRatios(input.config.ratios);
  const positions = input.positions ?? [];
  const groupByCanonicalCluster = input.config.groupByCanonicalCluster ?? true;
  const strictPositionIsolation = input.config.strictCanonicalPositionIsolation ?? false;

  const dedup =
    input.deduplication ?? deduplicateDataset(input.games, positions);

  const gamesById = new Map<string, ValidatedGameRecord>();
  for (const g of input.games) {
    gamesById.set(g.gameId, g);
  }

  // Deterministic ordering by canonicalGroupId before splitting
  const groupsSorted = [...dedup.gameGroups].sort((a, b) =>
    a.canonicalGroupId.localeCompare(b.canonicalGroupId),
  );

  // If caller explicitly disabled cluster grouping (for negative-testing leakage),
  // treat every member game as a pseudo-unit keyed by `${groupId}::${gameId}`
  const unitsToAllocate: CanonicalGameGroup[] = groupByCanonicalCluster
    ? groupsSorted
    : input.games
        .slice()
        .sort((a, b) => a.gameId.localeCompare(b.gameId))
        .map((g) => ({
          canonicalGroupId: `${dedup.groupIdByGameId.get(g.gameId) ?? g.gameId}::${g.gameId}`,
          representativeGameId: g.gameId,
          clusterKind: 'unique' as const,
          memberCount: 1,
          memberGameIds: [g.gameId],
          sourceReferences: [
            {
              gameId: g.gameId,
              sourceId: g.sourceId,
              sourceRecordIndex: g.sourceRecordIndex,
              sourceRecordSha256: g.sourceRecordSha256,
              licenceClass: g.licenceClass,
              spdxLicence: g.spdxLicence,
              attributionRequired: g.attributionRequired,
              attributionNotice: g.attributionNotice,
              shareAlikeRequired: g.shareAlikeRequired,
              commercialUseAllowed: g.commercialUseAllowed,
              event: g.metadata.event,
              date: g.metadata.date,
            },
          ],
          canonicalMoveLineSha256: g.canonicalMoveLineSha256,
          normalizedPlayers: [g.normalizedWhiteName, g.normalizedBlackName].filter(
            (p) => p && p !== '?',
          ),
          earliestYear: g.metadata.parsedYear,
          latestYear: g.metadata.parsedYear,
          events: g.metadata.event && g.metadata.event !== '?' ? [g.metadata.event] : [],
        }));

  const rand = createSeededPrng(
    input.config.seed,
    `${input.config.datasetId}|${input.config.strategy}|${input.config.shuffleSeedSalt ?? ''}`,
  );

  const warnings: string[] = [];
  let assignments = new Map<string, DatasetSplitName>();
  let chronologicalOrderingEnforced = false;

  if (unitsToAllocate.length === 0) {
    warnings.push('Input dataset contains zero games; produced empty split assignments.');
  } else {
    switch (input.config.strategy) {
      case 'random_grouped': {
        const units: SplitUnit[] = unitsToAllocate.map((g) => ({
          groupIds: [g.canonicalGroupId],
          weight: g.memberCount,
        }));
        assignments = allocateUnitsProportionally(units, ratios, rand, false);
        break;
      }

      case 'chronological': {
        const dated: CanonicalGameGroup[] = [];
        const undated: CanonicalGameGroup[] = [];
        for (const g of unitsToAllocate) {
          if (g.earliestYear !== undefined) {
            dated.push(g);
          } else {
            undated.push(g);
          }
        }
        dated.sort(
          (a, b) =>
            (a.earliestYear ?? 0) - (b.earliestYear ?? 0) ||
            a.canonicalGroupId.localeCompare(b.canonicalGroupId),
        );

        const totalDatedGames = dated.reduce((acc, g) => acc + g.memberCount, 0);
        const trainCut = totalDatedGames * ratios.train;
        const valCut = totalDatedGames * (ratios.train + ratios.validation);

        let running = 0;
        for (const g of dated) {
          const mid = running + g.memberCount * 0.5;
          let target: DatasetSplitName = 'test';
          if (mid <= trainCut || (ratios.validation === 0 && ratios.test === 0)) {
            target = 'train';
          } else if (mid <= valCut || ratios.test === 0) {
            target = 'validation';
          }
          assignments.set(g.canonicalGroupId, target);
          running += g.memberCount;
        }

        if (undated.length > 0) {
          chronologicalOrderingEnforced = false;
          warnings.push(
            `${undated.length} canonical game group(s) lack parseable dates; placed explicitly in train to prevent future undated leakage into validation/test.`,
          );
          for (const g of undated) {
            assignments.set(g.canonicalGroupId, 'train');
          }
        } else {
          chronologicalOrderingEnforced = true;
        }
        break;
      }

      case 'tournament_grouped': {
        const units = buildConnectedComponentsByKey(unitsToAllocate, (g) =>
          g.events.map((ev) => ev.trim().toLowerCase()).filter(Boolean),
        );
        assignments = allocateUnitsProportionally(units, ratios, rand, false);
        break;
      }

      case 'player_grouped': {
        const components = buildConnectedComponentsByKey(unitsToAllocate, (g) =>
          g.normalizedPlayers.filter((p) => p && p !== '?' && p !== 'unknown'),
        );
        const totalGames = unitsToAllocate.reduce((acc, g) => acc + g.memberCount, 0);
        const largestComp = components.reduce(
          (max, c) => Math.max(max, c.weight),
          0,
        );
        const wantsMultipleSplits =
          (ratios.validation > 0 || ratios.test > 0) && unitsToAllocate.length >= 3;

        if (
          wantsMultipleSplits &&
          (components.length < 2 || largestComp > totalGames * (ratios.train + 0.19))
        ) {
          warnings.push(
            'Player interaction graph links most games into one connected component; partitioning strictly along player components would leave validation/test empty. Falling back to grouped split by canonical clusters with explicit shared-player audit reporting.',
          );
          const fallbackUnits: SplitUnit[] = unitsToAllocate.map((g) => ({
            groupIds: [g.canonicalGroupId],
            weight: g.memberCount,
          }));
          assignments = allocateUnitsProportionally(fallbackUnits, ratios, rand, false);
        } else {
          assignments = allocateUnitsProportionally(components, ratios, rand, false);
        }
        break;
      }

      case 'historical_era_aware': {
        const byEra = new Map<HistoricalPeriodBucket, CanonicalGameGroup[]>();
        for (const g of unitsToAllocate) {
          const rep = gamesById.get(g.representativeGameId);
          const era = rep?.metadata.historicalPeriod ?? 'unknown';
          const list = byEra.get(era);
          if (list) list.push(g);
          else byEra.set(era, [g]);
        }

        for (const [, eraGroups] of byEra.entries()) {
          const units: SplitUnit[] = eraGroups.map((g) => ({
            groupIds: [g.canonicalGroupId],
            weight: g.memberCount,
          }));
          const eraAssign = allocateUnitsProportionally(units, ratios, rand, false);
          for (const [gid, sp] of eraAssign.entries()) {
            assignments.set(gid, sp);
          }
        }
        break;
      }
    }
  }

  // Resolve gameId -> split assignment
  const splitByGameId = new Map<string, DatasetSplitName>();
  const assignmentsRecord: Record<string, DatasetSplitName> = {};

  for (const unit of unitsToAllocate) {
    const split = assignments.get(unit.canonicalGroupId) ?? 'train';
    assignmentsRecord[unit.canonicalGroupId] = split;
    for (const gid of unit.memberGameIds) {
      splitByGameId.set(gid, split);
    }
  }

  const gamesBySplit: Record<DatasetSplitName, ValidatedGameRecord[]> = {
    train: [],
    validation: [],
    test: [],
  };
  for (const g of input.games) {
    const s = splitByGameId.get(g.gameId) ?? 'train';
    gamesBySplit[s].push(g);
  }

  // Assign positions strictly by parent gameId
  const positionsBySplitRaw: Record<DatasetSplitName, ExtractedPositionRecord[]> = {
    train: [],
    validation: [],
    test: [],
  };

  for (const pos of positions) {
    const s = splitByGameId.get(pos.gameId) ?? 'train';
    positionsBySplitRaw[s].push(pos);
  }

  // Enforce or audit canonical position key isolation across splits
  const splitsByCanonicalPos = new Map<string, Set<DatasetSplitName>>();
  for (const s of ['train', 'validation', 'test'] as const) {
    for (const pos of positionsBySplitRaw[s]) {
      const cKey =
        dedup.canonicalKeyByPositionId.get(pos.positionId) ??
        pos.canonicalFen.split(/\s+/).slice(0, 4).join(' ');
      const set = splitsByCanonicalPos.get(cKey);
      if (set) set.add(s);
      else splitsByCanonicalPos.set(cKey, new Set([s]));
    }
  }

  const excludedPositions: ExtractedPositionRecord[] = [];
  const excludedByPhase: Record<GamePhaseLabel, number> = {
    opening: 0,
    middlegame: 0,
    endgame: 0,
    transitional_uncertain: 0,
  };
  const finalPositionsBySplit: Record<DatasetSplitName, ExtractedPositionRecord[]> = {
    train: [],
    validation: [],
    test: [],
  };

  if (strictPositionIsolation) {
    const ownerSplitByKey = new Map<string, DatasetSplitName>();
    // Deterministic owner priority independent of input order: train -> validation -> test
    for (const s of ['train', 'validation', 'test'] as const) {
      const sortedPos = [...positionsBySplitRaw[s]].sort((a, b) =>
        a.positionId.localeCompare(b.positionId),
      );
      for (const pos of sortedPos) {
        const cKey =
          dedup.canonicalKeyByPositionId.get(pos.positionId) ??
          pos.canonicalFen.split(/\s+/).slice(0, 4).join(' ');
        if (!ownerSplitByKey.has(cKey)) {
          ownerSplitByKey.set(cKey, s);
        }
      }
    }
    for (const s of ['train', 'validation', 'test'] as const) {
      for (const pos of positionsBySplitRaw[s]) {
        const cKey =
          dedup.canonicalKeyByPositionId.get(pos.positionId) ??
          pos.canonicalFen.split(/\s+/).slice(0, 4).join(' ');
        if (ownerSplitByKey.get(cKey) === s) {
          finalPositionsBySplit[s].push(pos);
        } else {
          excludedPositions.push(pos);
          excludedByPhase[pos.phase] += 1;
        }
      }
    }
    if (excludedPositions.length > 0) {
      warnings.push(
        `strictCanonicalPositionIsolation excluded ${excludedPositions.length} cross-split position occurrence(s) (trade-off: eliminates shared opening/transposition overlap across splits at the cost of reducing early-opening training density).`,
      );
    }
  } else {
    finalPositionsBySplit.train = positionsBySplitRaw.train;
    finalPositionsBySplit.validation = positionsBySplitRaw.validation;
    finalPositionsBySplit.test = positionsBySplitRaw.test;
  }

  // Leakage verification audit across true canonical clusters
  let duplicateGamesAcrossSplits = 0;
  let reversedColourGamesAcrossSplits = 0;
  let nearDuplicateGamesAcrossSplits = 0;
  let sharedGameLineageAcrossSplits = 0;
  const leakedGroupIds: string[] = [];

  for (const grp of dedup.gameGroups) {
    const grpSplits = new Set<DatasetSplitName>();
    for (const gid of grp.memberGameIds) {
      grpSplits.add(splitByGameId.get(gid) ?? 'train');
    }
    if (grpSplits.size > 1) {
      leakedGroupIds.push(grp.canonicalGroupId);
      sharedGameLineageAcrossSplits += 1;
      if (grp.clusterKind === 'identical_moves_reversed_players') {
        reversedColourGamesAcrossSplits += 1;
      } else if (grp.clusterKind === 'near_duplicate_similar_game') {
        nearDuplicateGamesAcrossSplits += 1;
      } else if (grp.clusterKind !== 'unique') {
        duplicateGamesAcrossSplits += 1;
      }
    }
  }

  // Player & tournament cross-split overlap measurement
  const splitsByPlayer = new Map<string, Set<DatasetSplitName>>();
  const splitsByTournament = new Map<string, Set<DatasetSplitName>>();

  for (const g of input.games) {
    const sp = splitByGameId.get(g.gameId) ?? 'train';
    for (const p of [g.normalizedWhiteName, g.normalizedBlackName]) {
      if (p && p !== '?' && p !== 'unknown') {
        const set = splitsByPlayer.get(p);
        if (set) set.add(sp);
        else splitsByPlayer.set(p, new Set([sp]));
      }
    }
    const ev = g.metadata.event?.trim().toLowerCase();
    if (ev && ev !== '?' && ev !== 'unknown') {
      const set = splitsByTournament.get(ev);
      if (set) set.add(sp);
      else splitsByTournament.set(ev, new Set([sp]));
    }
  }

  const sharedPlayersAcrossSplits = Array.from(splitsByPlayer.entries())
    .filter(([, s]) => s.size > 1)
    .map(([p]) => p)
    .sort();
  const sharedTournamentsAcrossSplits = Array.from(splitsByTournament.entries())
    .filter(([, s]) => s.size > 1)
    .map(([t]) => t)
    .sort();

  // Re-verify canonical position overlap directly on finalPositionsBySplit (never assume 0)
  const finalSplitsByCanonicalPos = new Map<string, Set<DatasetSplitName>>();
  for (const s of ['train', 'validation', 'test'] as const) {
    for (const pos of finalPositionsBySplit[s]) {
      const cKey =
        dedup.canonicalKeyByPositionId.get(pos.positionId) ??
        pos.canonicalFen.split(/\s+/).slice(0, 4).join(' ');
      const set = finalSplitsByCanonicalPos.get(cKey);
      if (set) set.add(s);
      else finalSplitsByCanonicalPos.set(cKey, new Set([s]));
    }
  }
  let canonicalPositionsCrossingSplits = 0;
  for (const set of finalSplitsByCanonicalPos.values()) {
    if (set.size > 1) {
      canonicalPositionsCrossingSplits += 1;
    }
  }
  if (!strictPositionIsolation && canonicalPositionsCrossingSplits > 0 && sharedGameLineageAcrossSplits === 0) {
    warnings.push(
      `${canonicalPositionsCrossingSplits} canonical board position(s) appear in multiple splits via independent games sharing standard opening/transposition lines while keeping game clusters strictly isolated.`,
    );
  }
  if (strictPositionIsolation && canonicalPositionsCrossingSplits > 0) {
    warnings.push(
      `INTERNAL ISOLATION ERROR: ${canonicalPositionsCrossingSplits} canonical position(s) still crossed splits despite strictCanonicalPositionIsolation.`,
    );
  }

  const finalPositionTotal =
    finalPositionsBySplit.train.length +
    finalPositionsBySplit.validation.length +
    finalPositionsBySplit.test.length;
  const retentionRatio =
    positions.length > 0
      ? Number((finalPositionTotal / positions.length).toFixed(4))
      : 1;

  const playerIndependenceGuaranteed = sharedPlayersAcrossSplits.length === 0;
  const tournamentIndependenceGuaranteed = sharedTournamentsAcrossSplits.length === 0;

  if (input.config.strategy === 'tournament_grouped' && !tournamentIndependenceGuaranteed) {
    warnings.push(
      `Tournament leakage detected for ${sharedTournamentsAcrossSplits.length} tournament(s).`,
    );
  }

  const leakageCheck: SplitLeakageReport = {
    duplicateGamesAcrossSplits,
    reversedColourGamesAcrossSplits,
    nearDuplicateGamesAcrossSplits,
    sharedGameLineageAcrossSplits,
    sharedPlayersAcrossSplits,
    sharedTournamentsAcrossSplits,
    playerIndependenceGuaranteed,
    tournamentIndependenceGuaranteed,
    chronologicalOrderingEnforced,
    canonicalPositionsCrossingSplits,
    crossSplitOpeningRecurrencesExplained:
      (strictPositionIsolation && canonicalPositionsCrossingSplits === 0) ||
      sharedGameLineageAcrossSplits === 0,
    strictPositionExclusionsCount: excludedPositions.length,
    strictIsolationApplied: strictPositionIsolation,
    excludedByPhase,
    retentionRatio,
    leakedGroupIds,
    passed:
      leakedGroupIds.length === 0 &&
      (!strictPositionIsolation || canonicalPositionsCrossingSplits === 0) &&
      (input.config.strategy !== 'tournament_grouped' || tournamentIndependenceGuaranteed),
    warnings: [...warnings],
  };

  // Compute manifest counts & digests
  const canonicalGameCounts: Record<DatasetSplitName, number> = {
    train: 0,
    validation: 0,
    test: 0,
  };
  const duplicateGroupCounts: Record<DatasetSplitName, number> = {
    train: 0,
    validation: 0,
    test: 0,
  };

  for (const grp of dedup.gameGroups) {
    const sp = splitByGameId.get(grp.representativeGameId) ?? 'train';
    canonicalGameCounts[sp] += 1;
    if (grp.memberCount > 1) {
      duplicateGroupCounts[sp] += 1;
    }
  }

  const totalGames = Math.max(1, input.games.length);
  const totalPos = Math.max(
    1,
    finalPositionsBySplit.train.length +
      finalPositionsBySplit.validation.length +
      finalPositionsBySplit.test.length,
  );

  const sources = new Set(input.games.map((g) => g.sourceId));

  const datasetDigestSha256 = new StreamingSha256()
    .updateUtf8(
      [
        ...input.games.map((g) => `${g.gameId}:${g.canonicalMoveLineSha256}`).sort(),
        ...positions.map((p) => `${p.positionId}:${p.canonicalFen}`).sort(),
      ].join('\n'),
    )
    .digestHex();

  const configDigestSha256 = new StreamingSha256()
    .updateUtf8(
      JSON.stringify({
        datasetId: input.config.datasetId,
        strategy: input.config.strategy,
        seed: input.config.seed,
        ratios,
        groupByCanonicalCluster,
        strictPositionIsolation,
        shuffleSeedSalt: input.config.shuffleSeedSalt ?? '',
      }),
    )
    .digestHex();

  const manifest: SplitManifest = {
    schemaVersion: DATASET_SPLIT_MANIFEST_SCHEMA_VERSION,
    datasetId: input.config.datasetId,
    splitAlgorithm: input.config.strategy,
    splitAlgorithmVersion: 'firebrand-split-v1',
    seed: input.config.seed,
    requestedRatios: ratios,
    actualGameProportions: {
      train: Number((gamesBySplit.train.length / totalGames).toFixed(4)),
      validation: Number((gamesBySplit.validation.length / totalGames).toFixed(4)),
      test: Number((gamesBySplit.test.length / totalGames).toFixed(4)),
    },
    actualPositionProportions: {
      train: Number((finalPositionsBySplit.train.length / totalPos).toFixed(4)),
      validation: Number((finalPositionsBySplit.validation.length / totalPos).toFixed(4)),
      test: Number((finalPositionsBySplit.test.length / totalPos).toFixed(4)),
    },
    canonicalGameCounts,
    totalGamesCounts: {
      train: gamesBySplit.train.length,
      validation: gamesBySplit.validation.length,
      test: gamesBySplit.test.length,
    },
    positionCounts: {
      train: finalPositionsBySplit.train.length,
      validation: finalPositionsBySplit.validation.length,
      test: finalPositionsBySplit.test.length,
    },
    sourceCounts: sources.size,
    duplicateGroupCounts,
    leakageCheck,
    warnings,
    createdAt: new Date().toISOString(),
    datasetDigestSha256,
    configDigestSha256,
    assignmentsByGroupId: assignmentsRecord,
  };

  return {
    manifest,
    deduplication: dedup,
    gamesBySplit,
    positionsBySplit: finalPositionsBySplit,
    excludedPositions,
  };
}
