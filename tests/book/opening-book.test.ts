import {describe, expect, it} from 'vitest';
import {
  BUNDLED_MASTER_BOOK_ID,
  MemoryBookBinaryStore,
  OpeningBookManager,
  PolyglotReader,
  compileLinesToPolyglot,
  decodePolyglotMove,
  encodePolyglotMove,
} from '../../src/chess/book';
import {FirebrandCore} from '../../src/chess/engine/core';
import {
  FirebrandEngineAdapter,
  createEngineWorkerHost,
  createPositionIdentity,
  type FirebrandWorkerEvent,
} from '../../src/chess/engine/integration';
import {STARTING_FEN} from '../../src/chess/notation/FenService';

describe('FIREBRAND Opening Book Integration', () => {
  it('decodes and encodes all four canonical Polyglot castling moves cleanly', () => {
    const cases = [
      {uci: 'e1g1', expectedToAlg: 'g1'},
      {uci: 'e1c1', expectedToAlg: 'c1'},
      {uci: 'e8g8', expectedToAlg: 'g8'},
      {uci: 'e8c8', expectedToAlg: 'c8'},
    ];
    for (const c of cases) {
      const encoded = encodePolyglotMove(c.uci);
      const decoded = decodePolyglotMove(encoded);
      expect(decoded?.uci).toBe(c.uci);
      expect(decoded?.toAlgebraic).toBe(c.expectedToAlg);
    }
  });

  it('validates custom Polyglot import, PGN compilation, and safe deletion', async () => {
    const store = new MemoryBookBinaryStore();
    const mgr = new OpeningBookManager(store);

    const initial = mgr.getState();
    expect(initial.books.length).toBeGreaterThanOrEqual(1);
    expect(initial.books[0].id).toBe(BUNDLED_MASTER_BOOK_ID);

    // Reject empty and misaligned binary files
    expect((await mgr.importPolyglotBinary('Empty', new Uint8Array(0))).ok).toBe(false);
    expect((await mgr.importPolyglotBinary('Bad', new Uint8Array(15))).ok).toBe(false);

    // Reject unsorted Polyglot entries
    const unsorted = new Uint8Array(32);
    const dv = new DataView(unsorted.buffer);
    dv.setBigUint64(0, 100n, false);
    dv.setBigUint64(16, 50n, false);
    expect((await mgr.importPolyglotBinary('Unsorted', unsorted)).ok).toBe(false);

    // Compile PGN repertoire
    const pgn = `
[Event "Line 1"]
[White "A"]
[Black "B"]
[Result "*"]

1. f4 d5 2. Nf3 Nf6 *

[Event "Line 2"]
[White "C"]
[Black "D"]
[Result "*"]

1. f4 e5 2. fxe5 d6 *
`;
    const compiled = await mgr.importPgnRepertoire('Bird Lines', pgn, {
      maxPly: 10,
      defaultWeight: 120,
    });
    expect(compiled.ok).toBe(true);
    expect(compiled.book?.source).toBe('pgn');
    expect(compiled.book?.entriesCount).toBeGreaterThan(0);

    const birdBookId = compiled.book!.id;
    mgr.updateSettings({activeBookId: birdBookId});
    const reader = await mgr.getActiveBookReader();
    const candidates = reader.getCandidates(FirebrandCore.fromStartPosition());
    expect(candidates.map((c) => c.uci)).toEqual(['f2f4']);

    // Bundled master cannot be deleted
    expect((await mgr.deleteBook(BUNDLED_MASTER_BOOK_ID)).ok).toBe(false);

    // Deleting active custom book falls back to bundled master
    expect((await mgr.deleteBook(birdBookId)).ok).toBe(true);
    expect(mgr.getSettings().activeBookId).toBe(BUNDLED_MASTER_BOOK_ID);
  });

  it('integrates opening book into FirebrandEngineAdapter with fallback to search', () => {
    const adapter = new FirebrandEngineAdapter();
    const pos = createPositionIdentity(STARTING_FEN, 'book-test', 1);

    // Enabled book returns source='book' with valid ECO/opening info
    const bookRes = adapter.search({
      requestId: 'req-book',
      position: pos,
      config: {
        maxDepth: 2,
        openingBook: {
          enabled: true,
          policy: 'strongest',
          maxPly: 12,
          seed: 42,
          safetyCheck: true,
        },
      },
    });
    expect(bookRes.ok).toBe(true);
    if (bookRes.ok) {
      expect(bookRes.diagnostics.source).toBe('book');
      expect(bookRes.diagnostics.bookInfo?.bookId).toBe(BUNDLED_MASTER_BOOK_ID);
      expect(bookRes.diagnostics.bookInfo?.eco).toBeTruthy();
      expect(bookRes.bestMoveUci).toBeTruthy();
    }

    // Disabled book runs genuine search with nodes > 0
    const searchRes = adapter.search({
      requestId: 'req-search',
      position: pos,
      config: {
        maxDepth: 2,
        openingBook: {enabled: false},
      },
    });
    expect(searchRes.ok).toBe(true);
    if (searchRes.ok) {
      expect(searchRes.diagnostics.source).toBe('search');
      expect(searchRes.diagnostics.totalNodes).toBeGreaterThan(0);
    }

    // Deterministic seed reproducibility
    const runA = adapter.search({
      requestId: 'seed-a',
      position: pos,
      config: {
        maxDepth: 2,
        openingBook: {enabled: true, policy: 'varied', variety: 6, seed: 98765},
      },
    });
    const runB = adapter.search({
      requestId: 'seed-b',
      position: pos,
      config: {
        maxDepth: 2,
        openingBook: {enabled: true, policy: 'varied', variety: 6, seed: 98765},
      },
    });
    expect(runA.ok && runB.ok && runA.bestMoveUci === runB.bestMoveUci).toBe(true);
  });

  it('supports setBook command inside createEngineWorkerHost', () => {
    const events: FirebrandWorkerEvent[] = [];
    const host = createEngineWorkerHost((ev) => events.push(ev));

    const custom = compileLinesToPolyglot([
      {uciMoves: ['b2b4', 'e7e5'], weight: 300},
    ]);
    host.handleCommand({type: 'init'});
    host.handleCommand({
      type: 'setBook',
      book: {id: 'orangutan', name: 'Polish Opening', binary: custom.binary},
    });
    host.handleCommand({
      type: 'search',
      request: {
        requestId: 'w-1',
        position: createPositionIdentity(STARTING_FEN, 'worker-book', 1),
        config: {
          maxDepth: 2,
          openingBook: {enabled: true, policy: 'strongest', safetyCheck: false},
        },
      },
    });

    const resultEvent = events.find((ev) => ev.type === 'result');
    expect(resultEvent).toBeDefined();
    if (resultEvent && resultEvent.type === 'result' && resultEvent.result.ok) {
      expect(resultEvent.result.bestMoveUci).toBe('b2b4');
      expect(resultEvent.result.diagnostics.source).toBe('book');
      expect(resultEvent.result.diagnostics.bookInfo?.bookName).toBe('Polish Opening');
    }

    // Verify PolyglotReader reads compiled binary cleanly
    const reader = new PolyglotReader(custom.binary);
    expect(reader.validateBook().ok).toBe(true);
  });
});
