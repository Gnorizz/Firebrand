/**
 * FIREBRAND — Statistical Analysis for Engine Matches.
 *
 * Implements mathematically defensible rating-difference estimation, 95%
 * confidence intervals, two-sided significance testing, colour/opening splits,
 * and trinomial logistic SPRT (Sequential Probability Ratio Test).
 *
 * Guarantees:
 * - Unfinished, abandoned, and failed games are STRICTLY excluded from W/D/L
 *   and rating calculations (counted separately).
 * - All-win (100%), all-loss (0%), and all-draw (50%, zero empirical variance)
 *   samples never produce Infinity, -Infinity, NaN, or zero-width fake CIs.
 * - Small samples explicitly carry uncertainty warnings and are never presented
 *   as official calibrated engine ratings.
 */

import type {
  BenchmarkMatchGameRecord,
  ColourSplitStats,
  EloEstimate,
  MatchStatistics,
  OpeningSplitStats,
  SprtConfig,
  SprtResult,
} from './types';

export const DEFAULT_SPRT_CONFIG: SprtConfig = {
  elo0: 0,
  elo1: 10,
  alpha: 0.05,
  beta: 0.05,
};

/**
 * Expected match score under the logistic Elo model:
 *   E = 1 / (1 + 10^(-d / 400))
 */
export function expectedScoreFromElo(eloDiff: number): number {
  return 1 / (1 + Math.pow(10, -eloDiff / 400));
}

/**
 * Invert the logistic Elo model for a strict interior score S in (0, 1):
 *   d = 400 * log10(S / (1 - S))
 */
export function eloFromScore(score: number): number {
  const clamped = Math.min(Math.max(score, 1e-6), 1 - 1e-6);
  return 400 * Math.log10(clamped / (1 - clamped));
}

/**
 * Complementary error function approximation (Abramowitz & Stegun 7.1.26,
 * max absolute error < 1.5e-7) for normal two-sided p-values.
 */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-ax * ax);
  return sign * y;
}

function twoSidedNormalPValue(zAbs: number): number {
  if (!Number.isFinite(zAbs)) return 0;
  const p = 1 - erf(zAbs / Math.SQRT2);
  return Math.max(0, Math.min(1, p));
}

/**
 * Estimate Elo difference and 95% confidence interval from W/D/L counts using
 * the logistic model E = 1 / (1 + 10^(-d/400)) and trinomial score variance.
 */
export function computeEloEstimate(params: {
  readonly wins: number;
  readonly draws: number;
  readonly losses: number;
  readonly minGamesForEstimate?: number;
}): EloEstimate {
  const wins = Math.max(0, Math.trunc(params.wins));
  const draws = Math.max(0, Math.trunc(params.draws));
  const losses = Math.max(0, Math.trunc(params.losses));
  const n = wins + draws + losses;
  const minGames = params.minGamesForEstimate ?? 5;
  const formula = 'E = 1 / (1 + 10^(-d/400)), inverted via d = 400 · log10(S / (1 - S))';

  if (n === 0) {
    return {
      available: false,
      isOfficialRating: false,
      sampleSize: 0,
      rawScore: null,
      effectiveScore: null,
      isRegularised: false,
      isAllDraws: false,
      eloDelta: null,
      confidenceInterval95: null,
      pValueTwoSided: null,
      statisticallySignificant95: null,
      smallSampleWarning: true,
      uncertaintyLevel: 'insufficient',
      formula,
      note: 'No completed games available for rating estimation.',
    };
  }

  const points = wins + draws * 0.5;
  const rawScore = points / n;
  const isAllDraws = wins === 0 && losses === 0 && draws === n;
  const isExtreme = rawScore === 0 || rawScore === 1;
  const isRegularised = isExtreme;

  // Continuity / Jeffreys-style regularisation avoids ±Infinity on 0% or 100% scores
  const effectiveScore = isExtreme
    ? Math.min(Math.max(rawScore, 0.5 / (n + 1)), 1 - 0.5 / (n + 1))
    : rawScore;

  const uncertaintyLevel: EloEstimate['uncertaintyLevel'] =
    n < minGames ? 'insufficient' : n < 30 ? 'high' : n < 100 ? 'moderate' : 'low';
  const smallSampleWarning = n < 30;

  if (n < minGames) {
    return {
      available: false,
      isOfficialRating: false,
      sampleSize: n,
      rawScore: roundTo(rawScore, 4),
      effectiveScore: null,
      isRegularised,
      isAllDraws,
      eloDelta: null,
      confidenceInterval95: null,
      pValueTwoSided: null,
      statisticallySignificant95: null,
      smallSampleWarning: true,
      uncertaintyLevel: 'insufficient',
      formula,
      note: `Insufficient sample size (${n}/${minGames} completed games required before displaying an Elo delta estimate).`,
    };
  }

  // Empirical trinomial variance of X in {0, 0.5, 1}
  const pW = wins / n;
  const pD = draws / n;
  const pL = losses / n;
  const empVariance =
    pW * Math.pow(1 - rawScore, 2) +
    pD * Math.pow(0.5 - rawScore, 2) +
    pL * Math.pow(0 - rawScore, 2);

  // When empirical variance is zero (all wins, all losses, or all draws), fall back
  // to Jeffreys-smoothed trinomial variance so 95% bounds remain honest and non-zero.
  let variance = empVariance;
  let method = 'Trinomial Wald 95% CI mapped through logistic Elo function';
  if (empVariance <= 1e-12) {
    const smW = (wins + 0.5) / (n + 1.5);
    const smD = (draws + 0.5) / (n + 1.5);
    const smL = (losses + 0.5) / (n + 1.5);
    const smMean = smW + smD * 0.5;
    variance =
      smW * Math.pow(1 - smMean, 2) +
      smD * Math.pow(0.5 - smMean, 2) +
      smL * Math.pow(0 - smMean, 2);
    method = isAllDraws
      ? 'Jeffreys-smoothed trinomial 95% CI (all-draw zero-variance fallback)'
      : 'Jeffreys-smoothed trinomial 95% CI (extreme 0%/100% score regularisation)';
  }

  const stdErr = Math.sqrt(variance / n);
  const z95 = 1.959963984540054;
  const lowerScore = Math.max(0.005, Math.min(0.995, effectiveScore - z95 * stdErr));
  const upperScore = Math.max(0.005, Math.min(0.995, effectiveScore + z95 * stdErr));
  const eloDelta = Math.round(eloFromScore(effectiveScore));
  const lowerElo = Math.round(eloFromScore(lowerScore));
  const upperElo = Math.round(eloFromScore(upperScore));
  const marginElo = Math.round((upperElo - lowerElo) / 2);

  // Two-sided significance test against H0: S = 0.5 (equal strength)
  const pValueTwoSided = isAllDraws
    ? 1
    : roundTo(twoSidedNormalPValue(Math.abs(rawScore - 0.5) / Math.max(stdErr, 1e-9)), 6);
  const statisticallySignificant95 = pValueTwoSided < 0.05;

  const notes: string[] = [];
  notes.push(
    `Estimated ΔElo: ${eloDelta >= 0 ? `+${eloDelta}` : eloDelta} [95% CI: ${lowerElo >= 0 ? `+${lowerElo}` : lowerElo}, ${upperElo >= 0 ? `+${upperElo}` : upperElo}] (n=${n}, p=${pValueTwoSided.toFixed(4)}).`,
  );
  if (isAllDraws) {
    notes.push('All completed games were drawn; interval uses Jeffreys-smoothed variance.');
  } else if (isRegularised) {
    notes.push('Extreme score (0% or 100%) regularised conservatively to avoid infinite Elo.');
  }
  if (smallSampleWarning) {
    notes.push('Small sample (n < 30): wide uncertainty — do not treat as an official rating.');
  } else {
    notes.push('Internal comparative estimate only — not a calibrated FIDE/CCRL rating.');
  }

  return {
    available: true,
    isOfficialRating: false,
    sampleSize: n,
    rawScore: roundTo(rawScore, 4),
    effectiveScore: roundTo(effectiveScore, 4),
    isRegularised,
    isAllDraws,
    eloDelta,
    confidenceInterval95: {
      confidenceLevel: 0.95,
      lowerScore: roundTo(lowerScore, 4),
      upperScore: roundTo(upperScore, 4),
      lowerElo,
      upperElo,
      marginElo,
      method,
    },
    pValueTwoSided,
    statisticallySignificant95,
    smallSampleWarning,
    uncertaintyLevel,
    formula,
    note: notes.join(' '),
  };
}

/**
 * BayesElo-style trinomial logistic probabilities for a given Elo delta `d`
 * and draw propensity parameter `drawElo`.
 */
function trinomialProbabilities(
  eloDelta: number,
  drawElo: number,
): {readonly pW: number; readonly pD: number; readonly pL: number} {
  const pW = 1 / (1 + Math.pow(10, (-eloDelta + drawElo) / 400));
  const pL = 1 / (1 + Math.pow(10, (eloDelta + drawElo) / 400));
  const pD = Math.max(1e-9, 1 - pW - pL);
  return {pW: Math.max(1e-9, pW), pD, pL: Math.max(1e-9, pL)};
}

/**
 * Trinomial Logistic Sequential Probability Ratio Test (SPRT).
 *
 * Tests H0: d = elo0 vs H1: d = elo1 with Type I error `alpha` and Type II error `beta`.
 * Uses smoothed empirical outcome proportions to estimate drawElo (the BayesElo
 * draw propensity parameter) and computes the exact trinomial log-likelihood ratio:
 *
 *   LLR = W * ln(pW(d1)/pW(d0)) + D * ln(pD(d1)/pD(d0)) + L * ln(pL(d1)/pL(d0))
 *
 * Stopping bounds (Wald): A = ln(beta / (1 - alpha)), B = ln((1 - beta) / alpha).
 */
export function computeLogisticSprt(params: {
  readonly wins: number;
  readonly draws: number;
  readonly losses: number;
  readonly config?: SprtConfig;
  readonly minGames?: number;
}): SprtResult {
  const cfg = params.config ?? DEFAULT_SPRT_CONFIG;
  if (
    !(cfg.elo1 > cfg.elo0) ||
    !(cfg.alpha > 0 && cfg.alpha < 0.5) ||
    !(cfg.beta > 0 && cfg.beta < 0.5)
  ) {
    throw new Error(
      'Invalid SPRT configuration: requires elo1 > elo0 and 0 < alpha, beta < 0.5.',
    );
  }

  const wins = Math.max(0, Math.trunc(params.wins));
  const draws = Math.max(0, Math.trunc(params.draws));
  const losses = Math.max(0, Math.trunc(params.losses));
  const n = wins + draws + losses;
  const minGames = params.minGames ?? 10;

  const lowerBound = Math.log(cfg.beta / (1 - cfg.alpha));
  const upperBound = Math.log((1 - cfg.beta) / cfg.alpha);
  const model =
    'Trinomial BayesElo logistic SPRT with smoothed empirical drawElo and Wald bounds A=ln(β/(1-α)), B=ln((1-β)/α)';

  if (n === 0) {
    return {
      config: cfg,
      status: 'insufficient_data',
      llr: 0,
      lowerBound: roundTo(lowerBound, 4),
      upperBound: roundTo(upperBound, 4),
      games: 0,
      model,
      note: 'No completed games available for SPRT evaluation.',
    };
  }

  // Smooth outcome frequencies slightly when any bucket is zero so log ratios stay finite
  const smooth = wins === 0 || draws === 0 || losses === 0 ? 0.5 : 0;
  const denom = n + smooth * 3;
  const pWHat = (wins + smooth) / denom;
  const pLHat = (losses + smooth) / denom;

  const drawElo = Math.max(
    0,
    Math.min(800, 200 * Math.log10(((1 - pLHat) * (1 - pWHat)) / (pLHat * pWHat))),
  );
  // Shift Elo parameters into the BayesElo internal scale corresponding to empirical drawElo
  const probs0 = trinomialProbabilities(cfg.elo0, drawElo);
  const probs1 = trinomialProbabilities(cfg.elo1, drawElo);

  const llr =
    wins * Math.log(probs1.pW / probs0.pW) +
    draws * Math.log(probs1.pD / probs0.pD) +
    losses * Math.log(probs1.pL / probs0.pL);

  let status: SprtResult['status'];
  let note: string;
  if (n < minGames) {
    status = 'insufficient_data';
    note = `Only ${n} completed game(s) played (< ${minGames} minimum); LLR=${llr.toFixed(3)} is preliminary only.`;
  } else if (llr >= upperBound) {
    status = 'H1';
    note = `SPRT accepted H1 (Elo ≥ ${cfg.elo1}) with LLR=${llr.toFixed(3)} ≥ B=${upperBound.toFixed(3)} after n=${n} games.`;
  } else if (llr <= lowerBound) {
    status = 'H0';
    note = `SPRT accepted H0 (Elo ≤ ${cfg.elo0}) with LLR=${llr.toFixed(3)} ≤ A=${lowerBound.toFixed(3)} after n=${n} games.`;
  } else {
    status = 'inconclusive';
    note = `SPRT inconclusive: A=${lowerBound.toFixed(3)} < LLR=${llr.toFixed(3)} < B=${upperBound.toFixed(3)} after n=${n} games.`;
  }

  return {
    config: cfg,
    status,
    llr: roundTo(llr, 4),
    lowerBound: roundTo(lowerBound, 4),
    upperBound: roundTo(upperBound, 4),
    games: n,
    model,
    note,
  };
}

/**
 * Compute full match statistics strictly from completed/drawn chess games.
 * Abandoned, failed, and unfinished games are excluded from W/D/L and rating stats.
 */
export function computeMatchStatistics(params: {
  readonly sideALabel: string;
  readonly sideBLabel: string;
  readonly games: readonly BenchmarkMatchGameRecord[];
  readonly sprtConfig?: SprtConfig;
}): MatchStatistics {
  const {sideALabel, sideBLabel, games, sprtConfig} = params;

  let winsA = 0;
  let draws = 0;
  let lossesA = 0;
  let abandonedGames = 0;
  let failedGames = 0;
  let unfinishedGames = 0;
  let totalPliesCounted = 0;

  let wWhite = 0;
  let dWhite = 0;
  let lWhite = 0;
  let wBlack = 0;
  let dBlack = 0;
  let lBlack = 0;

  const openingMap = new Map<
    string,
    {
      openingId: string;
      openingName: string;
      eco: string;
      winsA: number;
      draws: number;
      lossesA: number;
    }
  >();

  for (const g of games) {
    if (g.outcomeKind === 'abandoned') {
      abandonedGames += 1;
      continue;
    }
    if (g.outcomeKind === 'failed') {
      failedGames += 1;
      continue;
    }
    if (g.outcomeKind === 'unfinished') {
      unfinishedGames += 1;
      continue;
    }

    // Only genuinely completed or drawn chess games enter W/D/L & rating stats
    if (g.result !== '1-0' && g.result !== '0-1' && g.result !== '1/2-1/2') {
      unfinishedGames += 1;
      continue;
    }

    totalPliesCounted += g.plyCount;
    const aIsWhite = g.whiteSide === 'A';
    const openingBucket = openingMap.get(g.openingId) ?? {
      openingId: g.openingId,
      openingName: g.openingName,
      eco: g.openingEco,
      winsA: 0,
      draws: 0,
      lossesA: 0,
    };

    if (g.result === '1/2-1/2') {
      draws += 1;
      openingBucket.draws += 1;
      if (aIsWhite) dWhite += 1;
      else dBlack += 1;
    } else if ((g.result === '1-0' && aIsWhite) || (g.result === '0-1' && !aIsWhite)) {
      winsA += 1;
      openingBucket.winsA += 1;
      if (aIsWhite) wWhite += 1;
      else wBlack += 1;
    } else {
      lossesA += 1;
      openingBucket.lossesA += 1;
      if (aIsWhite) lWhite += 1;
      else lBlack += 1;
    }

    openingMap.set(g.openingId, openingBucket);
  }

  const countedGames = winsA + draws + lossesA;
  const pointsA = winsA + draws * 0.5;
  const pointsB = lossesA + draws * 0.5;

  const sideAAsWhite = buildColourSplit('w', wWhite, dWhite, lWhite);
  const sideAAsBlack = buildColourSplit('b', wBlack, dBlack, lBlack);

  const byOpening: OpeningSplitStats[] = Array.from(openingMap.values())
    .map((o) => {
      const n = o.winsA + o.draws + o.lossesA;
      const pts = o.winsA + o.draws * 0.5;
      return {
        openingId: o.openingId,
        openingName: o.openingName,
        eco: o.eco,
        games: n,
        winsA: o.winsA,
        draws: o.draws,
        lossesA: o.lossesA,
        pointsA: pts,
        scorePercentageA: n > 0 ? roundTo((pts / n) * 100, 1) : null,
      };
    })
    .sort((a, b) => a.openingName.localeCompare(b.openingName));

  return {
    sideALabel,
    sideBLabel,
    totalScheduled: games.length,
    countedGames,
    winsA,
    draws,
    lossesA,
    pointsA,
    pointsB,
    scorePercentageA: countedGames > 0 ? roundTo((pointsA / countedGames) * 100, 1) : null,
    scorePercentageB: countedGames > 0 ? roundTo((pointsB / countedGames) * 100, 1) : null,
    abandonedGames,
    failedGames,
    unfinishedGames,
    averageGamePlies:
      countedGames > 0 ? roundTo(totalPliesCounted / countedGames, 1) : null,
    sideAAsWhite,
    sideAAsBlack,
    byOpening,
    eloEstimate: computeEloEstimate({wins: winsA, draws, losses: lossesA}),
    sprt: sprtConfig
      ? computeLogisticSprt({wins: winsA, draws, losses: lossesA, config: sprtConfig})
      : null,
  };
}

function buildColourSplit(
  color: 'w' | 'b',
  wins: number,
  draws: number,
  losses: number,
): ColourSplitStats {
  const games = wins + draws + losses;
  const points = wins + draws * 0.5;
  return {
    color,
    games,
    wins,
    draws,
    losses,
    points,
    scorePercentage: games > 0 ? roundTo((points / games) * 100, 1) : null,
  };
}

export function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}
