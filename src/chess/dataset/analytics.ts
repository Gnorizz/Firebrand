/**
 * FIREBRAND — Dataset Analytics, Concentration Diagnostics & Non-Destructive Balancing (Phase H).
 *
 * Computes reproducible, evidence-backed analytics across historical eras,
 * time controls, tournament categories, players, openings, phases, game results,
 * and teacher/PGN evaluation coverage. Emits non-destructive `ProposedSamplingConfig`
 * recommendations without mutating or deleting source records, and never
 * fabricates missing tactical/positional classifications.
 */

import {PositionDeduplicator} from './deduplication';
import {StreamingSha256} from './sha256';
import {evaluateTeacherQualityBatch} from './teacherEvaluation';
import {
  DATASET_ANALYTICS_SCHEMA_VERSION,
  type BalancingTargetConfig,
  type ConcentrationMetrics,
  type DatasetAnalyticsReport,
  type EvaluationCoverageAnalytics,
  type ExtendedEventCategory,
  type ExtractedPositionRecord,
  type GamePhaseLabel,
  type GameResultOutcomeBucket,
  type HistoricalPeriodBucket,
  type ProposedSamplingConfig,
  type SourceRecordReconciliation,
  type SplitManifest,
  type TeacherEvaluationRecord,
  type TeacherQualityAssessment,
  type TimeControlCategory,
  type ValidatedGameRecord,
} from './types';

interface HistoricalFigureMatcher {
  readonly displayName: string;
  readonly patterns: readonly RegExp[];
}

const TRACKED_HISTORICAL_FIGURES: readonly HistoricalFigureMatcher[] = [
  {
    displayName: 'Wilhelm Steinitz',
    patterns: [/\bsteinitz,\s*w(?:ilhelm|\.)?\b/i, /\bwilhelm\s+steinitz\b/i, /^steinitz$/i],
  },
  {
    displayName: 'Emanuel Lasker',
    patterns: [/\blasker,\s*e(?:m(?:anuel)?|\.)?\b/i, /\bemanuel\s+lasker\b/i, /^lasker$/i],
  },
  {
    displayName: 'José Raúl Capablanca',
    patterns: [
      /\bcapablanca,\s*j(?:ose|\.)?/i,
      /\bjose\s*(?:raul\s*)?capablanca\b/i,
      /\bcapablanca\b/i,
    ],
  },
  {
    displayName: 'Alexander Alekhine',
    patterns: [/\balekhine,\s*a(?:lexander|\.)?\b/i, /\balexander\s+alekhine\b/i, /^alekhine$/i],
  },
  {
    displayName: 'Paul Morphy',
    patterns: [/\bmorphy,\s*p(?:aul|\.)?\b/i, /\bpaul\s+morphy\b/i, /^morphy$/i],
  },
  {
    displayName: 'Frank Marshall',
    patterns: [/\bmarshall,\s*f(?:rank|\.)?/i, /\bfrank\s+(?:james\s+)?marshall\b/i, /^marshall$/i],
  },
  {
    displayName: 'Mikhail Botvinnik',
    patterns: [/\bbotvinnik,\s*m(?:ikhail|\.)?\b/i, /\bmikhail\s+botvinnik\b/i, /^botvinnik$/i],
  },
  {
    displayName: 'Vasily Smyslov',
    patterns: [/\bsmyslov,\s*v(?:asily|\.)?\b/i, /\bvasily\s+smyslov\b/i, /^smyslov$/i],
  },
  {
    displayName: 'Mikhail Tal',
    patterns: [/\btal,\s*m(?:ikhail|\.)?\b/i, /\bmikhail\s+tal\b/i, /^tal$/i],
  },
  {
    displayName: 'Tigran Petrosian',
    patterns: [/\bpetrosian,\s*t(?:igran|\.)?\b/i, /\btigran\s+petrosian\b/i, /^petrosian$/i],
  },
  {
    displayName: 'Boris Spassky',
    patterns: [/\bspassky,\s*b(?:oris|\.)?\b/i, /\bboris\s+spassky\b/i, /^spassky$/i],
  },
  {
    displayName: 'Bobby Fischer',
    patterns: [
      /\bfischer,\s*(?:r(?:obert|\.)?|bobby)\b/i,
      /\brobert\s+(?:james\s+)?fischer\b/i,
      /\bbobby\s+fischer\b/i,
    ],
  },
  {
    displayName: 'Anatoly Karpov',
    patterns: [/\bkarpov,\s*a(?:natoly|\.)?\b/i, /\banatoly\s+karpov\b/i, /^karpov$/i],
  },
  {
    displayName: 'Garry Kasparov',
    patterns: [/\bkasparov,\s*g(?:arry|\.)?\b/i, /\bgarry\s+kasparov\b/i, /^kasparov$/i],
  },
  {
    displayName: 'Vladimir Kramnik',
    patterns: [/\bkramnik,\s*v(?:ladimir|\.)?\b/i, /\bvladimir\s+kramnik\b/i, /^kramnik$/i],
  },
  {
    displayName: 'Viswanathan Anand',
    patterns: [/\banand,\s*v(?:iswanathan|\.)?\b/i, /\bviswanathan\s+anand\b/i, /^anand$/i],
  },
  {
    displayName: 'Magnus Carlsen',
    patterns: [/\bcarlsen,\s*m(?:agnus|\.)?\b/i, /\bmagnus\s+carlsen\b/i, /^carlsen$/i],
  },
];

function stripDiacritics(input: string): string {
  return input.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function isMissingTag(val: string | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  return trimmed === '' || trimmed === '?' || trimmed === '????.??.??';
}

export function classifyExtendedEventCategory(
  game: ValidatedGameRecord,
): ExtendedEventCategory {
  if (game.metadata.eventTier === 'world_championship') {
    return 'world_championship';
  }
  if (game.metadata.eventTier === 'candidates') {
    return 'candidates';
  }
  if (game.metadata.eventTier === 'online_rated') {
    return 'online_event';
  }

  const eventLower = (game.metadata.event ?? '').trim().toLowerCase();
  const siteLower = (game.metadata.site ?? '').trim().toLowerCase();
  if (!eventLower || eventLower === '?') {
    if (siteLower.includes('lichess.org') || siteLower.includes('chess.com')) {
      return 'online_event';
    }
    return 'unknown';
  }

  if (
    /\b(olympiad|grand prix|grand swiss|world cup|tata steel|wijk aan zee|linares|sinquefield|zurich|london chess classic|norway chess|interzonal)\b/.test(
      eventLower,
    )
  ) {
    return 'major_international';
  }

  const minElo =
    game.metadata.whiteElo !== undefined && game.metadata.blackElo !== undefined
      ? Math.min(game.metadata.whiteElo, game.metadata.blackElo)
      : undefined;

  if (
    game.metadata.eventTier === 'international_tournament' ||
    /\b(international|open|super ?gm|invitational|masters)\b/.test(eventLower)
  ) {
    if (minElo !== undefined && minElo >= 2650) {
      return 'elite_tournament';
    }
    return 'major_international';
  }

  if (minElo !== undefined && minElo >= 2700) {
    return 'elite_tournament';
  }

  if (
    /\b(online|lichess|chess\.com|titled tuesday|arena)\b/.test(eventLower) ||
    siteLower.includes('lichess.org') ||
    siteLower.includes('chess.com')
  ) {
    return 'online_event';
  }

  return 'other_tournament';
}

function classifyResultBucket(result: ValidatedGameRecord['metadata']['result']): GameResultOutcomeBucket {
  switch (result) {
    case '1-0':
      return 'white_win';
    case '0-1':
      return 'black_win';
    case '1/2-1/2':
      return 'draw';
    case '*':
      return 'unfinished';
    default:
      return 'unknown';
  }
}

function deriveOpeningFamily(game: ValidatedGameRecord): string {
  if (!isMissingTag(game.metadata.opening)) {
    const base = game.metadata.opening!.split(':')[0]?.split(',')[0]?.trim();
    if (base) return base;
  }
  if (!isMissingTag(game.metadata.eco)) {
    const eco = game.metadata.eco!.trim().toUpperCase();
    return `ECO_${eco[0] ?? 'X'}`;
  }
  return 'Unknown';
}

export interface AnalyzeDatasetConfig {
  readonly datasetId: string;
  readonly datasetVersion: string;
  readonly sourceManifestSha256?: string;
  readonly topPlayersLimit?: number;
  readonly conflictCentipawnThreshold?: number;
}

export interface AnalyzeDatasetInput {
  readonly games: readonly ValidatedGameRecord[];
  readonly positions: readonly ExtractedPositionRecord[];
  readonly teacherEvaluations?: readonly TeacherEvaluationRecord[];
  readonly teacherAssessments?: readonly TeacherQualityAssessment[];
  readonly canonicalPositionCount?: number;
  readonly sourceReconciliation?: SourceRecordReconciliation;
  readonly splitManifest?: SplitManifest;
  readonly config: AnalyzeDatasetConfig;
}

export function analyzeDatasetComposition(
  input: AnalyzeDatasetInput,
): DatasetAnalyticsReport {
  const {games, positions, config} = input;
  const topPlayersLimit = Math.max(1, config.topPlayersLimit ?? 15);
  const teacherEvals = input.teacherEvaluations ?? [];

  const analysisConfigDigest = new StreamingSha256()
    .updateUtf8(
      JSON.stringify({
        datasetId: config.datasetId,
        datasetVersion: config.datasetVersion,
        sourceManifestSha256: config.sourceManifestSha256 ?? null,
        topPlayersLimit,
        conflictCentipawnThreshold: config.conflictCentipawnThreshold ?? 150,
      }),
    )
    .digestHex()
    .slice(0, 24);

  const historicalCoverage: Record<HistoricalPeriodBucket, number> = {
    pre_1950: 0,
    era_1950_1989: 0,
    era_1990_2009: 0,
    era_2010_plus: 0,
    unknown: 0,
  };

  const timeControlCoverage: Record<TimeControlCategory, number> = {
    classical: 0,
    rapid: 0,
    blitz: 0,
    bullet: 0,
    correspondence: 0,
    unknown: 0,
  };

  const tournamentCoverage: Record<ExtendedEventCategory, number> = {
    world_championship: 0,
    candidates: 0,
    major_international: 0,
    elite_tournament: 0,
    other_tournament: 0,
    online_event: 0,
    unknown: 0,
  };

  const phaseCoverage: Record<GamePhaseLabel, number> = {
    opening: 0,
    middlegame: 0,
    endgame: 0,
    transitional_uncertain: 0,
  };

  const resultCoverage: Record<GameResultOutcomeBucket, number> = {
    white_win: 0,
    black_win: 0,
    draw: 0,
    unfinished: 0,
    unknown: 0,
  };

  const playerCounts = new Map<string, number>();
  const tournamentCounts = new Map<string, number>();
  const ecoDistribution: Record<string, number> = {};
  const openingFamilyDistribution: Record<string, number> = {};
  const historicalFiguresRepresentation: Record<string, number> = {};
  for (const fig of TRACKED_HISTORICAL_FIGURES) {
    historicalFiguresRepresentation[fig.displayName] = 0;
  }

  let gamesWithUnknownWhiteOrBlack = 0;
  let gamesWithUnknownEco = 0;
  let missingWhiteElo = 0;
  let missingBlackElo = 0;
  let missingDate = 0;
  let missingTimeControl = 0;
  let missingEvent = 0;

  // Map positions that have PGN `[%eval ...]` comments directly on their parent game move
  const pgnAnnotatedPosKeys = new Set<string>();
  const gamesById = new Map<string, ValidatedGameRecord>();

  const gameLengthHistogram: Record<string, number> = {
    '0_19': 0,
    '20_39': 0,
    '40_59': 0,
    '60_79': 0,
    '80_99': 0,
    '100_149': 0,
    '150_plus': 0,
  };

  for (const game of games) {
    gamesById.set(game.gameId, game);
    historicalCoverage[game.metadata.historicalPeriod] += 1;
    timeControlCoverage[game.metadata.timeControlCategory] += 1;
    tournamentCoverage[classifyExtendedEventCategory(game)] += 1;
    resultCoverage[classifyResultBucket(game.metadata.result)] += 1;
    const mc = game.moveCount;
    if (mc < 20) gameLengthHistogram['0_19'] += 1;
    else if (mc < 40) gameLengthHistogram['20_39'] += 1;
    else if (mc < 60) gameLengthHistogram['40_59'] += 1;
    else if (mc < 80) gameLengthHistogram['60_79'] += 1;
    else if (mc < 100) gameLengthHistogram['80_99'] += 1;
    else if (mc < 150) gameLengthHistogram['100_149'] += 1;
    else gameLengthHistogram['150_plus'] += 1;

    const wRaw = game.metadata.white;
    const bRaw = game.metadata.black;
    if (isMissingTag(wRaw) || isMissingTag(bRaw)) {
      gamesWithUnknownWhiteOrBlack += 1;
    }

    const matchedFiguresInGame = new Set<string>();
    for (const pRaw of [wRaw, bRaw]) {
      if (!isMissingTag(pRaw)) {
        const clean = pRaw!.trim();
        playerCounts.set(clean, (playerCounts.get(clean) ?? 0) + 1);
        const normalizedAscii = stripDiacritics(clean);
        for (const fig of TRACKED_HISTORICAL_FIGURES) {
          if (fig.patterns.some((re) => re.test(normalizedAscii))) {
            matchedFiguresInGame.add(fig.displayName);
          }
        }
      }
    }
    for (const figName of matchedFiguresInGame) {
      historicalFiguresRepresentation[figName] += 1;
    }

    if (isMissingTag(game.metadata.event)) {
      missingEvent += 1;
    } else {
      const ev = game.metadata.event!.trim();
      tournamentCounts.set(ev, (tournamentCounts.get(ev) ?? 0) + 1);
    }

    if (isMissingTag(game.metadata.eco)) {
      gamesWithUnknownEco += 1;
    } else {
      const eco = game.metadata.eco!.trim().toUpperCase();
      ecoDistribution[eco] = (ecoDistribution[eco] ?? 0) + 1;
    }

    const family = deriveOpeningFamily(game);
    openingFamilyDistribution[family] = (openingFamilyDistribution[family] ?? 0) + 1;

    if (game.metadata.whiteElo === undefined) missingWhiteElo += 1;
    if (game.metadata.blackElo === undefined) missingBlackElo += 1;
    if (isMissingTag(game.metadata.date) && isMissingTag(game.metadata.utcDate)) {
      missingDate += 1;
    }
    if (game.metadata.timeControlCategory === 'unknown') {
      missingTimeControl += 1;
    }

    for (const step of game.moves) {
      if (step.evalComment) {
        pgnAnnotatedPosKeys.add(`${game.gameId}@p${step.ply}`);
      }
    }
  }

  // Track unique canonical positions if caller did not pre-pass canonical count
  const posDup = new PositionDeduplicator(gamesById);
  const canonicalCountByKey = new Map<string, number>();
  const observableFeatureCounts: Record<string, number> = {
    positionsWithObservableFeatures: 0,
    inCheck: 0,
    isDoubleCheck: 0,
    forcedSingleReply: 0,
    isCheckmate: 0,
    isStalemate: 0,
    hasWhitePassedPawn: 0,
    hasBlackPassedPawn: 0,
    hasOpenFile: 0,
    whiteBishopPair: 0,
    blackBishopPair: 0,
    isOppositeColouredBishops: 0,
    isPawnEndgame: 0,
    isRookEndgame: 0,
  };

  for (const pos of positions) {
    phaseCoverage[pos.phase] += 1;
    if (pos.observableFeatures) {
      const f = pos.observableFeatures;
      observableFeatureCounts.positionsWithObservableFeatures += 1;
      if (f.inCheck) observableFeatureCounts.inCheck += 1;
      if (f.isDoubleCheck) observableFeatureCounts.isDoubleCheck += 1;
      if (f.forcedSingleReply) observableFeatureCounts.forcedSingleReply += 1;
      if (f.isCheckmate) observableFeatureCounts.isCheckmate += 1;
      if (f.isStalemate) observableFeatureCounts.isStalemate += 1;
      if (f.whitePassedPawns > 0) observableFeatureCounts.hasWhitePassedPawn += 1;
      if (f.blackPassedPawns > 0) observableFeatureCounts.hasBlackPassedPawn += 1;
      if (f.openFiles > 0) observableFeatureCounts.hasOpenFile += 1;
      if (f.whiteBishopPair) observableFeatureCounts.whiteBishopPair += 1;
      if (f.blackBishopPair) observableFeatureCounts.blackBishopPair += 1;
      if (f.isOppositeColouredBishops) observableFeatureCounts.isOppositeColouredBishops += 1;
      if (f.isPawnEndgame) observableFeatureCounts.isPawnEndgame += 1;
      if (f.isRookEndgame) observableFeatureCounts.isRookEndgame += 1;
    }
    if (input.canonicalPositionCount === undefined) {
      const cKey = posDup.addPosition(pos, pos.gameId);
      canonicalCountByKey.set(cKey, (canonicalCountByKey.get(cKey) ?? 0) + 1);
    }
  }

  const uniqueCanonicalPositions =
    input.canonicalPositionCount ?? posDup.getSummaryStats().canonicalPositions;

  // Evaluation coverage & depth / conflict / mate stats
  const assessments =
    input.teacherAssessments ??
    evaluateTeacherQualityBatch(teacherEvals, {
      conflictCentipawnThreshold: config.conflictCentipawnThreshold ?? 150,
    }).assessments;

  const validTeacherPositionIds = new Set<string>();
  const failedTeacherIds = new Set<string>();
  const conflictingEvalIds = new Set<string>();
  const depthHistogram: Record<string, number> = {};
  let validDepthSum = 0;
  let validDepthCount = 0;
  let mateEvaluations = 0;
  let positiveMateEvaluations = 0;
  let negativeMateEvaluations = 0;

  for (const a of assessments) {
    if (a.conflictingEvaluationIds.length > 0) {
      conflictingEvalIds.add(a.evaluationId);
    }
    const r = a.record;
    if (r.status === 'valid' && r.whiteScore) {
      validTeacherPositionIds.add(r.datasetPositionId);
      const dKey = String(r.depth);
      depthHistogram[dKey] = (depthHistogram[dKey] ?? 0) + 1;
      validDepthSum += r.depth;
      validDepthCount += 1;

      if (r.whiteScore.type === 'mate') {
        mateEvaluations += 1;
        if (r.whiteScore.whiteRelativeMateInMoves > 0) {
          positiveMateEvaluations += 1;
        } else if (r.whiteScore.whiteRelativeMateInMoves < 0) {
          negativeMateEvaluations += 1;
        }
      }
    } else {
      failedTeacherIds.add(r.evaluationId);
    }
  }

  let teacherLabelledPositions = 0;
  let pgnAnnotatedPositions = 0;
  let bothTeacherAndPgnPositions = 0;
  let unlabelledPositions = 0;

  for (const pos of positions) {
    const hasTeacher = validTeacherPositionIds.has(pos.positionId);
    const hasPgn = pgnAnnotatedPosKeys.has(pos.positionId);
    if (hasTeacher) teacherLabelledPositions += 1;
    if (hasPgn) pgnAnnotatedPositions += 1;
    if (hasTeacher && hasPgn) bothTeacherAndPgnPositions += 1;
    if (!hasTeacher && !hasPgn) unlabelledPositions += 1;
  }

  const evaluationCoverage: EvaluationCoverageAnalytics = {
    totalPositions: positions.length,
    teacherLabelledPositions,
    pgnAnnotatedPositions,
    bothTeacherAndPgnPositions,
    unlabelledPositions,
    failedTeacherEvaluations: failedTeacherIds.size,
    conflictingTeacherEvaluations: conflictingEvalIds.size,
    mateEvaluations,
    positiveMateEvaluations,
    negativeMateEvaluations,
    depthHistogram,
    meanTeacherDepth:
      validDepthCount > 0 ? Number((validDepthSum / validDepthCount).toFixed(2)) : null,
  };

  // Player & concentration metrics
  const totalPlayerSlots = Array.from(playerCounts.values()).reduce((a, b) => a + b, 0);
  const sortedPlayers = Array.from(playerCounts.entries()).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );

  const topPlayers = sortedPlayers.slice(0, topPlayersLimit).map(([player, gCount]) => ({
    player,
    games: gCount,
    share: games.length > 0 ? Number((gCount / games.length).toFixed(4)) : 0,
  }));

  const sumTopN = (n: number) =>
    sortedPlayers.slice(0, n).reduce((acc, [, c]) => acc + c, 0);

  let hhi = 0;
  if (totalPlayerSlots > 0) {
    for (const [, count] of sortedPlayers) {
      const s = count / totalPlayerSlots;
      hhi += s * s;
    }
  }

  const maxTournamentCount = Array.from(tournamentCounts.values()).reduce(
    (m, c) => Math.max(m, c),
    0,
  );
  const maxEcoCount = Object.values(ecoDistribution).reduce(
    (m, c) => Math.max(m, c),
    0,
  );
  const maxCanonicalPosCount = Array.from(canonicalCountByKey.values()).reduce(
    (m, c) => Math.max(m, c),
    0,
  );

  const concentration: ConcentrationMetrics = {
    topPlayerShare:
      totalPlayerSlots > 0 ? Number((sumTopN(1) / totalPlayerSlots).toFixed(4)) : 0,
    top5PlayersShare:
      totalPlayerSlots > 0 ? Number((sumTopN(5) / totalPlayerSlots).toFixed(4)) : 0,
    top10PlayersShare:
      totalPlayerSlots > 0 ? Number((sumTopN(10) / totalPlayerSlots).toFixed(4)) : 0,
    playerHerfindahlIndex: Number(hhi.toFixed(6)),
    topTournamentShare:
      games.length > 0 ? Number((maxTournamentCount / games.length).toFixed(4)) : 0,
    topEcoShare: games.length > 0 ? Number((maxEcoCount / games.length).toFixed(4)) : 0,
    maxCanonicalPositionShare:
      positions.length > 0 ? Number((maxCanonicalPosCount / positions.length).toFixed(4)) : 0,
  };

  // Dominance & Gap Warnings (measurable & honest)
  const biasWarnings: string[] = [];
  if (games.length > 0) {
    const speedCount =
      timeControlCoverage.blitz + timeControlCoverage.bullet + timeControlCoverage.rapid;
    const speedPct = (speedCount / games.length) * 100;
    if (speedPct > 60) {
      biasWarnings.push(
        `Speed-chess dominance: ${speedPct.toFixed(1)}% of games (${speedCount}/${games.length}) are blitz, bullet, or rapid.`,
      );
    }
    if (timeControlCoverage.classical === 0) {
      biasWarnings.push('Classical OTB coverage gap: 0 classical time-control games represented.');
    }
    if (historicalCoverage.pre_1950 === 0) {
      biasWarnings.push('Historical era gap: 0 pre-1950 games represented.');
    }
    if (historicalCoverage.era_1950_1989 === 0) {
      biasWarnings.push('Historical era gap: 0 games from 1950–1989 represented.');
    }
    if (sortedPlayers.length > 0 && concentration.topPlayerShare > 0.25 && games.length >= 4) {
      biasWarnings.push(
        `Single-player concentration: "${sortedPlayers[0][0]}" accounts for ${(concentration.topPlayerShare * 100).toFixed(1)}% of player appearances.`,
      );
    }
    if (concentration.topEcoShare > 0.3 && games.length >= 4) {
      biasWarnings.push(
        `Opening concentration: top ECO code covers ${(concentration.topEcoShare * 100).toFixed(1)}% of games.`,
      );
    }
    const onlinePct = (tournamentCoverage.online_event / games.length) * 100;
    if (onlinePct > 50) {
      biasWarnings.push(
        `Modern online-event dominance: ${onlinePct.toFixed(1)}% of games (${tournamentCoverage.online_event}/${games.length}) originate from online events.`,
      );
    }
    const modernEraPct = (historicalCoverage.era_2010_plus / games.length) * 100;
    if (modernEraPct > 70) {
      biasWarnings.push(
        `Historical era skew: ${modernEraPct.toFixed(1)}% of games (${historicalCoverage.era_2010_plus}/${games.length}) are from 2010+.`,
      );
    }
    const missingEloPct = (missingWhiteElo / games.length) * 100;
    if (missingEloPct > 20) {
      biasWarnings.push(
        `Missing metadata: ${missingEloPct.toFixed(1)}% of games (${missingWhiteElo}/${games.length}) omit WhiteElo rating.`,
      );
    }
    const missingTcPct = (missingTimeControl / games.length) * 100;
    if (missingTcPct > 20) {
      biasWarnings.push(
        `Missing metadata: ${missingTcPct.toFixed(1)}% of games (${missingTimeControl}/${games.length}) lack parseable TimeControl headers (kept honestly unknown).`,
      );
    }
  }
  if (positions.length > 0) {
    if (teacherLabelledPositions === 0) {
      biasWarnings.push(
        'Teacher label coverage is 0%: no verified external/UCI teacher evaluations attached to extracted positions.',
      );
    } else if (teacherLabelledPositions / positions.length < 0.05) {
      biasWarnings.push(
        `Teacher label sparsity: only ${((teacherLabelledPositions / positions.length) * 100).toFixed(2)}% (${teacherLabelledPositions}/${positions.length}) of extracted positions carry valid teacher evaluations.`,
      );
    }
    if (phaseCoverage.endgame === 0) {
      biasWarnings.push('Phase coverage gap: 0 endgame positions represented.');
    } else if (phaseCoverage.endgame / positions.length < 0.1) {
      biasWarnings.push(
        `Endgame under-representation: ${((phaseCoverage.endgame / positions.length) * 100).toFixed(2)}% (${phaseCoverage.endgame}/${positions.length}) of extracted positions are classified as endgame (<10% target threshold).`,
      );
    }
    biasWarnings.push(
      `Tactical/positional narrative classification remains honestly unknown_unclassified for all ${positions.length} position(s); ${observableFeatureCounts.positionsWithObservableFeatures} position(s) include deterministic observable board-state geometry flags.`,
    );
  }
  if (input.splitManifest) {
    const crossPos = input.splitManifest.leakageCheck.canonicalPositionsCrossingSplits;
    if (crossPos > 0) {
      biasWarnings.push(
        `Cross-split position overlap: ${crossPos} canonical position(s) appear across splits via independent games/transpositions (strictIsolationApplied=${String(Boolean(input.splitManifest.leakageCheck.strictIsolationApplied))}).`,
      );
    }
  }
  if (input.sourceReconciliation && !input.sourceReconciliation.balanced) {
    biasWarnings.push(
      `Source record reconciliation imbalance detected: parsed=${input.sourceReconciliation.totalParsedEvents}, accepted=${input.sourceReconciliation.acceptedValidGames}, filterRejected=${input.sourceReconciliation.filterRejectedValidGames}, illegal=${input.sourceReconciliation.illegalMoveGames}, malformed=${input.sourceReconciliation.malformedRecords}.`,
    );
  }

  const modernPlayerShare =
    games.length > 0
      ? Number((historicalCoverage.era_2010_plus / games.length).toFixed(4))
      : 0;

  return {
    schemaVersion: DATASET_ANALYTICS_SCHEMA_VERSION,
    datasetId: config.datasetId,
    datasetVersion: config.datasetVersion,
    sourceManifestSha256: config.sourceManifestSha256,
    analysisConfigDigest,
    generatedAt: new Date().toISOString(),
    totalGames: games.length,
    totalPositions: positions.length,
    uniqueCanonicalPositions,
    historicalCoverage,
    timeControlCoverage,
    tournamentCoverage,
    phaseCoverage,
    resultCoverage,
    strategicTacticalCounts: {
      unknown_unclassified: positions.length,
      verifiedSourceAnnotated: 0,
      modelPredictedSeparated: 0,
    },
    uniquePlayers: playerCounts.size,
    gamesWithUnknownWhiteOrBlack,
    historicalFiguresRepresentation,
    modernPlayerShare,
    topPlayers,
    uniqueEcos: Object.keys(ecoDistribution).length,
    gamesWithUnknownEco,
    ecoDistribution,
    openingFamilyDistribution,
    evaluationCoverage,
    concentration,
    observableFeatureCounts,
    gameLengthHistogram,
    ...(input.sourceReconciliation ? {sourceReconciliation: input.sourceReconciliation} : {}),
    ...(input.splitManifest
      ? {
          splitLeakageSummary: {
            strategy: input.splitManifest.splitAlgorithm,
            strictIsolationApplied: Boolean(input.splitManifest.leakageCheck.strictIsolationApplied),
            canonicalPositionsCrossingSplits:
              input.splitManifest.leakageCheck.canonicalPositionsCrossingSplits,
            strictPositionExclusionsCount:
              input.splitManifest.leakageCheck.strictPositionExclusionsCount,
            sharedGameLineageAcrossSplits:
              input.splitManifest.leakageCheck.sharedGameLineageAcrossSplits,
          },
        }
      : {}),
    biasWarnings,
    missingMetadataSummary: {
      missingWhiteOrBlack: gamesWithUnknownWhiteOrBlack,
      missingWhiteElo,
      missingBlackElo,
      missingDate,
      missingTimeControl,
      missingEvent,
      missingEco: gamesWithUnknownEco,
    },
  };
}

function computeTargetMultipliers<K extends string>(
  counts: Readonly<Record<K, number>>,
  targets: Partial<Record<K, number>> | undefined,
  total: number,
  missingWarnings: string[],
  dimensionLabel: string,
): Record<K, number> {
  const out = {} as Record<K, number>;
  const keys = Object.keys(counts) as K[];

  if (!targets || total <= 0) {
    for (const k of keys) out[k] = 1;
    return out;
  }

  for (const k of keys) {
    const targetShare = targets[k];
    if (targetShare === undefined) {
      out[k] = 1;
      continue;
    }
    const currentShare = counts[k] / total;
    if (currentShare === 0) {
      out[k] = 0;
      if (targetShare > 0) {
        missingWarnings.push(
          `Requested ${(targetShare * 100).toFixed(1)}% share for ${dimensionLabel} "${k}", which has 0 records in source dataset; cannot invent missing ${dimensionLabel} data via sampling multipliers.`,
        );
      }
      continue;
    }
    // Cap deterministic multiplier cleanly between 0.05 and 4.0 to warn against extreme oversampling
    const rawRatio = targetShare / currentShare;
    if (rawRatio > 4) {
      missingWarnings.push(
        `Multiplier for ${dimensionLabel} "${k}" clamped from ${rawRatio.toFixed(2)}x to 4.00x to limit heavy duplicate memorisation.`,
      );
    }
    out[k] = Number(Math.max(0.05, Math.min(4.0, rawRatio)).toFixed(4));
  }
  return out;
}

export function proposeSamplingPlan(
  report: DatasetAnalyticsReport,
  targets: BalancingTargetConfig,
): ProposedSamplingConfig {
  const warnings: string[] = [];
  const explanations: string[] = [];

  const eraMultipliers = computeTargetMultipliers(
    report.historicalCoverage,
    targets.targetPeriodShares,
    report.totalGames,
    warnings,
    'historical era',
  );
  const timeControlMultipliers = computeTargetMultipliers(
    report.timeControlCoverage,
    targets.targetTimeControlShares,
    report.totalGames,
    warnings,
    'time control',
  );
  const phaseMultipliers = computeTargetMultipliers(
    report.phaseCoverage,
    targets.targetPhaseShares,
    report.totalPositions,
    warnings,
    'game phase',
  );

  const cappedPlayers: string[] = [];
  if (targets.maxGamesPerPlayer !== undefined && report.totalGames > 0) {
    for (const p of report.topPlayers) {
      if (p.games > targets.maxGamesPerPlayer) {
        cappedPlayers.push(p.player);
      }
    }
    if (cappedPlayers.length > 0) {
      explanations.push(
        `Capping ${cappedPlayers.length} over-represented player(s) at ${targets.maxGamesPerPlayer} game(s) each to lower player HHI (${report.concentration.playerHerfindahlIndex.toFixed(4)}).`,
      );
    }
  }

  const cappedEcoFamilies: string[] = [];
  if (targets.maxPositionsPerEcoFamily !== undefined && report.totalGames > 0 && report.totalPositions > 0) {
    const avgPosPerGame = report.totalPositions / report.totalGames;
    for (const [family, gCount] of Object.entries(report.openingFamilyDistribution)) {
      if (gCount * avgPosPerGame > targets.maxPositionsPerEcoFamily) {
        cappedEcoFamilies.push(family);
      }
    }
    if (cappedEcoFamilies.length > 0) {
      explanations.push(
        `Capping ${cappedEcoFamilies.length} opening family bucket(s) at <=${targets.maxPositionsPerEcoFamily} estimated positions each.`,
      );
    }
  }

  // Estimate resulting positions by applying phase multipliers & optional targetTotalPositions
  let estimatedPositions = 0;
  if (report.totalPositions > 0) {
    for (const [phase, count] of Object.entries(report.phaseCoverage) as [GamePhaseLabel, number][]) {
      estimatedPositions += count * phaseMultipliers[phase];
    }
    // Incorporate time-control reweighting scaling conservatively
    if (targets.targetTimeControlShares && report.totalGames > 0) {
      let tcScale = 0;
      for (const [tc, count] of Object.entries(report.timeControlCoverage) as [
        TimeControlCategory,
        number,
      ][]) {
        tcScale += (count / report.totalGames) * timeControlMultipliers[tc];
      }
      estimatedPositions *= tcScale;
    }
    if (targets.targetTotalPositions !== undefined && targets.targetTotalPositions > 0) {
      estimatedPositions = Math.min(estimatedPositions, targets.targetTotalPositions);
    }
  }

  const roundedEstimate = Math.max(0, Math.round(estimatedPositions));
  const retention =
    report.totalPositions > 0
      ? Number((roundedEstimate / report.totalPositions).toFixed(4))
      : 0;

  explanations.push(
    'Sampling proposal is strictly non-destructive: source games, positions, and teacher evaluations remain unaltered until explicitly exported with this config.',
  );

  return {
    schemaVersion: 1,
    sourceDatasetId: report.datasetId,
    sourceDatasetVersion: report.datasetVersion,
    nonDestructive: true,
    applied: false,
    targets,
    eraMultipliers,
    timeControlMultipliers,
    phaseMultipliers,
    cappedPlayers,
    cappedEcoFamilies,
    estimatedResultingPositions: roundedEstimate,
    estimatedRetentionRatio: retention,
    explanations,
    warnings,
  };
}

export function exportAnalyticsToJson(report: DatasetAnalyticsReport): string {
  return JSON.stringify(report, null, 2);
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportAnalyticsToCsv(report: DatasetAnalyticsReport): string {
  const rows: string[] = [
    ['datasetId', 'datasetVersion', 'sourceManifestSha256', 'analysisConfigDigest', 'category', 'metric', 'value']
      .map(escapeCsvCell)
      .join(','),
  ];

  const pushRow = (category: string, metric: string, value: string | number | null) => {
    rows.push(
      [
        report.datasetId,
        report.datasetVersion,
        report.sourceManifestSha256 ?? '',
        report.analysisConfigDigest,
        category,
        metric,
        value,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
  };

  pushRow('totals', 'totalGames', report.totalGames);
  pushRow('totals', 'totalPositions', report.totalPositions);
  pushRow('totals', 'uniqueCanonicalPositions', report.uniqueCanonicalPositions);
  pushRow('totals', 'uniquePlayers', report.uniquePlayers);
  pushRow('totals', 'uniqueEcos', report.uniqueEcos);
  pushRow('totals', 'modernPlayerShare', report.modernPlayerShare);

  for (const [k, v] of Object.entries(report.historicalCoverage)) {
    pushRow('historicalCoverage', k, v);
  }
  for (const [k, v] of Object.entries(report.timeControlCoverage)) {
    pushRow('timeControlCoverage', k, v);
  }
  for (const [k, v] of Object.entries(report.tournamentCoverage)) {
    pushRow('tournamentCoverage', k, v);
  }
  for (const [k, v] of Object.entries(report.phaseCoverage)) {
    pushRow('phaseCoverage', k, v);
  }
  for (const [k, v] of Object.entries(report.resultCoverage)) {
    pushRow('resultCoverage', k, v);
  }
  for (const [k, v] of Object.entries(report.historicalFiguresRepresentation)) {
    pushRow('historicalFigure', k, v);
  }
  pushRow('evaluationCoverage', 'teacherLabelledPositions', report.evaluationCoverage.teacherLabelledPositions);
  pushRow('evaluationCoverage', 'pgnAnnotatedPositions', report.evaluationCoverage.pgnAnnotatedPositions);
  pushRow('evaluationCoverage', 'bothTeacherAndPgnPositions', report.evaluationCoverage.bothTeacherAndPgnPositions);
  pushRow('evaluationCoverage', 'unlabelledPositions', report.evaluationCoverage.unlabelledPositions);
  pushRow('evaluationCoverage', 'failedTeacherEvaluations', report.evaluationCoverage.failedTeacherEvaluations);
  pushRow('evaluationCoverage', 'conflictingTeacherEvaluations', report.evaluationCoverage.conflictingTeacherEvaluations);
  pushRow('evaluationCoverage', 'mateEvaluations', report.evaluationCoverage.mateEvaluations);
  pushRow('evaluationCoverage', 'meanTeacherDepth', report.evaluationCoverage.meanTeacherDepth);
  pushRow('concentration', 'topPlayerShare', report.concentration.topPlayerShare);
  pushRow('concentration', 'playerHerfindahlIndex', report.concentration.playerHerfindahlIndex);
  pushRow('concentration', 'topEcoShare', report.concentration.topEcoShare);

  return rows.join('\n') + '\n';
}

export function exportAnalyticsToSummaryMarkdown(
  report: DatasetAnalyticsReport,
  proposal?: ProposedSamplingConfig,
): string {
  const lines: string[] = [
    `# Dataset Analytics Summary — ${report.datasetId} (v${report.datasetVersion})`,
    '',
    `- **Schema Version**: ${report.schemaVersion}`,
    `- **Source Manifest SHA-256**: ${report.sourceManifestSha256 ?? 'not attached'}`,
    `- **Analysis Config Digest**: ${report.analysisConfigDigest}`,
    `- **Generated At**: ${report.generatedAt}`,
    '',
    '## Corpus Totals',
    `- Games: ${report.totalGames}`,
    `- Extracted Positions: ${report.totalPositions}`,
    `- Unique Canonical Positions: ${report.uniqueCanonicalPositions}`,
    `- Unique Players: ${report.uniquePlayers} (unknown player games: ${report.gamesWithUnknownWhiteOrBlack})`,
    `- Unique ECO Codes: ${report.uniqueEcos} (unknown ECO games: ${report.gamesWithUnknownEco})`,
    '',
    '## Evaluation Coverage',
    `- Teacher-labelled positions: ${report.evaluationCoverage.teacherLabelledPositions}`,
    `- PGN \`[%eval]\` annotated positions: ${report.evaluationCoverage.pgnAnnotatedPositions}`,
    `- Overlap (both teacher & PGN): ${report.evaluationCoverage.bothTeacherAndPgnPositions}`,
    `- Unlabelled positions: ${report.evaluationCoverage.unlabelledPositions}`,
    `- Failed teacher evals: ${report.evaluationCoverage.failedTeacherEvaluations}`,
    `- Conflicting teacher evals: ${report.evaluationCoverage.conflictingTeacherEvaluations}`,
    `- Mean teacher depth: ${report.evaluationCoverage.meanTeacherDepth ?? 'N/A'}`,
    '',
    '## Concentration & Dominance Diagnostics',
    `- Top-1 player share: ${(report.concentration.topPlayerShare * 100).toFixed(2)}%`,
    `- Top-5 players share: ${(report.concentration.top5PlayersShare * 100).toFixed(2)}%`,
    `- Player HHI: ${report.concentration.playerHerfindahlIndex}`,
    `- Top tournament share: ${(report.concentration.topTournamentShare * 100).toFixed(2)}%`,
    `- Top ECO share: ${(report.concentration.topEcoShare * 100).toFixed(2)}%`,
  ];

  if (report.biasWarnings.length > 0) {
    lines.push('', '## Dominance & Coverage Warnings');
    for (const w of report.biasWarnings) {
      lines.push(`- ${w}`);
    }
  }

  if (proposal) {
    lines.push(
      '',
      '## Non-Destructive Balancing Proposal',
      `- Non-destructive / Applied: ${String(proposal.nonDestructive)} / ${String(proposal.applied)}`,
      `- Estimated resulting positions: ${proposal.estimatedResultingPositions} (retention ratio: ${proposal.estimatedRetentionRatio})`,
    );
    for (const e of proposal.explanations) {
      lines.push(`- ${e}`);
    }
    for (const w of proposal.warnings) {
      lines.push(`- Warning: ${w}`);
    }
  }

  return lines.join('\n') + '\n';
}
