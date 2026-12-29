/**
 * FIREBRAND Stage 8 — Standalone Engine Public Exports.
 */

export {
  DEFAULT_GO_DEPTH,
  DEFAULT_HASH_MB,
  DEFAULT_MOVE_OVERHEAD_MS,
  DEFAULT_STANDALONE_OPTIONS,
  MAX_HASH_MB,
  MAX_TT_SIZE_BITS,
  MIN_HASH_MB,
  MIN_TT_SIZE_BITS,
  STANDALONE_ENGINE_AUTHOR,
  STANDALONE_ENGINE_ID_NAME,
  STANDALONE_ENGINE_NAME,
  STANDALONE_ENGINE_VERSION,
  STANDALONE_UCI_OPTION_LINES,
  TT_BYTES_PER_ENTRY,
  getTtAllocatedBytes,
  hashMbToSizeBits,
  type StandaloneEngineOptions,
} from './standaloneConstants';
export {
  parseUciCommandLine,
  type ParsedGoParams,
  type ParsedUciCommand,
} from './uciCommandParser';
export {
  allocateClockTimeMs,
  resolveGoSearchLimits,
} from './timeManagement';
export {
  SyncSearchBackend,
  UciEngineServer,
  formatUciInfoFromProgress,
  type StandaloneSearchBackend,
  type StandaloneSearchRequest,
  type UciEngineServerIO,
} from './uciEngineServer';
