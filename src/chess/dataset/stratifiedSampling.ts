/**
 * FIREBRAND — Reproducible Multi-Dimensional Stratified Teacher Sampling.
 *
 * Pure TypeScript, browser/Worker-safe (zero `node:*` imports).
 * Selects balanced, non-concentrated canonical positions across:
 *   - historical era
 *   - player group (per-game & per-player caps)
 *   - tournament/event tier
 *   - game phase (opening / middlegame / endgame / transitional_uncertain)
 *   - material balance bucket
 *   - observable board-state feature bucket
 *   - side to move
 */

import type {
  ExtractedPositionRecord,
  GamePhaseLabel,
  HistoricalPeriodBucket,
  ValidatedGameRecord,
} from './types';

export type TeacherEvaluationProfileName = 'preliminary' | 'standard' | 'extended';

export interface TeacherEvaluationProfile {
  readonly name: TeacherEvaluationProfileName;
  readonly depth: number;
  readonly hashMb: number;
  readonly clearHashBetweenPositions: boolean;
  readonly description: string;
}

export const TEACHER_EVALUATION_PROFILES: Readonly<
  Record<TeacherEvaluationProfileName, TeacherEvaluationProfile>
> = {
  preliminary: {
    name: 'preliminary',
    depth: 10,
    hashMb: 16,
    clearHashBetweenPositions: true,
    description: 'Fast breadth-first teacher labelling baseline (depth 10).',
  },
  standard: {
    name: 'standard',
    depth: 14,
    hashMb: 16,
    clearHashBetweenPositions: true,
    description:
      'Standard deeper teacher profile for higher-precision labels and d10 vs d14 stability checks.',
  },
  extended: {
    name: 'extended',
    depth: 18,
    hashMb: 32,
    clearHashBetweenPositions: true,
    description:
      'Extended depth profile reserved for stability audit samples on this hardware class.',
  },
};

export interface MultiStratifiedSamplingConfig {
  readonly maxPositions: number;
  readonly seed: number;
  /** Maximum positions drawn from the same gameId (prevents single-game dominance). */
  readonly maxPerGame?: number;
  /** Maximum positions drawn where the same player is White or Black. */
  readonly maxPerPlayer?: number;
  /** Canonical 4-field FEN keys already evaluated (skipped to maximise unique coverage). */
  readonly excludeCanonicalKeys?: ReadonlySet<string>;
  /** Exact positionIds already evaluated. */
  readonly excludePositionIds?: ReadonlySet<string>;
  /** Deduplicate selected positions by 4-field canonical FEN key (default true). */
  readonly deduplicateCanonicalKeys?: boolean;
  /** Optional relative quotas by game phase. */
  readonly phaseWeights?: Readonly<Partial<Record<GamePhaseLabel, number>>>;
}

export interface MultiStratifiedSamplingResult {
  readonly selected: readonly ExtractedPositionRecord[];
  readonly seed: number;
  readonly uniqueCanonicalKeysSelected: number;
  readonly uniqueGamesRepresented: number;
  readonly uniquePlayersRepresented: number;
  readonly skippedExcludedCount: number;
  readonly skippedCapCount: number;
  readonly skippedDuplicateCanonicalCount: number;
  readonly stratumCount: number;
  readonly distributionByEra: Readonly<Record<string, number>>;
  readonly distributionByPhase: Readonly<Record<string, number>>;
  readonly distributionBySideToMove: Readonly<Record<string, number>>;
  readonly distributionByFeatureBucket: Readonly<Record<string, number>>;
  readonly distributionByMaterialBucket: Readonly<Record<string, number>>;
  readonly distributionByEventTier: Readonly<Record<string, number>>;
  readonly distributionByEcoGroup: Readonly<Record<string, number>>;
  readonly maxPositionsFromSingleGame: number;
  readonly maxPositionsFromSinglePlayer: number;
}

export function extractCanonicalFourFieldKey(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.length >= 4 ? parts.slice(0, 4).join(' ') : fen.trim();
}

export function classifyMaterialBalanceBucket(materialUnits: number | undefined): string {
  if (materialUnits === undefined || !Number.isFinite(materialUnits)) return 'unknown';
  if (materialUnits <= -4) return 'black_major_plus';
  if (materialUnits <= -1) return 'black_slight_minus';
  if (materialUnits === 0) return 'equal';
  if (materialUnits <= 3) return 'white_slight_plus';
  return 'white_major_plus';
}

export function classifyObservableFeatureBucket(pos: ExtractedPositionRecord): string {
  const f = pos.observableFeatures;
  if (!f) return 'no_features';
  if (f.inCheck || f.forcedSingleReply) return 'check_or_forced';
  if (f.isPawnEndgame) return 'pawn_endgame';
  if (f.isRookEndgame) return 'rook_endgame';
  if (f.isOppositeColouredBishops) return 'opposite_bishops';
  if (f.whitePassedPawns > 0 || f.blackPassedPawns > 0) return 'passed_pawns';
  if (f.whiteIsolatedPawns + f.blackIsolatedPawns + f.whiteDoubledPawns + f.blackDoubledPawns >= 3) {
    return 'complex_pawn_structure';
  }
  if (f.openFiles > 0) return 'open_files';
  return 'quiet_other';
}

export function classifyEcoGroup(eco: string | undefined): string {
  if (!eco || !eco.trim()) return 'unknown';
  const ch = eco.trim().toUpperCase()[0];
  return ['A', 'B', 'C', 'D', 'E'].includes(ch) ? ch : 'other';
}

function makeSeededPrng(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

function shuffleInPlace<T>(arr: T[], rand: () => number): void {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function bump(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

export function selectMultiStratifiedPositions(
  positions: readonly ExtractedPositionRecord[],
  games: readonly ValidatedGameRecord[],
  config: MultiStratifiedSamplingConfig,
): MultiStratifiedSamplingResult {
  const target = Math.max(0, Math.floor(config.maxPositions));
  const dedupCanonical = config.deduplicateCanonicalKeys ?? true;
  const maxPerGame = Math.max(1, config.maxPerGame ?? 6);
  const maxPerPlayer = Math.max(1, config.maxPerPlayer ?? Number.MAX_SAFE_INTEGER);
  const excludeKeys = config.excludeCanonicalKeys;
  const excludeIds = config.excludePositionIds;

  const gameById = new Map<string, ValidatedGameRecord>();
  for (const g of games) gameById.set(g.gameId, g);

  const buckets = new Map<string, ExtractedPositionRecord[]>();
  let skippedExcludedCount = 0;

  for (const pos of positions) {
    if (excludeIds?.has(pos.positionId)) {
      skippedExcludedCount += 1;
      continue;
    }
    const cKey = extractCanonicalFourFieldKey(pos.canonicalFen);
    if (excludeKeys?.has(cKey)) {
      skippedExcludedCount += 1;
      continue;
    }

    const game = gameById.get(pos.gameId);
    const era: HistoricalPeriodBucket = game?.metadata.historicalPeriod ?? 'unknown';
    const eventTier = game?.metadata.eventTier ?? 'unknown';
    const matBucket = classifyMaterialBalanceBucket(pos.observableFeatures?.materialBalanceWhiteUnits);
    const featBucket = classifyObservableFeatureBucket(pos);
    const stratumKey = `${era}|${pos.phase}|${eventTier}|${featBucket}|${matBucket}|${pos.sideToMove}`;
    const list = buckets.get(stratumKey);
    if (list) list.push(pos);
    else buckets.set(stratumKey, [pos]);
  }

  const rand = makeSeededPrng(config.seed);
  const bucketKeys = Array.from(buckets.keys()).sort();
  for (const k of bucketKeys) {
    const arr = buckets.get(k)!;
    arr.sort((a, b) => (a.positionId < b.positionId ? -1 : a.positionId > b.positionId ? 1 : 0));
    shuffleInPlace(arr, rand);
  }
  shuffleInPlace(bucketKeys, rand);

  const phaseWeights: Record<GamePhaseLabel, number> = {
    opening: config.phaseWeights?.opening ?? 1,
    middlegame: config.phaseWeights?.middlegame ?? 2,
    endgame: config.phaseWeights?.endgame ?? 2,
    transitional_uncertain: config.phaseWeights?.transitional_uncertain ?? 1,
  };

  const weightedOrder: string[] = [];
  for (const k of bucketKeys) {
    const phase = k.split('|')[1] as GamePhaseLabel;
    const weight = Math.max(1, Math.round(phaseWeights[phase] ?? 1));
    for (let w = 0; w < weight; w += 1) {
      weightedOrder.push(k);
    }
  }

  const cursors = new Map<string, number>();
  for (const k of bucketKeys) cursors.set(k, 0);

  const selected: ExtractedPositionRecord[] = [];
  const selectedCanonicalKeys = new Set<string>();
  const gameCounts = new Map<string, number>();
  const playerCounts = new Map<string, number>();
  let skippedCapCount = 0;
  let skippedDuplicateCanonicalCount = 0;

  const trySelectFromBucket = (bucketKey: string): boolean => {
    const arr = buckets.get(bucketKey)!;
    let idx = cursors.get(bucketKey)!;
    while (idx < arr.length) {
      const candidate = arr[idx];
      idx += 1;
      const cKey = extractCanonicalFourFieldKey(candidate.canonicalFen);
      if (dedupCanonical && selectedCanonicalKeys.has(cKey)) {
        skippedDuplicateCanonicalCount += 1;
        continue;
      }
      if ((gameCounts.get(candidate.gameId) ?? 0) >= maxPerGame) {
        skippedCapCount += 1;
        continue;
      }
      const game = gameById.get(candidate.gameId);
      const white = game?.normalizedWhiteName ?? '';
      const black = game?.normalizedBlackName ?? '';
      if (Number.isFinite(maxPerPlayer)) {
        if (
          (white && (playerCounts.get(white) ?? 0) >= maxPerPlayer) ||
          (black && (playerCounts.get(black) ?? 0) >= maxPerPlayer)
        ) {
          skippedCapCount += 1;
          continue;
        }
      }

      cursors.set(bucketKey, idx);
      selected.push(candidate);
      selectedCanonicalKeys.add(cKey);
      gameCounts.set(candidate.gameId, (gameCounts.get(candidate.gameId) ?? 0) + 1);
      if (white) playerCounts.set(white, (playerCounts.get(white) ?? 0) + 1);
      if (black && black !== white) playerCounts.set(black, (playerCounts.get(black) ?? 0) + 1);
      return true;
    }
    cursors.set(bucketKey, idx);
    return false;
  };

  while (selected.length < target) {
    let added = false;
    for (const k of weightedOrder) {
      if (selected.length >= target) break;
      if (trySelectFromBucket(k)) added = true;
    }
    if (!added) break;
  }

  const distributionByEra: Record<string, number> = {};
  const distributionByPhase: Record<string, number> = {};
  const distributionBySideToMove: Record<string, number> = {};
  const distributionByFeatureBucket: Record<string, number> = {};
  const distributionByMaterialBucket: Record<string, number> = {};
  const distributionByEventTier: Record<string, number> = {};
  const distributionByEcoGroup: Record<string, number> = {};

  for (const pos of selected) {
    const game = gameById.get(pos.gameId);
    bump(distributionByEra, game?.metadata.historicalPeriod ?? 'unknown');
    bump(distributionByPhase, pos.phase);
    bump(distributionBySideToMove, pos.sideToMove);
    bump(distributionByFeatureBucket, classifyObservableFeatureBucket(pos));
    bump(
      distributionByMaterialBucket,
      classifyMaterialBalanceBucket(pos.observableFeatures?.materialBalanceWhiteUnits),
    );
    bump(distributionByEventTier, game?.metadata.eventTier ?? 'unknown');
    bump(distributionByEcoGroup, classifyEcoGroup(pos.eco));
  }

  let maxPositionsFromSingleGame = 0;
  for (const c of gameCounts.values()) {
    if (c > maxPositionsFromSingleGame) maxPositionsFromSingleGame = c;
  }
  let maxPositionsFromSinglePlayer = 0;
  for (const c of playerCounts.values()) {
    if (c > maxPositionsFromSinglePlayer) maxPositionsFromSinglePlayer = c;
  }

  return {
    selected,
    seed: config.seed,
    uniqueCanonicalKeysSelected: selectedCanonicalKeys.size,
    uniqueGamesRepresented: gameCounts.size,
    uniquePlayersRepresented: playerCounts.size,
    skippedExcludedCount,
    skippedCapCount,
    skippedDuplicateCanonicalCount,
    stratumCount: bucketKeys.length,
    distributionByEra,
    distributionByPhase,
    distributionBySideToMove,
    distributionByFeatureBucket,
    distributionByMaterialBucket,
    distributionByEventTier,
    distributionByEcoGroup,
    maxPositionsFromSingleGame,
    maxPositionsFromSinglePlayer,
  };
}

export function selectStabilityOverlapSubset(
  positions: readonly ExtractedPositionRecord[],
  count: number,
  seed: number,
): ExtractedPositionRecord[] {
  const byPhase = new Map<string, ExtractedPositionRecord[]>();
  const seenKeys = new Set<string>();
  for (const pos of positions) {
    const k = extractCanonicalFourFieldKey(pos.canonicalFen);
    if (seenKeys.has(k)) continue;
    seenKeys.add(k);
    const list = byPhase.get(pos.phase);
    if (list) list.push(pos);
    else byPhase.set(pos.phase, [pos]);
  }
  const rand = makeSeededPrng(seed);
  const phaseKeys = Array.from(byPhase.keys()).sort();
  for (const k of phaseKeys) {
    const arr = byPhase.get(k)!;
    arr.sort((a, b) => (a.positionId < b.positionId ? -1 : a.positionId > b.positionId ? 1 : 0));
    shuffleInPlace(arr, rand);
  }
  const out: ExtractedPositionRecord[] = [];
  const cursors = new Map<string, number>();
  for (const k of phaseKeys) cursors.set(k, 0);
  while (out.length < count) {
    let added = false;
    for (const k of phaseKeys) {
      const idx = cursors.get(k)!;
      const arr = byPhase.get(k)!;
      if (idx < arr.length) {
        out.push(arr[idx]);
        cursors.set(k, idx + 1);
        added = true;
        if (out.length >= count) break;
      }
    }
    if (!added) break;
  }
  return out;
}
