/**
 * FIREBRAND Stage 5 — Match Statistics, Tournament Standings, Tie-Breaking &
 * Honest Statistical Rating Estimates.
 *
 * Strictly computes all metrics from completed chess games only:
 * - Unfinished, paused, stopped, or failed games NEVER count as wins/draws/losses.
 * - Tie-break order for Round-Robin tournaments:
 *   1. Match Points (Win = 1.0, Draw = 0.5, Loss = 0.0)
 *   2. Sonneborn-Berger (sum of defeated opponents' points + 0.5 * drawn opponents' points)
 *   3. Direct head-to-head points among tied participants
 *   4. Most wins (W)
 *   5. Alphabetical participant label (deterministic final fallback)
 * - Statistical Elo delta estimate is shown ONLY when >= 5 completed games exist
 *   and is clearly flagged as a small-sample estimate with 95% confidence bounds.
 */

import type {
  ArenaGameState,
  ArenaMoveSearchRecord,
  EngineMatchPerformance,
  MatchSummaryStats,
  PairwiseRatingEstimate,
  TournamentParticipant,
  TournamentStandingRow,
} from './arenaTypes';

export const ROUND_ROBIN_TIE_BREAK_POLICY =
  '1. Points (Win=1, Draw=0.5, Loss=0) · 2. Sonneborn-Berger · 3. Direct encounter · 4. Total wins · 5. Participant name';

const MIN_RATING_ESTIMATE_GAMES = 5;

function average(nums: readonly number[]): number | null {
  if (nums.length === 0) return null;
  let sum = 0;
  for (const n of nums) sum += n;
  return sum / nums.length;
}

function collectTelemetryAverages(
  records: readonly ArenaMoveSearchRecord[],
  completedGameCount: number,
): {
  totalMoveSearches: number;
  avgNodesPerGame: number | null;
  avgSearchTimeMs: number | null;
  avgCompletedDepth: number | null;
  avgNps: number | null;
} {
  if (records.length === 0) {
    return {
      totalMoveSearches: 0,
      avgNodesPerGame: null,
      avgSearchTimeMs: null,
      avgCompletedDepth: null,
      avgNps: null,
    };
  }

  let totalNodes = 0;
  let totalTimeMs = 0;
  const depths: number[] = [];
  const times: number[] = [];

  for (const rec of records) {
    totalNodes += rec.totalNodes;
    totalTimeMs += rec.elapsedMs;
    depths.push(rec.completedDepth);
    times.push(rec.elapsedMs);
  }

  const avgNps =
    totalTimeMs > 0 ? Math.round((totalNodes * 1000) / totalTimeMs) : null;

  return {
    totalMoveSearches: records.length,
    avgNodesPerGame:
      completedGameCount > 0 ? Math.round(totalNodes / completedGameCount) : null,
    avgSearchTimeMs: average(times),
    avgCompletedDepth: average(depths),
    avgNps,
  };
}

function profileSummaryText(p: TournamentParticipant): string {
  const cfg = p.profile.searchConfig;
  const parts: string[] = [];
  if (cfg.maxDepth !== undefined) parts.push(`D${cfg.maxDepth}`);
  if (cfg.maxTimeMs !== undefined) parts.push(`${cfg.maxTimeMs}ms`);
  if (cfg.maxNodes !== undefined) parts.push(`${cfg.maxNodes.toLocaleString()}n`);
  if (cfg.useTranspositionTable === false) parts.push('TT off');
  return parts.join(' · ') || 'Default';
}

export function estimatePairwiseRatingDifference(params: {
  readonly labelA: string;
  readonly labelB: string;
  readonly winsA: number;
  readonly draws: number;
  readonly lossesA: number;
}): PairwiseRatingEstimate {
  const n = params.winsA + params.draws + params.lossesA;
  const methodology =
    'Logistic 400·log10(S/(1-S)) with Wald 95% confidence interval from actual completed Arena games (informal estimate, not FIDE/CCRL calibrated).';

  if (n < MIN_RATING_ESTIMATE_GAMES) {
    return {
      available: false,
      methodology,
      sampleSize: n,
      participantALabel: params.labelA,
      participantBLabel: params.labelB,
      eloDelta: null,
      confidenceMargin95: null,
      note: `Insufficient data (${n}/${MIN_RATING_ESTIMATE_GAMES} completed games needed for a statistical estimate).`,
    };
  }

  const pointsA = params.winsA + params.draws * 0.5;
  const rawScore = pointsA / n;

  // Regularize 0% and 100% scores conservatively (Jeffreys-style half-point clamp)
  // and mark high uncertainty explicitly rather than returning ±Infinity.
  const clamped = Math.min(Math.max(rawScore, 0.5 / (n + 1)), 1 - 0.5 / (n + 1));
  const eloDelta = Math.round(400 * Math.log10(clamped / (1 - clamped)));

  // Variance of ternary chess outcome (1, 0.5, 0) for honest 95% margin
  const pW = params.winsA / n;
  const pD = params.draws / n;
  const pL = params.lossesA / n;
  const variance =
    pW * Math.pow(1 - rawScore, 2) +
    pD * Math.pow(0.5 - rawScore, 2) +
    pL * Math.pow(0 - rawScore, 2);
  const stdErrScore = Math.max(Math.sqrt(variance / n), 0.5 / n);
  const lowS = Math.max(0.01, Math.min(0.99, clamped - 1.96 * stdErrScore));
  const highS = Math.max(0.01, Math.min(0.99, clamped + 1.96 * stdErrScore));
  const lowElo = 400 * Math.log10(lowS / (1 - lowS));
  const highElo = 400 * Math.log10(highS / (1 - highS));
  const margin = Math.round((highElo - lowElo) / 2);

  const extremeNote =
    rawScore === 0 || rawScore === 1
      ? ' Unbounded extreme score (0% or 100%) regularized conservatively.'
      : '';

  return {
    available: true,
    methodology,
    sampleSize: n,
    participantALabel: params.labelA,
    participantBLabel: params.labelB,
    eloDelta,
    confidenceMargin95: margin,
    note: `Estimated ΔElo (${params.labelA} vs ${params.labelB}): ${eloDelta >= 0 ? `+${eloDelta}` : eloDelta} ± ${margin} across n=${n} games.${extremeNote}`,
  };
}

export function computeMatchSummaryStats(params: {
  readonly games: readonly ArenaGameState[];
  readonly participantA: TournamentParticipant;
  readonly participantB: TournamentParticipant;
}): MatchSummaryStats {
  const {games, participantA, participantB} = params;
  let completedGames = 0;
  let failedGames = 0;
  let stoppedGames = 0;
  let activeGames = 0;
  let queuedGames = 0;

  let winsA = 0;
  let drawsA = 0;
  let lossesA = 0;
  let failedA = 0;
  let stoppedA = 0;
  let failedB = 0;
  let stoppedB = 0;

  const movesA: ArenaMoveSearchRecord[] = [];
  const movesB: ArenaMoveSearchRecord[] = [];

  for (const g of games) {
    if (g.status === 'running' || g.status === 'paused') {
      activeGames += 1;
    } else if (g.status === 'queued') {
      queuedGames += 1;
    } else if (g.status === 'failed') {
      failedGames += 1;
      failedA += 1;
      failedB += 1;
    } else if (g.status === 'stopped') {
      stoppedGames += 1;
      stoppedA += 1;
      stoppedB += 1;
    } else if (g.status === 'completed') {
      const res = g.gameStatus.result;
      if (res === '1-0' || res === '0-1' || res === '1/2-1/2') {
        completedGames += 1;
        const aIsWhite = g.whiteParticipantId === participantA.participantId;
        if (res === '1/2-1/2') {
          drawsA += 1;
        } else if ((res === '1-0' && aIsWhite) || (res === '0-1' && !aIsWhite)) {
          winsA += 1;
        } else {
          lossesA += 1;
        }

        for (const rec of g.moveTelemetry) {
          const recParticipantId =
            rec.color === 'w' ? g.whiteParticipantId : g.blackParticipantId;
          if (recParticipantId === participantA.participantId) {
            movesA.push(rec);
          } else if (recParticipantId === participantB.participantId) {
            movesB.push(rec);
          }
        }
      }
    }
  }

  const pointsA = winsA + drawsA * 0.5;
  const pointsB = lossesA + drawsA * 0.5;

  const statsA = collectTelemetryAverages(movesA, completedGames);
  const statsB = collectTelemetryAverages(movesB, completedGames);

  const perfA: EngineMatchPerformance = {
    participantId: participantA.participantId,
    label: participantA.profile.label,
    engineName: participantA.identity.name,
    engineVersion: participantA.identity.version,
    profileSummary: profileSummaryText(participantA),
    completedGames,
    wins: winsA,
    draws: drawsA,
    losses: lossesA,
    failedGames: failedA,
    stoppedGames: stoppedA,
    points: pointsA,
    scorePercentage:
      completedGames > 0 ? Math.round((pointsA / completedGames) * 1000) / 10 : null,
    ...statsA,
  };

  const perfB: EngineMatchPerformance = {
    participantId: participantB.participantId,
    label: participantB.profile.label,
    engineName: participantB.identity.name,
    engineVersion: participantB.identity.version,
    profileSummary: profileSummaryText(participantB),
    completedGames,
    wins: lossesA,
    draws: drawsA,
    losses: winsA,
    failedGames: failedB,
    stoppedGames: stoppedB,
    points: pointsB,
    scorePercentage:
      completedGames > 0 ? Math.round((pointsB / completedGames) * 1000) / 10 : null,
    ...statsB,
  };

  return {
    totalGames: games.length,
    completedGames,
    failedGames,
    stoppedGames,
    activeGames,
    queuedGames,
    participantA: perfA,
    participantB: perfB,
    ratingEstimate: estimatePairwiseRatingDifference({
      labelA: participantA.profile.label,
      labelB: participantB.profile.label,
      winsA,
      draws: drawsA,
      lossesA,
    }),
  };
}

export function computeTournamentStandings(params: {
  readonly participants: readonly TournamentParticipant[];
  readonly games: readonly ArenaGameState[];
}): TournamentStandingRow[] {
  const {participants, games} = params;

  interface Acc {
    participant: TournamentParticipant;
    played: number;
    wins: number;
    draws: number;
    losses: number;
    points: number;
    failedGames: number;
    totalScheduled: number;
    finishedOrTerminated: number;
    moveRecords: ArenaMoveSearchRecord[];
    defeatedOpponents: string[];
    drawnOpponents: string[];
    headToHead: Map<string, number>;
  }

  const map = new Map<string, Acc>();
  for (const p of participants) {
    map.set(p.participantId, {
      participant: p,
      played: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      points: 0,
      failedGames: 0,
      totalScheduled: 0,
      finishedOrTerminated: 0,
      moveRecords: [],
      defeatedOpponents: [],
      drawnOpponents: [],
      headToHead: new Map(),
    });
  }

  for (const g of games) {
    const wAcc = map.get(g.whiteParticipantId);
    const bAcc = map.get(g.blackParticipantId);
    if (!wAcc || !bAcc) continue;

    wAcc.totalScheduled += 1;
    bAcc.totalScheduled += 1;

    if (g.status === 'failed') {
      wAcc.failedGames += 1;
      bAcc.failedGames += 1;
      wAcc.finishedOrTerminated += 1;
      bAcc.finishedOrTerminated += 1;
      continue;
    }

    if (g.status === 'stopped') {
      wAcc.finishedOrTerminated += 1;
      bAcc.finishedOrTerminated += 1;
      continue;
    }

    if (g.status !== 'completed') {
      continue;
    }

    const res = g.gameStatus.result;
    if (res !== '1-0' && res !== '0-1' && res !== '1/2-1/2') {
      continue;
    }

    wAcc.played += 1;
    bAcc.played += 1;
    wAcc.finishedOrTerminated += 1;
    bAcc.finishedOrTerminated += 1;

    if (res === '1-0') {
      wAcc.wins += 1;
      wAcc.points += 1;
      bAcc.losses += 1;
      wAcc.defeatedOpponents.push(bAcc.participant.participantId);
      wAcc.headToHead.set(
        bAcc.participant.participantId,
        (wAcc.headToHead.get(bAcc.participant.participantId) ?? 0) + 1,
      );
    } else if (res === '0-1') {
      bAcc.wins += 1;
      bAcc.points += 1;
      wAcc.losses += 1;
      bAcc.defeatedOpponents.push(wAcc.participant.participantId);
      bAcc.headToHead.set(
        wAcc.participant.participantId,
        (bAcc.headToHead.get(wAcc.participant.participantId) ?? 0) + 1,
      );
    } else {
      wAcc.draws += 1;
      bAcc.draws += 1;
      wAcc.points += 0.5;
      bAcc.points += 0.5;
      wAcc.drawnOpponents.push(bAcc.participant.participantId);
      bAcc.drawnOpponents.push(wAcc.participant.participantId);
      wAcc.headToHead.set(
        bAcc.participant.participantId,
        (wAcc.headToHead.get(bAcc.participant.participantId) ?? 0) + 0.5,
      );
      bAcc.headToHead.set(
        wAcc.participant.participantId,
        (bAcc.headToHead.get(wAcc.participant.participantId) ?? 0) + 0.5,
      );
    }

    for (const rec of g.moveTelemetry) {
      if (rec.color === 'w') wAcc.moveRecords.push(rec);
      else bAcc.moveRecords.push(rec);
    }
  }

  const rows: TournamentStandingRow[] = [];
  for (const acc of map.values()) {
    let sb = 0;
    for (const oppId of acc.defeatedOpponents) {
      sb += map.get(oppId)?.points ?? 0;
    }
    for (const oppId of acc.drawnOpponents) {
      sb += (map.get(oppId)?.points ?? 0) * 0.5;
    }

    const telemetry = collectTelemetryAverages(acc.moveRecords, acc.played);
    rows.push({
      rank: 0,
      participantId: acc.participant.participantId,
      label: acc.participant.profile.label,
      engineName: acc.participant.identity.name,
      engineVersion: acc.participant.identity.version,
      played: acc.played,
      wins: acc.wins,
      draws: acc.draws,
      losses: acc.losses,
      points: acc.points,
      scorePercentage:
        acc.played > 0 ? Math.round((acc.points / acc.played) * 1000) / 10 : null,
      gamesRemaining: Math.max(0, acc.totalScheduled - acc.finishedOrTerminated),
      failedGames: acc.failedGames,
      sonnebornBerger: Math.round(sb * 100) / 100,
      avgNodesPerGame: telemetry.avgNodesPerGame,
      avgSearchTimeMs: telemetry.avgSearchTimeMs,
      avgCompletedDepth: telemetry.avgCompletedDepth,
      avgNps: telemetry.avgNps,
    });
  }

  rows.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.sonnebornBerger !== a.sonnebornBerger) {
      return b.sonnebornBerger - a.sonnebornBerger;
    }
    const aAcc = map.get(a.participantId)!;
    const bAcc = map.get(b.participantId)!;
    const aVsB = aAcc.headToHead.get(b.participantId) ?? 0;
    const bVsA = bAcc.headToHead.get(a.participantId) ?? 0;
    if (bVsA !== aVsB) return bVsA - aVsB;
    if (b.wins !== a.wins) return b.wins - a.wins;
    return a.label.localeCompare(b.label);
  });

  return rows.map((row, idx) => ({
    ...row,
    rank: idx + 1,
  }));
}
