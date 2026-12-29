import {createHash} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {createByteStreamFromBytes} from '../../src/chess/dataset/decompression';
import {extractPositionsFromGame} from '../../src/chess/dataset/extractor';
import {classifyPositionGamePhase} from '../../src/chess/dataset/phaseClassification';
import {runValidatedDatasetPipeline} from '../../src/chess/dataset/pipeline';
import {createSourceRecordFromTemplate} from '../../src/chess/dataset/provenance';
import {streamPgnGames} from '../../src/chess/dataset/streamingPgn';
import {validateStreamingPgnEvent} from '../../src/chess/dataset/validator';
import {FirebrandCore} from '../../src/chess/engine/core/FirebrandCore';
import type {ExtractedPositionRecord, ValidatedGameRecord} from '../../src/chess/dataset/types';

async function loadBroadcastGame(pgn: string): Promise<ValidatedGameRecord> {
  const bytes = new TextEncoder().encode(pgn);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const source = createSourceRecordFromTemplate('lichess_broadcasts', {
    retrievedAt: '2026-12-28T00:00:00Z',
    originalFilename: 'broadcast-sample.pgn',
    compression: 'none',
    contentFormat: 'pgn',
    compressedBytes: bytes.byteLength,
    sha256: sha,
  });
  for await (const ev of streamPgnGames(createByteStreamFromBytes(bytes, 128), {
    sourceId: source.sourceId,
  })) {
    return validateStreamingPgnEvent(ev, source, {retainRawPgn: true});
  }
  throw new Error('No game parsed in test.');
}

describe('Phase E — Game Phase Classification, Position Extraction & Historical Diversity', () => {
  it('classifies opening, middlegame, endgame, and transitional_uncertain deterministically from board geometry', () => {
    const startPhase = classifyPositionGamePhase(
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    );
    expect(startPhase.phase).toBe('opening');
    expect(startPhase.evidence.isAutomatedHeuristic).toBe(true);
    expect(startPhase.evidence.totalNonPawnMaterialPoints).toBe(62);

    const middlegamePhase = classifyPositionGamePhase(
      'r2qr1k1/1p1nbppp/p2p1n2/4p3/3NP1b1/2N1BP2/PPPQ2PP/2KR1B1R w - - 2 12',
    );
    expect(middlegamePhase.phase).toBe('middlegame');
    expect(middlegamePhase.evidence.minorPiecesOnBackRank).toBeLessThan(3);

    const endgamePhase = classifyPositionGamePhase(
      '8/5pk1/6p1/8/3R4/6P1/4PK2/2r5 w - - 0 42',
    );
    expect(endgamePhase.phase).toBe('endgame');
    expect(endgamePhase.evidence.queensRemaining).toBe(0);

    // Berlin Endgame (0 queens, 4 rooks, 5 minors = 35 non-pawn pts): transitional / uncertain
    const berlinTransitional = classifyPositionGamePhase(
      'r1bk1b1r/ppp2ppp/2p5/4Pn2/8/5N2/PPP2PPP/RNB1K2R w KQ - 0 9',
    );
    expect(berlinTransitional.phase).toBe('transitional_uncertain');
  });

  it('extracts positions with exact FENs, moves, lineage, CC BY-SA 4.0 provenance, and zero-tampering reproducibility', async () => {
    const pgn = [
      `[Event "FIDE World Championship"]`,
      `[Site "Reykjavik ISL"]`,
      `[Date "1972.07.23"]`,
      `[White "Fischer, Robert"]`,
      `[Black "Spassky, Boris"]`,
      `[WhiteElo "2785"]`,
      `[BlackElo "2660"]`,
      `[TimeControl "5400+30"]`,
      `[ECO "D59"]`,
      `[Opening "Queen's Gambit Declined"]`,
      `[Result "1-0"]`,
      ``,
      `1. c4 e6 2. Nf3 d5 3. d4 Nf6 4. Nc3 Be7 5. Bg5 O-O 6. e3 h6 7. Bh4 b6 1-0`,
      ``,
    ].join('\n');

    const game = await loadBroadcastGame(pgn);
    const {positions, audit} = extractPositionsFromGame(game, {
      strategy: 'every_legal_position',
      includeStartingPosition: true,
      includeTerminalPosition: true,
    });

    expect(audit.acceptedPositionsCount).toBe(15); // ply 0..14
    expect(positions[0].ply).toBe(0);
    expect(positions[0].previousMoveUci).toBeUndefined();
    expect(positions[0].nextMoveSan).toBe('c4');
    expect(positions[0].nextMoveUci).toBe('c2c4');
    expect(positions[0].playerToMove).toBe('Fischer, Robert');
    expect(positions[0].playerRating).toBe(2785);
    expect(positions[0].opponentRating).toBe(2660);

    // Check mid-game position reproducibility
    const pos4 = positions[4];
    expect(pos4.ply).toBe(4);
    expect(pos4.fullmoveNumber).toBe(3);
    expect(pos4.sideToMove).toBe('w');
    expect(pos4.previousMoveSan).toBe('d5');
    expect(pos4.previousMoveUci).toBe('d7d5');
    expect(pos4.nextMoveSan).toBe('d4');
    expect(pos4.nextMoveUci).toBe('d2d4');

    // Applying nextMoveUci onto canonicalFen produces positions[5].canonicalFen exactly
    const coreVerify = FirebrandCore.fromFen(pos4.canonicalFen);
    expect(coreVerify.makeUciMove(pos4.nextMoveUci!)).not.toBeNull();
    expect(coreVerify.toFen()).toBe(positions[5].canonicalFen);

    // Preserves Lichess Broadcast CC-BY-SA-4.0 licence & attribution + honest tactical status
    expect(pos4.spdxLicence).toBe('CC-BY-SA-4.0');
    expect(pos4.shareAlikeRequired).toBe(true);
    expect(pos4.attributionRequired).toBe(true);
    expect(pos4.tacticalPositionalCategory).toBe('unknown_unclassified');
    expect(pos4.gameId).toBe(game.gameId);
    expect(pos4.eco).toBe('D59');
  });

  it('produces reproducible deterministic random sampling, prevents repeat/long-game flooding, and tracks multi-era chess diversity', async () => {
    const multiEraCorpus = [
      // Historical classical pre-1950 (Capablanca)
      `[Event "New York International"]\n[White "Capablanca, Jose Raul"]\n[Black "Marshall, Frank"]\n[Date "1918.10.23"]\n[TimeControl "7200+0"]\n[ECO "C89"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 O-O 8. c3 d5 1-0\n`,
      // 1950-1989 (Tal vs Karpov Candidate-level)
      `[Event "Moscow Candidates"]\n[White "Tal, Mikhail"]\n[Black "Karpov, Anatoly"]\n[Date "1979.04.12"]\n[WhiteElo "2615"]\n[BlackElo "2705"]\n[TimeControl "5400+30"]\n[ECO "B42"]\n[Result "1/2-1/2"]\n\n1. e4 c5 2. Nf3 e6 3. d4 cxd4 4. Nxd4 a6 5. Bd3 Nf6 6. O-O d6 1/2-1/2\n`,
      // 1990-2009 (Kasparov World Championship)
      `[Event "World Chess Championship"]\n[White "Kasparov, Garry"]\n[Black "Anand, Viswanathan"]\n[Date "1995.09.25"]\n[WhiteElo "2795"]\n[BlackElo "2725"]\n[TimeControl "5400+30"]\n[ECO "C80"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Nxe4 6. d4 b5 7. Bb3 d5 1-0\n`,
      // 2010+ modern game with a threefold repetition shuffle to verify intra-game repeat suppression
      `[Event "Rated Blitz Game"]\n[Site "https://lichess.org/demo1"]\n[White "Carlsen, Magnus"]\n[Black "Firouzja, Alireza"]\n[Date "2024.02.10"]\n[WhiteElo "2830"]\n[BlackElo "2760"]\n[TimeControl "180+2"]\n[ECO "A04"]\n[Result "1/2-1/2"]\n\n1. Nf3 Nf6 2. Ng1 Ng8 3. Nf3 Nf6 4. Ng1 Ng8 5. Nf3 Nf6 1/2-1/2\n`,
    ].join('\n');

    const bytes = new TextEncoder().encode(multiEraCorpus);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const source = createSourceRecordFromTemplate('lichess_standard_games', {
      retrievedAt: '2026-12-28T00:00:00Z',
      originalFilename: 'diverse-corpus.pgn',
      compression: 'none',
      contentFormat: 'pgn',
      compressedBytes: bytes.byteLength,
      sha256: sha,
    });

    const extractedRunA: ExtractedPositionRecord[] = [];
    const summaryA = await runValidatedDatasetPipeline({
      source,
      byteStream: createByteStreamFromBytes(bytes, 96),
      extractionConfig: {
        strategy: 'deterministic_random',
        seed: 20261228,
        sampleProbability: 0.65,
        maxPositionsPerGame: 5,
        maxRepeatsPerPositionInGame: 1,
      },
      onExtractedPosition: (pos) => {
        extractedRunA.push(pos);
      },
    });

    const extractedRunB: ExtractedPositionRecord[] = [];
    await runValidatedDatasetPipeline({
      source,
      byteStream: createByteStreamFromBytes(bytes, 47),
      extractionConfig: {
        strategy: 'deterministic_random',
        seed: 20261228,
        sampleProbability: 0.65,
        maxPositionsPerGame: 5,
        maxRepeatsPerPositionInGame: 1,
      },
      onExtractedPosition: (pos) => {
        extractedRunB.push(pos);
      },
    });

    // Exact reproducibility across different stream chunk sizes with explicit seed
    expect(extractedRunA.map((p) => p.positionId)).toEqual(
      extractedRunB.map((p) => p.positionId),
    );
    expect(summaryA.extractionAudit!.exclusionReasonCounts.SAMPLING_REPEATED_POSITION_IN_GAME).toBeGreaterThan(0);

    // Diversity analytics check across eras, time controls, and event tiers
    const div = summaryA.acceptedDiversity;
    expect(div.totalGames).toBe(4);
    expect(div.historicalPeriodCounts).toEqual({
      pre_1950: 1,
      era_1950_1989: 1,
      era_1990_2009: 1,
      era_2010_plus: 1,
      unknown: 0,
    });
    expect(div.timeControlCounts.classical).toBe(3);
    expect(div.timeControlCounts.blitz).toBe(1);
    expect(div.eventTierCounts.world_championship).toBe(1);
    expect(div.eventTierCounts.candidates).toBe(1);
    expect(div.eventTierCounts.international_tournament).toBe(1);
    expect(div.eventTierCounts.online_rated).toBe(1);
    expect(div.uniquePlayerCount).toBe(8);
    expect(div.uniqueEcoCount).toBe(4);
    expect(div.tacticalPositionalCounts.unknown_unclassified).toBe(div.totalExtractedPositions);

    // Also test balanced_by_phase & opening_family_quota modes cleanly
    const balancedPositions: ExtractedPositionRecord[] = [];
    const balancedSummary = await runValidatedDatasetPipeline({
      source,
      byteStream: createByteStreamFromBytes(bytes, 128),
      extractionConfig: {
        strategy: 'balanced_by_phase',
        quotaPerBucket: 2,
      },
      onExtractedPosition: (pos) => {
        balancedPositions.push(pos);
      },
    });
    expect(balancedSummary.extractionAudit!.samplingPhaseCounts.opening).toBeLessThanOrEqual(2);
    expect(balancedPositions.every((p) => p.phase !== 'transitional_uncertain')).toBe(true);
  });
});
