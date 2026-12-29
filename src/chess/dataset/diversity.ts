/**
 * FIREBRAND — Historical Chess Diversity & Composition Analytics (Phase E).
 *
 * Tracks genuine distributions across classical/rapid/blitz/other time controls,
 * historical periods, tournament tiers, player/event/ECO diversity, game phases,
 * and honest `unknown_unclassified` tactical/positional counts.
 *
 * Never fabricates missing metadata or silently rebalances source corpora.
 */

import type {
  DatasetCompositionReport,
  EventTierCategory,
  ExtractedPositionRecord,
  GamePhaseLabel,
  HistoricalPeriodBucket,
  TimeControlCategory,
  ValidatedGameRecord,
} from './types';

export class DatasetDiversityTracker {
  private totalGames = 0;
  private totalExtractedPositions = 0;

  private readonly timeControlCounts: Record<TimeControlCategory, number> = {
    classical: 0,
    rapid: 0,
    blitz: 0,
    bullet: 0,
    correspondence: 0,
    unknown: 0,
  };

  private readonly eventTierCounts: Record<EventTierCategory, number> = {
    world_championship: 0,
    candidates: 0,
    international_tournament: 0,
    online_rated: 0,
    unclassified: 0,
  };

  private readonly historicalPeriodCounts: Record<HistoricalPeriodBucket, number> = {
    pre_1950: 0,
    era_1950_1989: 0,
    era_1990_2009: 0,
    era_2010_plus: 0,
    unknown: 0,
  };

  private readonly phaseDistribution: Record<GamePhaseLabel, number> = {
    opening: 0,
    middlegame: 0,
    endgame: 0,
    transitional_uncertain: 0,
  };

  private readonly playerGameCounts = new Map<string, number>();
  private readonly eventCounts = new Map<string, number>();
  private readonly ecoCounts = new Map<string, number>();

  public recordGame(game: ValidatedGameRecord): void {
    this.totalGames += 1;
    this.timeControlCounts[game.metadata.timeControlCategory] += 1;
    this.eventTierCounts[game.metadata.eventTier] += 1;
    this.historicalPeriodCounts[game.metadata.historicalPeriod] += 1;

    if (game.metadata.white && game.metadata.white.trim() && game.metadata.white.trim() !== '?') {
      const w = game.metadata.white.trim();
      this.playerGameCounts.set(w, (this.playerGameCounts.get(w) ?? 0) + 1);
    }
    if (game.metadata.black && game.metadata.black.trim() && game.metadata.black.trim() !== '?') {
      const b = game.metadata.black.trim();
      this.playerGameCounts.set(b, (this.playerGameCounts.get(b) ?? 0) + 1);
    }
    if (game.metadata.event && game.metadata.event.trim() && game.metadata.event.trim() !== '?') {
      const ev = game.metadata.event.trim();
      this.eventCounts.set(ev, (this.eventCounts.get(ev) ?? 0) + 1);
    }
    if (game.metadata.eco && game.metadata.eco.trim() && game.metadata.eco.trim() !== '?') {
      const eco = game.metadata.eco.trim().toUpperCase();
      this.ecoCounts.set(eco, (this.ecoCounts.get(eco) ?? 0) + 1);
    }
  }

  public recordExtractedPosition(position: ExtractedPositionRecord): void {
    this.totalExtractedPositions += 1;
    this.phaseDistribution[position.phase] += 1;
  }

  public buildReport(topLimit: number = 15): DatasetCompositionReport {
    const knownTcGames =
      this.timeControlCounts.classical +
      this.timeControlCounts.rapid +
      this.timeControlCounts.blitz +
      this.timeControlCounts.bullet +
      this.timeControlCounts.correspondence;

    const classicalShare =
      this.totalGames > 0 ? Number((this.timeControlCounts.classical / this.totalGames).toFixed(4)) : 0;

    const blitzRapidBulletCount =
      this.timeControlCounts.rapid +
      this.timeControlCounts.blitz +
      this.timeControlCounts.bullet;
    const onlineBlitzRapidShare =
      this.totalGames > 0 ? Number((blitzRapidBulletCount / this.totalGames).toFixed(4)) : 0;

    const warnings: string[] = [];
    if (this.totalGames > 0 && blitzRapidBulletCount / this.totalGames > 0.7) {
      warnings.push(
        `Speed-chess heavy corpus (${(onlineBlitzRapidShare * 100).toFixed(1)}% blitz/bullet/rapid); augment with classical OTB games before final training.`,
      );
    }
    if (this.totalGames > 0 && knownTcGames > 0 && this.timeControlCounts.classical === 0) {
      warnings.push('No classical time-control games represented in the current selection.');
    }
    if (
      this.totalGames > 0 &&
      this.historicalPeriodCounts.pre_1950 +
        this.historicalPeriodCounts.era_1950_1989 +
        this.historicalPeriodCounts.era_1990_2009 ===
        0
    ) {
      warnings.push(
        'No pre-2010 historical master games represented in the current selection.',
      );
    }
    if (this.totalExtractedPositions > 0) {
      warnings.push(
        'Tactical vs. positional/defensive categories are intentionally reported as unknown_unclassified (requires deep search/oracle verification in Phase F).',
      );
    }

    const topPlayers = Array.from(this.playerGameCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, topLimit)
      .map(([player, games]) => ({player, games}));

    const topEcos = Array.from(this.ecoCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, topLimit)
      .map(([eco, games]) => ({eco, games}));

    return {
      totalGames: this.totalGames,
      totalExtractedPositions: this.totalExtractedPositions,
      timeControlCounts: {...this.timeControlCounts},
      eventTierCounts: {...this.eventTierCounts},
      historicalPeriodCounts: {...this.historicalPeriodCounts},
      phaseDistribution: {...this.phaseDistribution},
      tacticalPositionalCounts: {
        unknown_unclassified: this.totalExtractedPositions,
      },
      uniquePlayerCount: this.playerGameCounts.size,
      uniqueEventCount: this.eventCounts.size,
      uniqueEcoCount: this.ecoCounts.size,
      topPlayers,
      topEcos,
      classicalShare,
      onlineBlitzRapidShare,
      warnings,
    };
  }
}
