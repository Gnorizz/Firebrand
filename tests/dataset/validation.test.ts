import {createHash} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {createByteStreamFromBytes} from '../../src/chess/dataset/decompression';
import {runValidatedDatasetPipeline} from '../../src/chess/dataset/pipeline';
import {createSourceRecordFromTemplate} from '../../src/chess/dataset/provenance';
import {streamPgnGames} from '../../src/chess/dataset/streamingPgn';
import {
  validateStreamingPgnEvent,
  validateUciGameSequence,
} from '../../src/chess/dataset/validator';

function makeUncompressedPgnSource(rawPgn: string, templateId: 'lichess_standard_games' | 'lichess_broadcasts' = 'lichess_standard_games') {
  const bytes = new TextEncoder().encode(rawPgn);
  const sha = createHash('sha256').update(bytes).digest('hex');
  return {
    bytes,
    source: createSourceRecordFromTemplate(templateId, {
      retrievedAt: '2026-12-28T00:00:00Z',
      originalFilename: 'validation-fixture.pgn',
      compression: 'none',
      contentFormat: 'pgn',
      compressedBytes: bytes.byteLength,
      sha256: sha,
    }),
  };
}

describe('Phase D — Native FirebrandCore Game Validation', () => {
  it('validates castling, en passant, promotions, checkmate, stalemate, missing Result, and special failures across multi-game streams', async () => {
    const pgnCollection = [
      // 1. Valid complete checkmate (Scholar's Mate) + castling test in next
      `[Event "Valid Checkmate"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0\n`,

      // 2. Valid en passant, both castlings, and promotion
      `[Event "EP Castle Promo"]\n[FEN "r3k2r/pp1p2pp/8/2pP4/8/8/PPP1PPPP/R3K2R w KQkq c6 0 1"]\n[SetUp "1"]\n[Result "0-1"]\n\n1. dxc6 O-O 2. O-O-O Rab8 3. cxd7 Rf7 4. d8=Q+ Rf8 5. Qxf8+ Kxf8 0-1\n`,

      // 3. Valid stalemate from custom FEN
      `[Event "Valid Stalemate"]\n[FEN "7k/8/6K1/5Q2/8/8/8/8 w - - 0 1"]\n[SetUp "1"]\n[Result "1/2-1/2"]\n\n1. Qf7 1/2-1/2\n`,

      // 4. Valid incomplete game with NO [Result] header at all
      `[Event "Missing Result Header Should Still Be Valid Incomplete"]\n[White "Alekhine"]\n[Black "Capablanca"]\n\n1. d4 Nf6 2. c4 e6 3. Nc3 Bb4\n`,

      // 5. Invalid SAN / move after terminal position (move after Qxf7#)
      `[Event "Move After Checkmate"]\n[Result "1-0"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# Kxf7 1-0\n`,

      // 6. Contradictory result (White checkmates Black, claimed 0-1)
      `[Event "Contradictory Checkmate Result"]\n[Result "0-1"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 0-1\n`,

      // 7. Unsupported variant (Chess960)
      `[Event "Variant Chess960"]\n[Variant "Chess960"]\n[Result "*"]\n\n1. e4 e5 *\n`,

      // 8. Invalid starting FEN (no black king)
      `[Event "Invalid Start FEN"]\n[FEN "8/8/8/8/8/8/4P3/4K3 w - - 0 1"]\n[SetUp "1"]\n[Result "*"]\n\n1. e4 *\n`,

      // 9. False checkmate suffix claim (# when only check +)
      `[Event "False Mate Claim"]\n[Result "*"]\n\n1. e4 e5 2. Qh5 g6 3. Qxe5# *\n`,
    ].join('\n');

    const {bytes, source} = makeUncompressedPgnSource(pgnCollection);
    const results = [];
    for await (const ev of streamPgnGames(createByteStreamFromBytes(bytes, 64), {
      sourceId: source.sourceId,
    })) {
      results.push(validateStreamingPgnEvent(ev, source, {retainRawPgn: true}));
    }

    expect(results).toHaveLength(9);

    // 1. Scholar's Mate
    expect(results[0].validationStatus).toBe('valid_complete');
    expect(results[0].isValid).toBe(true);
    expect(results[0].finalTerminalState).toBe('checkmate');
    expect(results[0].moves[results[0].moves.length - 1].isCheckmate).toBe(true);

    // 2. EP + Castling + Promotion
    expect(results[1].validationStatus).toBe('valid_complete');
    expect(results[1].moves[0].isEnPassant).toBe(true);
    expect(results[1].moves[1].isCastleKingside).toBe(true);
    expect(results[1].moves[2].isCastleQueenside).toBe(true);
    expect(results[1].moves[6].isPromotion).toBe(true);
    expect(results[1].moves[6].isCheck).toBe(true);
    expect(results[1].metadata.result).toBe('0-1');

    // 3. Stalemate
    expect(results[2].validationStatus).toBe('valid_complete');
    expect(results[2].finalTerminalState).toBe('stalemate');

    // 4. Missing Result -> valid_incomplete (NOT rejected)
    expect(results[3].validationStatus).toBe('valid_incomplete');
    expect(results[3].isValid).toBe(true);
    expect(results[3].isComplete).toBe(false);
    expect(results[3].metadata.white).toBe('Alekhine');
    expect(results[3].metadata.whiteElo).toBeUndefined();

    // 5. Move after terminal position
    expect(results[4].validationStatus).toBe('illegal_move');
    expect(results[4].isValid).toBe(false);
    expect(results[4].diagnostics[0].code).toBe('MOVE_AFTER_TERMINAL_POSITION');
    expect(results[4].diagnostics[0].ply).toBe(8);

    // 6. Contradictory checkmate result
    expect(results[5].validationStatus).toBe('contradictory_result');
    expect(results[5].isValid).toBe(false);
    expect(results[5].diagnostics[0].code).toBe('RESULT_CONTRADICTS_CHECKMATE');

    // 7. Unsupported variant
    expect(results[6].validationStatus).toBe('unsupported_variant');
    expect(results[6].isValid).toBe(false);

    // 8. Invalid starting FEN
    expect(results[7].validationStatus).toBe('invalid_starting_position');
    expect(results[7].isValid).toBe(false);

    // 9. False checkmate suffix claim
    expect(results[8].validationStatus).toBe('illegal_move');
    expect(results[8].diagnostics[0].code).toBe('INVALID_SAN_CHECK_SUFFIX');
    expect(results[8].diagnostics[0].ply).toBe(5);
  });

  it('validates direct UCI move sequences cleanly and catches illegal UCI moves & post-mate UCI moves', () => {
    const dummySource = createSourceRecordFromTemplate('lichess_standard_games', {
      retrievedAt: '2026-12-28T00:00:00Z',
      originalFilename: 'uci.pgn',
      compression: 'none',
      contentFormat: 'pgn',
      compressedBytes: 10,
      sha256: 'a'.repeat(64),
    });

    const valid = validateUciGameSequence({
      source: dummySource,
      recordIndex: 1,
      uciMoves: ['e2e4', 'e7e5', 'd1h5', 'b8c6', 'f1c4', 'g8f6', 'h5f7'],
      metadata: {result: '1-0'},
    });
    expect(valid.validationStatus).toBe('valid_complete');
    expect(valid.finalTerminalState).toBe('checkmate');
    expect(valid.moves[6].canonicalSan).toBe('Qxf7#');

    const illegalUci = validateUciGameSequence({
      source: dummySource,
      recordIndex: 2,
      uciMoves: ['e2e4', 'e7e5', 'e1e5'],
    });
    expect(illegalUci.validationStatus).toBe('illegal_move');
    expect(illegalUci.diagnostics[0].code).toBe('ILLEGAL_UCI_MOVE');
    expect(illegalUci.diagnostics[0].ply).toBe(3);

    const postMateUci = validateUciGameSequence({
      source: dummySource,
      recordIndex: 3,
      uciMoves: ['f2f3', 'e7e5', 'g2g4', 'd8h4', 'e1f2'],
    });
    expect(postMateUci.validationStatus).toBe('illegal_move');
    expect(postMateUci.diagnostics[0].code).toBe('MOVE_AFTER_TERMINAL_POSITION');
  });

  it('integrates malformed recovery cleanly inside runValidatedDatasetPipeline', async () => {
    const mixed = [
      `[Event "Malformed Header"]\n[UnclosedHeader\n1. e4 e5 *\n`,
      `[Event "Good Game"]\n[White "Fischer, Robert"]\n[Black "Spassky, Boris"]\n[Date "1972.07.16"]\n[TimeControl "5400+30"]\n[Result "1-0"]\n\n1. e4 c5 2. Nf3 d6 1-0\n`,
    ].join('\n');

    const {bytes, source} = makeUncompressedPgnSource(mixed, 'lichess_broadcasts');
    const summary = await runValidatedDatasetPipeline({
      source,
      byteStream: createByteStreamFromBytes(bytes, 32),
    });

    expect(summary.status).toBe('completed');
    expect(summary.totalGamesSeen).toBe(2);
    expect(summary.validationStatusCounts.invalid_pgn).toBe(1);
    expect(summary.validationStatusCounts.valid_complete).toBe(1);
    expect(summary.rejectedGamesSample).toHaveLength(1);
    expect(summary.rejectedGamesSample[0].exclusionReasons[0]).toBe('VALIDATION_FAILED:invalid_pgn');
    expect(summary.acceptedDiversity.totalGames).toBe(1);
    expect(summary.acceptedDiversity.timeControlCounts.classical).toBe(1);
    expect(summary.acceptedDiversity.historicalPeriodCounts.era_1950_1989).toBe(1);
  });
});
