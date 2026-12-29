import {Chess} from 'chess.js';
import {describe, expect, it} from 'vitest';
import {
  CORE_STARTING_FEN,
  FirebrandCore,
} from '../../src/chess/engine/core';

/** Deterministic PRNG (Mulberry32) for reproducible random walk testing. */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function chessJsLegalMovesUci(chess: Chess): string[] {
  return chess
    .moves({verbose: true})
    .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`)
    .sort();
}

function assertFenEquivalence(core: FirebrandCore, oracle: Chess, context: string): void {
  const coreFields = core.toFen().split(' ');
  const oracleFields = oracle.fen().split(' ');

  // Placement, active color, castling rights, halfmove clock, fullmove number must match verbatim
  expect(coreFields[0], `Placement (${context})`).toBe(oracleFields[0]);
  expect(coreFields[1], `Active color (${context})`).toBe(oracleFields[1]);
  expect(coreFields[2], `Castling (${context})`).toBe(oracleFields[2]);
  expect(coreFields[4], `Halfmove (${context})`).toBe(oracleFields[4]);
  expect(coreFields[5], `Fullmove (${context})`).toBe(oracleFields[5]);

  // En passant: chess.js strips the EP target square when no legal EP capture exists,
  // whereas standard FEN (and FirebrandCore) preserves it after every double pawn push.
  if (oracleFields[3] !== '-') {
    expect(coreFields[3], `EP square (${context})`).toBe(oracleFields[3]);
  } else if (coreFields[3] !== '-') {
    const hasLegalEp = core.getDecodedLegalMoves().some((m) => m.isEnPassant);
    expect(
      hasLegalEp,
      `Oracle omitted EP ${coreFields[3]} even though a legal EP capture exists (${context})`,
    ).toBe(false);
  }
}

function assertExactAgreement(fen: string, context: string): void {
  const oracle = new Chess(fen);
  const core = FirebrandCore.fromFen(fen);

  const expected = chessJsLegalMovesUci(oracle);
  const actual = core.getLegalMovesUci();

  if (
    expected.length !== actual.length ||
    expected.some((m, idx) => m !== actual[idx])
  ) {
    const missing = expected.filter((m) => !actual.includes(m));
    const extra = actual.filter((m) => !expected.includes(m));
    throw new Error(
      `Differential mismatch (${context})\n` +
        `FEN: ${fen}\n` +
        `Missing in FirebrandCore: [${missing.join(', ')}]\n` +
        `Extra in FirebrandCore:   [${extra.join(', ')}]`,
    );
  }

  expect(core.isInCheck()).toBe(oracle.isCheck());
  assertFenEquivalence(core, oracle, context);
}

describe('Differential testing against chess.js oracle', () => {
  const curatedPositions: Array<{label: string; fen: string}> = [
    {label: 'start position', fen: CORE_STARTING_FEN},
    {
      label: 'Kiwipete',
      fen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
    },
    {
      label: 'endgame pin + EP',
      fen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
    },
    {
      label: 'Position 4 (promotions + castling)',
      fen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1',
    },
    {
      label: 'Position 5 (complex check/promo)',
      fen: 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8',
    },
    {
      label: 'horizontal EP pin',
      fen: '4k3/8/8/K2Pp2r/8/8/8/8 w - e6 0 2',
    },
    {
      label: 'double check position',
      fen: '3k4/8/5B2/8/8/8/8/3RK3 b - - 1 1',
    },
    {
      label: 'checkmate position',
      fen: 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3',
    },
    {
      label: 'stalemate position',
      fen: '7k/5K2/6Q1/8/8/8/8/8 b - - 0 1',
    },
    {
      label: 'Black promotions and captures',
      fen: '4k3/8/8/8/8/8/6p1/K4N1R b - - 0 1',
    },
    {
      label: 'castling with b1 attacked',
      fen: '1r2k3/8/8/8/8/8/8/R3K2R w KQ - 0 1',
    },
  ];

  it('matches chess.js on every curated tactical, special-move, and terminal position', () => {
    for (const pos of curatedPositions) {
      assertExactAgreement(pos.fen, pos.label);
    }
  });

  it('matches chess.js across deterministic seeded random legal move sequences', () => {
    const startSeeds: Array<{seed: number; startFen: string; maxPlies: number}> = [
      {seed: 101, startFen: CORE_STARTING_FEN, maxPlies: 60},
      {seed: 202, startFen: CORE_STARTING_FEN, maxPlies: 60},
      {seed: 303, startFen: CORE_STARTING_FEN, maxPlies: 60},
      {seed: 404, startFen: CORE_STARTING_FEN, maxPlies: 60},
      {
        seed: 505,
        startFen: 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
        maxPlies: 45,
      },
      {
        seed: 606,
        startFen: 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1',
        maxPlies: 45,
      },
      {
        seed: 707,
        startFen: '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1',
        maxPlies: 45,
      },
    ];

    for (const {seed, startFen, maxPlies} of startSeeds) {
      const rng = createSeededRng(seed);
      const oracle = new Chess(startFen);
      const core = FirebrandCore.fromFen(startFen);

      for (let ply = 0; ply < maxPlies; ply += 1) {
        const expected = chessJsLegalMovesUci(oracle);
        const actual = core.getLegalMovesUci();

        expect(
          actual,
          `Seed ${seed} ply ${ply} FEN ${oracle.fen()}`,
        ).toEqual(expected);
        expect(core.isInCheck()).toBe(oracle.isCheck());
        assertFenEquivalence(core, oracle, `seed ${seed} ply ${ply}`);

        if (expected.length === 0) break;

        const chosenUci = expected[Math.floor(rng() * expected.length)];
        const from = chosenUci.slice(0, 2);
        const to = chosenUci.slice(2, 4);
        const promotion = chosenUci.length === 5 ? chosenUci[4] : undefined;

        oracle.move({from, to, promotion});
        expect(
          core.makeUciMove(chosenUci),
          `Failed applying ${chosenUci} at seed ${seed} ply ${ply}`,
        ).not.toBeNull();
      }
    }
  });
});
