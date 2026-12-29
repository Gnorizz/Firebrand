import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {afterEach, describe, expect, it} from 'vitest';
import {
  analyzeDatasetComposition,
  analyzeTeacherConsistency,
  buildNonDestructiveMetadataEnrichment,
  buildTrainingExamples,
  createSourceRecordFromTemplate,
  evaluateTrainingReadiness,
  extractPositionsFromGame,
  openBoundedDecompressedStream,
  parseAuthoritativeProseTimeControl,
  resolveResourceLimits,
  selectMultiStratifiedPositions,
  selectStabilityOverlapSubset,
  splitDatasetLeakageProof,
  streamPgnGames,
  validateStreamingPgnEvent,
  type TeacherEvaluationRecord,
} from '../../src/chess/dataset';
import {
  createNodeZlibZstdAdapter,
  probeNodeZlibZstd,
  probeZstdCliBinary,
} from '../../src/chess/dataset/node';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(d, {recursive: true, force: true});
  }
});

async function validatePgn(pgn: string) {
  const bytes = new TextEncoder().encode(pgn);
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes);
      c.close();
    },
  });
  const source = createSourceRecordFromTemplate('lichess_standard_games', {
    sourceId: 'test_src',
    retrievedAt: '2026-12-29T00:00:00Z',
    originalFilename: 'test.pgn',
    compression: 'none',
    contentFormat: 'pgn',
    compressedBytes: bytes.byteLength,
    sha256: 'a'.repeat(64),
  });
  const out = [];
  for await (const ev of streamPgnGames(stream, {sourceId: 'test_src', includeRawPgn: false})) {
    out.push(validateStreamingPgnEvent(ev, source));
  }
  return out;
}

const SAMPLE_PGNS = [
  `[Event "World Championship 1st"]\n[Site "USA"]\n[Date "1886.??.??"]\n[Round "1"]\n[White "Zukertort, Johannes"]\n[Black "Steinitz, Wilhelm"]\n[Result "0-1"]\n[ECO "D11"]\n\n1. d4 d5 2. c4 c6 3. e3 Bf5 4. Nc3 e6 5. Nf3 Nd7 6. Bd3 Bxd3 7. Qxd3 f5 8. O-O Ngf6 0-1`,
  `[Event "FIDE Candidates Tournament 2026"]\n[Site "Paphos, Cyprus"]\n[Date "2026.03.21"]\n[Round "1.1"]\n[White "Caruana, Fabiano"]\n[Black "Nakamura, Hikaru"]\n[WhiteElo "2795"]\n[BlackElo "2810"]\n[WhiteFideId "2020009"]\n[BlackFideId "2016192"]\n[WhiteTitle "GM"]\n[BlackTitle "GM"]\n[TimeControl "120 minutes for the first 40 moves, followed by 30 minutes for the rest of the game with an increment of 30 seconds per move starting from move 41."]\n[Result "1-0"]\n[ECO "A13"]\n\n1. c4 e6 2. Nf3 d5 3. g3 Nf6 4. Bg2 Be7 5. O-O O-O 6. b3 c5 7. Bb2 Nc6 8. e3 d4 1-0`,
  `[Event "FIDE Women’s Candidates Tournament 2026"]\n[Site "Paphos, Cyprus"]\n[Date "2026.03.23"]\n[Round "1.4"]\n[White "Divya Deshmukh"]\n[Black "Muzychuk, Anna"]\n[WhiteElo "2497"]\n[BlackElo "2522"]\n[WhiteFideId "35006916"]\n[BlackFideId "14111330"]\n[WhiteTitle "GM"]\n[BlackTitle "GM"]\n[TimeControl "The time control for each game is 90 minutes for the first 40 moves, followed by 30 minutes for the rest of the game with an increment of 30"]\n[Result "1/2-1/2"]\n[ECO "C45"]\n\n1. e4 e5 2. Nf3 Nc6 3. d4 exd4 4. Nxd4 Bc5 5. Be3 Qf6 6. c3 Nge7 7. Bc4 Ne5 8. Be2 Qg6 1/2-1/2`,
].join('\n\n');

function makeSyntheticEval(params: {
  id: string;
  posId: string;
  fen: string;
  depth: number;
  cp?: number;
  mate?: number;
  nodes: number;
  timeMs: number;
}): TeacherEvaluationRecord {
  const cKey = params.fen.split(/\s+/).slice(0, 4).join(' ');
  const stm = params.fen.split(/\s+/)[1] as 'w' | 'b';
  return {
    schemaVersion: 1,
    evaluationId: params.id,
    origin: 'acquired_uci_engine',
    datasetPositionId: params.posId,
    canonicalFen: params.fen,
    canonicalPositionKey: cKey,
    firebrandPositionKey: '0000000000000001',
    sideToMove: stm,
    engine: {
      engineId: 'stockfish-19-lite-wasm',
      engineName: 'Stockfish 19 Lite WASM',
      engineVersion: '19.0.2',
      engineFamily: 'stockfish',
      configuredOptions: {},
    },
    searchLimits: {mode: 'fixed_depth', depth: params.depth},
    depth: params.depth,
    nodes: params.nodes,
    timeMs: params.timeMs,
    rawScore:
      params.mate !== undefined
        ? {type: 'mate', mateInMoves: params.mate, perspective: 'white', bound: 'exact'}
        : {type: 'centipawns', centipawns: params.cp ?? 0, perspective: 'white', bound: 'exact'},
    whiteScore:
      params.mate !== undefined
        ? {
            type: 'mate',
            whiteRelativeMateInMoves: params.mate,
            bound: 'exact',
            originalSideToMove: stm,
            originalPerspective: 'white',
            originalMateInMoves: params.mate,
          }
        : {
            type: 'centipawns',
            whiteRelativeCentipawns: params.cp ?? 0,
            bound: 'exact',
            originalSideToMove: stm,
            originalPerspective: 'white',
            originalCentipawns: params.cp ?? 0,
          },
    pvUci: ['e2e4'],
    pvSan: ['e4'],
    evaluatedAt: '2026-12-29T00:00:00Z',
    sourceId: 'test_src',
    sourceGameId: 'g1',
    licenceClass: 'cc0_public_domain',
    spdxLicence: 'CC0-1.0',
    attributionRequired: false,
    attributionNotice: '',
    shareAlikeRequired: false,
    commercialUseAllowed: true,
    status: 'valid',
    diagnostics: [],
    attemptNumber: 1,
  };
}

describe('Teacher expansion, metadata enrichment, training readiness & native Zstd verification', () => {
  it('selects deterministic, deduplicated, capped positions across multi-dimensional strata', async () => {
    const games = await validatePgn(SAMPLE_PGNS);
    const allPos = games.flatMap((g) => extractPositionsFromGame(g, {strategy: 'every_legal_position'}).positions);

    const r1 = selectMultiStratifiedPositions(allPos, games, {
      maxPositions: 12,
      seed: 12345,
      maxPerGame: 4,
      deduplicateCanonicalKeys: true,
    });
    const r2 = selectMultiStratifiedPositions([...allPos].reverse(), games, {
      maxPositions: 12,
      seed: 12345,
      maxPerGame: 4,
      deduplicateCanonicalKeys: true,
    });

    expect(r1.selected.map((p) => p.positionId)).toEqual(r2.selected.map((p) => p.positionId));
    expect(r1.uniqueCanonicalKeysSelected).toBe(r1.selected.length);
    expect(r1.maxPositionsFromSingleGame).toBeLessThanOrEqual(4);
    expect(r1.uniqueGamesRepresented).toBe(3);

    const overlap = selectStabilityOverlapSubset(r1.selected, 5, 99);
    expect(overlap.length).toBe(5);
  });

  it('computes cross-depth teacher consistency without converting mates to centipawns', () => {
    const fenA = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const fenB = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2';
    const fenM = '6k1/5Q2/6K1/8/8/8/8/8 b - - 0 1';

    const records: TeacherEvaluationRecord[] = [
      makeSyntheticEval({id: 'e1', posId: 'p1', fen: fenA, depth: 10, cp: 30, nodes: 1000, timeMs: 20}),
      makeSyntheticEval({id: 'e2', posId: 'p1', fen: fenA, depth: 14, cp: -10, nodes: 10000, timeMs: 100}),
      makeSyntheticEval({id: 'e3', posId: 'p2', fen: fenB, depth: 10, cp: 50, nodes: 1000, timeMs: 25}),
      makeSyntheticEval({id: 'e4', posId: 'p2', fen: fenB, depth: 14, cp: 150, nodes: 8000, timeMs: 90}),
      makeSyntheticEval({id: 'e5', posId: 'p3', fen: fenM, depth: 10, mate: 1, nodes: 100, timeMs: 5}),
      makeSyntheticEval({id: 'e6', posId: 'p3', fen: fenM, depth: 14, mate: 1, nodes: 200, timeMs: 8}),
    ];

    const rep = analyzeTeacherConsistency(records);
    expect(rep.validRecords).toBe(6);
    expect(rep.failedRecords).toBe(0);
    expect(rep.uniqueCanonicalPositionsEvaluated).toBe(3);
    expect(rep.invalidOrEmptyPvCount).toBe(0);
    expect(rep.scoreTypeDistribution).toEqual({centipawns: 4, mate: 2});
    expect(rep.crossDepthComparisons.length).toBe(1);

    const c = rep.crossDepthComparisons[0];
    expect(c.comparedCpPairs).toBe(2);
    expect(c.comparedMatePairs).toBe(1);
    expect(c.signFlipCount).toBe(1);
    expect(c.largeDisagreementGe100CpCount).toBe(1);
    expect(c.mateSignMismatchCount).toBe(0);
    expect(c.meanAbsDeltaCp).toBe(70);
  });

  it('recovers prose classical TimeControls & FIDE IDs non-destructively without fabricating Elo', async () => {
    const full = parseAuthoritativeProseTimeControl(
      '120 minutes for the first 40 moves, followed by 30 minutes for the rest of the game with an increment of 30 seconds per move starting from move 41.',
    );
    expect(full?.normalizedPgnSpec).toBe('40/7200:1800+30');
    expect(full?.category).toBe('classical');
    expect(full?.truncationCaveat).toBe(false);

    const games = await validatePgn(SAMPLE_PGNS);
    const enriched = buildNonDestructiveMetadataEnrichment({
      games,
      retrievedAt: '2026-12-29T00:00:00Z',
      rejectedStaticRatingsSourceCount: 14,
    });
    expect(enriched.summary.recoveredTimeControls).toBe(2);
    expect(enriched.summary.recoveredTimeControlsWithTruncationCaveat).toBe(1);
    expect(enriched.summary.verifiedFideIdPairs).toBe(2);
    expect(enriched.summary.gamesMissingEloAfter).toBe(enriched.summary.gamesMissingEloBefore);
    expect(games[0].metadata.whiteElo).toBeUndefined();
  });

  it('builds separated training examples and reports honest readiness verdicts without magic scores', async () => {
    const games = await validatePgn(SAMPLE_PGNS);
    const positions = games.flatMap((g) => extractPositionsFromGame(g, {strategy: 'every_legal_position'}).positions);
    const split = splitDatasetLeakageProof({
      games,
      positions,
      config: {datasetId: 'tr', strategy: 'historical_era_aware', seed: 42, strictCanonicalPositionIsolation: true},
    });
    const isoPos = [...split.positionsBySplit.train, ...split.positionsBySplit.validation, ...split.positionsBySplit.test];
    const groupIdByGameId = new Map<string, string>();
    for (const g of games) {
      const grp = Object.keys(split.manifest.assignmentsByGroupId)[0];
      if (grp) groupIdByGameId.set(g.gameId, grp);
    }
    const evals = [
      makeSyntheticEval({id: 'ev1', posId: isoPos[0].positionId, fen: isoPos[0].canonicalFen, depth: 10, cp: 25, nodes: 500, timeMs: 10}),
      makeSyntheticEval({id: 'ev2', posId: isoPos[1].positionId, fen: isoPos[1].canonicalFen, depth: 14, mate: 3, nodes: 900, timeMs: 20}),
    ];
    const tx = buildTrainingExamples({
      games,
      isolatedPositions: isoPos,
      teacherEvaluations: evals,
      splitManifest: split.manifest,
      groupIdByGameId,
    });
    expect(tx.counts.eligibleCp).toBeGreaterThanOrEqual(1);
    expect(tx.counts.eligibleMateExcludedFromCp).toBeGreaterThanOrEqual(1);
    expect(tx.examples.every((e) => e.mateScorePolicy === 'never_convert_mate_to_cp')).toBe(true);

    const analytics = analyzeDatasetComposition({
      games,
      positions,
      teacherEvaluations: evals,
      config: {datasetId: 'tr', datasetVersion: '1.0.0'},
    });
    const readiness = evaluateTrainingReadiness({
      sources: [],
      splitManifest: split.manifest,
      analytics,
      trainingCounts: tx.counts,
      teacherInvalidPvCount: 0,
      teacherConflictingCount: 0,
      teacherDuplicateCount: 0,
      teacherDepthHistogram: {'10': 1, '14': 1},
    });
    expect(readiness.verdict).toBe('not_ready_blocked');
    expect(readiness.blockers.some((b) => b.id === 'teacher_label_coverage')).toBe(true);
  });

  it('verifies real RFC 8878 Zstandard streaming decompression via Node 22 native node:zlib adapter', async () => {
    const cliProbe = probeZstdCliBinary();
    const zlibProbe = probeNodeZlibZstd();
    expect(zlibProbe.available).toBe(true);

    const dir = makeTempDir('fb-real-zst-');
    const rawPgn = fs.existsSync('datasets/raw/tal_games_cc0.pgn')
      ? fs.readFileSync('datasets/raw/tal_games_cc0.pgn')
      : Buffer.from(SAMPLE_PGNS, 'utf8');
    const zstBytes = zlib.zstdCompressSync(rawPgn);
    const zstPath = path.join(dir, 'tal_sample.pgn.zst');
    fs.writeFileSync(zstPath, zstBytes);
    const zstSha = crypto.createHash('sha256').update(zstBytes).digest('hex');

    const adapter = createNodeZlibZstdAdapter({allowedBaseDir: dir});
    const handle = await openBoundedDecompressedStream({
      compression: 'zstd',
      inputPath: zstPath,
      expectedSha256: zstSha,
      limits: resolveResourceLimits({}),
      zstdAdapter: adapter,
    });

    const events = [];
    for await (const ev of streamPgnGames(handle.stream, {sourceId: 'tal_zst_test', includeRawPgn: false})) {
      events.push(ev);
    }

    const plainEvents = [];
    const plainStream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(rawPgn));
        c.close();
      },
    });
    for await (const ev of streamPgnGames(plainStream, {sourceId: 'tal_zst_test', includeRawPgn: false})) {
      plainEvents.push(ev);
    }

    expect(events.length).toBe(plainEvents.length);
    expect(events.map((e) => e.ok)).toEqual(plainEvents.map((e) => e.ok));
    expect(handle.getMetrics().decompressedBytesRead).toBe(rawPgn.byteLength);
    expect(handle.getMetrics().computedCompressedSha256).toBe(zstSha);

    // Checksum mismatch MUST fail
    const badHandle = await openBoundedDecompressedStream({
      compression: 'zstd',
      inputPath: zstPath,
      expectedSha256: '0'.repeat(64),
      limits: resolveResourceLimits({}),
      zstdAdapter: adapter,
    });
    await expect(
      (async () => {
        const reader = badHandle.stream.getReader();
        while (!(await reader.read()).done) {
          // drain
        }
      })(),
    ).rejects.toThrow(/SHA-256 mismatch/i);

    // AbortSignal cancellation MUST terminate cleanly
    const ac = new AbortController();
    ac.abort();
    await expect(
      openBoundedDecompressedStream({
        compression: 'zstd',
        inputPath: zstPath,
        limits: resolveResourceLimits({}),
        signal: ac.signal,
        zstdAdapter: adapter,
      }),
    ).rejects.toThrow(/abort/i);

    // Expansion-ratio fuse check against repetitive compressible payload
    const bombBuf = Buffer.from('A'.repeat(256 * 1024), 'utf8');
    const bombZst = zlib.zstdCompressSync(bombBuf);
    const bombPath = path.join(dir, 'bomb.pgn.zst');
    fs.writeFileSync(bombPath, bombZst);
    const bombHandle = await openBoundedDecompressedStream({
      compression: 'zstd',
      inputPath: bombPath,
      limits: {
        ...resolveResourceLimits({}),
        maxExpansionRatio: 5,
        ratioToleranceBytes: 1024,
      },
      zstdAdapter: adapter,
    });
    await expect(
      (async () => {
        const reader = bombHandle.stream.getReader();
        while (!(await reader.read()).done) {
          // drain
        }
      })(),
    ).rejects.toThrow(/ratio/i);

    expect(typeof cliProbe.available).toBe('boolean');
  });

  it('confirms persisted v2.1.0 dataset artifacts are intact and strictly isolated when present', () => {
    const v21Dir = 'datasets/exported/firebrand-historical-v2.1.0';
    if (!fs.existsSync(path.join(v21Dir, 'SHA256SUMS.txt'))) return;

    const quality = JSON.parse(fs.readFileSync(path.join(v21Dir, 'teacher_quality_report.json'), 'utf8'));
    const readiness = JSON.parse(fs.readFileSync(path.join(v21Dir, 'training_readiness_report.json'), 'utf8'));
    const split = JSON.parse(fs.readFileSync(path.join(v21Dir, 'split_manifest.json'), 'utf8'));

    expect(quality.validTotal).toBe(13_120);
    expect(quality.failedTotal).toBe(0);
    expect(quality.uniqueCanonicalPositionsEvaluated).toBe(12_718);
    expect(quality.depthHistogram).toEqual({'10': 12_000, '14': 1_000, '18': 120});
    expect(split.leakageCheck.canonicalPositionsCrossingSplits).toBe(0);
    expect(split.leakageCheck.sharedGameLineageAcrossSplits).toBe(0);
    expect(readiness.blockers.length).toBe(0);
    expect(readiness.verdict).toBe('ready_with_caveats');
  });
});
