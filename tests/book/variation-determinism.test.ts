import {describe, expect, it} from 'vitest';
import {
  ArenaGameRunner,
  ArenaMatchController,
  FIREBRAND_ENGINE_ID,
  createArenaEngineInstanceFactory,
  createDefaultArenaProfiles,
} from '../../src/chess/arena';
import {
  compileLinesToPolyglot,
  createMulberry32,
  createSeededPrng,
  deriveSeed,
  generateEntropySeed,
  getBundledMasterBookReader,
  selectBookMove,
} from '../../src/chess/book';
import {FirebrandCore} from '../../src/chess/engine/core';
import {
  EngineSearchSession,
  FirebrandEngineAdapter,
  createPositionIdentity,
} from '../../src/chess/engine/integration';
import {STARTING_FEN} from '../../src/chess/notation/FenService';
import {SyncSearchBackend, UciEngineServer} from '../../src/chess/standalone';

function makeDirectArenaFactory() {
  return createArenaEngineInstanceFactory({
    createFirebrandSession: () => new EngineSearchSession(),
  });
}

describe('FIREBRAND Opening Book Variation & Self-Play Determinism', () => {
  it('1. produces reproducible book selections for identical seeds and positions', () => {
    const pos = createPositionIdentity(STARTING_FEN, 'repro-1', 1);
    const a1 = new FirebrandEngineAdapter();
    const a2 = new FirebrandEngineAdapter();

    const r1 = a1.search({
      requestId: 'r1',
      position: pos,
      config: {
        maxDepth: 2,
        openingBook: {enabled: true, policy: 'weighted', safetyCheck: false, seed: 424242},
      },
    });
    const r2 = a2.search({
      requestId: 'r2',
      position: pos,
      config: {
        maxDepth: 2,
        openingBook: {enabled: true, policy: 'weighted', safetyCheck: false, seed: 424242},
      },
    });

    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r1.diagnostics.source).toBe('book');
      expect(r2.diagnostics.source).toBe('book');
      expect(r1.bestMoveUci).toBe(r2.bestMoveUci);
      expect(r1.diagnostics.bookInfo?.seedUsed).toBe(424242);
      expect(r2.diagnostics.bookInfo?.seedUsed).toBe(424242);
      expect(r1.diagnostics.bookExitReason).toBe('played');
    }
  });

  it('2. produces different selections across different seeds when alternatives exist', () => {
    const pos = createPositionIdentity(STARTING_FEN, 'diff-seeds', 1);
    const seenMoves = new Set<string>();

    for (let i = 1; i <= 40; i += 1) {
      const adapter = new FirebrandEngineAdapter();
      const seed = deriveSeed(9001, 'trial', i);
      const res = adapter.search({
        requestId: `diff-${i}`,
        position: pos,
        config: {
          maxDepth: 2,
          openingBook: {enabled: true, policy: 'weighted', safetyCheck: false, seed},
        },
      });
      expect(res.ok).toBe(true);
      if (res.ok && res.bestMoveUci) {
        expect(res.diagnostics.source).toBe('book');
        seenMoves.add(res.bestMoveUci);
      }
    }

    expect(seenMoves.size).toBeGreaterThanOrEqual(3);
  });

  it('3. weighted selection respects candidate weight proportions', () => {
    const reader = getBundledMasterBookReader();
    const candidates = reader.getCandidates(FirebrandCore.fromStartPosition(), 1);
    expect(candidates.length).toBeGreaterThanOrEqual(4);

    const rng = createMulberry32(1337);
    const counts = new Map<string, number>();
    const trials = 1200;
    for (let i = 0; i < trials; i += 1) {
      const picked = selectBookMove(candidates, 'weighted', rng);
      expect(picked).not.toBeNull();
      counts.set(picked!.uci, (counts.get(picked!.uci) ?? 0) + 1);
    }

    const e4Share = (counts.get('e2e4') ?? 0) / trials;
    const d4Share = (counts.get('d2d4') ?? 0) / trials;
    const nf3Share = (counts.get('g1f3') ?? 0) / trials;

    // Bundled shares: e4 ~58.8%, d4 ~31.3%, c4 ~6.1%, Nf3 ~3.8%
    expect(e4Share).toBeGreaterThan(0.5);
    expect(e4Share).toBeLessThan(0.68);
    expect(d4Share).toBeGreaterThan(0.24);
    expect(d4Share).toBeLessThan(0.39);
    expect(e4Share).toBeGreaterThan(d4Share);
    expect(d4Share).toBeGreaterThan(nf3Share);
  });

  it('4. strongest policy deterministically picks highest-weight move regardless of seed', () => {
    const reader = getBundledMasterBookReader();
    const candidates = reader.getCandidates(FirebrandCore.fromStartPosition(), 1);
    const topMove = candidates[0].uci;

    for (let s = 1; s <= 25; s += 1) {
      const picked = selectBookMove(candidates, 'strongest', createMulberry32(s * 7919));
      expect(picked?.uci).toBe(topMove);
    }
  });

  it('5. BookVariety flattens weight distribution and increases minority move frequency', () => {
    const reader = getBundledMasterBookReader();
    const candidates = reader.getCandidates(FirebrandCore.fromStartPosition(), 1);
    const trials = 1500;

    const runTrials = (variety: number) => {
      const rng = createMulberry32(2026);
      const counts = new Map<string, number>();
      for (let i = 0; i < trials; i += 1) {
        const picked = selectBookMove(candidates, 'varied', rng, variety);
        counts.set(picked!.uci, (counts.get(picked!.uci) ?? 0) + 1);
      }
      return counts;
    };

    const lowVariety = runTrials(0);
    const highVariety = runTrials(8);

    const lowTop = (lowVariety.get('e2e4') ?? 0) / trials;
    const highTop = (highVariety.get('e2e4') ?? 0) / trials;
    const lowMinor = ((lowVariety.get('c2c4') ?? 0) + (lowVariety.get('g1f3') ?? 0)) / trials;
    const highMinor = ((highVariety.get('c2c4') ?? 0) + (highVariety.get('g1f3') ?? 0)) / trials;

    expect(highTop).toBeLessThan(lowTop - 0.12);
    expect(highMinor).toBeGreaterThan(lowMinor + 0.12);
  });

  it('6. BookMinWeight filters weak candidates, recomputes shares, and falls back when all filtered', () => {
    const adapter = new FirebrandEngineAdapter();
    const pos = createPositionIdentity(STARTING_FEN, 'min-weight', 1);

    // Bundled startpos weights: e4=13690, d4=7290, c4=1420, Nf3=890
    // Filtering minWeight=5000 leaves only e4 and d4
    const seen = new Set<string>();
    for (let i = 1; i <= 30; i += 1) {
      adapter.reset();
      const res = adapter.search({
        requestId: `mw-${i}`,
        position: pos,
        config: {
          maxDepth: 2,
          openingBook: {
            enabled: true,
            policy: 'varied',
            variety: 8,
            minWeight: 5000,
            safetyCheck: false,
            seed: deriveSeed(555, i),
          },
        },
      });
      expect(res.ok).toBe(true);
      if (res.ok && res.bestMoveUci) {
        expect(res.diagnostics.source).toBe('book');
        expect(res.diagnostics.bookInfo?.candidateCount).toBe(2);
        expect(res.diagnostics.bookInfo?.rawEntriesCount).toBe(4);
        expect(res.diagnostics.bookDiagnostics?.filteredOutCount).toBe(2);
        seen.add(res.bestMoveUci);
      }
    }
    expect(seen.has('c2c4')).toBe(false);
    expect(seen.has('g1f3')).toBe(false);
    expect(seen.has('e2e4') || seen.has('d2d4')).toBe(true);

    // Impossible threshold falls back cleanly with min_weight_filtered exit reason
    adapter.reset();
    const fallback = adapter.search({
      requestId: 'mw-all',
      position: pos,
      config: {
        maxDepth: 2,
        openingBook: {
          enabled: true,
          minWeight: 60000,
          safetyCheck: false,
          seed: 123,
        },
      },
    });
    expect(fallback.ok).toBe(true);
    if (fallback.ok) {
      expect(fallback.diagnostics.source).toBe('search');
      expect(fallback.diagnostics.bookExitReason).toBe('min_weight_filtered');
      expect(fallback.diagnostics.bookDiagnostics?.rawEntriesCount).toBe(4);
      expect(fallback.diagnostics.bookDiagnostics?.candidateCount).toBe(0);
    }
  });

  it('7. separate Arena games receive independent seeds', () => {
    const profile = {
      ...createDefaultArenaProfiles()[0],
      profileId: 'fb-d2',
      label: 'Test (D2)',
      engineId: FIREBRAND_ENGINE_ID,
      searchConfig: {maxDepth: 2, maxNodes: 5_000},
    };

    const controller = new ArenaMatchController({
      config: {
        name: 'Seed Independence Test',
        whiteProfile: profile,
        blackProfile: profile,
        gameCount: 6,
        alternateColors: true,
        opening: {
          kind: 'standard',
          startingFen: STARTING_FEN,
          sourceLabel: 'Startpos',
        },
        timeControl: {kind: 'none'},
        maxConcurrency: 1,
        maxPlies: 8,
      },
      createEngineInstance: makeDirectArenaFactory(),
    });

    const games = controller.getState().games;
    const gameSeeds = new Set(games.map((g) => g.gameSeed));
    const whiteSeeds = new Set(games.map((g) => g.whiteBookSeed));
    const blackSeeds = new Set(games.map((g) => g.blackBookSeed));

    expect(gameSeeds.size).toBe(6);
    expect(whiteSeeds.size).toBe(6);
    expect(blackSeeds.size).toBe(6);
  });

  it('8. White and Black receive independent selection state and seeds within a game', async () => {
    const profile = {
      ...createDefaultArenaProfiles()[0],
      profileId: 'fb-same',
      label: 'Same Profile (D2)',
      engineId: FIREBRAND_ENGINE_ID,
      searchConfig: {maxDepth: 2, maxNodes: 5_000},
    };

    const runner = new ArenaGameRunner({
      gameId: 'side-indep-1',
      gameIndex: 1,
      roundLabel: 'G1',
      eventTitle: 'Side Seed Isolation',
      whiteParticipantId: 'same',
      blackParticipantId: 'same',
      whiteProfile: profile,
      blackProfile: profile,
      opening: {
        kind: 'standard',
        startingFen: STARTING_FEN,
        sourceLabel: 'Startpos',
      },
      timeControl: {kind: 'none'},
      maxPlies: 4,
      gameSeed: 77777,
      openingBook: {enabled: true, policy: 'varied', variety: 6, safetyCheck: false},
      createEngineInstance: makeDirectArenaFactory(),
    });

    const state = await runner.run();
    expect(state.whiteBookSeed).toBeDefined();
    expect(state.blackBookSeed).toBeDefined();
    expect(state.whiteBookSeed).not.toBe(state.blackBookSeed);
    expect(state.moveTelemetry[0]?.bookInfo?.seedUsed).toBe(state.whiteBookSeed);
    expect(state.moveTelemetry[1]?.bookInfo?.seedUsed).toBe(state.blackBookSeed);
  });

  it('9. restarting a match generates fresh seeds when unseeded and reproduces when fixed seed is set', async () => {
    const profile = {
      ...createDefaultArenaProfiles()[0],
      profileId: 'fb-restart',
      label: 'Restart (D2)',
      engineId: FIREBRAND_ENGINE_ID,
      searchConfig: {maxDepth: 2, maxNodes: 3_000},
    };

    const unseeded = new ArenaMatchController({
      config: {
        name: 'Unseeded Restart',
        whiteProfile: profile,
        blackProfile: profile,
        gameCount: 2,
        alternateColors: true,
        opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Startpos'},
        timeControl: {kind: 'none'},
        maxConcurrency: 1,
        maxPlies: 4,
        openingBook: {enabled: true, policy: 'varied', variety: 6, safetyCheck: false},
      },
      createEngineInstance: makeDirectArenaFactory(),
    });
    const run1 = await unseeded.start();
    const seeds1 = run1.games.map((g) => g.gameSeed);
    const run2 = await unseeded.restart();
    const seeds2 = run2.games.map((g) => g.gameSeed);
    expect(seeds1[0]).not.toBe(seeds2[0]);
    expect(seeds1[1]).not.toBe(seeds2[1]);
    await unseeded.dispose();

    const fixed = new ArenaMatchController({
      config: {
        matchId: 'fixed-ctrl',
        name: 'Fixed Restart',
        whiteProfile: profile,
        blackProfile: profile,
        gameCount: 2,
        alternateColors: true,
        opening: {kind: 'standard', startingFen: STARTING_FEN, sourceLabel: 'Startpos'},
        timeControl: {kind: 'none'},
        maxConcurrency: 1,
        maxPlies: 6,
        bookSeed: 314159,
        openingBook: {enabled: true, policy: 'varied', variety: 7, safetyCheck: false},
      },
      createEngineInstance: makeDirectArenaFactory(),
    });
    const f1 = await fixed.start();
    const f2 = await fixed.restart();
    expect(f1.games.map((g) => g.gameSeed)).toEqual(f2.games.map((g) => g.gameSeed));
    expect(f1.games.map((g) => g.moves.map((m) => m.uci))).toEqual(
      f2.games.map((g) => g.moves.map((m) => m.uci)),
    );
    await fixed.dispose();
  });

  it('10. single-candidate position remains deterministic across different seeds', () => {
    const core = FirebrandCore.fromStartPosition();
    core.makeUciMove('g1f3');
    const fen = core.toFen();
    const pos = createPositionIdentity(fen, 'single-cand', 1);

    for (let i = 1; i <= 10; i += 1) {
      const adapter = new FirebrandEngineAdapter();
      const res = adapter.search({
        requestId: `sc-${i}`,
        position: pos,
        config: {
          maxDepth: 2,
          openingBook: {
            enabled: true,
            policy: 'varied',
            variety: 10,
            safetyCheck: false,
            seed: generateEntropySeed(),
          },
        },
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.diagnostics.source).toBe('book');
        expect(res.diagnostics.bookInfo?.candidateCount).toBe(1);
        expect(res.bestMoveUci).toBe('d7d5');
      }
    }
  });

  it('11. safety verification rejects a blunder candidate and reports safety_rejected diagnostics', () => {
    // Deliberately poisoned custom book recommending a huge blunder (f2f3 e7e5 g2g4 -> Qh4#)
    const compiled = compileLinesToPolyglot([
      {uciMoves: ['g2g4'], weight: 1000},
    ], {maxPly: 10});
    const core = FirebrandCore.fromStartPosition();
    core.makeUciMove('f2f3');
    core.makeUciMove('e7e5');
    const fenBeforeBlunder = core.toFen();

    const blunderBook = compileLinesToPolyglot([
      {uciMoves: ['f2f3', 'e7e5', 'g2g4'], weight: 5000},
    ], {maxPly: 10});
    expect(compiled.entriesCount).toBeGreaterThan(0);

    const adapter = new FirebrandEngineAdapter();
    adapter.setBook({
      id: 'blunder-test',
      name: 'Poisoned Book',
      binary: blunderBook.binary,
    });

    const res = adapter.search({
      requestId: 'safety-reject',
      position: createPositionIdentity(fenBeforeBlunder, 'safety', 1),
      config: {
        maxDepth: 2,
        openingBook: {
          enabled: true,
          policy: 'strongest',
          safetyCheck: true,
          seed: 99,
        },
      },
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.diagnostics.source).toBe('search');
      expect(res.diagnostics.bookExitReason).toBe('safety_rejected');
      expect(res.diagnostics.bookDiagnostics?.rejectedBySafetyCount).toBe(1);
      expect(res.diagnostics.bookDiagnostics?.rejectedMoves).toEqual(['g2g4']);
      expect(res.bestMoveUci).not.toBe('g2g4');
    }
  });

  it('12. reports accurate bookExitReason and deterministic search fallback after book exit', () => {
    const adapter = new FirebrandEngineAdapter();

    // disabled
    const disabled = adapter.search({
      requestId: 'exit-disabled',
      position: createPositionIdentity(STARTING_FEN, 'ex', 1),
      config: {maxDepth: 2, openingBook: {enabled: false}},
    });
    expect(disabled.ok && disabled.diagnostics.bookExitReason).toBe('disabled');

    // max_ply
    const maxPly = adapter.search({
      requestId: 'exit-maxply',
      position: createPositionIdentity(STARTING_FEN, 'ex', 2),
      config: {maxDepth: 2, openingBook: {enabled: true, maxPly: 0, seed: 42}},
    });
    expect(maxPly.ok && maxPly.diagnostics.bookExitReason).toBe('max_ply');

    // out_of_book
    const customFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R b KQkq - 0 5';
    const outOfBook = adapter.search({
      requestId: 'exit-oob',
      position: createPositionIdentity(customFen, 'ex', 3),
      config: {maxDepth: 2, openingBook: {enabled: true, maxPly: 20, seed: 42}},
    });
    expect(outOfBook.ok && outOfBook.diagnostics.bookExitReason).toBe('out_of_book');

    // Deterministic fallback move
    const adapter2 = new FirebrandEngineAdapter();
    const outOfBook2 = adapter2.search({
      requestId: 'exit-oob-2',
      position: createPositionIdentity(customFen, 'ex', 3),
      config: {maxDepth: 2, openingBook: {enabled: true, maxPly: 20, seed: 42}},
    });
    expect(outOfBook.ok && outOfBook2.ok && outOfBook.bestMoveUci).toBe(
      outOfBook2.ok ? outOfBook2.bestMoveUci : null,
    );
  });

  it('stateful PRNG advances across moves and standalone UCI server uses non-hardcoded entropy seed', () => {
    const prng = createSeededPrng(12345);
    const seqA = [prng.next(), prng.next(), prng.next()];
    expect(prng.getSteps()).toBe(3);
    prng.reseed(12345);
    expect(prng.getSteps()).toBe(0);
    expect([prng.next(), prng.next(), prng.next()]).toEqual(seqA);

    const observedSeeds = new Set<string>();
    for (let i = 0; i < 6; i += 1) {
      const lines: string[] = [];
      const server = new UciEngineServer(new SyncSearchBackend(), {
        writeLine: (line) => lines.push(line),
        writeDebug: () => {},
      });
      server.handleCommand('setoption name OwnBook value true');
      server.handleCommand('setoption name BookPolicy value varied');
      server.handleCommand('setoption name BookVariety value 7');
      server.handleCommand('position startpos');
      server.handleCommand('go depth 1');
      const info = lines.find((l) => l.startsWith('info string Book move'));
      expect(info).toBeTruthy();
      const seedMatch = info?.match(/seed=(\d+)/);
      expect(seedMatch?.[1]).toBeTruthy();
      observedSeeds.add(seedMatch![1]);
    }
    expect(observedSeeds.size).toBe(6);
  });
});
