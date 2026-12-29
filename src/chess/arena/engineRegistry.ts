/**
 * FIREBRAND Stage 5 — Engine Registration, Capabilities, Validation & Curated Openings.
 *
 * Truthfully registers:
 * - FIREBRAND (`available: true`): genuine independent 0x88 engine running in isolated Web Workers.
 * - Stockfish (`available: false`): UCI adapter implemented, bundled WASM deferred to Stage 7 Engine Manager.
 * - Leela Chess Zero (`available: false`): UCI adapter implemented, ONNX/WASM neural runtime deferred to Stage 7 Engine Manager.
 */

import {FIREBRAND_ENGINE_INFO, validateSearchConfig} from '../engine/integration';
import {MAX_SEARCH_DEPTH} from '../engine/search';
import {validateUiSearchConfig} from '../game/humanVsEngine';
import {STARTING_FEN, validateFenString} from '../notation/FenService';
import type {
  EngineProfileConfig,
  EngineRegistration,
  MatchConfiguration,
  OpeningPositionSpec,
  TimeControlConfig,
  TournamentConfiguration,
} from './arenaTypes';

export const FIREBRAND_ENGINE_ID = 'firebrand';
export const STOCKFISH_ENGINE_ID = 'stockfish-uci';
export const LC0_ENGINE_ID = 'lc0-uci';

export const MAX_ARENA_CONCURRENCY = 4;
export const DEFAULT_ARENA_CONCURRENCY = 2;
export const MAX_ARENA_GAME_PLIES = 400;

export const CURATED_OPENING_POSITIONS: readonly {
  readonly id: string;
  readonly label: string;
  readonly startingFen: string;
  readonly movesSummary: string;
}[] = [
  {
    id: 'startpos',
    label: 'Standard Starting Position',
    startingFen: STARTING_FEN,
    movesSummary: 'Initial chess position',
  },
  {
    id: 'after_1_e4_c5',
    label: 'After 1. e4 c5',
    startingFen: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2',
    movesSummary: '1. e4 c5',
  },
  {
    id: 'after_1_d4_d5_2_c4_e6',
    label: 'After 1. d4 d5 2. c4 e6',
    startingFen: 'rnbqkbnr/ppp2ppp/4p3/3p4/2PP4/8/PP2PPPP/RNBQKBNR w KQkq - 0 3',
    movesSummary: '1. d4 d5 2. c4 e6',
  },
  {
    id: 'after_1_e4_e5_2_nf3_nc6_3_bb5',
    label: 'After 1. e4 e5 2. Nf3 Nc6 3. Bb5',
    startingFen: 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
    movesSummary: '1. e4 e5 2. Nf3 Nc6 3. Bb5',
  },
  {
    id: 'after_1_e4_e6_2_d4_d5',
    label: 'After 1. e4 e6 2. d4 d5',
    startingFen: 'rnbqkbnr/ppp2ppp/4p3/3p4/3PP3/8/PPP2PPP/RNBQKBNR w KQkq - 0 3',
    movesSummary: '1. e4 e6 2. d4 d5',
  },
  {
    id: 'after_1_c4_nf6_2_nc3_g6',
    label: 'After 1. c4 Nf6 2. Nc3 g6',
    startingFen: 'rnbqkb1r/pppppp1p/5np1/8/2P5/2N5/PP1PPPPP/R1BQKBNR w KQkq - 0 3',
    movesSummary: '1. c4 Nf6 2. Nc3 g6',
  },
];

export function createBuiltinEngineRegistry(): EngineRegistration[] {
  return [
    {
      id: FIREBRAND_ENGINE_ID,
      identity: {
        id: FIREBRAND_ENGINE_ID,
        name: FIREBRAND_ENGINE_INFO.name,
        author: FIREBRAND_ENGINE_INFO.author,
        version: FIREBRAND_ENGINE_INFO.version,
        kind: 'firebrand',
        protocol: 'internal_worker',
      },
      available: true,
      availabilityReason:
        'Built-in pure TypeScript engine running in isolated browser Web Workers.',
      capabilities: {
        maxDepth: true,
        maxTimeMs: true,
        maxNodes: true,
        timeControls: true,
        transpositionTableToggle: true,
        clearTableOption: true,
        multiThreadControl: false,
        uciOptions: false,
        concurrentInstances: true,
        maxSafeDepth: MAX_SEARCH_DEPTH,
      },
      runtimeRequirements: [
        'Runs client-side inside dedicated ES module Web Workers (one isolated worker/TT per game side).',
      ],
    },
    {
      id: STOCKFISH_ENGINE_ID,
      identity: {
        id: STOCKFISH_ENGINE_ID,
        name: 'Stockfish',
        author: 'Stockfish Developers',
        version: 'UCI / Browser WASM (Not Installed)',
        kind: 'uci_external',
        protocol: 'uci',
      },
      available: false,
      availabilityReason:
        'Unavailable in Stage 5 browser build: external Stockfish WASM binaries (~205 MB unpacked / GPL-3.0 package) and external binary management belong to Stage 7 Engine Manager. Multi-threaded WASM builds also require SharedArrayBuffer COOP/COEP headers restricted inside cross-origin preview iframes. Complete UCI protocol & Worker adapter verified separately.',
      capabilities: {
        maxDepth: true,
        maxTimeMs: true,
        maxNodes: true,
        timeControls: true,
        transpositionTableToggle: false,
        clearTableOption: true,
        multiThreadControl: false,
        uciOptions: true,
        concurrentInstances: true,
        maxSafeDepth: 64,
      },
      runtimeRequirements: [
        'Requires Stage 7 external WASM asset delivery (single-threaded lite WASM for iframe hosts without COOP/COEP headers, or COOP/COEP for pthreads builds).',
        'Cannot spawn native desktop Stockfish executables from an ordinary browser sandbox.',
      ],
    },
    {
      id: LC0_ENGINE_ID,
      identity: {
        id: LC0_ENGINE_ID,
        name: 'Leela Chess Zero (Lc0)',
        author: 'Lc0 Contributors',
        version: 'UCI / ONNX-WASM (Not Installed)',
        kind: 'uci_external',
        protocol: 'uci',
      },
      available: false,
      availabilityReason:
        'Unavailable in browser runtime: Lc0 requires an Emscripten C++ MCTS build paired with onnxruntime-web (WebGL2/WebGPU) and downloaded 10–50+ MB ONNX neural network weights (Stage 7 Engine Manager) or native GPU backend bridge (Stage 10).',
      capabilities: {
        maxDepth: false,
        maxTimeMs: true,
        maxNodes: true,
        timeControls: true,
        transpositionTableToggle: false,
        clearTableOption: true,
        multiThreadControl: false,
        uciOptions: true,
        concurrentInstances: false,
        maxSafeDepth: 64,
      },
      runtimeRequirements: [
        'Emscripten MCTS core + onnxruntime-web (WebGL 2.0 / WebGPU execution provider).',
        'Network weights converted from .pb/.pb.gz to ONNX format + IndexedDB/Cache storage.',
        'Cross-origin isolation headers (COOP/COEP) for multi-threaded WASM SIMD workers.',
      ],
    },
  ];
}

export class ArenaEngineRegistry {
  private registrations = new Map<string, EngineRegistration>();

  constructor(initial: readonly EngineRegistration[] = createBuiltinEngineRegistry()) {
    for (const reg of initial) {
      this.registrations.set(reg.id, reg);
    }
  }

  public listAll(): EngineRegistration[] {
    return Array.from(this.registrations.values());
  }

  public listAvailable(): EngineRegistration[] {
    return this.listAll().filter((r) => r.available);
  }

  public get(id: string): EngineRegistration | undefined {
    return this.registrations.get(id);
  }

  public register(registration: EngineRegistration): void {
    this.registrations.set(registration.id, registration);
  }
}

export function createDefaultArenaProfiles(): EngineProfileConfig[] {
  return [
    {
      profileId: 'fb-quick',
      label: 'FIREBRAND Quick (D3)',
      engineId: FIREBRAND_ENGINE_ID,
      presetId: 'quick',
      searchConfig: {
        maxDepth: 3,
        maxTimeMs: 750,
        maxNodes: 50_000,
        useTranspositionTable: true,
        clearTable: false,
      },
    },
    {
      profileId: 'fb-standard',
      label: 'FIREBRAND Standard (D4)',
      engineId: FIREBRAND_ENGINE_ID,
      presetId: 'standard',
      searchConfig: {
        maxDepth: 4,
        maxTimeMs: 1_800,
        maxNodes: 250_000,
        useTranspositionTable: true,
        clearTable: false,
      },
    },
    {
      profileId: 'fb-deep',
      label: 'FIREBRAND Deep (D6)',
      engineId: FIREBRAND_ENGINE_ID,
      presetId: 'deep',
      searchConfig: {
        maxDepth: 6,
        maxTimeMs: 4_000,
        maxNodes: 1_000_000,
        useTranspositionTable: true,
        clearTable: false,
      },
    },
  ];
}

export function validateEngineProfileConfig(
  profile: EngineProfileConfig,
  registry: ArenaEngineRegistry,
): {ok: true; registration: EngineRegistration} | {ok: false; error: string} {
  if (!profile.label || profile.label.trim().length === 0) {
    return {ok: false, error: 'Engine profile label is required.'};
  }
  const registration = registry.get(profile.engineId);
  if (!registration) {
    return {ok: false, error: `Unknown engine registration "${profile.engineId}".`};
  }
  if (!registration.available) {
    return {
      ok: false,
      error: `${registration.identity.name} is currently unavailable: ${registration.availabilityReason}`,
    };
  }

  const baseCheck = validateSearchConfig(profile.searchConfig);
  if (!baseCheck.ok) {
    return {ok: false, error: `${profile.label}: ${baseCheck.error}`};
  }
  const uiCheck = validateUiSearchConfig(profile.searchConfig);
  if (!uiCheck.ok) {
    return {ok: false, error: `${profile.label}: ${uiCheck.error}`};
  }

  const caps = registration.capabilities;
  const cfg = profile.searchConfig;
  if (cfg.maxDepth !== undefined && !caps.maxDepth) {
    return {
      ok: false,
      error: `${registration.identity.name} does not support depth limits.`,
    };
  }
  if (cfg.maxDepth !== undefined && cfg.maxDepth > caps.maxSafeDepth) {
    return {
      ok: false,
      error: `${profile.label} depth ${cfg.maxDepth} exceeds ${registration.identity.name} max safe depth (${caps.maxSafeDepth}).`,
    };
  }
  if (cfg.maxNodes !== undefined && !caps.maxNodes) {
    return {
      ok: false,
      error: `${registration.identity.name} does not support node limits.`,
    };
  }
  if (cfg.maxTimeMs !== undefined && !caps.maxTimeMs) {
    return {
      ok: false,
      error: `${registration.identity.name} does not support move time limits.`,
    };
  }
  if (
    cfg.useTranspositionTable !== undefined &&
    !caps.transpositionTableToggle &&
    cfg.useTranspositionTable === false
  ) {
    return {
      ok: false,
      error: `${registration.identity.name} does not allow disabling its transposition table.`,
    };
  }

  return {ok: true, registration};
}

export function validateOpeningSpec(
  opening: OpeningPositionSpec,
): {ok: true; normalized: OpeningPositionSpec} | {ok: false; error: string} {
  const checked = validateFenString(opening.startingFen);
  if (!checked.valid || !checked.normalizedFen) {
    return {
      ok: false,
      error: checked.error ?? 'Invalid opening FEN position.',
    };
  }
  return {
    ok: true,
    normalized: {
      ...opening,
      startingFen: checked.normalizedFen,
      sourceLabel: opening.sourceLabel.trim() || 'Custom FEN',
    },
  };
}

export function validateTimeControl(
  tc: TimeControlConfig,
  whiteReg: EngineRegistration,
  blackReg: EngineRegistration,
): {ok: true} | {ok: false; error: string} {
  if (tc.kind === 'none') {
    return {ok: true};
  }
  if (!whiteReg.capabilities.timeControls || !blackReg.capabilities.timeControls) {
    return {
      ok: false,
      error: 'One or more selected engines do not support clock-based time controls.',
    };
  }
  if (!Number.isFinite(tc.baseMs) || tc.baseMs < 2000 || tc.baseMs > 3_600_000) {
    return {
      ok: false,
      error: 'Base clock time must be between 2 seconds and 60 minutes.',
    };
  }
  if (!Number.isFinite(tc.incrementMs) || tc.incrementMs < 0 || tc.incrementMs > 60_000) {
    return {
      ok: false,
      error: 'Increment must be between 0 and 60,000 ms.',
    };
  }
  return {ok: true};
}

export function validateMatchConfiguration(
  config: MatchConfiguration,
  registry: ArenaEngineRegistry,
): {ok: true} | {ok: false; error: string} {
  if (!config.name.trim()) {
    return {ok: false, error: 'Match name is required.'};
  }
  const whiteCheck = validateEngineProfileConfig(config.whiteProfile, registry);
  if (!whiteCheck.ok) return whiteCheck;
  const blackCheck = validateEngineProfileConfig(config.blackProfile, registry);
  if (!blackCheck.ok) return blackCheck;

  const openingCheck = validateOpeningSpec(config.opening);
  if (!openingCheck.ok) return openingCheck;

  const tcCheck = validateTimeControl(
    config.timeControl,
    whiteCheck.registration,
    blackCheck.registration,
  );
  if (!tcCheck.ok) return tcCheck;

  if (!Number.isInteger(config.gameCount) || config.gameCount < 1 || config.gameCount > 24) {
    return {ok: false, error: 'Game count must be a whole number from 1 to 24.'};
  }
  if (
    !Number.isInteger(config.maxConcurrency) ||
    config.maxConcurrency < 1 ||
    config.maxConcurrency > MAX_ARENA_CONCURRENCY
  ) {
    return {
      ok: false,
      error: `Concurrency limit must be between 1 and ${MAX_ARENA_CONCURRENCY}.`,
    };
  }

  return {ok: true};
}

export function validateTournamentConfiguration(
  config: TournamentConfiguration,
  registry: ArenaEngineRegistry,
): {ok: true} | {ok: false; error: string} {
  if (!config.name.trim()) {
    return {ok: false, error: 'Tournament name is required.'};
  }
  if (config.participants.length < 2 || config.participants.length > 8) {
    return {
      ok: false,
      error: 'Round-robin tournament requires between 2 and 8 participants.',
    };
  }

  const seenIds = new Set<string>();
  for (const p of config.participants) {
    if (seenIds.has(p.participantId)) {
      return {ok: false, error: `Duplicate participant ID: "${p.participantId}".`};
    }
    seenIds.add(p.participantId);
    const check = validateEngineProfileConfig(p.profile, registry);
    if (!check.ok) return check;
    const tcCheck = validateTimeControl(
      config.timeControl,
      check.registration,
      check.registration,
    );
    if (!tcCheck.ok) return tcCheck;
  }

  const openingCheck = validateOpeningSpec(config.opening);
  if (!openingCheck.ok) return openingCheck;

  if (
    !Number.isInteger(config.gamesPerPairing) ||
    config.gamesPerPairing < 1 ||
    config.gamesPerPairing > 8
  ) {
    return {
      ok: false,
      error: 'Games per pairing must be a whole number between 1 and 8.',
    };
  }
  if (
    !Number.isInteger(config.maxConcurrency) ||
    config.maxConcurrency < 1 ||
    config.maxConcurrency > MAX_ARENA_CONCURRENCY
  ) {
    return {
      ok: false,
      error: `Concurrency limit must be between 1 and ${MAX_ARENA_CONCURRENCY}.`,
    };
  }

  return {ok: true};
}
