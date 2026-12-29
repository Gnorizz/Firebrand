import {createHash} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {
  analyzeDatasetComposition,
  exportAnalyticsToCsv,
  exportAnalyticsToJson,
  exportAnalyticsToSummaryMarkdown,
  proposeSamplingPlan,
} from '../../src/chess/dataset/analytics';
import {createByteStreamFromBytes} from '../../src/chess/dataset/decompression';
import {extractPositionsFromGame} from '../../src/chess/dataset/extractor';
import {createSourceRecordFromTemplate} from '../../src/chess/dataset/provenance';
import {streamPgnGames} from '../../src/chess/dataset/streamingPgn';
import {
  importExternalEvaluationAnnotations,
  parseLichessEvalJsonlRow,
} from '../../src/chess/dataset/teacherEvaluation';
import {validateStreamingPgnEvent} from '../../src/chess/dataset/validator';
import type {ExtractedPositionRecord, ValidatedGameRecord} from '../../src/chess/dataset/types';

async function loadMixedCorpus(): Promise<{
  readonly games: ValidatedGameRecord[];
  readonly positions: ExtractedPositionRecord[];
}> {
  const pgn = [
    [
      `[Event "New York International"]`,
      `[Site "New York"]`,
      `[Date "1924.03.16"]`,
      `[White "Capablanca, Jose Raul"]`,
      `[Black "Lasker, Emanuel"]`,
      `[ECO "D63"]`,
      `[Opening "Queen's Gambit Declined"]`,
      `[TimeControl "40/7200"]`,
      `[Result "1/2-1/2"]`,
      ``,
      `1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 Nbd7 6. Nf3 O-O 1/2-1/2`,
      ``,
    ].join('\n'),
    [
      `[Event "FIDE World Championship"]`,
      `[Site "Reykjavik ISL"]`,
      `[Date "1972.07.23"]`,
      `[White "Fischer, Robert"]`,
      `[Black "Spassky, Boris"]`,
      `[WhiteElo "2785"]`,
      `[BlackElo "2660"]`,
      `[ECO "D59"]`,
      `[Opening "Queen's Gambit Declined"]`,
      `[TimeControl "5400+30"]`,
      `[Result "1-0"]`,
      ``,
      `1. c4 e6 2. Nf3 d5 3. d4 Nf6 4. Nc3 Be7 5. Bg5 O-O 6. e3 h6 1-0`,
      ``,
    ].join('\n'),
    [
      `[Event "Lichess Rated Blitz tournament"]`,
      `[Site "https://lichess.org/demo1"]`,
      `[Date "2024.08.10"]`,
      `[White "TalFan99"]`, // Deliberately contains "Tal" substring to test false-positive protection
      `[Black "SpeedPlayer2"]`,
      `[TimeControl "180+2"]`,
      `[Result "0-1"]`,
      ``,
      `1. e4 {[%eval 0.25]} 1... c5 {[%eval 0.30]} 2. Nf3 d6 3. d4 cxd4 0-1`,
      ``,
    ].join('\n'),
    [
      `[Event "Lichess Rated Blitz tournament"]`,
      `[Site "https://lichess.org/demo2"]`,
      `[Date "2024.08.11"]`,
      `[White "SpeedPlayer2"]`,
      `[Black "BulletAce"]`,
      `[TimeControl "180+0"]`,
      `[Result "*"]`,
      ``,
      `1. e4 e5 2. Qh5 Nc6 3. Bc4 g6 *`,
      ``,
    ].join('\n'),
  ].join('\n');

  const bytes = new TextEncoder().encode(pgn);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const source = createSourceRecordFromTemplate('lichess_standard_games', {
    retrievedAt: '2026-12-28T00:00:00Z',
    originalFilename: 'analytics-mixed.pgn',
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
    const game = validateStreamingPgnEvent(ev, source, {retainRawPgn: false});
    games.push(game);
    const ex = extractPositionsFromGame(game, {
      strategy: 'every_legal_position',
      includeStartingPosition: false,
      includeTerminalPosition: false,
    });
    positions.push(...ex.positions);
  }
  return {games, positions};
}

describe('Phase H — Dataset Analytics, Concentration Diagnostics & Non-Destructive Balancing', () => {
  it('computes honest era, time-control, tournament, eval-coverage, and concentration analytics', async () => {
    const {games, positions} = await loadMixedCorpus();

    const evalSource = createSourceRecordFromTemplate('lichess_evaluations', {
      retrievedAt: '2026-12-28T00:00:00Z',
      originalFilename: 'teacher-subset.jsonl',
      compression: 'none',
      contentFormat: 'jsonl',
      compressedBytes: 256,
      sha256: 'c'.repeat(64),
    });

    // Attach 1 external teacher evaluation matching ply 1 of game 3 (which also has [%eval 0.25])
    const posWithBoth = positions.find((p) => p.previousMoveUci === 'e2e4' && p.ply === 1)!;
    const importedTeacher = importExternalEvaluationAnnotations({
      items: parseLichessEvalJsonlRow({
        fen: posWithBoth.canonicalFen,
        evals: [{depth: 22, knodes: 900, pvs: [{cp: 31, line: 'c7c5 g1f3'}]}],
      }).map((i) => ({...i, datasetPositionId: posWithBoth.positionId})),
      source: evalSource,
    });

    const report = analyzeDatasetComposition({
      games,
      positions,
      teacherEvaluations: importedTeacher.records,
      config: {
        datasetId: 'mixed-analytics-ds',
        datasetVersion: '1.0.0',
        sourceManifestSha256: 'f'.repeat(64),
      },
    });

    expect(report.totalGames).toBe(4);
    expect(report.historicalCoverage.pre_1950).toBe(1);
    expect(report.historicalCoverage.era_1950_1989).toBe(1);
    expect(report.historicalCoverage.era_2010_plus).toBe(2);
    expect(report.timeControlCoverage.classical).toBe(2);
    expect(report.timeControlCoverage.blitz).toBe(2);
    expect(report.tournamentCoverage.world_championship).toBe(1);
    expect(report.tournamentCoverage.online_event).toBe(2);
    expect(report.resultCoverage).toEqual({
      white_win: 1,
      black_win: 1,
      draw: 1,
      unfinished: 1,
      unknown: 0,
    });

    // Historical master exact recognition (no false-positive on "TalFan99")
    expect(report.historicalFiguresRepresentation['José Raúl Capablanca']).toBe(1);
    expect(report.historicalFiguresRepresentation['Bobby Fischer']).toBe(1);
    expect(report.historicalFiguresRepresentation['Mikhail Tal']).toBe(0);

    // Evaluation separation check
    expect(report.evaluationCoverage.teacherLabelledPositions).toBe(1);
    expect(report.evaluationCoverage.pgnAnnotatedPositions).toBe(2);
    expect(report.evaluationCoverage.bothTeacherAndPgnPositions).toBe(1);
    expect(report.evaluationCoverage.meanTeacherDepth).toBe(22);

    // Honest tactical/positional unknown_unclassified enforcement
    expect(report.strategicTacticalCounts.unknown_unclassified).toBe(positions.length);
    expect(report.strategicTacticalCounts.verifiedSourceAnnotated).toBe(0);

    // Concentration and measurable warnings
    expect(report.concentration.playerHerfindahlIndex).toBeGreaterThan(0);
    expect(report.biasWarnings.length).toBeGreaterThanOrEqual(1);

    // Non-destructive balancing proposal
    const proposal = proposeSamplingPlan(report, {
      targetTimeControlShares: {classical: 0.7, blitz: 0.2, bullet: 0.1},
      maxGamesPerPlayer: 1,
      maxPositionsPerEcoFamily: 15,
    });

    expect(proposal.nonDestructive).toBe(true);
    expect(proposal.applied).toBe(false);
    expect(proposal.cappedPlayers).toContain('SpeedPlayer2');
    expect(proposal.timeControlMultipliers.bullet).toBe(0);
    expect(proposal.warnings.some((w) => w.includes('bullet'))).toBe(true);
    expect(games).toHaveLength(4); // Source dataset completely unmutated

    // Reproducibility fields across JSON / CSV / Markdown exports
    const jsonText = exportAnalyticsToJson(report);
    const csvText = exportAnalyticsToCsv(report);
    const mdText = exportAnalyticsToSummaryMarkdown(report, proposal);

    expect(JSON.parse(jsonText).analysisConfigDigest).toBe(report.analysisConfigDigest);
    expect(csvText).toContain(report.analysisConfigDigest);
    expect(csvText).toContain('teacherLabelledPositions');
    expect(mdText).toContain(report.analysisConfigDigest);
    expect(mdText).toContain('Non-Destructive Balancing Proposal');
  });
});
