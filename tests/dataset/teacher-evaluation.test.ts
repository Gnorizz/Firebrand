import {createHash} from 'node:crypto';
import {describe, expect, it} from 'vitest';
import {UciEngineAdapter, type UciTransportLike} from '../../src/chess/arena/uci/uciAdapter';
import {createByteStreamFromBytes} from '../../src/chess/dataset/decompression';
import {extractPositionsFromGame} from '../../src/chess/dataset/extractor';
import {createBundledStockfishNodeTransport} from '../../src/chess/dataset/node/uciProcessAdapter';
import {createSourceRecordFromTemplate} from '../../src/chess/dataset/provenance';
import {streamPgnGames} from '../../src/chess/dataset/streamingPgn';
import {
  acquireTeacherEvaluations,
  assertValidExternalTeacherMetadata,
  evaluateTeacherQualityBatch,
  importExternalEvaluationAnnotations,
  parseLichessEvalJsonlRow,
  resolveCanonicalPositionIdentity,
  validateAndConvertPvToSan,
} from '../../src/chess/dataset/teacherEvaluation';
import {
  areWhiteScoresConflicting,
  normaliseScoreToWhitePerspective,
  parseTeacherScoreFromUci,
} from '../../src/chess/dataset/teacherScore';
import {validateStreamingPgnEvent} from '../../src/chess/dataset/validator';
import type {ExtractedPositionRecord, TeacherEvaluationRecord} from '../../src/chess/dataset/types';

class ScriptedUciTransport implements UciTransportLike {
  private readonly lineListeners = new Set<(line: string) => void>();
  private readonly errorListeners = new Set<(err: string) => void>();
  private readonly responder: (cmd: string, emit: (line: string) => void) => void;
  public readonly sentCommands: string[] = [];

  public constructor(responder: (cmd: string, emit: (line: string) => void) => void) {
    this.responder = responder;
  }

  public send(command: string): void {
    this.sentCommands.push(command);
    const emit = (line: string) => {
      for (const cb of this.lineListeners) cb(line);
    };
    queueMicrotask(() => this.responder(command, emit));
  }

  public onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }

  public onError(listener: (error: string) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  public close(): void {
    this.lineListeners.clear();
    this.errorListeners.clear();
  }
}

async function extractSamplePositions(pgn: string): Promise<ExtractedPositionRecord[]> {
  const bytes = new TextEncoder().encode(pgn);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const source = createSourceRecordFromTemplate('lichess_standard_games', {
    retrievedAt: '2026-12-28T00:00:00Z',
    originalFilename: 'teacher-sample.pgn',
    compression: 'none',
    contentFormat: 'pgn',
    compressedBytes: bytes.byteLength,
    sha256: sha,
  });

  const positions: ExtractedPositionRecord[] = [];
  for await (const ev of streamPgnGames(createByteStreamFromBytes(bytes, 256), {
    sourceId: source.sourceId,
  })) {
    const game = validateStreamingPgnEvent(ev, source, {retainRawPgn: false});
    const res = extractPositionsFromGame(game, {
      strategy: 'every_legal_position',
      includeStartingPosition: true,
      includeTerminalPosition: false,
    });
    positions.push(...res.positions);
  }
  return positions;
}

describe('Phase F — Teacher Evaluation Normalisation, Real UCI Stockfish Execution & Quality Control', () => {
  it('normalises centipawn and mate scores to White perspective with minimax bound inversion', () => {
    const parsedBlack = parseTeacherScoreFromUci(
      {kind: 'centipawns', value: 145, perspective: 'side_to_move', bound: 'lowerbound'},
      'side_to_move',
    );
    expect(parsedBlack.ok).toBe(true);
    if (!parsedBlack.ok) return;

    const normBlack = normaliseScoreToWhitePerspective(parsedBlack.raw, 'b');
    expect(normBlack.ok).toBe(true);
    if (normBlack.ok && normBlack.whiteScore.type === 'centipawns') {
      expect(normBlack.whiteScore.whiteRelativeCentipawns).toBe(-145);
      expect(normBlack.whiteScore.bound).toBe('upperbound');
      expect(normBlack.whiteScore.originalCentipawns).toBe(145);
      expect(normBlack.whiteScore.originalPerspective).toBe('side_to_move');
      expect(normBlack.whiteScore.originalSideToMove).toBe('b');
    }

    // White-relative mate stays distinct from centipawns; Black mate-in-3 becomes -3
    const normMate = normaliseScoreToWhitePerspective(
      {type: 'mate', mateInMoves: 3, perspective: 'side_to_move', bound: 'upperbound'},
      'b',
    );
    expect(normMate.ok).toBe(true);
    if (normMate.ok && normMate.whiteScore.type === 'mate') {
      expect(normMate.whiteScore.whiteRelativeMateInMoves).toBe(-3);
      expect(normMate.whiteScore.bound).toBe('lowerbound');
    }

    // Mate-in-0 preserves matedSide without numeric sign loss
    const normMateZero = normaliseScoreToWhitePerspective(
      {type: 'mate', mateInMoves: 0, perspective: 'side_to_move', bound: 'exact'},
      'b',
    );
    expect(normMateZero.ok).toBe(true);
    if (normMateZero.ok && normMateZero.whiteScore.type === 'mate') {
      expect(normMateZero.whiteScore.whiteRelativeMateInMoves).toBe(0);
      expect(normMateZero.whiteScore.matedSide).toBe('b');
    }

    // Invalid scores must never pass silently
    const invalidNan = parseTeacherScoreFromUci(
      {kind: 'centipawns', value: Number.NaN, perspective: 'side_to_move'},
      'side_to_move',
    );
    expect(invalidNan.ok).toBe(false);

    const invalidFloat = parseTeacherScoreFromUci(
      {kind: 'centipawns', value: 12.5, perspective: 'side_to_move'},
      'side_to_move',
    );
    expect(invalidFloat.ok).toBe(false);
  });

  it('blocks labelling FIREBRAND as an external teacher engine', () => {
    expect(() =>
      assertValidExternalTeacherMetadata({engineId: 'firebrand', engineName: 'FIREBRAND 0.4.0'}),
    ).toThrow(/Forbidden teacher substitution/i);
    expect(() =>
      assertValidExternalTeacherMetadata({engineId: 'stockfish-19', engineName: 'Stockfish 19'}),
    ).not.toThrow();
  });

  it('canonicalises FEN 4-field position keys ignoring non-capturable en-passant target squares', () => {
    // After 1. e4, Black has no pawn on d4 or f4, so e3 is phantom EP
    const afterE4 = resolveCanonicalPositionIdentity(
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
    );
    const sameWithoutEp = resolveCanonicalPositionIdentity(
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
    );
    expect(afterE4.canonicalPositionKey).toBe(sameWithoutEp.canonicalPositionKey);
    expect(afterE4.firebrandPositionKey).toBe(sameWithoutEp.firebrandPositionKey);

    // Real capturable EP: White pawn on e5 and Black plays d7-d5 -> d6 IS effective
    const capturableEp = resolveCanonicalPositionIdentity(
      'rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2',
    );
    const noEp = resolveCanonicalPositionIdentity(
      'rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
    );
    expect(capturableEp.canonicalPositionKey).not.toBe(noEp.canonicalPositionKey);
    expect(capturableEp.firebrandPositionKey).not.toBe(noEp.firebrandPositionKey);
  });

  it('executes genuine bundled Stockfish 19.0.2 Lite WASM via UCI over fixed depth and validates real PV/scores', async () => {
    const pgn = [
      `[Event "Teacher Acquisition Sample"]`,
      `[Site "Local"]`,
      `[Date "2024.06.01"]`,
      `[White "Alpha"]`,
      `[Black "Beta"]`,
      `[Result "*"]`,
      ``,
      `1. e4 e5 2. Nf3 *`,
      ``,
    ].join('\n');

    const extracted = await extractSamplePositions(pgn);
    // Include one White-to-move position, one Black-to-move position, and add a legal forced mate-in-1 (Black to move: ...Rd1#)
    const mateInOneSource = extracted[0];
    const mateInOnePos: ExtractedPositionRecord = {
      ...mateInOneSource,
      positionId: 'custom-mate-in-1-black',
      canonicalFen: '3r2k1/5ppp/8/8/8/8/5PPP/6K1 b - - 0 1',
      sideToMove: 'b',
    };
    const batch = [extracted[1], extracted[2], mateInOnePos];

    const sfHandle = createBundledStockfishNodeTransport();
    const adapter = new UciEngineAdapter({
      id: 'bundled-stockfish-19-lite',
      fallbackName: 'Stockfish 19 Lite WASM',
      fallbackVersion: '19.0.2',
      transport: sfHandle.transport,
      capabilities: {
        maxDepth: true,
        maxNodes: true,
        maxTimeMs: true,
        uciOptions: true,
      },
    });

    try {
      const result = await acquireTeacherEvaluations({
        positions: batch,
        adapter,
        engineFamily: 'stockfish',
        binaryOrAssetSha256: sfHandle.combinedSha256,
        requestedOptions: {Threads: 1, Hash: 16},
        strictOptionValidation: true,
        searchLimits: {mode: 'fixed_depth', depth: 4, timeMs: 8000},
        clearHashBetweenPositions: true,
        runId: 'real-sf-test',
      });

      expect(result.status).toBe('completed');
      expect(result.validCount).toBe(3);
      expect(result.failedCount).toBe(0);
      expect(result.engineMetadata.engineName).toMatch(/Stockfish/i);
      expect(result.engineMetadata.configuredOptions.Threads).toBe(1);
      expect(result.rejectedRequestedOptions).toHaveLength(0);

      for (const rec of result.records) {
        expect(rec.status).toBe('valid');
        expect(rec.depth).toBeGreaterThanOrEqual(1);
        expect(rec.pvUci.length).toBeGreaterThanOrEqual(1);
        expect(rec.pvSan.length).toBe(rec.pvUci.length);
        expect(rec.whiteScore).toBeDefined();
      }

      // Mate-in-1 for Black must yield negative whiteRelativeMateInMoves === -1
      const mateRec = result.records.find((r) => r.datasetPositionId === 'custom-mate-in-1-black');
      expect(mateRec?.whiteScore?.type).toBe('mate');
      if (mateRec?.whiteScore?.type === 'mate') {
        expect(mateRec.whiteScore.whiteRelativeMateInMoves).toBe(-1);
        expect(mateRec.whiteScore.originalSideToMove).toBe('b');
        expect(mateRec.whiteScore.originalMateInMoves).toBe(1);
      }

      // Verify unknown option fails strict validation cleanly
      await expect(
        acquireTeacherEvaluations({
          positions: [extracted[1]],
          adapter,
          requestedOptions: {NonExistentOptionXYZ: 42},
          strictOptionValidation: true,
          searchLimits: {mode: 'fixed_depth', depth: 2},
        }),
      ).rejects.toThrow(/option validation failed/i);
    } finally {
      adapter.dispose();
    }
  });

  it('supports cancellation, checkpoints, resume, invalid PV detection, and retry behaviour', async () => {
    const pgn = `[Event "Test"]\n[White "W"]\n[Black "B"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 *\n`;
    const positions = await extractSamplePositions(pgn);
    const abortController = new AbortController();
    let searchCalls = 0;

    const makeAdapter = (mode: 'abort_after_one' | 'normal') => {
      const transport = new ScriptedUciTransport((cmd, emit) => {
        if (cmd === 'uci') {
          emit('id name MockTeacher 1.0');
          emit('id author TestAuthor');
          emit('option name Hash type spin default 16 min 1 max 1024');
          emit('uciok');
        } else if (cmd === 'isready') {
          emit('readyok');
        } else if (cmd.startsWith('go ')) {
          searchCalls += 1;
          if (searchCalls === 1 && mode === 'abort_after_one') {
            emit('info depth 4 nodes 400 score cp 25 pv e7e5');
            emit('bestmove e7e5');
            abortController.abort();
          } else if (cmd.includes('go nodes') || searchCalls === 2) {
            // Return illegal PV on pos #2 to exercise invalid_pv detection + retry
            emit('info depth 4 nodes 350 score cp 15 pv e1e8');
            emit('bestmove e1e8');
          } else {
            emit('info depth 5 nodes 900 score cp 30 pv g1f3');
            emit('bestmove g1f3');
          }
        }
      });

      return new UciEngineAdapter({
        id: 'mock-teacher',
        fallbackName: 'MockTeacher 1.0',
        fallbackVersion: '1.0',
        transport,
        capabilities: {maxDepth: true, maxNodes: true, maxTimeMs: true, uciOptions: true},
      });
    };

    const firstRun = await acquireTeacherEvaluations({
      positions: positions.slice(1, 4), // ply 1, 2, 3
      adapter: makeAdapter('abort_after_one'),
      searchLimits: {mode: 'fixed_depth', depth: 4},
      checkpointInterval: 1,
      signal: abortController.signal,
      runId: 'resume-run-1',
    });

    expect(firstRun.status).toBe('cancelled');
    expect(firstRun.checkpoint.completedPositionIds).toHaveLength(1);

    // Resume from checkpoint on second adapter: should skip already completed position 1
    const secondRun = await acquireTeacherEvaluations({
      positions: positions.slice(1, 4),
      adapter: makeAdapter('normal'),
      searchLimits: {mode: 'fixed_depth', depth: 4},
      resumeFromCheckpoint: firstRun.checkpoint,
      maxAttempts: 2,
      runId: 'resume-run-1',
    });

    expect(secondRun.status).toBe('completed');
    expect(secondRun.skippedFromCheckpoint).toBe(1);
    expect(secondRun.records.some((r) => r.status === 'invalid_pv')).toBe(true);
  });

  it('imports external Lichess JSONL evaluations and flags conflicts/duplicates without discarding records', () => {
    const lichessSource = createSourceRecordFromTemplate('lichess_evaluations', {
      retrievedAt: '2026-12-28T00:00:00Z',
      originalFilename: 'lichess_evals_sample.jsonl',
      compression: 'none',
      contentFormat: 'jsonl',
      compressedBytes: 512,
      sha256: 'b'.repeat(64),
    });

    const row = {
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
      evals: [
        {depth: 36, knodes: 12000, pvs: [{cp: 28, line: 'e7e5 g1f3 b8c6'}]},
        {depth: 18, knodes: 800, pvs: [{cp: -200, line: 'c7c5'}]}, // conflicting eval for quality audit
        {depth: 36, knodes: 12000, pvs: [{cp: 28, line: 'e7e5 g1f3 b8c6'}]}, // duplicate
        {depth: 20, knodes: 500, pvs: [{cp: 40, line: 'e7e9'}]}, // illegal PV move
      ],
    };

    const parsedInputs = parseLichessEvalJsonlRow(row);
    expect(parsedInputs).toHaveLength(4);

    const imported = importExternalEvaluationAnnotations({
      items: parsedInputs,
      source: lichessSource,
    });

    expect(imported.validCount).toBe(3); // duplicate flags are logged in diagnostics, invalid PV rejected cleanly
    expect(imported.invalidCount).toBe(1);
    expect(imported.duplicateCount).toBe(1);
    expect(imported.records).toHaveLength(4);

    // Ensure White-perspective from Lichess JSONL is NOT flipped even though sideToMove === 'b'
    expect(imported.records[0].whiteScore?.type).toBe('centipawns');
    if (imported.records[0].whiteScore?.type === 'centipawns') {
      expect(imported.records[0].whiteScore.whiteRelativeCentipawns).toBe(28);
      expect(imported.records[0].whiteScore.originalPerspective).toBe('white');
    }

    // Conflict threshold check retains conflicting records and marks them explicitly
    const quality = evaluateTeacherQualityBatch(imported.records, {
      minDepth: 12,
      conflictCentipawnThreshold: 150,
      deduplicateMode: 'flag_duplicates',
    });

    expect(quality.assessments).toHaveLength(4);
    expect(quality.statusCounts.rejected_invalid_pv).toBe(1);
    expect(quality.statusCounts.flagged_conflicting_teacher).toBe(2);
    expect(quality.statusCounts.flagged_duplicate_evaluation).toBe(1);
    expect(
      quality.assessments.filter((a) => a.conflictingEvaluationIds.length > 0),
    ).toHaveLength(3);

    expect(
      areWhiteScoresConflicting(
        {
          type: 'centipawns',
          whiteRelativeCentipawns: 200,
          bound: 'exact',
          originalSideToMove: 'w',
          originalPerspective: 'white',
          originalCentipawns: 200,
        },
        {
          type: 'mate',
          whiteRelativeMateInMoves: -2,
          bound: 'exact',
          originalSideToMove: 'w',
          originalPerspective: 'white',
          originalMateInMoves: -2,
        },
      ),
    ).toBe(true);

    const pvBad = validateAndConvertPvToSan(row.fen, ['c7c5', 'g1f3', 'e1e8']);
    expect(pvBad.ok).toBe(false);
    if (!pvBad.ok) {
      expect(pvBad.validPrefixSan).toEqual(['c5', 'Nf3']);
    }
  });
});
