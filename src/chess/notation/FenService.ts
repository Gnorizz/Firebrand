import {Chess, DEFAULT_POSITION, validateFen} from 'chess.js';
import type {
  FenComponents,
  FenValidationResult,
  PieceColor,
} from '../types/chess.types';

export const STARTING_FEN = DEFAULT_POSITION;

export function parseFenComponents(fen: string): FenComponents | null {
  const parts = fen.trim().split(/\s+/);
  if (parts.length !== 6) {
    return null;
  }

  const [placement, activeColor, castling, enPassant, halfMove, fullMove] =
    parts;
  const halfMoveClock = Number.parseInt(halfMove, 10);
  const fullMoveNumber = Number.parseInt(fullMove, 10);

  if (
    (activeColor !== 'w' && activeColor !== 'b') ||
    Number.isNaN(halfMoveClock) ||
    Number.isNaN(fullMoveNumber)
  ) {
    return null;
  }

  return {
    placement,
    activeColor: activeColor as PieceColor,
    castling,
    enPassant,
    halfMoveClock,
    fullMoveNumber,
  };
}

export function validateFenString(rawInput: string): FenValidationResult {
  if (typeof rawInput !== 'string') {
    return {
      valid: false,
      error: 'FEN input must be a text string.',
    };
  }

  const trimmed = rawInput.trim().replace(/\s+/g, ' ');
  if (trimmed.length === 0) {
    return {
      valid: false,
      error: 'FEN string cannot be empty.',
    };
  }

  const validation = validateFen(trimmed);
  if (!validation.ok) {
    return {
      valid: false,
      error: validation.error ?? 'Invalid FEN position.',
    };
  }

  try {
    const chess = new Chess(trimmed);
    const normalizedFen = chess.fen();
    const components = parseFenComponents(normalizedFen) ?? undefined;
    return {
      valid: true,
      normalizedFen,
      components,
    };
  } catch (error) {
    return {
      valid: false,
      error:
        error instanceof Error
          ? error.message
          : 'Unable to construct a legal chess position from the provided FEN.',
    };
  }
}

export function isStartingFen(fen: string): boolean {
  const normalizedA = fen.trim().replace(/\s+/g, ' ');
  const normalizedB = STARTING_FEN.trim().replace(/\s+/g, ' ');
  return normalizedA === normalizedB;
}

export function formatCastlingRights(castling: string): string {
  if (castling === '-' || castling.trim().length === 0) {
    return 'None';
  }
  const labels: string[] = [];
  if (castling.includes('K')) labels.push('White O-O');
  if (castling.includes('Q')) labels.push('White O-O-O');
  if (castling.includes('k')) labels.push('Black O-O');
  if (castling.includes('q')) labels.push('Black O-O-O');
  return labels.join(', ');
}
