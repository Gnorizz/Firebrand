/**
 * FIREBRAND Stage 4A — Authoritative `chess.js` Rules Verification.
 *
 * Isolated from `validation.ts` so `engineAdapter.ts`, `workerHost.ts`, and
 * `engine.worker.ts` remain completely free of `chess.js` even transitively.
 */

import {ChessGame} from '../../game/ChessGame';
import type {GameController} from '../../game/GameController';
import type {
  EnginePositionIdentity,
  IntegrationSearchResult,
  MoveAcceptanceResult,
} from './types';
import {isSamePositionIdentity, parseUciMove} from './validation';

/**
 * Verify a UCI move strictly against the application's authoritative `chess.js`
 * rules adapter (`ChessGame`), covering promotions, castling, and en passant.
 */
export function verifyMoveAgainstChessJs(
  fen: string,
  uciMove: string,
): MoveAcceptanceResult {
  const parsed = parseUciMove(uciMove);
  if (!parsed) {
    return {
      accepted: false,
      reason: 'illegal_move',
      message: `Malformed UCI move string: "${uciMove}".`,
    };
  }

  let game: ChessGame;
  try {
    game = new ChessGame(fen);
  } catch (error) {
    return {
      accepted: false,
      reason: 'invalid_fen',
      message: error instanceof Error ? error.message : 'Invalid FEN string.',
    };
  }

  const legalMoves = game.getLegalMoves(parsed.from);
  const exact = legalMoves.find(
    (m) =>
      m.from === parsed.from &&
      m.to === parsed.to &&
      (m.promotion ?? undefined) === parsed.promotion,
  );
  if (!exact) {
    return {
      accepted: false,
      reason: 'illegal_move',
      message: `Engine move "${uciMove}" is illegal in the authoritative chess.js position.`,
    };
  }

  return {
    accepted: true,
    moveUci: exact.uci,
    parsedMove: parsed,
  };
}

/**
 * Validate an engine result before accepting it for the application's current
 * game state:
 * 1. Reject failed or cancelled results.
 * 2. Reject stale results whose `position` no longer matches `expectedPosition`.
 * 3. Verify non-null moves strictly against `chess.js` (`ChessGame`).
 */
export function validateEngineResult(
  result: IntegrationSearchResult,
  expectedPosition: EnginePositionIdentity,
): MoveAcceptanceResult {
  if (!result.ok) {
    return {
      accepted: false,
      reason: result.errorCode,
      message: result.errorMessage,
    };
  }

  if (!isSamePositionIdentity(expectedPosition, result.position)) {
    return {
      accepted: false,
      reason: 'stale_result',
      message: 'Engine result does not match the current position identity.',
    };
  }

  if (result.diagnostics.status === 'cancelled') {
    return {
      accepted: false,
      reason: 'cancelled',
      message: 'Search was cancelled; partial result is not automatically accepted.',
    };
  }

  if (result.bestMoveUci === null) {
    return {
      accepted: true,
      moveUci: null,
      parsedMove: null,
    };
  }

  return verifyMoveAgainstChessJs(expectedPosition.fen, result.bestMoveUci);
}

/**
 * Convenience validator binding `validateEngineResult` directly to a
 * `GameController` snapshot without mutating the controller.
 */
export function validateEngineResultForController(
  result: IntegrationSearchResult,
  controller: GameController,
  expectedPosition: EnginePositionIdentity,
): MoveAcceptanceResult {
  const currentFen = controller.exportFen().trim();
  if (currentFen !== expectedPosition.fen.trim()) {
    return {
      accepted: false,
      reason: 'stale_result',
      message: 'GameController position has changed since the search started.',
    };
  }
  return validateEngineResult(result, expectedPosition);
}
