import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {
  analyzeDatasetComposition,
  createSourceRecordFromTemplate,
  DatasetProvenanceRegistry,
  extractObservableBoardFeatures,
  extractPositionsFromGame,
  splitDatasetLeakageProof,
  streamPgnGames,
  validateStreamingPgnEvent,
} from '../../src/chess/dataset';
import {runDatasetCli} from '../../src/chess/dataset/node';
import {FirebrandCore} from '../../src/chess/engine/core/FirebrandCore';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

async function validatePgnText(pgn: string, sourceId = 'test_src') {
  const bytes = new TextEncoder().encode(pgn);
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes);
      c.close();
    },
  });
  const source = createSourceRecordFromTemplate('lichess_standard_games', {
    sourceId,
    retrievedAt: '2026-12-29T00:00:00Z',
    originalFilename: 'test.pgn',
    compression: 'none',
    contentFormat: 'pgn',
    compressedBytes: bytes.byteLength,
    sha256: 'a'.repeat(64),
  });
  const games = [];
  for await (const ev of streamPgnGames(stream, {sourceId, includeRawPgn: false})) {
    games.push(validateStreamingPgnEvent(ev, source));
  }
  return games;
}

// Long synthetic game reaching a pure rook+pawn endgame (62 plies)
const LONG_ENDGAME_PGN = `[Event "Test Endgame Match"]
[Site "London"]
[Date "1927.05.01"]
[Round "1"]
[White "Capablanca, Jose Raul"]
[Black "Alekhine, Alexander"]
[Result "1/2-1/2"]
[ECO "D30"]

1. d4 d5 2. c4 e6 3. Nf3 Nf6 4. Bg5 Nbd7 5. e3 c6 6. Nbd2 Be7 7. Bd3 O-O 8. O-O
Re8 9. Rc1 dxc4 10. Nxc4 Nd5 11. Bxe7 Qxe7 12. Nce5 Nxe5 13. Nxe5 f6 14. Bxh7+
Kxh7 15. Qh5+ Kg8 16. Ng6 Qd6 17. e4 Nf4 18. Nxf4 Qxf4 19. Qxe8+ Kh7 20. Rc3
e5 21. Qh5+ Qh6 22. Qxh6+ Kxh6 23. dxe5 fxe5 24. Rd1 Be6 25. Rd6 Re8 26. Rb3
Kg5 27. Rxb7 Kf6 28. Rxc6 Re7 29. Rxe7 Kxe7 30. Ra6 Kf6 31. Rxa7 g5 32. a4 g4 1/2-1/2
`;

describe('Dataset quality remediation checks', () => {
  it('does not double-count malformed PGN records and reconciles import totals exactly', async () => {
    const tmp = makeTempDir('fb-reconcile-');
    const pgnPath = path.join(tmp, 'mixed.pgn');
    const storeDir = path.join(tmp, 'store');
    const pgn = [
      // Record 1: malformed header (missing closing bracket, no separate valid game)
      `[Event "Broken Header`,
      // Record 2: valid accepted game (>= 10 plies)
      `[Event "Valid Event"]\n[Site "Paris"]\n[Date "1930.??.??"]\n[White "Alekhine, Alexander"]\n[Black "Capablanca, Jose Raul"]\n[Result "1-0"]\n[ECO "C65"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 4. O-O Be7 5. Re1 d6 6. c3 O-O 1-0`,
      // Record 3: valid but filter-rejected (< 10 plies)
      `[Event "Too Short"]\n[Site "Paris"]\n[Date "1930.??.??"]\n[White "Lasker, Emanuel"]\n[Black "Steinitz, Wilhelm"]\n[Result "1/2-1/2"]\n\n1. e4 e5 2. Nf3 Nc6 1/2-1/2`,
      // Record 4: illegal move
      `[Event "Illegal"]\n[Site "Paris"]\n[Date "1930.??.??"]\n[White "Tal, Mikhail"]\n[Black "Botvinnik, Mikhail"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nf5 1-0`,
    ].join('\n\n');
    fs.writeFileSync(pgnPath, pgn, 'utf8');

    const res = await runDatasetCli([
      'import',
      '--input', pgnPath,
      '--store-dir', storeDir,
      '--dataset-id', 'reconcile-test',
      '--dataset-version', '1.0.0',
      '--licence-class', 'cc0_public_domain',
      '--spdx', 'CC0-1.0',
      '--min-ply', '10',
      '--strategy', 'endgame_weighted',
      '--quiet',
    ]);

    expect(res.exitCode).toBe(2);
    const data = res.report.data!;
    expect(data.reconciliationBalanced).toBe(true);
    expect(data.sessionSeen).toBe(
      Number(data.sessionAccepted) +
        Number(data.sessionFilterRejected) +
        Number(data.sessionIllegal) +
        Number(data.sessionMalformed) +
        Number(data.sessionDuplicateIdSkipped),
    );
    expect(data.sessionAccepted).toBe(1);
    expect(data.sessionFilterRejected).toBe(1);
    expect(data.sessionIllegal).toBe(1);
    expect(Number(data.sessionMalformed)).toBeGreaterThanOrEqual(1);

    const dsDir = path.join(storeDir, 'reconcile-test', '1.0.0');
    const rejLines = fs.readFileSync(path.join(dsDir, 'rejected_games.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const malLines = fs.readFileSync(path.join(dsDir, 'malformed_records.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    // Malformed records appear ONLY in malformed_records.jsonl, NEVER duplicated in rejected_games.jsonl
    expect(malLines.length).toBe(Number(data.sessionMalformed));
    expect(rejLines.length).toBe(Number(data.sessionFilterRejected) + Number(data.sessionIllegal));
    const malformedIndices = new Set(malLines.map((m) => m.recordIndex));
    expect(rejLines.every((r) => !malformedIndices.has(r.sourceRecordIndex))).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(path.join(dsDir, 'manifest.json'), 'utf8'));
    expect(manifest.counts.filterRejectedGames).toBe(Number(data.sessionFilterRejected));
    expect(manifest.counts.illegalGames).toBe(Number(data.sessionIllegal));
    expect(manifest.counts.malformedRecords).toBe(Number(data.sessionMalformed));
  });

  it('extracts endgame positions densely with endgame_weighted and spans entire game with full_game_strided', async () => {
    const [game] = await validatePgnText(LONG_ENDGAME_PGN);
    expect(game.isValid).toBe(true);

    const fixed = extractPositionsFromGame(game, {
      strategy: 'fixed_interval',
      plyInterval: 2,
      minPly: 1,
      maxPositionsPerGame: 16,
    });
    const strided = extractPositionsFromGame(game, {
      strategy: 'full_game_strided',
      minPly: 1,
      maxPositionsPerGame: 16,
    });
    const weighted = extractPositionsFromGame(game, {
      strategy: 'endgame_weighted',
      minPly: 1,
      maxPositionsPerGame: 16,
    });

    const maxPlyFixed = Math.max(...fixed.positions.map((p) => p.ply));
    const maxPlyStrided = Math.max(...strided.positions.map((p) => p.ply));
    expect(maxPlyStrided).toBeGreaterThan(maxPlyFixed);
    expect(weighted.positions.filter((p) => p.phase === 'endgame').length).toBeGreaterThan(
      fixed.positions.filter((p) => p.phase === 'endgame').length,
    );
    expect(weighted.positions.every((p) => p.observableFeatures?.classificationOrigin === 'deterministic_board_state')).toBe(true);
    expect(weighted.positions.every((p) => p.tacticalPositionalCategory === 'unknown_unclassified')).toBe(true);

    // balanced_by_phase should not starve early plies when endgame count starts at 0
    const balanced = extractPositionsFromGame(game, {
      strategy: 'balanced_by_phase',
      minPly: 1,
      maxPositionsPerGame: 20,
    });
    expect(balanced.positions.length).toBeGreaterThan(8);
  });

  it('computes strictly deterministic observable board-state geometry features', () => {
    // 1. Starting position
    const startFeat = extractObservableBoardFeatures(FirebrandCore.fromStartPosition());
    expect(startFeat.inCheck).toBe(false);
    expect(startFeat.legalMoveCount).toBe(20);
    expect(startFeat.whiteBishopPair).toBe(true);
    expect(startFeat.blackBishopPair).toBe(true);
    expect(startFeat.openFiles).toBe(0);
    expect(startFeat.materialBalanceWhiteUnits).toBe(0);

    // 2. Rook endgame with White passed pawn & open file
    const rookEg = FirebrandCore.fromFen('6k1/8/8/3P4/8/8/5R2/4r1K1 w - - 0 1');
    const rFeat = extractObservableBoardFeatures(rookEg);
    expect(rFeat.isRookEndgame).toBe(true);
    expect(rFeat.isPawnEndgame).toBe(false);
    expect(rFeat.whitePassedPawns).toBe(1);
    expect(rFeat.openFiles).toBe(7);
    expect(rFeat.materialBalanceWhiteUnits).toBe(1);

    // 3. Opposite-coloured bishops (e5 dark square vs e4 light square) & pawn endgame check
    const ocb = FirebrandCore.fromFen('6k1/5p2/8/4B3/4b3/8/5P2/6K1 w - - 0 1');
    const oFeat = extractObservableBoardFeatures(ocb);
    expect(oFeat.isOppositeColouredBishops).toBe(true);

    const pe = FirebrandCore.fromFen('6k1/5p2/8/8/8/8/5PP1/6K1 w - - 0 1');
    const pFeat = extractObservableBoardFeatures(pe);
    expect(pFeat.isPawnEndgame).toBe(true);

    // 4. In check with forced single legal reply (Rh7+, Kh8 cannot take h7 due to Kg6; only Kg8)
    const forced = FirebrandCore.fromFen('7k/7R/6K1/8/8/8/8/8 b - - 0 1');
    const fFeat = extractObservableBoardFeatures(forced);
    expect(fFeat.inCheck).toBe(true);
    expect(fFeat.isCheckmate).toBe(false);
    expect(fFeat.forcedSingleReply).toBe(true);
    expect(fFeat.legalMoveCount).toBe(1);
  });

  it('enforces strictCanonicalPositionIsolation in exported shards with 0 cross-split overlap', async () => {
    const tmp = makeTempDir('fb-strict-iso-');
    const pgnPath = path.join(tmp, 'overlap.pgn');
    const storeDir = path.join(tmp, 'store');
    const exportDir = path.join(tmp, 'export');
    const continuations = [
      '7. h3 a6 8. Ba4 b5 9. Bb3 Bb7 10. d4 Re8',
      '7. d4 Bd7 8. Nbd2 Re8 9. Nf1 Bf8 10. Ng3 g6',
      '7. Bxc6 bxc6 8. d4 exd4 9. Nxd4 Bd7 10. Qf3 c5',
      '7. d4 exd4 8. cxd4 Bg4 9. Be3 d5 10. e5 Ne4',
      '7. Nbd2 h6 8. Nf1 Re8 9. Ng3 Bf8 10. d4 Bd7',
      '7. h3 Bd7 8. d4 Re8 9. Nbd2 Bf8 10. a3 h6',
      '7. c4 Bg4 8. Nc3 Nd4 9. h3 Bxf3 10. gxf3 Nh5',
      '7. a4 Bg4 8. d4 exd4 9. cxd4 Nb4 10. Nc3 c6',
      '7. d3 h6 8. Nbd2 Re8 9. Nf1 Bf8 10. Ng3 Be6',
      '7. Qe2 Bd7 8. d4 Re8 9. Nbd2 Bf8 10. Nf1 exd4',
    ];
    const pgn = continuations
      .map(
        (tail, idx) =>
          `[Event "E${idx + 1}"]\n[Site "S${idx + 1}"]\n[Date "${1920 + idx}.??.??"]\n[White "PlayerW${idx}"]\n[Black "PlayerB${idx}"]\n[Result "1-0"]\n[ECO "C65"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 4. O-O Be7 5. Re1 d6 6. c3 O-O ${tail} 1-0`,
      )
      .join('\n\n');
    fs.writeFileSync(pgnPath, pgn, 'utf8');

    await runDatasetCli([
      'import', '--input', pgnPath, '--store-dir', storeDir,
      '--dataset-id', 'iso-test', '--dataset-version', '1.0.0',
      '--template', 'dragjon_chess_ai_training_mit', '--min-ply', '10', '--strategy', 'every_legal_position', '--quiet',
    ]);
    await runDatasetCli([
      'deduplicate', '--store-dir', storeDir, '--dataset-id', 'iso-test', '--dataset-version', '1.0.0', '--quiet',
    ]);
    const splitRes = await runDatasetCli([
      'split', '--store-dir', storeDir, '--dataset-id', 'iso-test', '--dataset-version', '1.0.0',
      '--strategy', 'historical_era_aware', '--seed', '42', '--strict-isolation', '--overwrite', '--quiet',
    ]);
    expect(splitRes.exitCode).toBe(0);

    const splitManifest = JSON.parse(
      fs.readFileSync(path.join(storeDir, 'iso-test', '1.0.0', 'split_manifest.json'), 'utf8'),
    );
    expect(splitManifest.leakageCheck.strictIsolationApplied).toBe(true);
    expect(splitManifest.leakageCheck.canonicalPositionsCrossingSplits).toBe(0);
    expect(splitManifest.leakageCheck.strictPositionExclusionsCount).toBeGreaterThan(0);

    const expRes = await runDatasetCli([
      'export', '--store-dir', storeDir, '--export-dir', exportDir,
      '--dataset-id', 'iso-test', '--dataset-version', '1.0.0',
      '--scope', 'distributable_unrestricted', '--formats', 'jsonl', '--overwrite', '--quiet',
    ]);
    expect(expRes.exitCode).toBe(0);
    expect(expRes.report.data!.strictIsolationExported).toBe(true);
    expect(fs.existsSync(path.join(exportDir, 'excluded_positions.jsonl'))).toBe(true);
    expect(fs.existsSync(path.join(exportDir, 'LICENSE_ATTRIBUTION.txt'))).toBe(true);

    // Independent overlap check on exported positions.jsonl
    const groups = fs
      .readFileSync(path.join(storeDir, 'iso-test', '1.0.0', 'canonical_game_groups.jsonl'), 'utf8')
      .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const g2s = new Map<string, string>();
    for (const grp of groups) {
      const sp = splitManifest.assignmentsByGroupId[grp.canonicalGroupId] ?? 'train';
      for (const gid of grp.memberGameIds) g2s.set(gid, sp);
    }
    const seenByKey = new Map<string, Set<string>>();
    for (const line of fs.readFileSync(path.join(exportDir, 'positions.jsonl'), 'utf8').trim().split('\n')) {
      const p = JSON.parse(line);
      const key = p.canonicalFen.split(/\s+/).slice(0, 4).join(' ');
      const sp = g2s.get(p.gameId) ?? 'train';
      const set = seenByKey.get(key) ?? new Set<string>();
      set.add(sp);
      seenByKey.set(key, set);
    }
    const crossing = Array.from(seenByKey.values()).filter((s) => s.size > 1).length;
    expect(crossing).toBe(0);
  });

  it('tracks expanded historical masters and emits remediation warnings in analytics', async () => {
    const [game] = await validatePgnText(LONG_ENDGAME_PGN);
    const {positions} = extractPositionsFromGame(game, {
      strategy: 'fixed_interval',
      plyInterval: 2,
      minPly: 1,
      maxPositionsPerGame: 12,
    });
    const report = analyzeDatasetComposition({
      games: [game],
      positions,
      sourceReconciliation: {
        totalParsedEvents: 5,
        acceptedValidGames: 1,
        filterRejectedValidGames: 1,
        illegalMoveGames: 1,
        malformedRecords: 1,
        duplicateGamesCollapsed: 0,
        balanced: false,
      },
      config: {datasetId: 'an-test', datasetVersion: '1.0.0'},
    });

    expect(report.historicalFiguresRepresentation['José Raúl Capablanca']).toBe(1);
    expect(report.historicalFiguresRepresentation['Alexander Alekhine']).toBe(1);
    expect(report.historicalFiguresRepresentation['Wilhelm Steinitz']).toBe(0);
    expect(report.observableFeatureCounts?.positionsWithObservableFeatures).toBe(positions.length);
    expect(report.gameLengthHistogram).toBeDefined();
    expect(report.biasWarnings.some((w) => w.includes('Source record reconciliation imbalance'))).toBe(true);
  });

  it('preserves MIT attribution requirements without forcing ShareAlike unless combined with CC-BY-SA-4.0', () => {
    const reg = new DatasetProvenanceRegistry();
    const mit1 = createSourceRecordFromTemplate('dragjon_chess_ai_training_mit', {
      retrievedAt: '2026-12-29T00:00:00Z',
      originalFilename: 'Capablanca.pgn',
      compression: 'none',
      contentFormat: 'pgn',
      compressedBytes: 100,
      sha256: '1'.repeat(64),
    });
    const bc = createSourceRecordFromTemplate('lichess_broadcasts', {
      retrievedAt: '2026-12-29T00:00:00Z',
      originalFilename: 'bc.pgn',
      compression: 'none',
      contentFormat: 'pgn',
      compressedBytes: 100,
      sha256: '2'.repeat(64),
    });
    reg.register(mit1);
    reg.register(bc);

    const mitOnly = reg.evaluateExportCompatibility([mit1.sourceId], 'distributable_unrestricted');
    expect(mitOnly.allowed).toBe(true);
    expect(mitOnly.attributionRequired).toBe(true);
    expect(mitOnly.shareAlikeRequired).toBe(false);
    expect(mitOnly.resultingBundleLicence).toBe('MIT');

    const mixedUnrestricted = reg.evaluateExportCompatibility(
      [mit1.sourceId, bc.sourceId],
      'distributable_unrestricted',
    );
    expect(mixedUnrestricted.allowed).toBe(false);

    const mixedShareAlike = reg.evaluateExportCompatibility(
      [mit1.sourceId, bc.sourceId],
      'distributable_attribution_share_alike',
    );
    expect(mixedShareAlike.allowed).toBe(true);
    expect(mixedShareAlike.resultingBundleLicence).toBe('CC-BY-SA-4.0');
    expect(mixedShareAlike.attributionNotices.length).toBe(2);
  });

  it('produces identical splits under strictCanonicalPositionIsolation regardless of input order', async () => {
    const games = await validatePgnText(
      [
        `[Event "A"]\n[Date "1920.??.??"]\n[White "W1"]\n[Black "B1"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 1-0`,
        `[Event "B"]\n[Date "1921.??.??"]\n[White "W2"]\n[Black "B2"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O b5 0-1`,
        `[Event "C"]\n[Date "1922.??.??"]\n[White "W3"]\n[Black "B3"]\n[Result "1/2-1/2"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 4. O-O Be7 5. Re1 b5 1/2-1/2`,
      ].join('\n\n'),
    );
    const posA = games.flatMap((g) => extractPositionsFromGame(g, {strategy: 'every_legal_position'}).positions);
    const resA = splitDatasetLeakageProof({
      games,
      positions: posA,
      config: {datasetId: 'det', strategy: 'historical_era_aware', seed: 42, strictCanonicalPositionIsolation: true},
    });
    const resB = splitDatasetLeakageProof({
      games: [...games].reverse(),
      positions: [...posA].reverse(),
      config: {datasetId: 'det', strategy: 'historical_era_aware', seed: 42, strictCanonicalPositionIsolation: true},
    });
    expect(resA.manifest.leakageCheck.canonicalPositionsCrossingSplits).toBe(0);
    expect(resB.manifest.leakageCheck.canonicalPositionsCrossingSplits).toBe(0);
    expect(resA.manifest.positionCounts).toEqual(resB.manifest.positionCounts);
    expect(resA.manifest.leakageCheck.excludedByPhase).toEqual(resB.manifest.leakageCheck.excludedByPhase);
  });
});
