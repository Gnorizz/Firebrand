import {describe, expect, it} from 'vitest';
import {GameController} from '../../src/chess/game/GameController';
import {
  formatCastlingRights,
  parseFenComponents,
  STARTING_FEN,
  validateFenString,
} from '../../src/chess/notation/FenService';
import {
  buildPgnFilename,
  exportGamePgn,
  parsePgnString,
} from '../../src/chess/notation/PgnService';

describe('FEN validation, import, and export', () => {
  it('validates and parses the standard starting position FEN', () => {
    const result = validateFenString(STARTING_FEN);
    expect(result.valid).toBe(true);
    expect(result.normalizedFen).toBe(STARTING_FEN);
    expect(result.components).toEqual({
      placement: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR',
      activeColor: 'w',
      castling: 'KQkq',
      enPassant: '-',
      halfMoveClock: 0,
      fullMoveNumber: 1,
    });
  });

  it('rejects empty, malformed, and illegal FEN inputs with clear errors', () => {
    expect(validateFenString('').valid).toBe(false);
    expect(validateFenString('   ').valid).toBe(false);
    expect(validateFenString('not a valid fen').valid).toBe(false);
    expect(validateFenString('8/8/8/8/8/8/8/8 w - - 0 1').valid).toBe(false); // missing kings
    expect(validateFenString('4k3/8/8/8/8/8/8/4K3 x - - 0 1').valid).toBe(false); // invalid turn
    expect(
      validateFenString('4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1').valid,
    ).toBe(true); // chess.js allows checking via validateFen
    expect(validateFenString('8/8/8/8/8/8/8/4K3 w - - 0 1').valid).toBe(false); // missing black king
  });

  it('never corrupts the active game when importing an invalid FEN', () => {
    const controller = new GameController();
    controller.makeSanMove('e4');
    controller.makeSanMove('c5');
    const fenBefore = controller.exportFen();
    const pliesBefore = controller.getSnapshot().totalPlies;

    const failed = controller.loadFen('invalid/fen/string w - - 0 1');
    expect(failed.success).toBe(false);
    expect(failed.error).toBeTruthy();

    expect(controller.exportFen()).toBe(fenBefore);
    expect(controller.getSnapshot().totalPlies).toBe(pliesBefore);
  });

  it('formats castling rights cleanly for human display', () => {
    expect(formatCastlingRights('KQkq')).toBe(
      'White O-O, White O-O-O, Black O-O, Black O-O-O',
    );
    expect(formatCastlingRights('Kq')).toBe('White O-O, Black O-O-O');
    expect(formatCastlingRights('-')).toBe('None');
    expect(parseFenComponents('4k3/8/8/8/8/8/8/4K3 w - - 12 40')?.fullMoveNumber).toBe(40);
  });
});

describe('PGN export and round-trip import', () => {
  it('exports standard games with Seven Tag Roster metadata and moves', () => {
    const controller = new GameController();
    controller.updateMetadata({
      event: 'FIREBRAND Test Match',
      site: 'Local Studio',
      date: '2026.12.26',
      round: '1',
      white: 'Carlsen',
      black: 'Nepomniachtchi',
    });
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6']) {
      expect(controller.makeSanMove(san).success).toBe(true);
    }

    const pgn = controller.exportPgn();
    expect(pgn).toContain('[Event "FIREBRAND Test Match"]');
    expect(pgn).toContain('[Site "Local Studio"]');
    expect(pgn).toContain('[Date "2026.12.26"]');
    expect(pgn).toContain('[Round "1"]');
    expect(pgn).toContain('[White "Carlsen"]');
    expect(pgn).toContain('[Black "Nepomniachtchi"]');
    expect(pgn).toContain('[Result "*"]');
    expect(pgn).toContain('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');

    const parsed = parsePgnString(pgn);
    expect(parsed.success).toBe(true);
    expect(parsed.movesSan).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6']);
    expect(parsed.metadata?.white).toBe('Carlsen');
  });

  it('includes SetUp and FEN headers when exporting a game started from a custom FEN', () => {
    const customFen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
    const pgn = exportGamePgn({
      startingFen: customFen,
      movesSan: ['e4', 'Kd7', 'e5'],
      metadata: {
        event: 'Endgame Study',
        site: 'FIREBRAND Studio',
        date: '2026.12.26',
        round: '-',
        white: 'White',
        black: 'Black',
      },
      result: '*',
    });

    expect(pgn).toContain('[SetUp "1"]');
    expect(pgn).toContain(`[FEN "${customFen}"]`);
    expect(pgn).toContain('1. e4 Kd7 2. e5');

    const reloaded = new GameController();
    const res = reloaded.loadPgn(pgn);
    expect(res.success).toBe(true);
    expect(reloaded.getSnapshot().startingFen).toBe(customFen);
    expect(reloaded.getSnapshot().moves.map((m) => m.san)).toEqual([
      'e4',
      'Kd7',
      'e5',
    ]);
  });

  it('rejects empty or invalid PGN gracefully without corrupting state', () => {
    expect(parsePgnString('').success).toBe(false);
    expect(parsePgnString('1. Qz9 illegal').success).toBe(false);

    const controller = new GameController();
    controller.makeSanMove('d4');
    const fenBefore = controller.exportFen();

    const bad = controller.loadPgn('1. Kxe9??');
    expect(bad.success).toBe(false);
    expect(controller.exportFen()).toBe(fenBefore);
  });

  it('generates clean portable PGN filenames', () => {
    const filename = buildPgnFilename({
      event: 'Test',
      site: 'Studio',
      date: '2026.12.26',
      round: '1',
      white: 'Alice Smith',
      black: 'Bob O’Connor',
    });
    expect(filename).toBe('firebrand-alice-smith-vs-bob-o-connor-20261226.pgn');
  });
});
