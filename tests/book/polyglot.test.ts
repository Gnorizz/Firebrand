import {describe, expect, it} from 'vitest';
import {
  FirebrandCore,
  CORE_STARTING_FEN,
} from '../../src/chess/engine/core';
import {computePolyglotKey} from '../../src/chess/book/polyglotHash';
import {decodePolyglotMove, encodePolyglotMove} from '../../src/chess/book/polyglotMove';
import {PolyglotReader} from '../../src/chess/book/polyglotReader';
import {createMulberry32, selectBookMove} from '../../src/chess/book/bookPolicy';
import {verifyBookMoveSafety} from '../../src/chess/book/bookSafety';
import {classifyOpening} from '../../src/chess/book/openingClassification';
import {
  getBundledMasterBookBinary,
  getBundledMasterBookReader,
} from '../../src/chess/book/defaultRepertoire';

describe('FIREBRAND Polyglot Opening Book Core', () => {
  it('computes exact canonical Polyglot key for starting position', () => {
    const core = FirebrandCore.fromStartPosition();
    const pos = (core as unknown as {position: unknown}).position;
    const key = computePolyglotKey(pos as any);
    // Canonical starting position key per Polyglot specification
    expect(key).toBe(0x463b96181691fc9cn);
  });

  it('correctly handles en passant in Polyglot key calculation', () => {
    // Position where white pawn pushed e2-e4, black has pawn on d4 (can capture EP on e3)
    const fen = 'rnbqkbnr/ppp1pppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    const core = FirebrandCore.fromFen(fen);
    const pos = (core as unknown as {position: unknown}).position;
    const key = computePolyglotKey(pos as any);
    expect(typeof key).toBe('bigint');
    expect(key).not.toBe(0n);

    // Position where en passant square is set in FEN but no opposing pawn can capture it
    // Polyglot rule: EP must NOT be hashed if no enemy pawn is adjacent to capture it
    const fenNoCapture = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
    const coreNoCapture = FirebrandCore.fromFen(fenNoCapture);
    const posNoCapture = (coreNoCapture as unknown as {position: unknown}).position;
    const keyNoCapture = computePolyglotKey(posNoCapture as any);

    // If EP flag is cleared, the key should be identical
    const fenCleared = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const coreCleared = FirebrandCore.fromFen(fenCleared);
    const posCleared = (coreCleared as unknown as {position: unknown}).position;
    const keyCleared = computePolyglotKey(posCleared as any);

    expect(keyNoCapture).toBe(keyCleared);
  });

  it('encodes and decodes standard moves, castling and promotions', () => {
    // Normal move e2e4
    const rawE2E4 = encodePolyglotMove('e2e4');
    const decE2E4 = decodePolyglotMove(rawE2E4);
    expect(decE2E4).not.toBeNull();
    expect(decE2E4?.uci).toBe('e2e4');
    expect(decE2E4?.fromAlgebraic).toBe('e2');
    expect(decE2E4?.toAlgebraic).toBe('e4');

    // Promotion e7e8q
    const rawPromo = encodePolyglotMove('e7e8q');
    const decPromo = decodePolyglotMove(rawPromo);
    expect(decPromo?.uci).toBe('e7e8q');
    expect(decPromo?.promotion).toBe('q');

    // White kingside castling e1g1 -> encoded as e1h1 in Polyglot
    const rawCastle = encodePolyglotMove('e1g1');
    const decCastle = decodePolyglotMove(rawCastle);
    expect(decCastle?.uci).toBe('e1g1');
  });

  it('compiles and reads bundled master repertoire cleanly', () => {
    const reader = getBundledMasterBookReader();
    expect(reader.size).toBeGreaterThan(100);

    const validation = reader.validateBook();
    expect(validation.ok).toBe(true);
    expect(validation.entries).toBe(reader.size);

    // Query starting position
    const core = FirebrandCore.fromStartPosition();
    const candidates = reader.getCandidates(core);
    expect(candidates.length).toBeGreaterThan(0);

    // Candidates should include e2e4, d2d4, c2c4, g1f3
    const ucis = candidates.map((c) => c.uci);
    expect(ucis).toContain('e2e4');
    expect(ucis).toContain('d2d4');
    expect(ucis).toContain('c2c4');
    expect(ucis).toContain('g1f3');

    // Test strongest policy
    const strongest = selectBookMove(candidates, 'strongest');
    expect(strongest).toBe(candidates[0]);

    // Test weighted policy with Mulberry32 PRNG
    const rng = createMulberry32(12345);
    const weighted = selectBookMove(candidates, 'weighted', rng);
    expect(weighted).not.toBeNull();
    expect(ucis).toContain(weighted?.uci);

    // Test varied policy
    const varied = selectBookMove(candidates, 'varied', rng, 5);
    expect(varied).not.toBeNull();
    expect(ucis).toContain(varied?.uci);
  });

  it('verifies candidate move safety using FIREBRAND search engine', () => {
    const core = FirebrandCore.fromStartPosition();
    // e2e4 is safe
    const safetyCheck = verifyBookMoveSafety(core, 'e2e4', {maxDepth: 2, maxNodes: 500});
    expect(safetyCheck.safe).toBe(true);

    // Illegal move
    const illegalCheck = verifyBookMoveSafety(core, 'e2e5', {maxDepth: 2, maxNodes: 500});
    expect(illegalCheck.safe).toBe(false);
    expect(illegalCheck.reason).toBe('illegal_move');
  });

  it('classifies openings correctly', () => {
    const core = FirebrandCore.fromStartPosition();
    core.makeUciMove('e2e4');
    core.makeUciMove('c7c5');
    const opening = classifyOpening(core);
    expect(opening.eco).toBe('B20');
    expect(opening.name).toBe('Sicilian Defense');
  });
});
