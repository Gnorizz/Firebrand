import {Chess} from 'chess.js';
import {describe, expect, it} from 'vitest';
import {parseUciLine} from '../../src/chess/arena/uci/uciProtocol';
import {CORE_STARTING_FEN, CoreColor} from '../../src/chess/engine/core';
import {
  DEFAULT_HASH_MB,
  MAX_HASH_MB,
  MIN_HASH_MB,
  STANDALONE_ENGINE_AUTHOR,
  STANDALONE_ENGINE_ID_NAME,
  SyncSearchBackend,
  TT_BYTES_PER_ENTRY,
  UciEngineServer,
  allocateClockTimeMs,
  getTtAllocatedBytes,
  hashMbToSizeBits,
  parseUciCommandLine,
  resolveGoSearchLimits,
} from '../../src/chess/standalone';

// Re-export check helper using engine constants
import {
  DEFAULT_TT_SIZE_BITS as ENGINE_DEFAULT_TT_BITS,
  MAX_SEARCH_DEPTH,
} from '../../src/chess/engine/search';

function createHarness() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let quitCode: number | null = null;
  const backend = new SyncSearchBackend();
  const server = new UciEngineServer(backend, {
    writeLine: (line) => stdout.push(line),
    writeDebug: (line) => stderr.push(line),
    onQuit: (code) => {
      quitCode = code;
    },
  });
  return {
    stdout,
    stderr,
    backend,
    server,
    getQuitCode: () => quitCode,
    clearOutput: () => {
      stdout.length = 0;
      stderr.length = 0;
    },
  };
}

describe('Stage 8 — Standalone UCI engine unit & protocol tests', () => {
  it('maps Hash MB accurately to real TT sizeBits and byte budgets', () => {
    expect(hashMbToSizeBits(DEFAULT_HASH_MB)).toBe(ENGINE_DEFAULT_TT_BITS);
    expect(getTtAllocatedBytes(hashMbToSizeBits(MIN_HASH_MB))).toBeLessThanOrEqual(
      MIN_HASH_MB * 1024 * 1024,
    );
    expect(getTtAllocatedBytes(hashMbToSizeBits(MAX_HASH_MB))).toBeLessThanOrEqual(
      MAX_HASH_MB * 1024 * 1024,
    );
    expect(getTtAllocatedBytes(hashMbToSizeBits(MAX_HASH_MB))).toBe(
      (1 << 22) * TT_BYTES_PER_ENTRY,
    );
    // Clamps out-of-range inputs safely
    expect(hashMbToSizeBits(-5)).toBe(hashMbToSizeBits(MIN_HASH_MB));
    expect(hashMbToSizeBits(9999)).toBe(hashMbToSizeBits(MAX_HASH_MB));
    expect(hashMbToSizeBits(Number.NaN)).toBe(ENGINE_DEFAULT_TT_BITS);
  });

  it('parses valid and malformed UCI commands safely without throwing', () => {
    expect(parseUciCommandLine('')).toEqual({kind: 'empty'});
    expect(parseUciCommandLine('   \r\n ')).toEqual({kind: 'empty'});
    expect(parseUciCommandLine('uci')).toEqual({kind: 'uci'});
    expect(parseUciCommandLine('UCI')).toEqual({kind: 'uci'});
    expect(parseUciCommandLine('isready')).toEqual({kind: 'isready'});
    expect(parseUciCommandLine('ucinewgame')).toEqual({kind: 'ucinewgame'});
    expect(parseUciCommandLine('stop')).toEqual({kind: 'stop'});
    expect(parseUciCommandLine('quit')).toEqual({kind: 'quit'});
    expect(parseUciCommandLine('debug on')).toEqual({kind: 'debug', enabled: true});
    expect(parseUciCommandLine('debug off')).toEqual({kind: 'debug', enabled: false});
    expect(parseUciCommandLine('debug maybe').kind).toBe('invalid');
    expect(parseUciCommandLine('register later')).toEqual({kind: 'register', later: true});
    expect(parseUciCommandLine('register name Alice code 1234')).toEqual({
      kind: 'register',
      later: false,
      name: 'Alice',
      code: '1234',
    });

    expect(parseUciCommandLine('setoption name Hash value 16')).toEqual({
      kind: 'setoption',
      name: 'Hash',
      value: '16',
    });
    expect(parseUciCommandLine('setoption name Clear Hash')).toEqual({
      kind: 'setoption',
      name: 'Clear Hash',
    });
    expect(parseUciCommandLine('setoption name Use Transposition Table value false')).toEqual({
      kind: 'setoption',
      name: 'Use Transposition Table',
      value: 'false',
    });
    expect(parseUciCommandLine('setoption bad').kind).toBe('invalid');

    expect(parseUciCommandLine('position startpos moves e2e4 e7e5 g1f3')).toEqual({
      kind: 'position',
      isStartpos: true,
      moves: ['e2e4', 'e7e5', 'g1f3'],
    });
    expect(
      parseUciCommandLine('position fen 4k3/8/8/8/8/8/4R3/4K3 w - - 0 1 moves e2e8'),
    ).toEqual({
      kind: 'position',
      isStartpos: false,
      fen: '4k3/8/8/8/8/8/4R3/4K3 w - - 0 1',
      moves: ['e2e8'],
    });
    expect(parseUciCommandLine('position fen').kind).toBe('invalid');
    expect(parseUciCommandLine('position bogus').kind).toBe('invalid');

    const goParsed = parseUciCommandLine(
      'go wtime 60000 btime 45000 winc 1000 binc 500 movestogo 20 depth 6 nodes 5000',
    );
    expect(goParsed.kind).toBe('go');
    if (goParsed.kind === 'go') {
      expect(goParsed.params.wtime).toBe(60000);
      expect(goParsed.params.btime).toBe(45000);
      expect(goParsed.params.winc).toBe(1000);
      expect(goParsed.params.binc).toBe(500);
      expect(goParsed.params.movestogo).toBe(20);
      expect(goParsed.params.depth).toBe(6);
      expect(goParsed.params.nodes).toBe(5000);
    }

    expect(parseUciCommandLine('go infinite')).toMatchObject({
      kind: 'go',
      params: {infinite: true},
    });
    expect(parseUciCommandLine('go depth abc').kind).toBe('invalid');
    expect(parseUciCommandLine('go unknownflag').kind).toBe('invalid');
    expect(parseUciCommandLine('foobar baz').kind).toBe('unknown');
  });

  it('resolves go search limits and clock allocation safely', () => {
    const inf = resolveGoSearchLimits(
      {infinite: true, ponder: false},
      CoreColor.White,
    );
    expect(inf.maxDepth).toBe(MAX_SEARCH_DEPTH);
    expect(inf.maxTimeMs).toBeUndefined();
    expect(inf.maxNodes).toBeUndefined();

    const wClock = resolveGoSearchLimits(
      {infinite: false, ponder: false, wtime: 30_000, btime: 5_000, winc: 1000, binc: 0},
      CoreColor.White,
    );
    const bClock = resolveGoSearchLimits(
      {infinite: false, ponder: false, wtime: 30_000, btime: 5_000, winc: 1000, binc: 0},
      CoreColor.Black,
    );
    expect(wClock.maxTimeMs).toBeGreaterThan(bClock.maxTimeMs ?? 0);
    expect(allocateClockTimeMs(0, 0)).toBe(1);
    expect(allocateClockTimeMs(100, 1000)).toBeLessThanOrEqual(80);
  });

  it('handles full UCI handshake, author identity, options, and readiness round-tripping through Stage 5 parseUciLine', () => {
    const h = createHarness();
    h.server.handleCommand('uci');
    h.server.handleCommand('isready');
    h.server.handleCommand('register later');

    expect(h.stderr).toEqual([]);
    const parsed = h.stdout.map(parseUciLine);
    expect(parsed[0]).toEqual({
      kind: 'id',
      field: 'name',
      value: STANDALONE_ENGINE_ID_NAME,
    });
    expect(parsed[1]).toEqual({
      kind: 'id',
      field: 'author',
      value: STANDALONE_ENGINE_AUTHOR,
    });
    expect(STANDALONE_ENGINE_AUTHOR).toBe('M. Gnorizz');

    const options = parsed
      .filter((m) => m.kind === 'option')
      .map((m) => m.option);
    const optionNames = options.map((o) => o.name);
    expect(optionNames).toEqual([
      'Hash',
      'Clear Hash',
      'Use Transposition Table',
      'OwnBook',
      'BookFile',
      'BookDepth',
      'BookPolicy',
      'BookMinWeight',
      'BookVariety',
      'BookSafetyCheck',
    ]);
    // Must never advertise unimplemented options
    expect(optionNames).not.toContain('Threads');
    expect(optionNames).not.toContain('MultiPV');
    expect(optionNames).not.toContain('Ponder');

    expect(parsed.some((m) => m.kind === 'uciok')).toBe(true);
    expect(parsed.some((m) => m.kind === 'readyok')).toBe(true);
    expect(parsed.some((m) => m.kind === 'registration' && m.status === 'ok')).toBe(true);
  });

  it('validates setoption values and applies real TT resizing and clearing', () => {
    const h = createHarness();
    const initialCap = h.backend.getTtCapacity();
    expect(initialCap).toBe(1 << ENGINE_DEFAULT_TT_BITS);

    h.server.handleCommand('setoption name Hash value 12');
    expect(h.server.getOptions().hashMb).toBe(12);
    expect(h.backend.getTtCapacity()).toBe(1 << hashMbToSizeBits(12));
    expect(h.backend.getTtCapacity()).toBeGreaterThan(initialCap);

    // Out-of-range / invalid values ignored with stderr diagnostic, never crashing stdout
    h.clearOutput();
    h.server.handleCommand('setoption name Hash value 9999');
    expect(h.server.getOptions().hashMb).toBe(12);
    expect(h.stdout).toEqual([]);
    expect(h.stderr.length).toBeGreaterThan(0);

    h.clearOutput();
    h.server.handleCommand('setoption name Hash value nope');
    expect(h.server.getOptions().hashMb).toBe(12);
    expect(h.stdout).toEqual([]);
    expect(h.stderr.length).toBeGreaterThan(0);

    h.server.handleCommand('setoption name Use Transposition Table value false');
    expect(h.server.getOptions().useTranspositionTable).toBe(false);

    h.clearOutput();
    h.server.handleCommand('setoption name Threads value 8');
    expect(h.stdout).toEqual([]);
    expect(h.stderr.some((l) => l.includes('Unsupported UCI option'))).toBe(true);

    h.server.handleCommand('setoption name Clear Hash');
    expect(h.stdout).toEqual([]);
  });

  it('executes legal searches, handles mate/stalemate/draws, and rejects invalid FEN/moves honestly', () => {
    const h = createHarness();

    // Standard startpos + moves
    h.server.handleCommand('position startpos moves e2e4 e7e5 g1f3');
    h.server.handleCommand('go depth 2');
    const oracle = new Chess();
    oracle.move('e4');
    oracle.move('e5');
    oracle.move('Nf3');
    const legalUcis = oracle
      .moves({verbose: true})
      .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`);

    const messages = h.stdout.map(parseUciLine);
    const infos = messages.filter((m) => m.kind === 'info');
    const best = messages.find((m) => m.kind === 'bestmove');
    expect(infos.length).toBeGreaterThanOrEqual(2);
    expect(best?.kind).toBe('bestmove');
    if (best?.kind === 'bestmove') {
      expect(best.bestMoveUci).not.toBeNull();
      expect(legalUcis).toContain(best.bestMoveUci);
    }
    expect(h.stderr).toEqual([]);

    // Mate-in-1 tactical position
    h.clearOutput();
    h.server.handleCommand('position fen 6k1/5ppp/8/8/8/8/8/3RK3 w - - 0 1');
    h.server.handleCommand('go depth 2');
    const mateMsgs = h.stdout.map(parseUciLine);
    const mateBest = mateMsgs.find((m) => m.kind === 'bestmove');
    expect(mateBest).toEqual({
      kind: 'bestmove',
      bestMoveUci: 'd1d8',
      ponderMoveUci: null,
    });
    expect(
      mateMsgs.some(
        (m) => m.kind === 'info' && m.info.score?.kind === 'mate' && m.info.score.moves === 1,
      ),
    ).toBe(true);

    // Checkmate terminal position -> bestmove (none)
    h.clearOutput();
    h.server.handleCommand(
      'position fen rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3',
    );
    h.server.handleCommand('go depth 2');
    expect(h.stdout[h.stdout.length - 1]).toBe('bestmove (none)');
    expect(h.stdout[0]).toContain('score mate 0');

    // Insufficient material automatic draw -> bestmove (none)
    h.clearOutput();
    h.server.handleCommand('position fen 4k3/8/8/8/8/8/4N3/4K3 w - - 0 1');
    h.server.handleCommand('go depth 2');
    expect(h.stdout[h.stdout.length - 1]).toBe('bestmove (none)');
    expect(h.stdout[0]).toContain('score cp 0');

    // Invalid FEN -> diagnostic on stderr, bestmove (none), never searches stale board
    h.clearOutput();
    h.server.handleCommand('position fen INVALID_FEN_HERE');
    h.server.handleCommand('go depth 2');
    expect(h.stderr.length).toBeGreaterThan(0);
    expect(h.stdout).toEqual(['bestmove (none)']);

    // Illegal move sequence -> diagnostic on stderr, bestmove (none)
    h.clearOutput();
    h.server.handleCommand('position startpos moves e2e5');
    h.server.handleCommand('go depth 2');
    expect(h.stderr.length).toBeGreaterThan(0);
    expect(h.stdout).toEqual(['bestmove (none)']);

    // ucinewgame resets cleanly to startpos
    h.server.handleCommand('ucinewgame');
    expect(h.server.getCurrentFen()).toBe(CORE_STARTING_FEN);
  });
});
