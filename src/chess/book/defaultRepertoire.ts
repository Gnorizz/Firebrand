/**
 * FIREBRAND — Bundled Default Opening Repertoire.
 *
 * Genuine, high-quality opening repertoire covering mainstream classical,
 * modern, and hypermodern variations.
 * Provides out-of-the-box Polyglot binary book for FIREBRAND.
 */

import {compileLinesToPolyglot, type CompileLineInput} from './pgnCompiler';
import {PolyglotReader} from './polyglotReader';

export const DEFAULT_REPERTOIRE_LINES: readonly CompileLineInput[] = [
  // 1. e4 e5 — Open Games
  // Italian Game (Giuoco Piano & Two Knights)
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'c2c3', 'g8f6', 'd2d4', 'e5d4', 'c3d4', 'c5b4', 'c1d2', 'b4d2', 'b1d2', 'd7d5'], weight: 500},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'd2d3', 'g8f6', 'c2c3', 'd7d6', 'e1g1', 'a7a6', 'f1e1', 'c5a7'], weight: 450},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3', 'f8c5', 'c2c3', 'd7d6', 'e1g1', 'e8g8', 'b1d2', 'a7a6'], weight: 420},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d4', 'e5d4', 'e4e5', 'd7d5', 'c4b5', 'f6e4', 'f3d4', 'c8d7'], weight: 350},
  // Evans Gambit
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'b2b4', 'c5b4', 'c2c3', 'b4a5', 'd2d4', 'e5d4', 'e1g1'], weight: 300},

  // Ruy Lopez (Spanish Opening)
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1', 'f8e7', 'f1e1', 'b7b5', 'a4b3', 'd7d6', 'c2c3', 'e8g8', 'h2h3'], weight: 550},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5c6', 'd7c6', 'e1g1', 'f7f6', 'd2d4', 'e5d4', 'f3d4', 'c6c5'], weight: 380},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'g8f6', 'e1g1', 'f6e4', 'd2d4', 'e4d6', 'b5c6', 'd7c6', 'd4e5', 'd6f5'], weight: 460}, // Berlin
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'f8c5', 'c2c3', 'g8f6', 'd2d4', 'e5d4', 'e4e5', 'f6e4'], weight: 320}, // Classical

  // Scotch Game
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4', 'e5d4', 'f3d4', 'g8f6', 'b1c3', 'f8b4', 'd4c6', 'b7c6', 'f1d3', 'd7d5'], weight: 440},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4', 'e5d4', 'f3d4', 'f8c5', 'c1e3', 'd8f6', 'c2c3', 'g8e7'], weight: 410},

  // Petroff Defense
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'f3e5', 'd7d6', 'e5f3', 'f6e4', 'd2d4', 'd6d5', 'f1d3', 'f8e7', 'e1g1', 'b8c6'], weight: 400},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'd2d4', 'f6e4', 'f1d3', 'd7d5', 'f3e5', 'b8d7', 'e1g1', 'd7e5', 'd4e5'], weight: 350},

  // Four Knights Game & Vienna
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'b1c3', 'g8f6', 'f1b5', 'f8b4', 'e1g1', 'e8g8', 'd2d3', 'd7d6'], weight: 380},
  {uciMoves: ['e2e4', 'e7e5', 'b1c3', 'g8f6', 'f2f4', 'd7d5', 'f4e5', 'f6e4', 'd2d3', 'e4c3', 'b2c3', 'd5d4'], weight: 320},

  // 2. e4 — Semi-Open Games
  // Sicilian Defense: Najdorf
  {uciMoves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'a7a6', 'c1e3', 'e7e5', 'd4b3', 'c8e6', 'f2f3', 'b8d7', 'd1d2', 'b7b5'], weight: 580},
  {uciMoves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'a7a6', 'f1e2', 'e7e5', 'd4b3', 'f8e7', 'e1g1', 'e8g8', 'c1e3', 'c8e6'], weight: 520},
  // Sicilian Dragon
  {uciMoves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'g7g6', 'c1e3', 'f8g7', 'f2f3', 'b8c6', 'd1d2', 'e8g8', 'f1c4', 'c8d7'], weight: 480},
  // Sicilian Classical / Richter-Rauzer
  {uciMoves: ['e2e4', 'c7c5', 'g1f3', 'b8c6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'd7d6', 'c1g5', 'e7e6', 'd1d2', 'a7a6', 'e1c1', 'c8d7'], weight: 440},
  // Sicilian Sveshnikov
  {uciMoves: ['e2e4', 'c7c5', 'g1f3', 'b8c6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'e7e5', 'd4b5', 'd7d6', 'c1g5', 'a7a6', 'b5a3', 'b7b5', 'g5f6', 'g7f6', 'c3d5', 'f6f5'], weight: 490},
  // Sicilian Alapin & Closed
  {uciMoves: ['e2e4', 'c7c5', 'c2c3', 'd7d5', 'e4d5', 'd8d5', 'd2d4', 'g8f6', 'g1f3', 'e7e6', 'f1e2', 'f8e7', 'e1g1', 'e8g8'], weight: 410},
  {uciMoves: ['e2e4', 'c7c5', 'b1c3', 'b8c6', 'g2g3', 'g7g6', 'f1g2', 'f8g7', 'd2d3', 'd7d6', 'f2f4', 'e7e6', 'g1f3', 'g8e7'], weight: 390},

  // French Defense
  {uciMoves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1c3', 'g8f6', 'c1g5', 'f8e7', 'e4e5', 'f6d7', 'g5e7', 'd8e7', 'f2f4', 'e8g8', 'g1f3', 'c7c5'], weight: 480},
  {uciMoves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1c3', 'f8b4', 'e4e5', 'c7c5', 'a2a3', 'b4c3', 'b2c3', 'g8e7', 'd1g4', 'e8g8'], weight: 460}, // Winawer
  {uciMoves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1d2', 'g8f6', 'e4e5', 'f6d7', 'f1d3', 'c7c5', 'c2c3', 'b8c6', 'g1e2', 'c5d4', 'c3d4'], weight: 430}, // Tarrasch
  {uciMoves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'e4e5', 'c7c5', 'c2c3', 'b8c6', 'g1f3', 'd8b6', 'f1e2', 'c5d4', 'c3d4', 'g8h6'], weight: 440}, // Advance

  // Caro-Kann Defense
  {uciMoves: ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'b1c3', 'd5e4', 'c3e4', 'c8f5', 'e4g3', 'f5g6', 'h2h4', 'h7h6', 'g1f3', 'b8d7', 'h4h5', 'g6h7', 'f1d3', 'h7d3', 'd1d3'], weight: 510}, // Classical
  {uciMoves: ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4e5', 'c8f5', 'g1f3', 'e7e6', 'f1e2', 'c6c5', 'c1e3', 'd8b6', 'b1c3', 'b8c6'], weight: 470}, // Advance
  {uciMoves: ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4d5', 'c6d5', 'c2c4', 'g8f6', 'b1c3', 'b8c6', 'g1f3', 'c8g4'], weight: 400}, // Panov

  // Scandinavian Defense
  {uciMoves: ['e2e4', 'd7d5', 'e4d5', 'd8d5', 'b1c3', 'd5a5', 'd2d4', 'g8f6', 'g1f3', 'c7c6', 'f1c4', 'c8f5', 'c1d2', 'e7e6'], weight: 420},
  {uciMoves: ['e2e4', 'd7d5', 'e4d5', 'g8f6', 'd2d4', 'f6d5', 'g1f3', 'g7g6', 'f1e2', 'f8g7', 'e1g1', 'e8g8', 'c2c4', 'd5b6'], weight: 360},

  // Pirc & Modern
  {uciMoves: ['e2e4', 'd7d6', 'd2d4', 'g8f6', 'b1c3', 'g7g6', 'g1f3', 'f8g7', 'f1e2', 'e8g8', 'e1g1', 'c7c6', 'a2a4', 'b8d7'], weight: 380},

  // 3. d4 d5 — Closed Games
  // Queen's Gambit Declined
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6', 'c1g5', 'f8e7', 'e2e3', 'e8g8', 'g1f3', 'h7h6', 'g5h4', 'b7b6', 'f1d3', 'c8b7'], weight: 540}, // Tartakower
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6', 'c4d5', 'e6d5', 'c1g5', 'c7c6', 'e2e3', 'f8e7', 'f1d3', 'e8g8', 'd1c2', 'b8d7'], weight: 500}, // Exchange
  // Slav Defense
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'c7c6', 'g1f3', 'g8f6', 'b1c3', 'd5c4', 'a2a4', 'c8f5', 'e2e3', 'e7e6', 'f1c4', 'f8b4', 'e1g1', 'e8g8'], weight: 530},
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'c7c6', 'g1f3', 'g8f6', 'e2e3', 'c8f5', 'b1c3', 'e7e6', 'f3h4', 'f5g6', 'h4g6', 'h7g6'], weight: 460},
  // Queen's Gambit Accepted
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'd5c4', 'g1f3', 'g8f6', 'e2e3', 'e7e6', 'f1c4', 'c7c5', 'e1g1', 'a7a6', 'd4c5', 'f8c5', 'd1d8', 'e8d8'], weight: 440},
  // London System & Colle
  {uciMoves: ['d2d4', 'd7d5', 'g1f3', 'g8f6', 'c1f4', 'c7c5', 'e2e3', 'b8c6', 'c2c3', 'd8b6', 'd1b3', 'c5c4', 'b3c2', 'c8f5', 'c2c1', 'e7e6'], weight: 490},
  {uciMoves: ['d2d4', 'd7d5', 'g1f3', 'g8f6', 'e2e3', 'e7e6', 'f1d3', 'c7c5', 'c2c3', 'b8c6', 'b1d2', 'f8d6', 'e1g1', 'e8g8'], weight: 410},

  // 4. d4 Nf6 — Indian Defenses
  // King's Indian Defense
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7', 'e2e4', 'd7d6', 'g1f3', 'e8g8', 'f1e2', 'e7e5', 'e1g1', 'b8c6', 'd4d5', 'c6e7', 'b2b4', 'f6h5'], weight: 520}, // Classical Mar del Plata
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7', 'e2e4', 'd7d6', 'f2f3', 'e8g8', 'c1e3', 'b8c6', 'g1e2', 'a7a6', 'd1d2', 'a8b8'], weight: 470}, // Samisch
  // Grünfeld Defense
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'd7d5', 'c4d5', 'f6d5', 'e2e4', 'd5c3', 'b2c3', 'f8g7', 'g1f3', 'c7c5', 'a1b1', 'e8g8', 'f1e2'], weight: 510}, // Exchange Modern
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'd7d5', 'g1f3', 'f8g7', 'd1b3', 'd5c4', 'b3c4', 'e8g8', 'e2e4', 'c7c6', 'f1e2', 'b7b5'], weight: 450}, // Russian
  // Nimzo-Indian Defense
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'b1c3', 'f8b4', 'e2e3', 'e8g8', 'f1d3', 'd7d5', 'g1f3', 'c7c5', 'e1g1', 'd5c4', 'd3c4', 'b8d7'], weight: 530}, // Rubinstein
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'b1c3', 'f8b4', 'd1c2', 'e8g8', 'a2a3', 'b4c3', 'c2c3', 'b7b6', 'c1g5', 'c8b7', 'f2f3', 'h7h6', 'g5h4', 'd7d5'], weight: 480}, // Classical
  // Queen's Indian Defense & Catalan
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'g1f3', 'b7b6', 'g2g3', 'c8a6', 'b2b3', 'f8b4', 'c1d2', 'b4e7', 'f1g2', 'c7c6', 'd2c3', 'd7d5'], weight: 460},
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'g1f3', 'd7d5', 'g2g3', 'd5c4', 'f1g2', 'f8b4', 'c1d2', 'a7a5', 'e1g1', 'e8g8', 'd1c2'], weight: 500}, // Open Catalan

  // 5. Flank Openings
  // English Opening
  {uciMoves: ['c2c4', 'e7e5', 'b1c3', 'g8f6', 'g1f3', 'b8c6', 'g2g3', 'd7d5', 'c4d5', 'f6d5', 'f1g2', 'd5b6', 'e1g1', 'f8e7', 'a2a3', 'e8g8', 'b2b4'], weight: 500}, // Four Knights
  {uciMoves: ['c2c4', 'c7c5', 'g1f3', 'g8f6', 'b1c3', 'b8c6', 'g2g3', 'g7g6', 'f1g2', 'f8g7', 'e1g1', 'e8g8', 'd2d4', 'c5d4', 'f3d4', 'd7d6'], weight: 480}, // Symmetrical
  {uciMoves: ['c2c4', 'e7e6', 'g1f3', 'd7d5', 'g2g3', 'g8f6', 'f1g2', 'f8e7', 'e1g1', 'e8g8', 'b2b3', 'c7c5', 'c1b2', 'b8c6'], weight: 440},

  // Réti Opening
  {uciMoves: ['g1f3', 'd7d5', 'c2c4', 'e7e6', 'g2g3', 'g8f6', 'f1g2', 'f8e7', 'e1g1', 'e8g8', 'b2b3', 'c7c5', 'c1b2', 'b8c6', 'e2e3', 'b7b6'], weight: 470},
  {uciMoves: ['g1f3', 'd7d5', 'g2g3', 'g8f6', 'f1g2', 'c8f5', 'e1g1', 'e7e6', 'd2d3', 'h7h6', 'b1d2', 'f8e7', 'd1e1', 'e8g8', 'e2e4', 'f5h7'], weight: 420},
];

let cachedMasterBook: PolyglotReader | null = null;
let cachedMasterBinary: Uint8Array | null = null;

/**
 * Returns the compiled Polyglot binary buffer for the default master opening repertoire.
 */
export function getBundledMasterBookBinary(): Uint8Array {
  if (!cachedMasterBinary) {
    const compiled = compileLinesToPolyglot(DEFAULT_REPERTOIRE_LINES, {
      maxPly: 32,
      defaultWeight: 100,
    });
    cachedMasterBinary = compiled.binary;
  }
  return cachedMasterBinary;
}

/**
 * Returns a PolyglotReader for the bundled master opening book.
 */
export function getBundledMasterBookReader(): PolyglotReader {
  if (!cachedMasterBook) {
    const binary = getBundledMasterBookBinary();
    cachedMasterBook = new PolyglotReader(binary);
  }
  return cachedMasterBook;
}
