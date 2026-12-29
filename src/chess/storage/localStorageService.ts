import {STARTING_FEN, validateFenString} from '../notation/FenService';
import {
  createDefaultMetadata,
  exportGamePgn,
  parsePgnString,
  sanitizePgnTextValue,
} from '../notation/PgnService';
import type {
  GameMetadata,
  GameStatusInfo,
  PieceColor,
  SavedGameMode,
  SavedGameRecord,
  StudioPreferences,
} from '../types/chess.types';

const PREFERENCES_KEY = 'firebrand.studio.preferences.v1';
export const SAVED_GAMES_KEY = 'firebrand.studio.saved_games.v1';
export const CURRENT_SAVED_GAME_SCHEMA_VERSION = 2;

const VALID_RESULTS = new Set<GameStatusInfo['result']>([
  '1-0',
  '0-1',
  '1/2-1/2',
  '*',
]);

const VALID_MODES = new Set<SavedGameMode>([
  'human_vs_engine',
  'local',
  'imported',
  'unknown',
]);

export const DEFAULT_PREFERENCES: StudioPreferences = {
  boardTheme: 'slate',
  showCoordinates: true,
  highlightLegalMoves: true,
  highlightLastMove: true,
  soundEnabled: true,
  defaultOrientation: 'white',
};

function canUseStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function loadPreferences(): StudioPreferences {
  if (!canUseStorage()) {
    return {...DEFAULT_PREFERENCES};
  }
  try {
    const raw = window.localStorage.getItem(PREFERENCES_KEY);
    if (!raw) return {...DEFAULT_PREFERENCES};
    const parsed = JSON.parse(raw) as Partial<StudioPreferences>;
    const boardTheme =
      parsed.boardTheme === 'slate' ||
      parsed.boardTheme === 'walnut' ||
      parsed.boardTheme === 'forest'
        ? parsed.boardTheme
        : DEFAULT_PREFERENCES.boardTheme;
    const defaultOrientation =
      parsed.defaultOrientation === 'black' ? 'black' : 'white';

    return {
      boardTheme,
      showCoordinates:
        typeof parsed.showCoordinates === 'boolean'
          ? parsed.showCoordinates
          : DEFAULT_PREFERENCES.showCoordinates,
      highlightLegalMoves:
        typeof parsed.highlightLegalMoves === 'boolean'
          ? parsed.highlightLegalMoves
          : DEFAULT_PREFERENCES.highlightLegalMoves,
      highlightLastMove:
        typeof parsed.highlightLastMove === 'boolean'
          ? parsed.highlightLastMove
          : DEFAULT_PREFERENCES.highlightLastMove,
      soundEnabled:
        typeof parsed.soundEnabled === 'boolean'
          ? parsed.soundEnabled
          : DEFAULT_PREFERENCES.soundEnabled,
      defaultOrientation,
    };
  } catch {
    return {...DEFAULT_PREFERENCES};
  }
}

export function savePreferences(prefs: StudioPreferences): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota or storage restriction errors silently.
  }
}

function normalizeMetadata(raw: unknown): GameMetadata {
  const defaults = createDefaultMetadata();
  if (!raw || typeof raw !== 'object') {
    return {
      event: '?',
      site: '?',
      date: '????.??.??',
      round: '?',
      white: defaults.white,
      black: defaults.black,
    };
  }
  const obj = raw as Record<string, unknown>;
  const str = (val: unknown, fallback: string) =>
    typeof val === 'string' && sanitizePgnTextValue(val).length > 0
      ? sanitizePgnTextValue(val)
      : fallback;

  return {
    event: str(obj.event, '?'),
    site: str(obj.site, '?'),
    date: str(obj.date, '????.??.??'),
    round: str(obj.round, '?'),
    white: str(obj.white, 'White'),
    black: str(obj.black, 'Black'),
  };
}

function normalizeExtraHeaders(
  raw: unknown,
): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim().length > 0) {
      out[sanitizePgnTextValue(k)] = sanitizePgnTextValue(v);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeComments(raw: unknown): Record<number, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const out: Record<number, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const ply = Number.parseInt(k, 10);
    if (
      Number.isInteger(ply) &&
      ply >= 0 &&
      typeof v === 'string' &&
      v.trim().length > 0
    ) {
      out[ply] = sanitizePgnTextValue(v);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Safely normalizes and migrates a stored record (including Stage 1–4C v1 records).
 * Returns null only if the record is structurally unreadable or lacks valid chess state.
 */
export function sanitizeSavedGameRecord(raw: unknown): SavedGameRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const id =
    typeof rec.id === 'string' && rec.id.trim().length > 0
      ? rec.id.trim()
      : null;
  if (!id) return null;

  const pgnText = typeof rec.pgn === 'string' ? rec.pgn : '';
  const hasMovesArray =
    Array.isArray(rec.movesSan) &&
    rec.movesSan.every((m) => typeof m === 'string');

  let startingFen =
    typeof rec.startingFen === 'string' && rec.startingFen.trim().length > 0
      ? rec.startingFen.trim()
      : '';
  let movesSan: string[] = hasMovesArray
    ? (rec.movesSan as string[]).map((m) => m.trim()).filter(Boolean)
    : [];
  let metadata = normalizeMetadata(rec.metadata);
  let result: GameStatusInfo['result'] = VALID_RESULTS.has(
    rec.result as GameStatusInfo['result'],
  )
    ? (rec.result as GameStatusInfo['result'])
    : '*';
  let finalFen =
    typeof rec.finalFen === 'string' && rec.finalFen.trim().length > 0
      ? rec.finalFen.trim()
      : '';
  let termination =
    typeof rec.termination === 'string' && rec.termination.trim().length > 0
      ? sanitizePgnTextValue(rec.termination)
      : undefined;
  let extraHeaders = normalizeExtraHeaders(rec.extraHeaders);
  let commentsByPly = normalizeComments(rec.commentsByPly);

  // Validate startingFen or recover via PGN if needed
  const fenValid = startingFen ? validateFenString(startingFen).valid : false;
  if (!fenValid || !hasMovesArray || !finalFen) {
    if (!pgnText.trim()) {
      if (!fenValid && !hasMovesArray) {
        return null;
      }
      startingFen = fenValid ? startingFen : STARTING_FEN;
    } else {
      const parsed = parsePgnString(pgnText);
      if (!parsed.success || !parsed.startingFen || !parsed.movesSan) {
        if (!fenValid) {
          return null;
        }
      } else {
        if (!fenValid) startingFen = parsed.startingFen;
        if (!hasMovesArray) movesSan = parsed.movesSan;
        if (!finalFen && parsed.finalFen) finalFen = parsed.finalFen;
        if (!rec.metadata && parsed.metadata) metadata = parsed.metadata;
        if (!rec.result && parsed.result) result = parsed.result;
        if (!termination && parsed.termination) termination = parsed.termination;
        if (!extraHeaders && parsed.extraHeaders) extraHeaders = parsed.extraHeaders;
        if (!commentsByPly && parsed.commentsByPly) commentsByPly = parsed.commentsByPly;
      }
    }
  }

  // Extract genuine [Termination] header from existing v1 PGN if not yet stored as a field
  if (!termination && pgnText) {
    const termMatch = /^\[Termination\s+"([^"]+)"\]/im.exec(pgnText);
    if (termMatch?.[1]) {
      termination = sanitizePgnTextValue(termMatch[1]);
    }
  }

  const normalizedStart =
    validateFenString(startingFen || STARTING_FEN).normalizedFen ?? STARTING_FEN;

  const savedAt =
    typeof rec.savedAt === 'string' && !Number.isNaN(Date.parse(rec.savedAt))
      ? rec.savedAt
      : new Date(0).toISOString();

  const updatedAt =
    typeof rec.updatedAt === 'string' && !Number.isNaN(Date.parse(rec.updatedAt))
      ? rec.updatedAt
      : undefined;

  const title =
    typeof rec.title === 'string' && rec.title.trim().length > 0
      ? sanitizePgnTextValue(rec.title)
      : `${metadata.white} vs ${metadata.black}`;

  const plyCount =
    typeof rec.plyCount === 'number' &&
    Number.isInteger(rec.plyCount) &&
    rec.plyCount >= 0
      ? movesSan.length > 0
        ? movesSan.length
        : rec.plyCount
      : movesSan.length;

  const gameMode: SavedGameMode | undefined = VALID_MODES.has(
    rec.gameMode as SavedGameMode,
  )
    ? (rec.gameMode as SavedGameMode)
    : undefined;

  const humanColor: PieceColor | undefined =
    rec.humanColor === 'w' || rec.humanColor === 'b' ? rec.humanColor : undefined;

  let canonicalPgn = pgnText.trim();
  if (!canonicalPgn) {
    canonicalPgn = exportGamePgn({
      startingFen: normalizedStart,
      movesSan,
      metadata,
      result,
      termination,
      extraHeaders,
      commentsByPly,
    });
  }

  return {
    id,
    savedAt,
    updatedAt,
    schemaVersion:
      typeof rec.schemaVersion === 'number'
        ? rec.schemaVersion
        : CURRENT_SAVED_GAME_SCHEMA_VERSION,
    title,
    startingFen: normalizedStart,
    finalFen: finalFen || normalizedStart,
    pgn: canonicalPgn,
    metadata,
    result,
    plyCount,
    movesSan,
    gameMode,
    humanColor,
    termination,
    extraHeaders,
    commentsByPly,
  };
}

export function loadSavedGames(): SavedGameRecord[] {
  if (!canUseStorage()) return [];
  try {
    const raw = window.localStorage.getItem(SAVED_GAMES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const validRecords: SavedGameRecord[] = [];
    for (const item of parsed) {
      const sanitized = sanitizeSavedGameRecord(item);
      if (sanitized) {
        validRecords.push(sanitized);
      }
    }
    return validRecords;
  } catch {
    return [];
  }
}

export function persistSavedGames(games: SavedGameRecord[]): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(SAVED_GAMES_KEY, JSON.stringify(games));
  } catch {
    // Ignore quota or storage restriction errors silently.
  }
}

/**
 * Deterministic fingerprint used to prevent accidental duplicate saves of the
 * exact same game state (starting position, moves, result, and player identities).
 */
export function buildGameFingerprint(record: {
  startingFen: string;
  movesSan: string[];
  result: string;
  metadata: {white: string; black: string};
}): string {
  return [
    record.startingFen.trim(),
    record.movesSan.join(' '),
    record.result,
    record.metadata.white.trim().toLowerCase(),
    record.metadata.black.trim().toLowerCase(),
  ].join('|');
}

/**
 * Richer identity key used for PGN batch import duplicate checking: preserves
 * distinction when two genuinely different dates/rounds share identical moves,
 * while flagging matching game records reliably.
 */
export function findMatchingDuplicateGame(
  existing: readonly SavedGameRecord[],
  candidate: {
    startingFen: string;
    movesSan: string[];
    result: string;
    metadata: GameMetadata;
  },
): SavedGameRecord | undefined {
  const baseKey = buildGameFingerprint(candidate);
  const candidateDate = candidate.metadata.date.trim();
  const candidateRound = candidate.metadata.round.trim();

  return existing.find((item) => {
    if (buildGameFingerprint(item) !== baseKey) {
      return false;
    }
    // If both have explicit distinct dates (neither unknown), treat different dates as distinct games
    const itemDate = item.metadata.date.trim();
    const dateKnownA = candidateDate && !candidateDate.includes('?');
    const dateKnownB = itemDate && !itemDate.includes('?');
    if (dateKnownA && dateKnownB && candidateDate !== itemDate) {
      return false;
    }
    // Same date (or unknown): if both specify explicit distinct tournament rounds, distinguish them
    const itemRound = item.metadata.round.trim();
    const roundKnownA = candidateRound && candidateRound !== '-' && candidateRound !== '?';
    const roundKnownB = itemRound && itemRound !== '-' && itemRound !== '?';
    if (roundKnownA && roundKnownB && candidateRound !== itemRound) {
      return false;
    }
    return true;
  });
}

export function upsertSavedGame(
  existing: SavedGameRecord[],
  candidate: SavedGameRecord,
): {games: SavedGameRecord[]; duplicate: boolean; savedRecord: SavedGameRecord} {
  const candidateKey = buildGameFingerprint(candidate);
  const existingMatch = existing.find(
    (item) => buildGameFingerprint(item) === candidateKey,
  );
  if (existingMatch) {
    return {
      games: existing,
      duplicate: true,
      savedRecord: existingMatch,
    };
  }
  return {
    games: [candidate, ...existing],
    duplicate: false,
    savedRecord: candidate,
  };
}

export function batchImportSavedGames(
  existing: SavedGameRecord[],
  candidates: SavedGameRecord[],
  options?: {allowDuplicates?: boolean},
): {
  games: SavedGameRecord[];
  added: SavedGameRecord[];
  skippedDuplicates: SavedGameRecord[];
} {
  const next = [...existing];
  const added: SavedGameRecord[] = [];
  const skippedDuplicates: SavedGameRecord[] = [];

  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const candidate = candidates[i];
    if (!options?.allowDuplicates && findMatchingDuplicateGame(next, candidate)) {
      skippedDuplicates.push(candidate);
      continue;
    }
    next.unshift(candidate);
    added.push(candidate);
  }

  return {
    games: next,
    added,
    skippedDuplicates,
  };
}

export function updateSavedGameMetadata(
  existing: SavedGameRecord[],
  id: string,
  patch: {
    title?: string;
    metadata?: Partial<GameMetadata>;
  },
): {games: SavedGameRecord[]; updatedRecord: SavedGameRecord | null} {
  let updatedRecord: SavedGameRecord | null = null;
  const nextGames = existing.map((item) => {
    if (item.id !== id) {
      return item;
    }

    const nextMetadata: GameMetadata = {
      event:
        patch.metadata?.event !== undefined
          ? sanitizePgnTextValue(patch.metadata.event) || '?'
          : item.metadata.event,
      site:
        patch.metadata?.site !== undefined
          ? sanitizePgnTextValue(patch.metadata.site) || '?'
          : item.metadata.site,
      date:
        patch.metadata?.date !== undefined
          ? sanitizePgnTextValue(patch.metadata.date) || '????.??.??'
          : item.metadata.date,
      round:
        patch.metadata?.round !== undefined
          ? sanitizePgnTextValue(patch.metadata.round) || '-'
          : item.metadata.round,
      white:
        patch.metadata?.white !== undefined
          ? sanitizePgnTextValue(patch.metadata.white) || 'White'
          : item.metadata.white,
      black:
        patch.metadata?.black !== undefined
          ? sanitizePgnTextValue(patch.metadata.black) || 'Black'
          : item.metadata.black,
    };

    const nextTitle =
      patch.title !== undefined
        ? sanitizePgnTextValue(patch.title) ||
          `${nextMetadata.white} vs ${nextMetadata.black}`
        : item.title;

    const nextPgn = exportGamePgn({
      startingFen: item.startingFen,
      movesSan: item.movesSan,
      metadata: nextMetadata,
      result: item.result,
      termination: item.termination,
      extraHeaders: item.extraHeaders,
      commentsByPly: item.commentsByPly,
    });

    updatedRecord = {
      ...item,
      schemaVersion: CURRENT_SAVED_GAME_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      title: nextTitle,
      metadata: nextMetadata,
      pgn: nextPgn,
    };
    return updatedRecord;
  });

  return {games: nextGames, updatedRecord};
}

export function createSavedGameRecordFromParsedPgn(params: {
  startingFen: string;
  finalFen?: string;
  movesSan: string[];
  metadata: GameMetadata;
  result: GameStatusInfo['result'];
  termination?: string;
  extraHeaders?: Record<string, string>;
  commentsByPly?: Record<number, string>;
  canonicalPgn?: string;
  customTitle?: string;
}): SavedGameRecord {
  const title =
    params.customTitle?.trim() ||
    `${params.metadata.white} vs ${params.metadata.black}`;
  const pgn =
    params.canonicalPgn ??
    exportGamePgn({
      startingFen: params.startingFen,
      movesSan: params.movesSan,
      metadata: params.metadata,
      result: params.result,
      termination: params.termination,
      extraHeaders: params.extraHeaders,
      commentsByPly: params.commentsByPly,
    });

  return {
    id: `game-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    savedAt: new Date().toISOString(),
    schemaVersion: CURRENT_SAVED_GAME_SCHEMA_VERSION,
    title,
    startingFen: params.startingFen,
    finalFen: params.finalFen ?? params.startingFen,
    pgn,
    metadata: {...params.metadata},
    result: params.result,
    plyCount: params.movesSan.length,
    movesSan: [...params.movesSan],
    gameMode: 'imported',
    termination: params.termination,
    extraHeaders: params.extraHeaders,
    commentsByPly: params.commentsByPly,
  };
}
