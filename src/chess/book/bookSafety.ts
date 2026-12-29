/**
 * FIREBRAND — Opening Book Search Safety Verification.
 *
 * Verifies that a selected opening book candidate move does not lead to an
 * immediate blunder or forced loss, using FIREBRAND's own independent search
 * engine with bounded search budget (depth 2-3, maxNodes 1000, book disabled).
 */

import {FirebrandCore} from '../engine/core/FirebrandCore';
import {FirebrandSearchEngine} from '../engine/search/search';

export interface BookSafetyResult {
  readonly safe: boolean;
  readonly evalCp?: number;
  readonly reason?: 'safe' | 'illegal_move' | 'blunders_mate' | 'severe_eval_drop';
  readonly details?: string;
}

export interface BookSafetyOptions {
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxEvalDropCp?: number;
}

/**
 * Perform a bounded search on the position resulting from `candUci` to ensure
 * the candidate move is sound and safe.
 */
export function verifyBookMoveSafety(
  core: FirebrandCore,
  candUci: string,
  options: BookSafetyOptions = {},
): BookSafetyResult {
  const maxDepth = options.maxDepth ?? 3;
  const maxNodes = options.maxNodes ?? 1000;
  const maxDrop = options.maxEvalDropCp ?? 250;

  const clone = core.clone();
  const applied = clone.makeUciMove(candUci);
  if (!applied) {
    return {
      safe: false,
      reason: 'illegal_move',
      details: `Move ${candUci} is illegal in current position.`,
    };
  }

  // After playing candUci, it is the opponent's turn to move.
  // We search with a small independent search engine (14-bit TT = 16k entries)
  const searcher = new FirebrandSearchEngine(14);
  const result = searcher.searchCore(clone, {
    limits: {
      maxDepth,
      maxNodes,
    },
  });

  // Since it is opponent's turn, opponent's score `scoreCp` is positive if opponent is winning.
  // Our score is `-result.scoreCp`.
  const ourScoreCp = -result.scoreCp;

  // If opponent has a mate in N moves, our king is getting mated
  if (result.mateIn !== null && result.mateIn > 0) {
    return {
      safe: false,
      evalCp: ourScoreCp,
      reason: 'blunders_mate',
      details: `Book move ${candUci} allows opponent forced mate in ${result.mateIn}.`,
    };
  }

  // If the evaluation is severely negative (e.g. losing a minor piece or queen)
  if (ourScoreCp < -maxDrop) {
    return {
      safe: false,
      evalCp: ourScoreCp,
      reason: 'severe_eval_drop',
      details: `Book move ${candUci} drops evaluation to ${ourScoreCp} cp (threshold: -${maxDrop} cp).`,
    };
  }

  return {
    safe: true,
    evalCp: ourScoreCp,
    reason: 'safe',
  };
}
