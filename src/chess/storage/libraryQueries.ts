import type {SavedGameMode, SavedGameRecord} from '../types/chess.types';

export type LibraryResultFilter = 'all' | '1-0' | '0-1' | '1/2-1/2' | '*';
export type LibraryModeFilter = 'all' | SavedGameMode;
export type LibraryDateFilter =
  | 'all'
  | 'today'
  | 'last_7_days'
  | 'last_30_days'
  | 'unknown';
export type LibrarySortBy = 'newest' | 'oldest' | 'players' | 'result';

export interface LibraryQueryOptions {
  search: string;
  resultFilter: LibraryResultFilter;
  modeFilter: LibraryModeFilter;
  dateFilter: LibraryDateFilter;
  sortBy: LibrarySortBy;
  now?: Date;
}

export function formatGameModeLabel(mode?: SavedGameMode): string {
  switch (mode) {
    case 'human_vs_engine':
      return 'Human vs FIREBRAND';
    case 'local':
      return 'Free Play';
    case 'imported':
      return 'Imported PGN';
    default:
      return 'Mode unknown';
  }
}

export function formatMoveCountLabel(plyCount: number): string {
  const fullMoves = Math.ceil(plyCount / 2);
  const moveWord = fullMoves === 1 ? 'move' : 'moves';
  const plyWord = plyCount === 1 ? 'ply' : 'plies';
  return `${fullMoves} ${moveWord} · ${plyCount} ${plyWord}`;
}

/**
 * Parses an explicit PGN header date (`YYYY.MM.DD`) strictly.
 * Returns null if missing, partial (`????.??.??`), or invalid calendar date.
 */
export function parsePgnCalendarDate(rawDate: string | undefined): Date | null {
  if (!rawDate) return null;
  const trimmed = rawDate.trim();
  const match = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

export function formatDateDisplay(record: SavedGameRecord): {
  pgnDateText: string;
  isKnownDate: boolean;
  savedAtText: string;
} {
  const parsed = parsePgnCalendarDate(record.metadata.date);
  const isKnownDate = parsed !== null;
  const pgnDateText = isKnownDate ? record.metadata.date : 'Date unknown';

  const savedMs = Date.parse(record.savedAt);
  const savedAtText =
    Number.isNaN(savedMs) || savedMs <= 0
      ? 'Saved date unknown'
      : new Date(savedMs).toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        });

  return {pgnDateText, isKnownDate, savedAtText};
}

function getEffectiveMode(record: SavedGameRecord): SavedGameMode {
  return record.gameMode ?? 'unknown';
}

function matchesDateFilter(
  record: SavedGameRecord,
  dateFilter: LibraryDateFilter,
  now: Date,
): boolean {
  if (dateFilter === 'all') return true;
  const parsedDate = parsePgnCalendarDate(record.metadata.date);
  if (dateFilter === 'unknown') {
    return parsedDate === null;
  }
  if (!parsedDate) {
    return false;
  }

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfTarget = new Date(
    parsedDate.getFullYear(),
    parsedDate.getMonth(),
    parsedDate.getDate(),
  );
  const diffDays = Math.floor(
    (startOfToday.getTime() - startOfTarget.getTime()) / (24 * 60 * 60 * 1000),
  );

  if (dateFilter === 'today') {
    return diffDays === 0;
  }
  if (dateFilter === 'last_7_days') {
    return diffDays >= 0 && diffDays <= 7;
  }
  if (dateFilter === 'last_30_days') {
    return diffDays >= 0 && diffDays <= 30;
  }
  return true;
}

function matchesSearchQuery(record: SavedGameRecord, query: string): boolean {
  if (!query) return true;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;

  const extraValues = record.extraHeaders
    ? Object.entries(record.extraHeaders).flatMap(([k, v]) => [k, v])
    : [];

  const haystackParts = [
    record.title,
    record.metadata.white,
    record.metadata.black,
    record.metadata.event,
    record.metadata.site,
    record.metadata.date,
    record.metadata.round,
    record.result,
    record.termination ?? '',
    formatGameModeLabel(record.gameMode),
    ...extraValues,
  ];

  return haystackParts.some((part) => part.toLowerCase().includes(needle));
}

function resultSortRank(result: SavedGameRecord['result']): number {
  switch (result) {
    case '1-0':
      return 0;
    case '0-1':
      return 1;
    case '1/2-1/2':
      return 2;
    case '*':
      return 3;
    default:
      return 4;
  }
}

function getComparableSavedTimestamp(record: SavedGameRecord): number {
  const savedMs = Date.parse(record.savedAt);
  if (!Number.isNaN(savedMs) && savedMs > 0) {
    return savedMs;
  }
  const pgnDate = parsePgnCalendarDate(record.metadata.date);
  return pgnDate ? pgnDate.getTime() : 0;
}

export function filterAndSortSavedGames(
  games: readonly SavedGameRecord[],
  options: LibraryQueryOptions,
): SavedGameRecord[] {
  const now = options.now ?? new Date();

  const filtered = games.filter((record) => {
    if (options.resultFilter !== 'all' && record.result !== options.resultFilter) {
      return false;
    }
    if (
      options.modeFilter !== 'all' &&
      getEffectiveMode(record) !== options.modeFilter
    ) {
      return false;
    }
    if (!matchesDateFilter(record, options.dateFilter, now)) {
      return false;
    }
    if (!matchesSearchQuery(record, options.search)) {
      return false;
    }
    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (options.sortBy) {
      case 'oldest': {
        const diff = getComparableSavedTimestamp(a) - getComparableSavedTimestamp(b);
        if (diff !== 0) return diff;
        return (parsePgnCalendarDate(a.metadata.date)?.getTime() ?? 0) -
          (parsePgnCalendarDate(b.metadata.date)?.getTime() ?? 0);
      }
      case 'players': {
        const whiteCmp = a.metadata.white.localeCompare(b.metadata.white, undefined, {
          sensitivity: 'base',
        });
        if (whiteCmp !== 0) return whiteCmp;
        const blackCmp = a.metadata.black.localeCompare(b.metadata.black, undefined, {
          sensitivity: 'base',
        });
        if (blackCmp !== 0) return blackCmp;
        return a.title.localeCompare(b.title, undefined, {sensitivity: 'base'});
      }
      case 'result': {
        const rankDiff = resultSortRank(a.result) - resultSortRank(b.result);
        if (rankDiff !== 0) return rankDiff;
        return getComparableSavedTimestamp(b) - getComparableSavedTimestamp(a);
      }
      case 'newest':
      default: {
        const diff = getComparableSavedTimestamp(b) - getComparableSavedTimestamp(a);
        if (diff !== 0) return diff;
        return (parsePgnCalendarDate(b.metadata.date)?.getTime() ?? 0) -
          (parsePgnCalendarDate(a.metadata.date)?.getTime() ?? 0);
      }
    }
  });

  return sorted;
}
