import {createHash} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {createByteStreamFromBytes} from '../../src/chess/dataset/decompression';
import {
  GameDuplicateTracker,
  QualityFilterRunner,
} from '../../src/chess/dataset/filtering';
import {createSourceRecordFromTemplate} from '../../src/chess/dataset/provenance';
import {streamPgnGames} from '../../src/chess/dataset/streamingPgn';
import {validateStreamingPgnEvent} from '../../src/chess/dataset/validator';
import type {ValidatedGameRecord} from '../../src/chess/dataset/types';

async function validateAllPgnGames(pgnText: string): Promise<ValidatedGameRecord[]> {
  const bytes = new TextEncoder().encode(pgnText);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const source = createSourceRecordFromTemplate('lichess_standard_games', {
    retrievedAt: '2026-12-28T00:00:00Z',
    originalFilename: 'filter-test.pgn',
    compression: 'none',
    contentFormat: 'pgn',
    compressedBytes: bytes.byteLength,
    sha256: sha,
  });

  const out: ValidatedGameRecord[] = [];
  for await (const ev of streamPgnGames(createByteStreamFromBytes(bytes, 128), {
    sourceId: source.sourceId,
  })) {
    out.push(validateStreamingPgnEvent(ev, source, {retainRawPgn: true}));
  }
  return out;
}

describe('Phase D — Quality Filtering & Game-Level Duplicate Detection', () => {
  it('enforces rating, time-control, date, player, event, ECO, and missing-metadata policies separately from chess legality', async () => {
    const pgn = [
      // 1. Classical Elite Game matching filters
      `[Event "Reykjavik World Championship"]\n[White "Fischer, Bobby"]\n[Black "Spassky, Boris"]\n[WhiteElo "2785"]\n[BlackElo "2660"]\n[Date "1972.07.23"]\n[TimeControl "5400+30"]\n[ECO "E54"]\n[Opening "Nimzo-Indian"]\n[Result "1-0"]\n\n1. d4 Nf6 2. c4 e6 3. Nf3 d5 4. Nc3 Bb4 1-0\n`,

      // 2. Blitz game (valid chess, filtered by time control)
      `[Event "Titled Tuesday Blitz"]\n[Site "https://chess.com"]\n[White "Carlsen, Magnus"]\n[Black "Nakamura, Hikaru"]\n[WhiteElo "2850"]\n[BlackElo "2800"]\n[Date "2024.05.01"]\n[TimeControl "180+1"]\n[ECO "C65"]\n[Result "1/2-1/2"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6 1/2-1/2\n`,

      // 3. Game with MISSING ratings (must NOT be coerced to 0)
      `[Event "Havana International"]\n[White "Capablanca, Jose Raul"]\n[Black "Marshall, Frank"]\n[Date "1913.??.??"]\n[ECO "C89"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 1-0\n`,

      // 4. Low-rated incomplete game
      `[Event "Club Casual"]\n[White "BeginnerA"]\n[Black "BeginnerB"]\n[WhiteElo "950"]\n[BlackElo "980"]\n[Date "2025.01.02"]\n[TimeControl "600+0"]\n[Result "*"]\n\n1. e4 e5 *\n`,
    ].join('\n');

    const games = await validateAllPgnGames(pgn);
    expect(games.every((g) => g.isValid)).toBe(true);

    // Filter requiring minWhiteElo >= 2500 & classical time control, EXCLUDING missing values
    const strictRunner = new QualityFilterRunner({
      minWhiteElo: 2500,
      ratingMissingPolicy: 'exclude',
      allowedTimeControlCategories: ['classical'],
      timeControlMissingPolicy: 'exclude',
      allowIncompleteGames: false,
    });

    const strictResults = games.map((g) => strictRunner.evaluate(g));
    expect(strictResults.filter((r) => r.decision.accepted).map((r) => r.decision.gameId)).toEqual([
      games[0].gameId,
    ]);
    // Game 3 had missing Elo -> FILTER_MISSING_WHITE_ELO (NOT treated as 0 / NOT marked invalid!)
    expect(strictResults[2].rejected!.game.isValid).toBe(true);
    expect(strictResults[2].rejected!.exclusionReasons).toContain('FILTER_MISSING_WHITE_ELO');
    expect(strictResults[2].rejected!.exclusionReasons).toContain('FILTER_MISSING_TIME_CONTROL');

    // Game 4 excluded for rating, rapid TC, and incomplete
    expect(strictResults[3].rejected!.exclusionReasons).toContain('FILTER_MIN_WHITE_ELO');
    expect(strictResults[3].rejected!.exclusionReasons).toContain('FILTER_TIME_CONTROL_CATEGORY:rapid');
    expect(strictResults[3].rejected!.exclusionReasons).toContain('FILTER_INCOMPLETE_GAME');

    // Allow missing Elo explicitly while filtering by historical player + date range
    const historicalRunner = new QualityFilterRunner({
      minWhiteElo: 2600,
      ratingMissingPolicy: 'include',
      dateFrom: '1900.01.01',
      dateTo: '1980.12.31',
      players: ['Capablanca', 'Fischer'],
      playerMatchMode: 'substring',
    });

    const histAccepted = games.filter((g) => historicalRunner.evaluate(g).decision.accepted);
    expect(histAccepted).toHaveLength(2);
    expect(histAccepted.map((g) => g.metadata.white)).toEqual([
      'Fischer, Bobby',
      'Capablanca, Jose Raul',
    ]);

    // Check only_missing inspection mode
    const onlyMissingRatingsRunner = new QualityFilterRunner({
      minWhiteElo: 1,
      ratingMissingPolicy: 'only_missing',
    });
    const onlyMissing = games.filter((g) => onlyMissingRatingsRunner.evaluate(g).decision.accepted);
    expect(onlyMissing).toHaveLength(1);
    expect(onlyMissing[0].metadata.white).toBe('Capablanca, Jose Raul');
  });

  it('distinguishes exact PGNs, identical moves with changed metadata, identical moves with reversed colours, and similar games', async () => {
    const baseMoves = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 1/2-1/2';
    const nearMoves = '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. d4 1/2-1/2';

    const pgn = [
      // 1. Original
      `[Event "Event A"]\n[White "Karpov, Anatoly"]\n[Black "Kasparov, Garry"]\n[Result "1/2-1/2"]\n\n${baseMoves}\n`,

      // 2. Literal identical PGN copy
      `[Event "Event A"]\n[White "Karpov, Anatoly"]\n[Black "Kasparov, Garry"]\n[Result "1/2-1/2"]\n\n${baseMoves}\n`,

      // 3. Different metadata/comments, same move sequence & same player orientation
      `[Event "Event B Reprint"]\n[White "Karpov, A."]\n[Black "Kasparov, G."]\n[Result "1/2-1/2"]\n\n1. e4 {book} e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 1/2-1/2\n`,

      // 4. Same move sequence, WHITE and BLACK players REVERSED
      `[Event "Swapped Colours Recording Error"]\n[White "Kasparov, Garry"]\n[Black "Karpov, Anatoly"]\n[Result "1/2-1/2"]\n\n${baseMoves}\n`,

      // 5. Near-duplicate long game (first 16/17 plies identical, diverges on move 9)
      `[Event "Different Move 9"]\n[White "Carlsen, Magnus"]\n[Black "Anand, Viswanathan"]\n[Result "1/2-1/2"]\n\n${nearMoves}\n`,

      // 6. Completely distinct game
      `[Event "Distinct Sicilian"]\n[White "Tal, Mikhail"]\n[Black "Larsen, Bent"]\n[Result "1-0"]\n\n1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 1-0\n`,
    ].join('\n');

    const games = await validateAllPgnGames(pgn);
    const tracker = new GameDuplicateTracker();

    const dupInfos = games.map((g) => tracker.checkAndRegister(g));
    expect(dupInfos[0].classification).toBe('unique');
    expect(dupInfos[1].classification).toBe('exact_pgn_duplicate');
    expect(dupInfos[1].referenceGameId).toBe(games[0].gameId);

    expect(dupInfos[2].classification).toBe('identical_moves_different_metadata');
    expect(dupInfos[2].referenceGameId).toBe(games[0].gameId);

    expect(dupInfos[3].classification).toBe('identical_moves_reversed_players');
    expect(dupInfos[3].referenceGameId).toBe(games[0].gameId);

    expect(dupInfos[4].classification).toBe('near_duplicate_similar_game');
    expect(dupInfos[4].similarityScore).toBeGreaterThanOrEqual(0.85);

    expect(dupInfos[5].classification).toBe('unique');

    // Verify duplicateMode filtering preserves audit metrics
    const runner = new QualityFilterRunner({duplicateMode: 'exclude_all_duplicates'});
    games.forEach((g) => runner.evaluate(g));
    const audit = runner.buildAudit();
    expect(audit.inputRecordCount).toBe(6);
    expect(audit.acceptedRecordCount).toBe(2);
    expect(audit.rejectedRecordCount).toBe(4);
    expect(audit.duplicateCounts.identical_moves_reversed_players).toBe(1);
    expect(audit.duplicateCounts.near_duplicate_similar_game).toBe(1);
  });
});
