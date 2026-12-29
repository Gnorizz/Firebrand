/**
 * FIREBRAND — Reproducible Position Extraction Engine (Phase E).
 *
 * Extracts sampled positions from FIREBRAND-validated games strictly via
 * `FirebrandCore`, keeping full game-level lineage, neighbouring SAN/UCI
 * moves, board-feature game phase classifications, explicit `unknown_unclassified`
 * tactical/positional status, and source provenance/licensing metadata intact.
 *
 * Never detaches positions from their parent game and never buffers massive
 * extracted collections unless the caller explicitly stores emitted items.
 */

import {FirebrandCore} from '../engine/core/FirebrandCore';
import type {EnginePosition} from '../engine/core/position';
import {CoreColor} from '../engine/core/types';
import {computeZobristKey, zobristKeyToHex} from '../engine/search/zobrist';
import {extractObservableBoardFeatures} from './boardFeatures';
import {classifyPositionGamePhase} from './phaseClassification';
import {StreamingSha256} from './sha256';
import {
  DATASET_POSITION_SCHEMA_VERSION,
  type ExtractedPositionRecord,
  type ExtractionAuditReport,
  type GamePhaseLabel,
  type PositionExtractionConfig,
  type ValidatedGameRecord,
} from './types';

function selectEvenlySpacedIndices(total: number, k: number): Set<number> {
  const chosen = new Set<number>();
  if (total <= 0 || k <= 0) return chosen;
  if (k >= total) {
    for (let i = 0; i < total; i += 1) chosen.add(i);
    return chosen;
  }
  if (k === 1) {
    chosen.add(Math.floor((total - 1) / 2));
    return chosen;
  }
  for (let i = 0; i < k; i += 1) {
    const idx = Math.round((i * (total - 1)) / (k - 1));
    chosen.add(idx);
  }
  return chosen;
}

function createDeterministicPrng(seed: number): () => number {
  let state = seed >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStringSeed(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function computeExtractionConfigDigest(config: PositionExtractionConfig): string {
  const canonical = JSON.stringify({
    strategy: config.strategy,
    plyInterval: config.plyInterval ?? 1,
    minPly: config.minPly ?? null,
    maxPly: config.maxPly ?? null,
    includeStartingPosition: config.includeStartingPosition ?? false,
    includeTerminalPosition: config.includeTerminalPosition ?? false,
    maxPositionsPerGame: config.maxPositionsPerGame ?? null,
    maxRepeatsPerPositionInGame: config.maxRepeatsPerPositionInGame ?? 1,
    seed: config.seed ?? null,
    sampleProbability: config.sampleProbability ?? null,
    quotaPerBucket: config.quotaPerBucket ?? null,
    includeObservableFeatures: config.includeObservableFeatures ?? true,
  });
  return new StreamingSha256().updateUtf8(canonical).digestHex().slice(0, 24);
}

export class DatasetPositionExtractor {
  private readonly config: PositionExtractionConfig;
  private readonly configDigest: string;
  private readonly seed: number;
  private readonly sourceDatasetVersion: string;
  private readonly exclusionCounts: Record<string, number> = {};
  private readonly acceptedPhaseCounts: Record<GamePhaseLabel, number> = {
    opening: 0,
    middlegame: 0,
    endgame: 0,
    transitional_uncertain: 0,
  };
  private readonly familyBucketCounts = new Map<string, number>();

  private inputGameCount = 0;
  private candidatePositionsCount = 0;
  private acceptedPositionsCount = 0;
  private rejectedPositionsCount = 0;

  public constructor(config: PositionExtractionConfig) {
    this.config = config;
    this.configDigest = computeExtractionConfigDigest(config);
    this.seed = config.seed ?? 0x46495245;
    this.sourceDatasetVersion = config.sourceDatasetVersion ?? 'unspecified';
  }

  private recordExclusion(reason: string): void {
    this.rejectedPositionsCount += 1;
    this.exclusionCounts[reason] = (this.exclusionCounts[reason] ?? 0) + 1;
  }

  /**
   * Replay `game` deterministically via `FirebrandCore` and yield selected
   * `ExtractedPositionRecord` items one by one (without retaining large lists).
   */
  public *extractFromGame(game: ValidatedGameRecord): Generator<ExtractedPositionRecord, void, unknown> {
    if (!game.isValid) {
      return;
    }

    this.inputGameCount += 1;

    const includeStart = this.config.includeStartingPosition ?? false;
    const includeTerminal = this.config.includeTerminalPosition ?? false;
    const minPly = this.config.minPly ?? (includeStart ? 0 : 1);
    const maxPly = this.config.maxPly ?? Number.MAX_SAFE_INTEGER;
    const plyInterval = Math.max(1, this.config.plyInterval ?? 1);
    const maxPositionsPerGame =
      this.config.maxPositionsPerGame !== undefined
        ? Math.max(1, this.config.maxPositionsPerGame)
        : Number.MAX_SAFE_INTEGER;
    const maxRepeatsPerPos = Math.max(1, this.config.maxRepeatsPerPositionInGame ?? 1);
    const sampleProbability = Math.min(1, Math.max(0, this.config.sampleProbability ?? 0.25));

    // Per-game deterministic PRNG combining global seed and exact game identity
    const prng = createDeterministicPrng(this.seed ^ hashStringSeed(game.gameId));
    const seenKeysInGame = new Map<string, number>();

    const includeObservable = this.config.includeObservableFeatures ?? true;

    const totalMoves = game.moves.length;

    // Pre-compute deterministic target ply sets for whole-game strategies (bounded O(totalMoves) per single game)
    let targetPlySet: Set<number> | null = null;
    if (
      this.config.strategy === 'full_game_strided' ||
      this.config.strategy === 'endgame_weighted'
    ) {
      const scanCore = FirebrandCore.fromFen(game.startingFen, {strict: true});
      const seenScan = new Set<string>();
      const endgamePlies: number[] = [];
      const nonEndgamePlies: number[] = [];
      const allEligiblePlies: number[] = [];

      for (let ply = 0; ply <= totalMoves; ply += 1) {
        const isStart = ply === 0;
        const isTerminalLeaf = ply === totalMoves;
        const withinBounds =
          (!isStart || includeStart) &&
          (!isTerminalLeaf || includeTerminal) &&
          ply >= minPly &&
          ply <= maxPly;

        if (withinBounds) {
          const snap = scanCore.snapshot();
          const zKeyHex = zobristKeyToHex(computeZobristKey(snap as unknown as EnginePosition));
          if (!seenScan.has(zKeyHex)) {
            seenScan.add(zKeyHex);
            allEligiblePlies.push(ply);
            if (this.config.strategy === 'endgame_weighted') {
              const ph = classifyPositionGamePhase(snap).phase;
              if (ph === 'endgame') endgamePlies.push(ply);
              else nonEndgamePlies.push(ply);
            }
          }
        }
        if (ply < totalMoves) {
          scanCore.makeMove(game.moves[ply].encodedMove);
        }
      }

      if (this.config.strategy === 'full_game_strided') {
        const idxs = selectEvenlySpacedIndices(allEligiblePlies.length, maxPositionsPerGame);
        targetPlySet = new Set(Array.from(idxs, (idx) => allEligiblePlies[idx]));
      } else {
        targetPlySet = new Set<number>();
        const budget = Math.min(maxPositionsPerGame, allEligiblePlies.length);
        // Reserve up to 50% of this game's budget for genuine board-classified endgame positions
        const endgameQuota = Math.min(
          endgamePlies.length,
          Math.max(1, Math.ceil(budget * 0.5)),
        );
        const egIdxs = selectEvenlySpacedIndices(endgamePlies.length, endgameQuota);
        for (const idx of egIdxs) targetPlySet.add(endgamePlies[idx]);

        const remainingForNonEg = Math.max(0, budget - targetPlySet.size);
        const negQuota = Math.min(nonEndgamePlies.length, remainingForNonEg);
        const negIdxs = selectEvenlySpacedIndices(nonEndgamePlies.length, negQuota);
        for (const idx of negIdxs) targetPlySet.add(nonEndgamePlies[idx]);

        // If non-endgame ran short, backfill with extra endgame plies (and vice versa)
        if (targetPlySet.size < budget) {
          for (const p of endgamePlies) {
            if (targetPlySet.size >= budget) break;
            targetPlySet.add(p);
          }
          for (const p of nonEndgamePlies) {
            if (targetPlySet.size >= budget) break;
            targetPlySet.add(p);
          }
        }
      }
    }

    const core = FirebrandCore.fromFen(game.startingFen, {strict: true});
    let gameExtracted = 0;

    // Iterate ply = 0 .. totalMoves cleanly
    for (let ply = 0; ply <= totalMoves; ply += 1) {
      const snap = core.snapshot();
      const canonicalFen = core.toFen();
      const zKeyHex = zobristKeyToHex(computeZobristKey(snap as unknown as EnginePosition));
      const fullmoveNumber = core.getFullMoveNumber();
      const sideToMove = core.getSideToMove() === CoreColor.White ? 'w' : 'b';

      const prevStep = ply > 0 ? game.moves[ply - 1] : undefined;
      const nextStep = ply < totalMoves ? game.moves[ply] : undefined;

      const isStart = ply === 0;
      const isTerminalLeaf = ply === totalMoves;

      let candidateEligible = true;
      if (isStart && !includeStart) {
        candidateEligible = false;
      } else if (isTerminalLeaf && !includeTerminal) {
        candidateEligible = false;
      }

      if (candidateEligible) {
        this.candidatePositionsCount += 1;

        const seenCount = seenKeysInGame.get(zKeyHex) ?? 0;
        seenKeysInGame.set(zKeyHex, seenCount + 1);

        const classified = classifyPositionGamePhase(snap);
        const phase = classified.phase;

        let excludedReason: string | null = null;
        if (ply < minPly) {
          excludedReason = 'SAMPLING_BELOW_MIN_PLY';
        } else if (ply > maxPly) {
          excludedReason = 'SAMPLING_ABOVE_MAX_PLY';
        } else if (seenCount >= maxRepeatsPerPos) {
          excludedReason = 'SAMPLING_REPEATED_POSITION_IN_GAME';
        } else if (gameExtracted >= maxPositionsPerGame) {
          excludedReason = 'SAMPLING_MAX_POSITIONS_PER_GAME';
        } else if (targetPlySet !== null) {
          excludedReason = targetPlySet.has(ply) ? null : 'SAMPLING_STRIDE_SKIPPED';
        } else {
          excludedReason = this.evaluateStrategyGate(
            ply,
            minPly,
            plyInterval,
            phase,
            game,
            prng,
            sampleProbability,
          );
        }

        if (excludedReason !== null) {
          this.recordExclusion(excludedReason);
        } else {
          this.acceptedPositionsCount += 1;
          this.acceptedPhaseCounts[phase] += 1;
          gameExtracted += 1;

          if (this.config.strategy === 'opening_family_quota') {
            const ecoKey = this.resolveOpeningFamilyBucket(game);
            this.familyBucketCounts.set(ecoKey, (this.familyBucketCounts.get(ecoKey) ?? 0) + 1);
          }

          const playerToMove =
            sideToMove === 'w' ? game.metadata.white : game.metadata.black;
          const playerRating =
            sideToMove === 'w' ? game.metadata.whiteElo : game.metadata.blackElo;
          const opponentRating =
            sideToMove === 'w' ? game.metadata.blackElo : game.metadata.whiteElo;

          const record: ExtractedPositionRecord = {
            schemaVersion: DATASET_POSITION_SCHEMA_VERSION,
            positionId: `${game.gameId}@p${ply}`,
            canonicalFen,
            firebrandPositionKey: zKeyHex,
            gameId: game.gameId,
            sourceGameId: `${game.sourceId}#${game.sourceRecordIndex}`,
            sourceRecordIndex: game.sourceRecordIndex,
            ply,
            fullmoveNumber,
            sideToMove,
            playerToMove,
            playerRating,
            opponentRating,
            gameResult: game.metadata.result,
            event: game.metadata.event,
            tournament: game.metadata.event,
            date: game.metadata.date ?? game.metadata.utcDate,
            opening: game.metadata.opening,
            eco: game.metadata.eco,
            timeControl: game.metadata.timeControl,
            timeControlCategory: game.metadata.timeControlCategory,
            previousMoveSan: prevStep?.canonicalSan,
            previousMoveUci: prevStep?.uci,
            nextMoveSan: nextStep?.canonicalSan,
            nextMoveUci: nextStep?.uci,
            phase,
            phaseEvidence: classified.evidence,
            tacticalPositionalCategory: 'unknown_unclassified',
            ...(includeObservable
              ? {observableFeatures: extractObservableBoardFeatures(core)}
              : {}),
            sourceId: game.sourceId,
            licenceClass: game.licenceClass,
            spdxLicence: game.spdxLicence,
            attributionRequired: game.attributionRequired,
            attributionNotice: game.attributionNotice,
            shareAlikeRequired: game.shareAlikeRequired,
            commercialUseAllowed: game.commercialUseAllowed,
            validationStatus: game.validationStatus,
            extractionConfigDigest: this.configDigest,
          };

          yield record;
        }
      }

      if (nextStep) {
        core.makeMove(nextStep.encodedMove);
      }
    }
  }

  private resolveOpeningFamilyBucket(game: ValidatedGameRecord): string {
    if (game.metadata.eco && game.metadata.eco.trim()) {
      return game.metadata.eco.trim().toUpperCase();
    }
    if (game.metadata.opening && game.metadata.opening.trim()) {
      return game.metadata.opening.trim().toLowerCase();
    }
    return 'UNSPECIFIED_OPENING';
  }

  private evaluateStrategyGate(
    ply: number,
    minPly: number,
    plyInterval: number,
    phase: GamePhaseLabel,
    game: ValidatedGameRecord,
    prng: () => number,
    sampleProbability: number,
  ): string | null {
    switch (this.config.strategy) {
      case 'every_legal_position':
        return null;

      case 'fixed_interval':
        return (ply - minPly) % plyInterval === 0 ? null : 'SAMPLING_INTERVAL_SKIPPED';

      case 'full_game_strided':
      case 'endgame_weighted':
        return null;

      case 'opening_focused':
        return phase === 'opening' ? null : `SAMPLING_PHASE_MISMATCH:${phase}`;

      case 'middlegame_focused':
        return phase === 'middlegame' ? null : `SAMPLING_PHASE_MISMATCH:${phase}`;

      case 'endgame_focused':
        return phase === 'endgame' ? null : `SAMPLING_PHASE_MISMATCH:${phase}`;

      case 'deterministic_random':
        return prng() < sampleProbability ? null : 'SAMPLING_RANDOM_DROPPED';

      case 'balanced_by_phase': {
        if (phase === 'transitional_uncertain') {
          return 'SAMPLING_TRANSITIONAL_HELD_OUT';
        }
        const quota = this.config.quotaPerBucket;
        if (quota !== undefined && this.acceptedPhaseCounts[phase] >= quota) {
          return `SAMPLING_PHASE_QUOTA_REACHED:${phase}`;
        }
        // Always accept endgames so late-game samples can catch up instead of starving early games
        if (phase === 'endgame') {
          return null;
        }
        const endgameCount = this.acceptedPhaseCounts.endgame;
        if (endgameCount === 0) {
          // Warmup cap while no endgame has been observed yet prevents early games from starving
          const maxWarmupLead = Math.max(12, Math.floor((this.config.maxPositionsPerGame ?? 24) * 0.5));
          if (this.acceptedPhaseCounts[phase] >= maxWarmupLead) {
            return `SAMPLING_PHASE_BALANCE_CAP:${phase}`;
          }
          return null;
        }
        const minCore = Math.min(
          this.acceptedPhaseCounts.opening,
          this.acceptedPhaseCounts.middlegame,
          endgameCount,
        );
        const maxLead = Math.max(6, Math.ceil(minCore * 0.5) + 4);
        if (this.acceptedPhaseCounts[phase] > minCore + maxLead) {
          return `SAMPLING_PHASE_BALANCE_CAP:${phase}`;
        }
        return null;
      }

      case 'opening_family_quota': {
        const quota = Math.max(1, this.config.quotaPerBucket ?? 100);
        const bucket = this.resolveOpeningFamilyBucket(game);
        const current = this.familyBucketCounts.get(bucket) ?? 0;
        if (current >= quota) {
          return `SAMPLING_OPENING_FAMILY_QUOTA:${bucket}`;
        }
        return null;
      }
    }
  }

  public buildAudit(): ExtractionAuditReport {
    return {
      config: this.config,
      configDigest: this.configDigest,
      seed: this.config.seed,
      sourceDatasetVersion: this.sourceDatasetVersion,
      timestamp: new Date().toISOString(),
      inputGameCount: this.inputGameCount,
      candidatePositionsCount: this.candidatePositionsCount,
      acceptedPositionsCount: this.acceptedPositionsCount,
      rejectedPositionsCount: this.rejectedPositionsCount,
      exclusionReasonCounts: {...this.exclusionCounts},
      samplingPhaseCounts: {...this.acceptedPhaseCounts},
    };
  }
}

export function extractPositionsFromGame(
  game: ValidatedGameRecord,
  config: PositionExtractionConfig,
): {
  readonly positions: ExtractedPositionRecord[];
  readonly audit: ExtractionAuditReport;
} {
  const extractor = new DatasetPositionExtractor(config);
  const positions = Array.from(extractor.extractFromGame(game));
  return {
    positions,
    audit: extractor.buildAudit(),
  };
}
