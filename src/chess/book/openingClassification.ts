/**
 * FIREBRAND — Opening Recognition and ECO Classification.
 *
 * Maps positions and move lines to canonical ECO codes (A00–E99), opening names,
 * and variation descriptors.
 */

import {FirebrandCore} from '../engine/core/FirebrandCore';
import {computePolyglotKey} from './polyglotHash';

export interface OpeningInfo {
  readonly eco: string;
  readonly name: string;
  readonly variation?: string;
}

interface OpeningRecord {
  readonly uciMoves: string[];
  readonly eco: string;
  readonly name: string;
  readonly variation?: string;
}

const OPENING_TABLE: readonly OpeningRecord[] = [
  // Flank / Reti / English
  {uciMoves: ['c2c4'], eco: 'A10', name: 'English Opening'},
  {uciMoves: ['c2c4', 'e7e5'], eco: 'A20', name: 'English Opening', variation: 'King’s English'},
  {uciMoves: ['c2c4', 'c7c5'], eco: 'A30', name: 'English Opening', variation: 'Symmetrical'},
  {uciMoves: ['g1f3'], eco: 'A04', name: 'Réti Opening'},
  {uciMoves: ['g1f3', 'd7d5', 'c2c4'], eco: 'A09', name: 'Réti Opening', variation: 'Advance'},
  {uciMoves: ['f2f4'], eco: 'A02', name: 'Bird’s Opening'},
  {uciMoves: ['b2b3'], eco: 'A01', name: 'Nimzo-Larsen Attack'},
  {uciMoves: ['g2g3'], eco: 'A00', name: 'Benko’s Opening'},

  // 1. d4 defenses
  {uciMoves: ['d2d4'], eco: 'A40', name: 'Queen’s Pawn Game'},
  {uciMoves: ['d2d4', 'd7d5'], eco: 'D00', name: 'Queen’s Pawn Game'},
  {uciMoves: ['d2d4', 'd7d5', 'g1f3', 'g8f6', 'c1f4'], eco: 'D02', name: 'London System'},
  {uciMoves: ['d2d4', 'd7d5', 'c2c4'], eco: 'D06', name: 'Queen’s Gambit'},
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'd5c4'], eco: 'D20', name: 'Queen’s Gambit Accepted'},
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'c7c6'], eco: 'D10', name: 'Slav Defense'},
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'e7e6'], eco: 'D30', name: 'Queen’s Gambit Declined'},
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6'], eco: 'D35', name: 'Queen’s Gambit Declined', variation: 'Exchange/Orthodox'},
  {uciMoves: ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'g1f3', 'g8f6', 'g2g3'], eco: 'E01', name: 'Catalan Opening'},
  {uciMoves: ['d2d4', 'g8f6'], eco: 'A45', name: 'Indian Defense'},
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'd7d5'], eco: 'D80', name: 'Grünfeld Defense'},
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7'], eco: 'E60', name: 'King’s Indian Defense'},
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'b1c3', 'f8b4'], eco: 'E20', name: 'Nimzo-Indian Defense'},
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'e7e6', 'g1f3', 'b7b6'], eco: 'E12', name: 'Queen’s Indian Defense'},
  {uciMoves: ['d2d4', 'g8f6', 'c2c4', 'c7c5', 'd4d5', 'b7b5'], eco: 'A57', name: 'Benko Gambit'},
  {uciMoves: ['d2d4', 'f7f5'], eco: 'A80', name: 'Dutch Defense'},

  // 1. e4 semi-open defenses
  {uciMoves: ['e2e4'], eco: 'B00', name: 'King’s Pawn Opening'},
  {uciMoves: ['e2e4', 'c7c5'], eco: 'B20', name: 'Sicilian Defense'},
  {uciMoves: ['e2e4', 'c7c5', 'c2c3'], eco: 'B22', name: 'Sicilian Defense', variation: 'Alapin'},
  {uciMoves: ['e2e4', 'c7c5', 'b1c3'], eco: 'B23', name: 'Sicilian Defense', variation: 'Closed'},
  {uciMoves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'a7a6'], eco: 'B90', name: 'Sicilian Defense', variation: 'Najdorf'},
  {uciMoves: ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3', 'g7g6'], eco: 'B70', name: 'Sicilian Defense', variation: 'Dragon'},
  {uciMoves: ['e2e4', 'c7c5', 'g1f3', 'e7e6'], eco: 'B40', name: 'Sicilian Defense', variation: 'French/Kan'},
  {uciMoves: ['e2e4', 'e7e6'], eco: 'C00', name: 'French Defense'},
  {uciMoves: ['e2e4', 'e7e6', 'd2d4', 'd7d5'], eco: 'C01', name: 'French Defense', variation: 'Main Line'},
  {uciMoves: ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'e4e5'], eco: 'C02', name: 'French Defense', variation: 'Advance'},
  {uciMoves: ['e2e4', 'c7c6'], eco: 'B10', name: 'Caro-Kann Defense'},
  {uciMoves: ['e2e4', 'c7c6', 'd2d4', 'd7d5'], eco: 'B12', name: 'Caro-Kann Defense', variation: 'Main Line'},
  {uciMoves: ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4e5'], eco: 'B12', name: 'Caro-Kann Defense', variation: 'Advance'},
  {uciMoves: ['e2e4', 'd7d5'], eco: 'B01', name: 'Scandinavian Defense'},
  {uciMoves: ['e2e4', 'g8f6'], eco: 'B02', name: 'Alekhine’s Defense'},
  {uciMoves: ['e2e4', 'd7d6'], eco: 'B07', name: 'Pirc Defense'},
  {uciMoves: ['e2e4', 'g7g6'], eco: 'B06', name: 'Modern Defense'},

  // 1. e4 e5 open games
  {uciMoves: ['e2e4', 'e7e5'], eco: 'C20', name: 'King’s Pawn Game'},
  {uciMoves: ['e2e4', 'e7e5', 'f2f4'], eco: 'C30', name: 'King’s Gambit'},
  {uciMoves: ['e2e4', 'e7e5', 'b1c3'], eco: 'C25', name: 'Vienna Game'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'd7d6'], eco: 'C41', name: 'Philidor Defense'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'g8f6'], eco: 'C42', name: 'Petroff Defense'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6'], eco: 'C44', name: 'King’s Knight Opening'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4'], eco: 'C45', name: 'Scotch Game'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'b1c3', 'g8f6'], eco: 'C47', name: 'Four Knights Game'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4'], eco: 'C50', name: 'Italian Game'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5'], eco: 'C53', name: 'Giuoco Piano'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'b2b4'], eco: 'C51', name: 'Evans Gambit'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6'], eco: 'C55', name: 'Two Knights Defense'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5'], eco: 'C60', name: 'Ruy Lopez'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6'], eco: 'C68', name: 'Ruy Lopez', variation: 'Morphy Defense'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1', 'f8e7'], eco: 'C84', name: 'Ruy Lopez', variation: 'Closed'},
  {uciMoves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'g8f6'], eco: 'C65', name: 'Ruy Lopez', variation: 'Berlin Defense'},
];

// Precompute polyglot hash map for exact position lookup
interface HashOpeningEntry {
  readonly eco: string;
  readonly name: string;
  readonly variation?: string;
  readonly depth: number;
}

const HASH_TO_OPENING = new Map<bigint, HashOpeningEntry>();

// Initialize hash map once
(() => {
  for (const record of OPENING_TABLE) {
    const core = FirebrandCore.fromStartPosition();
    let valid = true;
    for (const move of record.uciMoves) {
      if (!core.makeUciMove(move)) {
        valid = false;
        break;
      }
    }
    if (valid) {
      const key = computePolyglotKey(core.snapshot());
      const existing = HASH_TO_OPENING.get(key);
      if (!existing || existing.depth < record.uciMoves.length) {
        HASH_TO_OPENING.set(key, {
          eco: record.eco,
          name: record.name,
          variation: record.variation,
          depth: record.uciMoves.length,
        });
      }
    }
  }
})();

/**
 * Classify a chess position or move sequence into an ECO code and opening name.
 */
export function classifyOpening(
  posOrCoreOrMoves: FirebrandCore | bigint | readonly string[],
): OpeningInfo {
  if (typeof posOrCoreOrMoves === 'bigint') {
    const found = HASH_TO_OPENING.get(posOrCoreOrMoves);
    if (found) {
      return {eco: found.eco, name: found.name, variation: found.variation};
    }
    return {eco: 'A00', name: 'Uncommon Opening'};
  }

  if (Array.isArray(posOrCoreOrMoves)) {
    // Replay moves to find the deepest matching position
    const core = FirebrandCore.fromStartPosition();
    let bestMatch: HashOpeningEntry | null = null;
    for (const move of posOrCoreOrMoves) {
      if (!core.makeUciMove(move)) break;
      const key = computePolyglotKey(core.snapshot());
      const entry = HASH_TO_OPENING.get(key);
      if (entry) {
        bestMatch = entry;
      }
    }
    if (bestMatch) {
      return {eco: bestMatch.eco, name: bestMatch.name, variation: bestMatch.variation};
    }
    return {eco: 'A00', name: 'Standard Start / Openings'};
  }

  if (posOrCoreOrMoves instanceof FirebrandCore) {
    const key = computePolyglotKey(posOrCoreOrMoves.snapshot());
    const found = HASH_TO_OPENING.get(key);
    if (found) {
      return {eco: found.eco, name: found.name, variation: found.variation};
    }
    return {eco: 'A00', name: 'Opening Position'};
  }

  return {eco: 'A00', name: 'Opening Position'};
}
