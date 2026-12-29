import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  EnginePosition,
  FirebrandCore,
} from '../../src/chess/engine/core';

/**
 * Independently verified perft reference node counts from the
 * Chess Programming Wiki "Perft Results" suite.
 */
describe('Perft and divide-perft verification', () => {
  it('matches standard starting position reference node counts (depths 0..4)', () => {
    const core = FirebrandCore.fromFen(CORE_STARTING_FEN);
    const snap = core.snapshot();

    expect(core.perft(0).nodes).toBe(1);
    expect(core.perft(1).nodes).toBe(20);
    expect(core.perft(2).nodes).toBe(400);
    expect(core.perft(3).nodes).toBe(8_902);
    expect(core.perft(4).nodes).toBe(197_281);

    // Ensure perft leaves position completely unchanged
    expect(EnginePosition.snapshotsEqual(snap, core.snapshot())).toBe(true);
  });

  it('matches Kiwipete (castling, promotions, captures, tactics) reference counts', () => {
    const core = FirebrandCore.fromFen(
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
    );
    expect(core.perft(1).nodes).toBe(48);
    expect(core.perft(2).nodes).toBe(2_039);
    expect(core.perft(3).nodes).toBe(97_862);
  });

  it('matches Position 3 (endgame pins, checks, and en passant) reference counts', () => {
    const core = FirebrandCore.fromFen(
      '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
    );
    expect(core.perft(1).nodes).toBe(14);
    expect(core.perft(2).nodes).toBe(191);
    expect(core.perft(3).nodes).toBe(2_812);
    expect(core.perft(4).nodes).toBe(43_238);
  });

  it('matches Position 4 (promotions and castling flags) reference counts', () => {
    const core = FirebrandCore.fromFen(
      'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1',
    );
    expect(core.perft(1).nodes).toBe(6);
    expect(core.perft(2).nodes).toBe(264);
    expect(core.perft(3).nodes).toBe(9_467);
  });

  it('matches Position 5 (complex promotion/check evasions) reference counts', () => {
    const core = FirebrandCore.fromFen(
      'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8',
    );
    expect(core.perft(1).nodes).toBe(44);
    expect(core.perft(2).nodes).toBe(1_486);
    expect(core.perft(3).nodes).toBe(62_379);
  });

  it('matches Position 6 (symmetric middlegame) reference counts', () => {
    const core = FirebrandCore.fromFen(
      'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10',
    );
    expect(core.perft(1).nodes).toBe(46);
    expect(core.perft(2).nodes).toBe(2_079);
    expect(core.perft(3).nodes).toBe(89_890);
  });

  it('computes sorted dividePerft whose entries sum exactly to perft', () => {
    const core = FirebrandCore.fromFen(CORE_STARTING_FEN);
    const snap = core.snapshot();

    const div = core.dividePerft(3);
    expect(div.entries).toHaveLength(20);
    expect(div.totalNodes).toBe(8_902);

    const summed = div.entries.reduce((acc, entry) => acc + entry.nodes, 0);
    expect(summed).toBe(div.totalNodes);

    // Entries must be sorted alphabetically by UCI
    const ucis = div.entries.map((e) => e.uci);
    expect(ucis).toEqual([...ucis].sort());

    // Position must remain unmodified
    expect(EnginePosition.snapshotsEqual(snap, core.snapshot())).toBe(true);
  });
});
