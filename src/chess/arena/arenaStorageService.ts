/**
 * FIREBRAND Stage 5 — Engine Arena Local Browser Persistence.
 *
 * Stores completed Arena match summaries, tournament summaries, and custom
 * engine profiles under dedicated localStorage keys cleanly separated from
 * Stage 1–4D `firebrand.studio.saved_games.v1` and preferences.
 *
 * Recovers gracefully from malformed JSON or corrupt array entries without
 * losing valid history records.
 */

import type {
  EngineProfileConfig,
  PersistedArenaMatchSummary,
  PersistedArenaTournamentSummary,
} from './arenaTypes';

export const ARENA_MATCHES_KEY = 'firebrand.arena.matches.v1';
export const ARENA_TOURNAMENTS_KEY = 'firebrand.arena.tournaments.v1';
export const ARENA_PROFILES_KEY = 'firebrand.arena.profiles.v1';

const MAX_PERSISTED_SUMMARIES = 50;

function canUseStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function isValidMatchSummary(raw: unknown): raw is PersistedArenaMatchSummary {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.matchId === 'string' &&
    obj.matchId.length > 0 &&
    typeof obj.name === 'string' &&
    typeof obj.status === 'string' &&
    typeof obj.createdAt === 'string' &&
    typeof obj.updatedAt === 'string' &&
    typeof obj.gamesCount === 'number' &&
    Boolean(obj.config && typeof obj.config === 'object') &&
    Boolean(obj.summary && typeof obj.summary === 'object')
  );
}

function isValidTournamentSummary(
  raw: unknown,
): raw is PersistedArenaTournamentSummary {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.tournamentId === 'string' &&
    obj.tournamentId.length > 0 &&
    typeof obj.name === 'string' &&
    typeof obj.status === 'string' &&
    typeof obj.createdAt === 'string' &&
    typeof obj.updatedAt === 'string' &&
    Array.isArray(obj.standings) &&
    typeof obj.totalGamesCount === 'number'
  );
}

function isValidProfile(raw: unknown): raw is EngineProfileConfig {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.profileId === 'string' &&
    obj.profileId.length > 0 &&
    typeof obj.label === 'string' &&
    obj.label.trim().length > 0 &&
    typeof obj.engineId === 'string' &&
    Boolean(obj.searchConfig && typeof obj.searchConfig === 'object')
  );
}

export function loadArenaMatchHistory(): PersistedArenaMatchSummary[] {
  if (!canUseStorage()) return [];
  try {
    const raw = window.localStorage.getItem(ARENA_MATCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidMatchSummary);
  } catch {
    return [];
  }
}

export function saveArenaMatchSummary(
  summary: PersistedArenaMatchSummary,
): PersistedArenaMatchSummary[] {
  const existing = loadArenaMatchHistory().filter(
    (item) => item.matchId !== summary.matchId,
  );
  const next = [summary, ...existing].slice(0, MAX_PERSISTED_SUMMARIES);
  if (canUseStorage()) {
    try {
      window.localStorage.setItem(ARENA_MATCHES_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota restriction gracefully
    }
  }
  return next;
}

export function deleteArenaMatchSummary(
  matchId: string,
): PersistedArenaMatchSummary[] {
  const next = loadArenaMatchHistory().filter((item) => item.matchId !== matchId);
  if (canUseStorage()) {
    try {
      window.localStorage.setItem(ARENA_MATCHES_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage error
    }
  }
  return next;
}

export function loadArenaTournamentHistory(): PersistedArenaTournamentSummary[] {
  if (!canUseStorage()) return [];
  try {
    const raw = window.localStorage.getItem(ARENA_TOURNAMENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidTournamentSummary);
  } catch {
    return [];
  }
}

export function saveArenaTournamentSummary(
  summary: PersistedArenaTournamentSummary,
): PersistedArenaTournamentSummary[] {
  const existing = loadArenaTournamentHistory().filter(
    (item) => item.tournamentId !== summary.tournamentId,
  );
  const next = [summary, ...existing].slice(0, MAX_PERSISTED_SUMMARIES);
  if (canUseStorage()) {
    try {
      window.localStorage.setItem(ARENA_TOURNAMENTS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage restriction gracefully
    }
  }
  return next;
}

export function deleteArenaTournamentSummary(
  tournamentId: string,
): PersistedArenaTournamentSummary[] {
  const next = loadArenaTournamentHistory().filter(
    (item) => item.tournamentId !== tournamentId,
  );
  if (canUseStorage()) {
    try {
      window.localStorage.setItem(ARENA_TOURNAMENTS_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  }
  return next;
}

export function loadCustomArenaProfiles(): EngineProfileConfig[] {
  if (!canUseStorage()) return [];
  try {
    const raw = window.localStorage.getItem(ARENA_PROFILES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidProfile);
  } catch {
    return [];
  }
}

export function persistCustomArenaProfiles(
  profiles: readonly EngineProfileConfig[],
): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(ARENA_PROFILES_KEY, JSON.stringify(profiles));
  } catch {
    // Ignore storage quota errors
  }
}
