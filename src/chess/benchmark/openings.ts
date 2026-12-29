/**
 * FIREBRAND — Balanced Opening Suite & Deterministic Pair Scheduling.
 *
 * Reuses `bookPolicy.ts` for reproducible seed derivation and PRNG sampling,
 * and `FenService.ts` for FEN normalisation. Zero duplicate opening book logic.
 */

import {createSeededPrng, deriveSeed, normalizeSeed} from '../book/bookPolicy';
import {STARTING_FEN, validateFenString} from '../notation/FenService';
import type {BalancedOpeningEntry, BenchmarkOpeningBookMode} from './types';

/**
 * Curated balanced opening positions spanning open, semi-open, closed, Indian,
 * and flank systems. Intended for fair colour-reversed engine match testing.
 */
export const BALANCED_OPENING_SUITE: readonly BalancedOpeningEntry[] = [
  {
    id: 'open-italian-giuoco',
    name: 'Italian Game (Giuoco Piano)',
    eco: 'C53',
    startingFen: 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
    movesSummary: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5',
    category: 'open',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'open-ruy-lopez-morphy',
    name: 'Ruy Lopez (Morphy Defence)',
    eco: 'C70',
    startingFen: 'r1bqkbnr/1ppp1ppp/p1n5/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 1 4',
    movesSummary: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4',
    category: 'open',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'open-scotch',
    name: 'Scotch Game',
    eco: 'C45',
    startingFen: 'r1bqkbnr/pppp1ppp/2n5/8/3NP3/8/PPP2PPP/RNBQKB1R b KQkq - 0 4',
    movesSummary: '1. e4 e5 2. Nf3 Nc6 3. d4 exd4 4. Nxd4',
    category: 'open',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'open-petroff',
    name: 'Petroff Defence',
    eco: 'C42',
    startingFen: 'rnbqkb1r/ppp2ppp/3p4/4N3/4P3/8/PPPP1PPP/RNBQKB1R w KQkq - 0 4',
    movesSummary: '1. e4 e5 2. Nf3 Nf6 3. Nxe5 d6',
    category: 'open',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'open-four-knights',
    name: 'Four Knights Game (Spanish)',
    eco: 'C48',
    startingFen: 'r1bqkb1r/pppp1ppp/2n2n2/1B2p3/4P3/2N2N2/PPPP1PPP/R1BQK2R b KQkq - 5 4',
    movesSummary: '1. e4 e5 2. Nf3 Nc6 3. Nc3 Nf6 4. Bb5',
    category: 'open',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'semi-sicilian-open',
    name: 'Sicilian Defence (Open)',
    eco: 'B54',
    startingFen: 'rnbqkb1r/pp2pppp/3p1n2/8/3NP3/8/PPP2PPP/RNBQKB1R w KQkq - 1 5',
    movesSummary: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6',
    category: 'semi_open',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'semi-sicilian-alapin',
    name: 'Sicilian Alapin',
    eco: 'B22',
    startingFen: 'rnb1kbnr/pp2pppp/8/3q4/3P4/2P5/PP3PPP/RNBQKBNR b KQkq - 0 4',
    movesSummary: '1. e4 c5 2. c3 d5 3. exd5 Qxd5 4. d4',
    category: 'semi_open',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'semi-french-classical',
    name: 'French Defence (Classical)',
    eco: 'C11',
    startingFen: 'rnbqkb1r/ppp2ppp/4pn2/3p4/3PP3/2N5/PPP2PPP/R1BQKBNR w KQkq - 2 4',
    movesSummary: '1. e4 e6 2. d4 d5 3. Nc3 Nf6',
    category: 'semi_open',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'semi-caro-kann',
    name: 'Caro-Kann Defence (Classical)',
    eco: 'B18',
    startingFen: 'rn1qkbnr/pp2pppp/2p5/5b2/3PN3/8/PPP2PPP/R1BQKBNR w KQkq - 1 5',
    movesSummary: '1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5',
    category: 'semi_open',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'closed-qgd',
    name: 'Queen\'s Gambit Declined',
    eco: 'D37',
    startingFen: 'rnbqkb1r/ppp2ppp/4pn2/3p4/2PP4/2N5/PP2PPPP/R1BQKBNR w KQkq - 2 4',
    movesSummary: '1. d4 d5 2. c4 e6 3. Nc3 Nf6',
    category: 'closed',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'closed-slav',
    name: 'Slav Defence',
    eco: 'D11',
    startingFen: 'rnbqkb1r/pp2pppp/2p2n2/3p4/2PP4/5N2/PP2PPPP/RNBQKB1R w KQkq - 2 4',
    movesSummary: '1. d4 d5 2. c4 c6 3. Nf3 Nf6',
    category: 'closed',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'closed-qga',
    name: 'Queen\'s Gambit Accepted',
    eco: 'D26',
    startingFen: 'rnbqkb1r/pp2pppp/5n2/8/2pP4/4PN2/PP3PPP/RNBQKB1R b KQkq - 0 4',
    movesSummary: '1. d4 d5 2. c4 dxc4 3. Nf3 Nf6 4. e3',
    category: 'closed',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'indian-nimzo',
    name: 'Nimzo-Indian Defence',
    eco: 'E20',
    startingFen: 'rnbqk2r/pppp1ppp/4pn2/8/1bPP4/2N5/PP2PPPP/R1BQKBNR w KQkq - 2 4',
    movesSummary: '1. d4 Nf6 2. c4 e6 3. Nc3 Bb4',
    category: 'indian',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'indian-kings-indian',
    name: 'King\'s Indian Defence',
    eco: 'E61',
    startingFen: 'rnbqk2r/ppp1ppbp/5np1/8/2PP4/2N5/PP2PPPP/R1BQKBNR w KQkq - 1 4',
    movesSummary: '1. d4 Nf6 2. c4 g6 3. Nc3 Bg7',
    category: 'indian',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'indian-grunfeld',
    name: 'Grünfeld Defence',
    eco: 'D85',
    startingFen: 'rnbqkb1r/ppp1pp1p/5np1/3p4/2PP4/2N5/PP2PPPP/R1BQKBNR w KQkq - 0 4',
    movesSummary: '1. d4 Nf6 2. c4 g6 3. Nc3 d5',
    category: 'indian',
    source: 'FIREBRAND balanced benchmark suite',
  },
  {
    id: 'flank-english-symmetrical',
    name: 'English Opening (Symmetrical)',
    eco: 'A30',
    startingFen: 'rnbqkb1r/pp1ppppp/5n2/2p5/2P5/5N2/PP1PPPPP/RNBQKB1R w KQkq - 2 3',
    movesSummary: '1. c4 c5 2. Nf3 Nf6',
    category: 'flank',
    source: 'FIREBRAND balanced benchmark suite',
  },
];

export const STANDARD_OPENING_ENTRY: BalancedOpeningEntry = {
  id: 'standard-startpos',
  name: 'Standard Starting Position',
  eco: 'A00',
  startingFen: STARTING_FEN,
  movesSummary: 'Initial chess position',
  category: 'open',
  source: 'Standard chess',
};

export interface ScheduledMatchGame {
  readonly gameIndex: number;
  readonly pairIndex: number;
  readonly opening: BalancedOpeningEntry;
  readonly whiteSide: 'A' | 'B';
  readonly blackSide: 'A' | 'B';
  readonly gameSeed: number;
}

/**
 * Validate a custom opening list strictly against FenService before scheduling.
 */
export function validateOpeningSuite(
  entries: readonly BalancedOpeningEntry[],
): {readonly ok: true; readonly normalised: BalancedOpeningEntry[]} | {readonly ok: false; readonly error: string} {
  if (!entries || entries.length === 0) {
    return {ok: false, error: 'Opening suite must contain at least one position.'};
  }
  const seenIds = new Set<string>();
  const normalised: BalancedOpeningEntry[] = [];
  for (const entry of entries) {
    if (!entry.id.trim()) {
      return {ok: false, error: 'Every opening entry must have a non-empty id.'};
    }
    if (seenIds.has(entry.id)) {
      return {ok: false, error: `Duplicate opening id "${entry.id}".`};
    }
    seenIds.add(entry.id);
    const fenCheck = validateFenString(entry.startingFen);
    if (!fenCheck.valid || !fenCheck.normalizedFen) {
      return {
        ok: false,
        error: `Opening "${entry.id}" has an invalid FEN: ${fenCheck.error ?? 'malformed FEN.'}`,
      };
    }
    normalised.push({
      ...entry,
      startingFen: fenCheck.normalizedFen,
    });
  }
  return {ok: true, normalised};
}

/**
 * Build a deterministic, colour-balanced game schedule.
 *
 * When `pairOpenings` is true and `alternateColors` is true:
 * - Openings are deterministically shuffled using `masterSeed`.
 * - Each opening is assigned to a pair `(A=White/B=Black, B=White/A=Black)`.
 * - Both games in a pair share the same pair base seed so opening-book choices
 *   (when enabled) are symmetrical and comparable.
 */
export function buildMatchSchedule(params: {
  readonly gameCount: number;
  readonly openingSuite: readonly BalancedOpeningEntry[];
  readonly masterSeed: number;
  readonly alternateColors: boolean;
  readonly pairOpenings: boolean;
  readonly matchId: string;
}): ScheduledMatchGame[] {
  const {gameCount, openingSuite, alternateColors, pairOpenings, matchId} = params;
  const seed = normalizeSeed(params.masterSeed);
  const prng = createSeededPrng(deriveSeed(seed, 'openings', matchId));

  // Deterministic Fisher-Yates shuffle so match order varies reproducibly with seed
  const shuffled = [...openingSuite];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(prng.next() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }

  const schedule: ScheduledMatchGame[] = [];
  for (let i = 0; i < gameCount; i += 1) {
    const gameIndex = i + 1;
    const pairIndex = pairOpenings ? Math.floor(i / 2) + 1 : gameIndex;
    const opening = pairOpenings
      ? shuffled[Math.floor(i / 2) % shuffled.length]
      : shuffled[i % shuffled.length];

    const swapColors = alternateColors && i % 2 === 1;
    const whiteSide: 'A' | 'B' = swapColors ? 'B' : 'A';
    const blackSide: 'A' | 'B' = swapColors ? 'A' : 'B';

    // Pair games share a deterministic opening-pair seed so book behaviour stays comparable
    const gameSeed = pairOpenings
      ? deriveSeed(seed, 'match', matchId, 'pair', pairIndex, opening.id)
      : deriveSeed(seed, 'match', matchId, 'game', gameIndex, opening.id);

    schedule.push({
      gameIndex,
      pairIndex,
      opening,
      whiteSide,
      blackSide,
      gameSeed,
    });
  }

  return schedule;
}

export function describeOpeningBookMode(mode: BenchmarkOpeningBookMode): string {
  switch (mode) {
    case 'book_off':
      return 'Opening Book disabled (pure engine search from starting FEN)';
    case 'book_on':
      return 'Opening Book enabled (shared policy, variety, and seed control)';
    case 'repertoire':
      return 'Repertoire evaluation (curated opening suite with book control)';
  }
}
