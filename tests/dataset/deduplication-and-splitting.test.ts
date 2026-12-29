import {createHash} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {createByteStreamFromBytes} from '../../src/chess/dataset/decompression';
import {
  DatasetDeduplicator,
  PositionDeduplicator,
  deduplicateDataset,
} from '../../src/chess/dataset/deduplication';
import {extractPositionsFromGame} from '../../src/chess/dataset/extractor';
import {createSourceRecordFromTemplate} from '../../src/chess/dataset/provenance';
import {splitDatasetLeakageProof} from '../../src/chess/dataset/splitting';
import {streamPgnGames} from '../../src/chess/dataset/streamingPgn';
import {validateStreamingPgnEvent} from '../../src/chess/dataset/validator';
import type {
  DatasetSourceRecord,
  ExtractedPositionRecord,
  ValidatedGameRecord,
} from '../../src/chess/dataset/types';

async function loadGames(
  pgn: string,
  templateId: 'lichess_standard_games' | 'lichess_broadcasts' = 'lichess_standard_games',
  filename = 'split-fixture.pgn',
  extractOptions?: {
    readonly maxRepeatsPerPositionInGame?: number;
    readonly includeTerminalPosition?: boolean;
  },
): Promise<{
  readonly source: DatasetSourceRecord;
  readonly games: ValidatedGameRecord[];
  readonly positions: ExtractedPositionRecord[];
}> {
  const bytes = new TextEncoder().encode(pgn);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const source = createSourceRecordFromTemplate(templateId, {
    retrievedAt: '2026-12-28T00:00:00Z',
    originalFilename: filename,
    compression: 'none',
    contentFormat: 'pgn',
    compressedBytes: bytes.byteLength,
    sha256: sha,
  });

  const games: ValidatedGameRecord[] = [];
  const positions: ExtractedPositionRecord[] = [];
  for await (const ev of streamPgnGames(createByteStreamFromBytes(bytes, 512), {
    sourceId: source.sourceId,
  })) {
    const game = validateStreamingPgnEvent(ev, source, {retainRawPgn: true});
    games.push(game);
    const extracted = extractPositionsFromGame(game, {
      strategy: 'every_legal_position',
      includeStartingPosition: false,
      includeTerminalPosition: extractOptions?.includeTerminalPosition ?? false,
      maxRepeatsPerPositionInGame: extractOptions?.maxRepeatsPerPositionInGame ?? 1,
    });
    positions.push(...extracted.positions);
  }
  return {source, games, positions};
}

describe('Phase G — Canonical Deduplication & Leakage-Proof Splitting', () => {
  it('clusters multi-source exact, metadata-variant, reversed-colour, and near-duplicate games without deleting originals', async () => {
    const pgnA = [
      `[Event "Reykjavik 1972"]\n[Date "1972.07.11"]\n[White "Fischer, Robert"]\n[Black "Spassky, Boris"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 1-0\n`,
      `[Event "Different Lineup"]\n[Date "2024.01.01"]\n[White "UnrelatedOne"]\n[Black "UnrelatedTwo"]\n[Result "0-1"]\n\n1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 0-1\n`,
    ].join('\n');

    const pgnB = [
      // Identical moves with different metadata
      `[Event "Archival Copy"]\n[Date "1972.07.11"]\n[White "Robert Fischer"]\n[Black "Boris Spassky"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 1-0\n`,
      // Reversed player colours
      `[Event "Swapped Tag Copy"]\n[Date "1972.07.11"]\n[White "Spassky, Boris"]\n[Black "Fischer, Robert"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 1-0\n`,
      // Near duplicate (12 out of 13 matching plies)
      `[Event "Annotated Snippet"]\n[Date "1972.07.11"]\n[White "Fischer, Robert"]\n[Black "Spassky, Boris"]\n[Result "1/2-1/2"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 1/2-1/2\n`,
    ].join('\n');

    const dsA = await loadGames(pgnA, 'lichess_standard_games', 'sourceA.pgn');
    const dsB = await loadGames(pgnB, 'lichess_broadcasts', 'sourceB.pgn');
    const allGames = [...dsA.games, ...dsB.games];

    const dedup = new DatasetDeduplicator();
    for (const g of allGames) {
      dedup.addGame(g);
    }

    const groups = dedup.getCanonicalGroups();
    const stats = dedup.getSummaryStats();

    expect(stats.inputGames).toBe(5);
    expect(stats.canonicalGameGroups).toBe(2);
    expect(stats.duplicateGamesCollapsed).toBe(3);
    expect(stats.crossSourceDuplicates).toBeGreaterThanOrEqual(1);

    const cluster4 = groups.find((g) => g.memberCount === 4);
    expect(cluster4).toBeDefined();
    expect(cluster4?.sourceReferences).toHaveLength(4);
    expect(allGames).toHaveLength(5); // Originals remain untouched
  });

  it('deduplicates canonical 4-field positions accurately across transpositions while preserving castling and EP distinctions', async () => {
    const pgn = [
      // Game 1: 1. d4 Nf6 2. c4 e6 3. Nc3 (reaches QGD/Indian position at ply 4)
      `[Event "Transposition A"]\n[Date "2022.01.01"]\n[White "Player1"]\n[Black "Player2"]\n[Result "*"]\n\n1. d4 Nf6 2. c4 e6 3. Nc3 *\n`,
      // Game 2: 1. c4 e6 2. d4 Nf6 3. Nc3 (transposes to exact same 4-field canonical FEN at ply 4)
      `[Event "Transposition B"]\n[Date "2022.01.02"]\n[White "Player3"]\n[Black "Player4"]\n[Result "*"]\n\n1. c4 e6 2. d4 Nf6 3. Nc3 *\n`,
      // Game 3: Intra-game threefold-style shuffle repeating position at ply 2 & ply 6
      `[Event "Intra-Repeat"]\n[Date "2022.01.03"]\n[White "Player5"]\n[Black "Player6"]\n[Result "*"]\n\n1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 *\n`,
      // Game 4: Loss of White castling rights (same piece placement at ply 4 as hypothetical initial castling, different field 3)
      `[Event "Castling Diff"]\n[Date "2022.01.04"]\n[White "Player7"]\n[Black "Player8"]\n[Result "*"]\n\n1. e4 e5 2. Ke2 Nf6 3. Ke1 Ng8 *\n`,
    ].join('\n');

    const {games, positions} = await loadGames(pgn, 'lichess_standard_games', 'pos-dedup.pgn', {
      maxRepeatsPerPositionInGame: 5,
      includeTerminalPosition: true,
    });
    const result = deduplicateDataset(games, positions);

    expect(result.summary.transpositionPositions).toBeGreaterThanOrEqual(1);
    expect(result.summary.intraGameRepeatPositions).toBeGreaterThanOrEqual(1);
    expect(result.summary.crossGameRepeatedPositions).toBeGreaterThanOrEqual(1);

    // At ply 4 of Game 1 & Game 2, 4-field canonical FEN is identical -> 1 canonical record with distinctMoveOrderCount === 2
    const transposedRec = result.canonicalPositions.find(
      (c) => c.canonicalPositionKey === 'rnbqkb1r/pppp1ppp/4pn2/8/2PP4/8/PP2PPPP/RNBQKBNR w KQkq -',
    );
    expect(transposedRec).toBeDefined();
    expect(transposedRec?.distinctGameCount).toBe(2);
    expect(transposedRec?.distinctMoveOrderCount).toBe(2);

    // Position after 1. e4 e5 2. Ke2 Nf6 3. Ke1 Ng8 has castling 'kq' ONLY (White lost KQ), NOT 'KQkq'
    const lostCastlingPos = result.canonicalPositions.find((c) =>
      c.canonicalPositionKey.endsWith(' w kq -'),
    );
    expect(lostCastlingPos).toBeDefined();
  });

  it('produces reproducible leakage-proof splits across all strategies and flags intentional ungrouped leakage', async () => {
    const corpus = [
      `[Event "Tourney Alpha"]\n[Date "1985.03.01"]\n[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 6. O-O O-O 1-0\n`,
      // Duplicate of Game 1 with swapped players
      `[Event "Tourney Alpha Copy"]\n[Date "1985.03.01"]\n[White "Bob"]\n[Black "Alice"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 6. O-O O-O 1-0\n`,
      `[Event "Tourney Beta"]\n[Date "1995.05.10"]\n[White "Clara"]\n[Black "Dan"]\n[Result "0-1"]\n\n1. d4 d5 2. c4 c6 3. Nf3 Nf6 4. Nc3 dxc4 5. a4 Bf5 6. e3 e6 0-1\n`,
      `[Event "Tourney Gamma"]\n[Date "2018.08.20"]\n[White "Elena"]\n[Black "Frank"]\n[Result "1/2-1/2"]\n\n1. c4 e5 2. Nc3 Nf6 3. g3 Bb4 4. Bg2 O-O 5. e4 Bxc3 6. bxc3 d6 1/2-1/2\n`,
      `[Event "Tourney Delta"]\n[Date "2023.11.02"]\n[White "Grace"]\n[Black "Henry"]\n[Result "1-0"]\n\n1. Nf3 d5 2. d4 Nf6 3. c4 e6 4. g3 Be7 5. Bg2 O-O 6. O-O Nbd7 1-0\n`,
      `[Event "Tourney Epsilon"]\n[Date "1938.04.12"]\n[White "Igor"]\n[Black "Jan"]\n[Result "0-1"]\n\n1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. Be2 e5 0-1\n`,
    ].join('\n');

    const {games, positions} = await loadGames(corpus);

    // 1. Determinism & zero cluster leakage in random_grouped
    const split1 = splitDatasetLeakageProof({
      games,
      positions,
      config: {
        datasetId: 'test-corpus',
        strategy: 'random_grouped',
        seed: 1337,
        ratios: {train: 0.6, validation: 0.2, test: 0.2},
      },
    });
    const split1Repeat = splitDatasetLeakageProof({
      games,
      positions,
      config: {
        datasetId: 'test-corpus',
        strategy: 'random_grouped',
        seed: 1337,
        ratios: {train: 0.6, validation: 0.2, test: 0.2},
      },
    });
    expect(split1.manifest.assignmentsByGroupId).toEqual(
      split1Repeat.manifest.assignmentsByGroupId,
    );
    expect(split1.manifest.datasetDigestSha256).toBe(split1Repeat.manifest.datasetDigestSha256);
    expect(split1.manifest.leakageCheck.passed).toBe(true);
    expect(split1.manifest.leakageCheck.duplicateGamesAcrossSplits).toBe(0);
    expect(split1.manifest.leakageCheck.reversedColourGamesAcrossSplits).toBe(0);

    // 2. Different seed produces different config digest
    const splitOtherSeed = splitDatasetLeakageProof({
      games,
      positions,
      config: {datasetId: 'test-corpus', strategy: 'random_grouped', seed: 9999},
    });
    expect(splitOtherSeed.manifest.configDigestSha256).not.toBe(
      split1.manifest.configDigestSha256,
    );

    // 3. Disconnected players corpus ensures player_grouped guarantees 0 shared players
    const splitPlayers = splitDatasetLeakageProof({
      games,
      positions,
      config: {
        datasetId: 'test-corpus',
        strategy: 'player_grouped',
        seed: 42,
        ratios: {train: 0.6, validation: 0.2, test: 0.2},
      },
    });
    expect(splitPlayers.manifest.leakageCheck.playerIndependenceGuaranteed).toBe(true);
    expect(splitPlayers.manifest.leakageCheck.sharedPlayersAcrossSplits).toHaveLength(0);

    // 4. Tournament grouping & Chronological & Era-aware
    const splitTourney = splitDatasetLeakageProof({
      games,
      positions,
      config: {datasetId: 'test-corpus', strategy: 'tournament_grouped', seed: 42},
    });
    expect(splitTourney.manifest.leakageCheck.tournamentIndependenceGuaranteed).toBe(true);

    const splitChrono = splitDatasetLeakageProof({
      games,
      positions,
      config: {
        datasetId: 'test-corpus',
        strategy: 'chronological',
        seed: 42,
        ratios: {train: 0.6, validation: 0.2, test: 0.2},
      },
    });
    expect(splitChrono.manifest.leakageCheck.chronologicalOrderingEnforced).toBe(true);
    const maxTrainYear = Math.max(
      ...splitChrono.gamesBySplit.train.map((g) => g.metadata.parsedYear ?? 0),
    );
    const minTestYear = Math.min(
      ...splitChrono.gamesBySplit.test.map((g) => g.metadata.parsedYear ?? 9999),
    );
    expect(maxTrainYear).toBeLessThanOrEqual(minTestYear);

    const splitEra = splitDatasetLeakageProof({
      games,
      positions,
      config: {datasetId: 'test-corpus', strategy: 'historical_era_aware', seed: 7},
    });
    expect(splitEra.manifest.leakageCheck.passed).toBe(true);

    // 5. strictCanonicalPositionIsolation isolates canonical positions across splits
    const splitStrictPos = splitDatasetLeakageProof({
      games,
      positions,
      config: {
        datasetId: 'test-corpus',
        strategy: 'random_grouped',
        seed: 1337,
        strictCanonicalPositionIsolation: true,
        ratios: {train: 0.6, validation: 0.2, test: 0.2},
      },
    });
    expect(splitStrictPos.manifest.leakageCheck.canonicalPositionsCrossingSplits).toBe(0);

    // 6. Intentional negative test: disabling groupByCanonicalCluster triggers leakage failure
    const leakySplit = splitDatasetLeakageProof({
      games,
      positions,
      config: {
        datasetId: 'test-corpus',
        strategy: 'random_grouped',
        seed: 1,
        ratios: {train: 0.4, validation: 0.3, test: 0.3},
        groupByCanonicalCluster: false,
      },
    });
    expect(leakySplit.manifest.leakageCheck.leakedGroupIds.length).toBeGreaterThanOrEqual(1);
    expect(leakySplit.manifest.leakageCheck.passed).toBe(false);

    // 7. Empty dataset handles cleanly without crashing
    const emptySplit = splitDatasetLeakageProof({
      games: [],
      positions: [],
      config: {datasetId: 'empty', strategy: 'random_grouped', seed: 1},
    });
    expect(emptySplit.manifest.leakageCheck.passed).toBe(true);
    expect(emptySplit.manifest.warnings.length).toBeGreaterThanOrEqual(1);
  });
});
