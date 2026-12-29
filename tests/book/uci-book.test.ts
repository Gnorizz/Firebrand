import {describe, expect, it} from 'vitest';
import {compileLinesToPolyglot} from '../../src/chess/book';
import {
  SyncSearchBackend,
  UciEngineServer,
} from '../../src/chess/standalone';

function createUciBookHarness(customBooks: Record<string, Uint8Array> = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const backend = new SyncSearchBackend();
  const server = new UciEngineServer(backend, {
    writeLine: (line) => stdout.push(line),
    writeDebug: (line) => stderr.push(line),
    loadBookFile: (p) => customBooks[p] ?? null,
  });
  return {
    stdout,
    stderr,
    server,
    clear: () => {
      stdout.length = 0;
      stderr.length = 0;
    },
  };
}

describe('FIREBRAND Standalone UCI Opening Book Options', () => {
  it('supports OwnBook, BookPolicy, BookDepth, BookMinWeight, BookVariety, BookSafetyCheck', () => {
    const h = createUciBookHarness();
    h.server.handleCommand('setoption name OwnBook value true');
    h.server.handleCommand('setoption name BookPolicy value strongest');
    h.server.handleCommand('setoption name BookDepth value 10');
    h.server.handleCommand('setoption name BookMinWeight value 5');
    h.server.handleCommand('setoption name BookVariety value 2');
    h.server.handleCommand('setoption name BookSafetyCheck value true');

    const opts = h.server.getOptions();
    expect(opts.ownBook).toBe(true);
    expect(opts.bookPolicy).toBe('strongest');
    expect(opts.bookDepth).toBe(10);
    expect(opts.bookMinWeight).toBe(5);
    expect(opts.bookVariety).toBe(2);
    expect(opts.bookSafetyCheck).toBe(true);
    expect(h.stderr).toEqual([]);

    // Invalid values emit stderr diagnostic and keep prior settings intact
    h.server.handleCommand('setoption name BookPolicy value random');
    h.server.handleCommand('setoption name BookDepth value 999');
    expect(h.server.getOptions().bookPolicy).toBe('strongest');
    expect(h.server.getOptions().bookDepth).toBe(10);
    expect(h.stderr.length).toBeGreaterThanOrEqual(2);
  });

  it('plays book move from bundled repertoire when OwnBook is enabled and searches when disabled', () => {
    const h = createUciBookHarness();
    h.server.handleCommand('setoption name OwnBook value true');
    h.server.handleCommand('setoption name BookPolicy value strongest');
    h.server.handleCommand('position startpos');
    h.server.handleCommand('go depth 3');

    expect(h.stdout.some((l) => l.startsWith('info string Book move '))).toBe(true);
    expect(h.stdout.some((l) => l.startsWith('bestmove '))).toBe(true);

    // Disable OwnBook -> must emit real search depth info
    h.clear();
    h.server.handleCommand('setoption name OwnBook value false');
    h.server.handleCommand('go depth 2');
    expect(h.stdout.some((l) => l.startsWith('info depth 2 '))).toBe(true);
    expect(h.stdout.some((l) => l.startsWith('info string Book move '))).toBe(false);
  });

  it('loads custom Polyglot book via BookFile option', () => {
    const custom = compileLinesToPolyglot([
      {uciMoves: ['g2g4', 'e7e5'], weight: 500},
    ]);
    const h = createUciBookHarness({'/tmp/grob.bin': custom.binary});

    h.server.handleCommand('setoption name OwnBook value true');
    h.server.handleCommand('setoption name BookFile value /tmp/grob.bin');
    h.server.handleCommand('setoption name BookSafetyCheck value false');
    h.server.handleCommand('position startpos');
    h.server.handleCommand('go depth 2');

    expect(h.stdout.some((l) => l.includes('Book move g2g4'))).toBe(true);
    expect(h.stdout).toContain('bestmove g2g4');

    // Reset back to default book
    h.clear();
    h.server.handleCommand('setoption name BookFile value <empty>');
    expect(h.server.getOptions().bookFile).toBe('');
  });
});
