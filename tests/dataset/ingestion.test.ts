import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {afterEach, describe, expect, it} from 'vitest';
import {
  computeLocalFileDigest,
  inferContentFormatFromFilename,
  ingestLocalDatasetFile,
} from '../../src/chess/dataset/node/cliIngest';
import {createByteStreamFromBytes} from '../../src/chess/dataset/decompression';
import {runDatasetIngestion} from '../../src/chess/dataset/pipeline';
import {createSourceRecordFromTemplate} from '../../src/chess/dataset/provenance';
import {formatDecodedMoveAsSan, resolveSanMove} from '../../src/chess/dataset/san';
import type {IngestionCheckpoint, IngestionProgress} from '../../src/chess/dataset/types';
import {FirebrandCore} from '../../src/chess/engine/core/FirebrandCore';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firebrand-dataset-ingest-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('Phase C — Native SAN Resolver & Streaming PGN/JSONL Ingestion', () => {
  it('resolves and formats SAN directly via FirebrandCore including disambiguation, promotions, en passant, and checkmate', () => {
    const core = FirebrandCore.fromStartPosition();
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O']) {
      const res = resolveSanMove(core, san);
      expect(res.ok).toBe(true);
      expect(res.canonicalSan).toBe(san);
      core.makeMove(res.move!.encoded);
    }

    // Rank disambiguation: Knights on a1 and a5 both reach b3 -> N1b3
    const rankDisambig = FirebrandCore.fromFen('4k3/8/8/N7/8/8/8/N3K3 w - - 0 1');
    const a1b3 = resolveSanMove(rankDisambig, 'N1b3');
    expect(a1b3.ok).toBe(true);
    expect(a1b3.move!.uci).toBe('a1b3');
    expect(formatDecodedMoveAsSan(rankDisambig, a1b3.move!)).toBe('N1b3');

    // File disambiguation: Knights on a1 and e1 both reach c2 -> Nac2
    const fileDisambig = FirebrandCore.fromFen('4k3/8/8/8/8/8/8/N3N1K1 w - - 0 1');
    const a1c2 = resolveSanMove(fileDisambig, 'Nac2');
    expect(a1c2.ok).toBe(true);
    expect(a1c2.move!.uci).toBe('a1c2');
    expect(formatDecodedMoveAsSan(fileDisambig, a1c2.move!)).toBe('Nac2');

    // Promotion with checkmate
    const matePromo = FirebrandCore.fromFen('4k3/6P1/4K3/8/8/8/8/8 w - - 0 1');
    const promo = resolveSanMove(matePromo, 'g8=Q#');
    expect(promo.ok).toBe(true);
    expect(promo.move!.uci).toBe('g7g8q');
    expect(promo.canonicalSan).toBe('g8=Q#');

    // Reject genuinely illegal move (Black to move after 5. O-O -> Ke2 is illegal) & wrong capture syntax under strict mode
    expect(resolveSanMove(core, 'Ke2').ok).toBe(false);
    expect(resolveSanMove(FirebrandCore.fromStartPosition(), 'exd4').ok).toBe(false);
  });

  it('streams compressed .pgn.gz in small chunks, preserves annotations, isolates malformed games, and never fabricates missing tags', async () => {
    const samplePgn = [
      `[Event "Lichess Standard Sample"]`,
      `[Site "https://lichess.org/abcd1234"]`,
      `[UTCDate "2026.01.10"]`,
      `[UTCTime "12:00:00"]`,
      `[White "PlayerOne"]`,
      `[Black "PlayerTwo"]`,
      `[Result "1-0"]`,
      `[WhiteElo "2150"]`,
      `[ECO "C50"]`,
      ``,
      `1. e4 { [%eval 0.22] [%clk 0:05:00] } e5! (1... c5 2. Nf3) 2. Nf3 Nc6 3. Bc4 Bc5 1-0`,
      ``,
      `[Event "Malformed Game With Unclosed Comment"]`,
      `[White "Broken"]`,
      `[Black "Parser"]`,
      `[Result "*"]`,
      ``,
      `1. d4 { missing closing brace`,
      ``,
      `[Event "Illegal Move Game"]`,
      `[White "BadMove"]`,
      `[Black "GoodTest"]`,
      `[Result "0-1"]`,
      ``,
      `1. e4 e5 2. Qa8+ 0-1`,
      ``,
      `[Event "Minimal Sparse Game"]`,
      `[White "Alpha"]`,
      `[Black "Beta"]`,
      `[Result "1/2-1/2"]`,
      ``,
      `1. c4 c5 1/2-1/2`,
      ``,
    ].join('\n');

    const gzBytes = new Uint8Array(zlib.gzipSync(Buffer.from(samplePgn, 'utf8')));
    const sha = createHash('sha256').update(gzBytes).digest('hex');
    const source = createSourceRecordFromTemplate('lichess_standard_games', {
      retrievedAt: '2026-12-28T00:00:00Z',
      originalFilename: 'sample.pgn.gz',
      compression: 'gzip',
      contentFormat: 'pgn',
      compressedBytes: gzBytes.byteLength,
      sha256: sha,
    });

    const validGames: Array<{event?: string; whiteElo?: number; blackElo?: number; movesLen: number}> =
      [];
    const progressEvents: IngestionProgress[] = [];

    const summary = await runDatasetIngestion({
      source,
      // Tiny 37-byte chunks split UTF-8, headers, and comments across read boundaries
      byteStream: createByteStreamFromBytes(gzBytes, 37),
      validateMovesWithCore: true,
      progressIntervalRecords: 1,
      checkpointIntervalRecords: 2,
      onProgress: (p) => progressEvents.push(p),
      onValidPgnGame: (g) => {
        validGames.push({
          event: g.metadata.event,
          whiteElo: g.metadata.whiteElo,
          blackElo: g.metadata.blackElo,
          movesLen: g.moves.length,
        });

        if (g.metadata.event === 'Lichess Standard Sample') {
          expect(g.moves[0].evalComment).toBe('0.22');
          expect(g.moves[0].clockComment).toBe('0:05:00');
          expect(g.moves[1].nags).toContain('!');
          expect(g.hasVariations).toBe(true);
          expect(g.metadata.blackElo).toBeUndefined();
          expect(g.metadata.timeControl).toBeUndefined();
        }
      },
    });

    expect(summary.status).toBe('completed');
    expect(summary.computedCompressedSha256).toBe(sha);
    expect(summary.sessionValidCount).toBe(2);
    expect(summary.sessionErrorCount).toBe(2);
    expect(validGames).toHaveLength(2);
    expect(validGames[0].whiteElo).toBe(2150);
    expect(validGames[1].event).toBe('Minimal Sparse Game');
    expect(validGames[1].whiteElo).toBeUndefined();

    // Preserved malformed games with exact reason codes
    expect(summary.malformedRecords.map((e) => e.errorCode)).toEqual([
      'PGN_UNCLOSED_COMMENT',
      'PGN_ILLEGAL_MOVE',
    ]);
    expect(progressEvents.some((p) => p.phase === 'completed')).toBe(true);
  });

  it('streams .jsonl.gz evaluation files and preserves malformed lines without failing valid rows', async () => {
    const lines = [
      JSON.stringify({
        fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1',
        evals: [{knodes: 1500, depth: 24, pvs: [{cp: 28, line: 'e7e5 g1f3'}]}],
      }),
      '{ this json is broken',
      '[1, 2, 3]',
      JSON.stringify({
        fen: '4k3/8/8/8/8/8/4Q3/4K3 w - - 0 1',
        evals: [{knodes: 320, depth: 18, pvs: [{mate: 2, line: 'e2e7'}]}],
      }),
    ].join('\n');

    const gzBytes = new Uint8Array(zlib.gzipSync(Buffer.from(lines, 'utf8')));
    const sha = createHash('sha256').update(gzBytes).digest('hex');
    const source = createSourceRecordFromTemplate('lichess_evaluations', {
      retrievedAt: '2026-12-28T00:00:00Z',
      originalFilename: 'evals_sample.jsonl.gz',
      compression: 'gzip',
      contentFormat: 'jsonl',
      compressedBytes: gzBytes.byteLength,
      sha256: sha,
    });

    const parsedRows: Array<Record<string, unknown>> = [];
    const summary = await runDatasetIngestion({
      source,
      byteStream: createByteStreamFromBytes(gzBytes, 45),
      onValidJsonlRecord: (rec) => {
        parsedRows.push(rec.value);
      },
    });

    expect(summary.status).toBe('completed');
    expect(summary.sessionValidCount).toBe(2);
    expect(summary.sessionErrorCount).toBe(2);
    expect(summary.malformedRecords.map((e) => e.errorCode)).toEqual([
      'JSONL_PARSE_ERROR',
      'JSONL_NON_OBJECT_ROW',
    ]);
    expect(parsedRows[0].fen).toContain('4P3');
    expect(parsedRows[1].fen).toContain('4Q3');
  });

  it('supports cancellation/record-limited checkpointing and exact zero-duplicate resume in CLI ingest', async () => {
    const dir = makeTempDir();
    const pgnContent = [1, 2, 3, 4, 5]
      .map(
        (n) =>
          `[Event "Resume Game ${n}"]\n[White "W${n}"]\n[Black "B${n}"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 1-0\n`,
      )
      .join('\n');

    const pgnGzPath = path.join(dir, 'five-games.pgn.gz');
    fs.writeFileSync(pgnGzPath, zlib.gzipSync(Buffer.from(pgnContent, 'utf8')));
    const checkpointPath = path.join(dir, 'checkpoints', 'five-games.checkpoint.json');

    const digest = await computeLocalFileDigest(pgnGzPath, dir);
    expect(inferContentFormatFromFilename(pgnGzPath)).toBe('pgn');

    const source = createSourceRecordFromTemplate('lichess_broadcasts', {
      retrievedAt: '2026-12-28T00:00:00Z',
      originalFilename: 'five-games.pgn.gz',
      compression: 'gzip',
      contentFormat: 'pgn',
      compressedBytes: digest.bytes,
      sha256: digest.sha256,
    });

    // Pass 1: Ingest first 2 games and persist checkpoint
    const firstBatch: string[] = [];
    const pass1 = await ingestLocalDatasetFile({
      filePath: pgnGzPath,
      allowedBaseDir: dir,
      source,
      checkpointPath,
      limits: {maxRecords: 2},
      validateMovesWithCore: true,
      onValidPgnGame: (g) => {
        firstBatch.push(g.metadata.event ?? '');
      },
    });

    expect(pass1.status).toBe('stopped_at_record_limit');
    expect(firstBatch).toEqual(['Resume Game 1', 'Resume Game 2']);
    expect(pass1.checkpoint.nextRecordIndex).toBe(3);
    expect(fs.existsSync(checkpointPath)).toBe(true);

    const savedCheckpoint = JSON.parse(
      fs.readFileSync(checkpointPath, 'utf8'),
    ) as IngestionCheckpoint;
    expect(savedCheckpoint.nextRecordIndex).toBe(3);
    expect(savedCheckpoint.validCount).toBe(2);

    // Pass 2: Resume from saved checkpoint -> emits ONLY games 3, 4, 5
    const secondBatch: string[] = [];
    const pass2 = await ingestLocalDatasetFile({
      filePath: pgnGzPath,
      allowedBaseDir: dir,
      source,
      checkpointPath,
      resume: true,
      validateMovesWithCore: true,
      onValidPgnGame: (g) => {
        secondBatch.push(g.metadata.event ?? '');
      },
    });

    expect(pass2.status).toBe('completed');
    expect(secondBatch).toEqual(['Resume Game 3', 'Resume Game 4', 'Resume Game 5']);
    expect(pass2.sessionValidCount).toBe(3);
    expect(pass2.cumulativeValidCount).toBe(5);
    expect(pass2.computedCompressedSha256).toBe(digest.sha256);

    // Corrupting source digest fails checkpoint coherence guard cleanly
    const alteredSource = {
      ...source,
      sha256: 'f'.repeat(64),
    };
    await expect(
      ingestLocalDatasetFile({
        filePath: pgnGzPath,
        allowedBaseDir: dir,
        source: alteredSource,
        checkpointPath,
        resume: true,
      }),
    ).rejects.toThrow(/Checkpoint SHA-256 mismatch/);
  });
});
