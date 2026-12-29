/**
 * FIREBRAND Stage 8 — Framework-Free UCI Engine Server.
 *
 * Implements the Universal Chess Interface (UCI) engine state machine over
 * line-based I/O callbacks. Reuses `FirebrandCore` and `FirebrandSearchEngine`
 * without duplicating any chess logic.
 *
 * Output contract:
 * - `writeLine` receives ONLY valid UCI protocol lines (stdout).
 * - `writeDebug` receives diagnostics, warnings, and errors (stderr).
 */

import {CoreColor, CORE_STARTING_FEN, FirebrandCore} from '../engine/core';
import {
  FirebrandSearchEngine,
  type SearchIterationProgress,
  type SearchLimits,
  type SearchResult,
} from '../engine/search';
import {
  createSeededPrng,
  deriveSeed,
  generateEntropySeed,
  selectBookMove,
  type BookSelectionPolicy,
  type SeededPrng,
} from '../book/bookPolicy';
import {verifyBookMoveSafety} from '../book/bookSafety';
import {getBundledMasterBookReader} from '../book/defaultRepertoire';
import {classifyOpening} from '../book/openingClassification';
import {PolyglotReader} from '../book/polyglotReader';
import {
  DEFAULT_STANDALONE_OPTIONS,
  MAX_BOOK_DEPTH,
  MAX_BOOK_VARIETY,
  MAX_BOOK_WEIGHT,
  MAX_HASH_MB,
  MIN_BOOK_DEPTH,
  MIN_BOOK_VARIETY,
  MIN_BOOK_WEIGHT,
  MIN_HASH_MB,
  STANDALONE_ENGINE_AUTHOR,
  STANDALONE_ENGINE_ID_NAME,
  STANDALONE_UCI_OPTION_LINES,
  hashMbToSizeBits,
  type StandaloneEngineOptions,
} from './standaloneConstants';
import {resolveGoSearchLimits} from './timeManagement';
import {parseUciCommandLine, type ParsedGoParams} from './uciCommandParser';

export interface StandaloneSearchRequest {
  readonly searchId: number;
  readonly fen: string;
  readonly historyFens: readonly string[];
  readonly limits: SearchLimits;
  readonly useTranspositionTable: boolean;
}

export interface StandaloneSearchBackend {
  configure(options: StandaloneEngineOptions): void;
  clearHash(): void;
  newGame(): void;
  startSearch(
    request: StandaloneSearchRequest,
    callbacks: {
      onInfo: (progress: SearchIterationProgress) => void;
      onDone: (result: SearchResult) => void;
      onError: (message: string) => void;
    },
  ): void;
  stopSearch(searchId: number): void;
  dispose(): Promise<void> | void;
}

export interface UciEngineServerIO {
  readonly writeLine: (line: string) => void;
  readonly writeDebug: (line: string) => void;
  readonly onQuit?: (exitCode: number) => void;
  /** Optional host loader for `BookFile` paths (e.g. Node `fs.readFileSync`). */
  readonly loadBookFile?: (filePath: string) => Uint8Array | null;
}

/**
 * Format a genuine Stage 3 `SearchIterationProgress` into a strict UCI `info` line.
 * Unsupported metrics (such as hashfull, tbhits, or seldepth) are omitted rather
 * than fabricated.
 */
export function formatUciInfoFromProgress(progress: SearchIterationProgress): string {
  const parts: string[] = ['info', 'depth', String(progress.depth)];

  if (progress.mateIn !== null && progress.mateIn !== 0) {
    parts.push('score', 'mate', String(progress.mateIn));
  } else {
    parts.push('score', 'cp', String(progress.scoreCp));
  }

  parts.push(
    'nodes',
    String(progress.stats.totalNodes),
    'nps',
    String(progress.stats.nodesPerSecond),
    'time',
    String(Math.max(0, Math.round(progress.stats.elapsedMs))),
  );

  if (progress.pvUci.length > 0) {
    parts.push('pv', ...progress.pvUci);
  }

  return parts.join(' ');
}

/**
 * Synchronous in-process search backend backed directly by `FirebrandSearchEngine`.
 * Useful for deterministic unit tests and single-threaded embeddings.
 */
export class SyncSearchBackend implements StandaloneSearchBackend {
  private engine: FirebrandSearchEngine;
  private currentSizeBits: number;

  constructor(initialOptions: StandaloneEngineOptions = DEFAULT_STANDALONE_OPTIONS) {
    this.currentSizeBits = hashMbToSizeBits(initialOptions.hashMb);
    this.engine = new FirebrandSearchEngine(this.currentSizeBits);
  }

  public getTtCapacity(): number {
    return this.engine.getTranspositionTable().getCapacity();
  }

  public configure(options: StandaloneEngineOptions): void {
    const nextBits = hashMbToSizeBits(options.hashMb);
    if (nextBits !== this.currentSizeBits) {
      this.currentSizeBits = nextBits;
      this.engine = new FirebrandSearchEngine(nextBits);
    }
  }

  public clearHash(): void {
    this.engine.clearState();
  }

  public newGame(): void {
    this.engine.clearState();
  }

  public startSearch(
    request: StandaloneSearchRequest,
    callbacks: {
      onInfo: (progress: SearchIterationProgress) => void;
      onDone: (result: SearchResult) => void;
      onError: (message: string) => void;
    },
  ): void {
    try {
      const result = this.engine.searchFen(request.fen, {
        limits: request.limits,
        historyFens: request.historyFens,
        useTranspositionTable: request.useTranspositionTable,
        onIterationComplete: (progress) => callbacks.onInfo(progress),
      });
      callbacks.onDone(result);
    } catch (error) {
      callbacks.onError(
        error instanceof Error ? error.message : 'Search failed unexpectedly.',
      );
    }
  }

  public stopSearch(_searchId: number): void {
    // Synchronous execution completes before returning to the caller.
  }

  public dispose(): void {
    this.engine.clearState();
  }
}

export class UciEngineServer {
  private readonly backend: StandaloneSearchBackend;
  private readonly io: UciEngineServerIO;

  private debugMode = false;
  private options: StandaloneEngineOptions = {...DEFAULT_STANDALONE_OPTIONS};
  private currentCore: FirebrandCore = FirebrandCore.fromStartPosition();
  private historyFens: string[] = [CORE_STARTING_FEN];
  private positionValid = true;
  private positionError: string | null = null;

  private nextSearchId = 1;
  private activeSearchId: number | null = null;
  private quitRequested = false;
  private disposed = false;
  private loadedBookReader: PolyglotReader | null = null;
  private loadedBookLabel = 'bundled-master';
  private bookRngSeed = generateEntropySeed();
  private bookPrng: SeededPrng = createSeededPrng(this.bookRngSeed);

  constructor(backend: StandaloneSearchBackend, io: UciEngineServerIO) {
    this.backend = backend;
    this.io = io;
  }

  public getOptions(): StandaloneEngineOptions {
    return {...this.options};
  }

  public getCurrentFen(): string {
    return this.currentCore.toFen();
  }

  public isSearching(): boolean {
    return this.activeSearchId !== null;
  }

  private emitDebug(message: string): void {
    this.io.writeDebug(`[FIREBRAND] ${message}`);
    if (this.debugMode) {
      this.io.writeLine(`info string ${message.replace(/[\r\n]+/g, ' ')}`);
    }
  }

  private handleSetOption(name: string, value: string | undefined): void {
    const normalized = name.toLowerCase();

    if (normalized === 'hash') {
      if (value === undefined || !/^-?\d+$/.test(value)) {
        this.emitDebug(`Invalid Hash value "${value ?? ''}". Expected integer ${MIN_HASH_MB}..${MAX_HASH_MB}.`);
        return;
      }
      const parsed = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(parsed) || parsed < MIN_HASH_MB || parsed > MAX_HASH_MB) {
        this.emitDebug(`Hash value ${parsed} out of range (${MIN_HASH_MB}..${MAX_HASH_MB}). Ignoring.`);
        return;
      }
      this.options = {...this.options, hashMb: parsed};
      this.backend.configure(this.options);
      if (this.debugMode) {
        this.io.writeLine(`info string Hash set to ${parsed} MB`);
      }
      return;
    }

    if (normalized === 'clear hash') {
      this.backend.clearHash();
      if (this.debugMode) {
        this.io.writeLine('info string Hash cleared');
      }
      return;
    }

    if (normalized === 'use transposition table') {
      const lower = value?.toLowerCase();
      if (lower !== 'true' && lower !== 'false') {
        this.emitDebug(`Invalid value "${value ?? ''}" for "Use Transposition Table". Expected true or false.`);
        return;
      }
      this.options = {...this.options, useTranspositionTable: lower === 'true'};
      this.backend.configure(this.options);
      if (this.debugMode) {
        this.io.writeLine(`info string Use Transposition Table set to ${lower}`);
      }
      return;
    }

    if (normalized === 'ownbook') {
      const lower = value?.toLowerCase();
      if (lower !== 'true' && lower !== 'false') {
        this.emitDebug(`Invalid value "${value ?? ''}" for "OwnBook". Expected true or false.`);
        return;
      }
      this.options = {...this.options, ownBook: lower === 'true'};
      if (this.debugMode) {
        this.io.writeLine(`info string OwnBook set to ${lower}`);
      }
      return;
    }

    if (normalized === 'bookfile') {
      const rawPath = (value ?? '').trim();
      const cleaned = rawPath === '<empty>' || rawPath === '<default>' ? '' : rawPath;
      if (!cleaned) {
        this.loadedBookReader = null;
        this.loadedBookLabel = 'bundled-master';
        this.options = {...this.options, bookFile: ''};
        if (this.debugMode) {
          this.io.writeLine('info string BookFile reset to bundled FIREBRAND Master Repertoire');
        }
        return;
      }
      if (!this.io.loadBookFile) {
        this.emitDebug(`BookFile "${cleaned}" cannot be loaded in this runtime.`);
        return;
      }
      try {
        const bytes = this.io.loadBookFile(cleaned);
        if (!bytes) {
          this.emitDebug(`BookFile "${cleaned}" could not be read.`);
          return;
        }
        const reader = new PolyglotReader(bytes);
        const validation = reader.validateBook();
        if (!validation.ok) {
          this.emitDebug(`Invalid Polyglot book "${cleaned}": ${validation.error ?? 'unsorted entries'}`);
          return;
        }
        this.loadedBookReader = reader;
        this.loadedBookLabel = cleaned;
        this.options = {...this.options, bookFile: cleaned};
        if (this.debugMode) {
          this.io.writeLine(`info string Loaded Polyglot book "${cleaned}" (${reader.size} entries)`);
        }
      } catch (err) {
        this.emitDebug(
          `Failed to load BookFile "${cleaned}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return;
    }

    if (normalized === 'bookdepth') {
      if (value === undefined || !/^-?\d+$/.test(value)) {
        this.emitDebug(`Invalid BookDepth value "${value ?? ''}". Expected integer ${MIN_BOOK_DEPTH}..${MAX_BOOK_DEPTH}.`);
        return;
      }
      const parsed = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(parsed) || parsed < MIN_BOOK_DEPTH || parsed > MAX_BOOK_DEPTH) {
        this.emitDebug(`BookDepth value ${parsed} out of range (${MIN_BOOK_DEPTH}..${MAX_BOOK_DEPTH}). Ignoring.`);
        return;
      }
      this.options = {...this.options, bookDepth: parsed};
      return;
    }

    if (normalized === 'bookpolicy') {
      const lower = value?.toLowerCase();
      if (lower !== 'strongest' && lower !== 'weighted' && lower !== 'varied') {
        this.emitDebug(`Invalid BookPolicy "${value ?? ''}". Expected strongest, weighted, or varied.`);
        return;
      }
      this.options = {...this.options, bookPolicy: lower as BookSelectionPolicy};
      return;
    }

    if (normalized === 'bookminweight') {
      if (value === undefined || !/^-?\d+$/.test(value)) {
        this.emitDebug(`Invalid BookMinWeight value "${value ?? ''}". Expected integer ${MIN_BOOK_WEIGHT}..${MAX_BOOK_WEIGHT}.`);
        return;
      }
      const parsed = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(parsed) || parsed < MIN_BOOK_WEIGHT || parsed > MAX_BOOK_WEIGHT) {
        this.emitDebug(`BookMinWeight value ${parsed} out of range (${MIN_BOOK_WEIGHT}..${MAX_BOOK_WEIGHT}). Ignoring.`);
        return;
      }
      this.options = {...this.options, bookMinWeight: parsed};
      return;
    }

    if (normalized === 'bookvariety') {
      if (value === undefined || !/^-?\d+$/.test(value)) {
        this.emitDebug(`Invalid BookVariety value "${value ?? ''}". Expected integer ${MIN_BOOK_VARIETY}..${MAX_BOOK_VARIETY}.`);
        return;
      }
      const parsed = Number.parseInt(value, 10);
      if (!Number.isSafeInteger(parsed) || parsed < MIN_BOOK_VARIETY || parsed > MAX_BOOK_VARIETY) {
        this.emitDebug(`BookVariety value ${parsed} out of range (${MIN_BOOK_VARIETY}..${MAX_BOOK_VARIETY}). Ignoring.`);
        return;
      }
      this.options = {...this.options, bookVariety: parsed};
      return;
    }

    if (normalized === 'booksafetycheck') {
      const lower = value?.toLowerCase();
      if (lower !== 'true' && lower !== 'false') {
        this.emitDebug(`Invalid value "${value ?? ''}" for "BookSafetyCheck". Expected true or false.`);
        return;
      }
      this.options = {...this.options, bookSafetyCheck: lower === 'true'};
      return;
    }

    this.emitDebug(`Unsupported UCI option "${name}".`);
  }

  private handlePosition(isStartpos: boolean, fen: string | undefined, moves: readonly string[]): void {
    const startFen = isStartpos ? CORE_STARTING_FEN : (fen ?? '');
    let nextCore: FirebrandCore;

    try {
      nextCore = FirebrandCore.fromFen(startFen, {strict: true});
    } catch (error) {
      this.positionValid = false;
      this.positionError = error instanceof Error ? error.message : 'Invalid FEN position.';
      this.emitDebug(`Invalid position FEN "${startFen}": ${this.positionError}`);
      return;
    }

    const nextHistory: string[] = [nextCore.toFen()];

    for (let i = 0; i < moves.length; i += 1) {
      const moveUci = moves[i];
      const applied = nextCore.makeUciMove(moveUci);
      if (applied === null) {
        this.positionValid = false;
        this.positionError = `Illegal move "${moveUci}" at ply ${i + 1}.`;
        this.emitDebug(this.positionError);
        return;
      }
      nextHistory.push(nextCore.toFen());
    }

    this.currentCore = nextCore;
    this.historyFens = nextHistory;
    this.positionValid = true;
    this.positionError = null;
  }

  private handleGo(params: ParsedGoParams): void {
    if (!this.positionValid) {
      this.emitDebug(`Cannot search invalid position: ${this.positionError ?? 'unknown error'}`);
      this.io.writeLine('bestmove (none)');
      return;
    }

    if (params.searchmoves && params.searchmoves.length > 0) {
      this.emitDebug('Note: "searchmoves" filtering is not implemented in FIREBRAND 0.4.0-alpha; searching all legal moves.');
    }

    // Ensure any previous in-flight search is cancelled before starting a new one.
    if (this.activeSearchId !== null) {
      this.backend.stopSearch(this.activeSearchId);
    }

    // Optional native opening book probe (when OwnBook is enabled and not infinite analysis)
    if (this.options.ownBook && !params.infinite) {
      const currentPly =
        (this.currentCore.getFullMoveNumber() - 1) * 2 +
        (this.currentCore.getSideToMove() === CoreColor.Black ? 1 : 0);
      if (currentPly < this.options.bookDepth) {
        const reader = this.loadedBookReader ?? getBundledMasterBookReader();
        const allLegalCandidates = reader.getCandidates(this.currentCore, 0);
        const candidates =
          this.options.bookMinWeight > 0
            ? allLegalCandidates.filter((c) => c.weight >= this.options.bookMinWeight)
            : allLegalCandidates;
        const remaining = [...candidates];
        const legalUcis = this.currentCore.getLegalMovesUci();
        let rejectedBySafety = 0;

        while (remaining.length > 0) {
          const picked = selectBookMove(
            remaining,
            this.options.bookPolicy,
            this.bookPrng.next,
            this.options.bookVariety,
          );
          if (!picked) break;

          if (!legalUcis.includes(picked.uci)) {
            const idx = remaining.indexOf(picked);
            if (idx >= 0) remaining.splice(idx, 1);
            continue;
          }

          if (this.options.bookSafetyCheck) {
            const safety = verifyBookMoveSafety(this.currentCore, picked.uci, {
              maxDepth: 2,
              maxNodes: 800,
              maxEvalDropCp: 250,
            });
            if (!safety.safe) {
              rejectedBySafety += 1;
              if (this.debugMode) {
                this.io.writeLine(
                  `info string Book candidate ${picked.uci} rejected by safety check (${safety.reason ?? 'unsafe'})`,
                );
              }
              const idx = remaining.indexOf(picked);
              if (idx >= 0) remaining.splice(idx, 1);
              continue;
            }
          }

          const nextCore = this.currentCore.clone();
          nextCore.makeUciMove(picked.uci);
          const opening = classifyOpening(nextCore);
          this.io.writeLine(
            `info string Book move ${picked.uci} (${this.loadedBookLabel}, policy=${this.options.bookPolicy}, seed=${this.bookRngSeed}, alts=${candidates.length}/${allLegalCandidates.length}, weight=${picked.weight}, share=${picked.percentage}%, ECO=${opening.eco} ${opening.name})`,
          );
          this.io.writeLine(`bestmove ${picked.uci}`);
          return;
        }

        if (this.debugMode) {
          const exitReason =
            allLegalCandidates.length === 0
              ? 'out_of_book'
              : candidates.length === 0
                ? 'min_weight_filtered'
                : rejectedBySafety > 0
                  ? 'safety_rejected'
                  : 'illegal_candidates';
          this.io.writeLine(
            `info string Book exit reason=${exitReason} (seed=${this.bookRngSeed}, raw=${allLegalCandidates.length}, eligible=${candidates.length}, rejected=${rejectedBySafety})`,
          );
        }
      } else if (this.debugMode) {
        this.io.writeLine(
          `info string Book exit reason=max_ply (ply=${currentPly}, limit=${this.options.bookDepth})`,
        );
      }
    }

    const searchId = this.nextSearchId;
    this.nextSearchId += 1;
    this.activeSearchId = searchId;

    const fen = this.currentCore.toFen();
    const historyFens = [...this.historyFens];
    const limits = resolveGoSearchLimits(params, this.currentCore.getSideToMove());
    const useTranspositionTable = this.options.useTranspositionTable;

    this.backend.startSearch(
      {searchId, fen, historyFens, limits, useTranspositionTable},
      {
        onInfo: (progress) => {
          if (this.disposed) return;
          // Suppress stale progress lines from superseded searches.
          if (this.activeSearchId !== searchId) return;
          this.io.writeLine(formatUciInfoFromProgress(progress));
        },
        onDone: (result) => {
          if (this.activeSearchId === searchId) {
            this.activeSearchId = null;
          }
          if (this.disposed) return;
          if (result.isTerminal) {
            const scoreToken =
              result.terminalKind === 'checkmate'
                ? 'score mate 0'
                : `score cp ${result.scoreCp}`;
            this.io.writeLine(`info depth 0 ${scoreToken} nodes ${result.stats.totalNodes} time ${Math.max(0, Math.round(result.stats.elapsedMs))}`);
            this.io.writeLine('bestmove (none)');
          } else {
            this.io.writeLine(`bestmove ${result.bestMoveUci ?? '(none)'}`);
          }

          if (this.quitRequested) {
            void this.finalizeQuit();
          }
        },
        onError: (message) => {
          if (this.activeSearchId === searchId) {
            this.activeSearchId = null;
          }
          this.emitDebug(`Search error: ${message}`);
          if (!this.disposed) {
            this.io.writeLine('bestmove (none)');
          }
          if (this.quitRequested) {
            void this.finalizeQuit();
          }
        },
      },
    );
  }

  private async finalizeQuit(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    try {
      await this.backend.dispose();
    } catch (error) {
      this.io.writeDebug(
        `[FIREBRAND] Error during shutdown: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.io.onQuit?.(0);
  }

  public handleCommand(rawLine: string): void {
    if (this.disposed) return;

    const cmd = parseUciCommandLine(rawLine);

    switch (cmd.kind) {
      case 'empty':
        return;

      case 'uci': {
        this.io.writeLine(`id name ${STANDALONE_ENGINE_ID_NAME}`);
        this.io.writeLine(`id author ${STANDALONE_ENGINE_AUTHOR}`);
        for (const optLine of STANDALONE_UCI_OPTION_LINES) {
          this.io.writeLine(optLine);
        }
        this.io.writeLine('uciok');
        return;
      }

      case 'debug': {
        this.debugMode = cmd.enabled;
        this.io.writeDebug(`[FIREBRAND] Debug mode ${cmd.enabled ? 'enabled' : 'disabled'}.`);
        return;
      }

      case 'isready': {
        this.io.writeLine('readyok');
        return;
      }

      case 'register': {
        this.io.writeLine('registration ok');
        return;
      }

      case 'setoption': {
        this.handleSetOption(cmd.name, cmd.value);
        return;
      }

      case 'ucinewgame': {
        if (this.activeSearchId !== null) {
          this.backend.stopSearch(this.activeSearchId);
        }
        this.backend.newGame();
        this.currentCore = FirebrandCore.fromStartPosition();
        this.historyFens = [CORE_STARTING_FEN];
        this.positionValid = true;
        this.positionError = null;
        this.bookRngSeed = deriveSeed(this.bookRngSeed, 'ucinewgame', this.nextSearchId);
        this.bookPrng.reseed(this.bookRngSeed);
        return;
      }

      case 'position': {
        this.handlePosition(cmd.isStartpos, cmd.fen, cmd.moves);
        return;
      }

      case 'go': {
        this.handleGo(cmd.params);
        return;
      }

      case 'stop': {
        if (this.activeSearchId !== null) {
          this.backend.stopSearch(this.activeSearchId);
        }
        return;
      }

      case 'ponderhit': {
        // Ponder is not advertised or implemented; safely ignore.
        this.emitDebug('Ignoring "ponderhit" (ponder is not supported).');
        return;
      }

      case 'quit': {
        this.quitRequested = true;
        if (this.activeSearchId !== null) {
          this.backend.stopSearch(this.activeSearchId);
          // Safety exit if worker is still unwinding after 300ms
          const timer = setTimeout(() => {
            void this.finalizeQuit();
          }, 300);
          if (typeof timer === 'object' && 'unref' in timer && typeof timer.unref === 'function') {
            timer.unref();
          }
          return;
        }
        void this.finalizeQuit();
        return;
      }

      case 'invalid': {
        this.emitDebug(`Malformed "${cmd.command}" command: ${cmd.reason}`);
        return;
      }

      case 'unknown': {
        this.emitDebug(`Unknown command: "${cmd.raw.trim()}"`);
        return;
      }
    }
  }
}
