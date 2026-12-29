/**
 * FIREBRAND — Opening Book Subsystem Barrel Exports.
 */

export {
  POLYGLOT_CASTLE_OFFSET,
  POLYGLOT_ENTRY_SIZE_BYTES,
  POLYGLOT_EP_OFFSET,
  POLYGLOT_PIECE_OFFSET,
  POLYGLOT_RANDOM_64,
  POLYGLOT_TURN_OFFSET,
} from './polyglotConstants';
export {computePolyglotKey} from './polyglotHash';
export {
  decodePolyglotMove,
  encodePolyglotMove,
  type PolyglotMoveInfo,
} from './polyglotMove';
export {
  PolyglotReader,
  type BookCandidateMove,
  type PolyglotEntry,
} from './polyglotReader';
export {
  createMulberry32,
  createSeededPrng,
  deriveSeed,
  generateEntropySeed,
  normalizeSeed,
  selectBookMove,
  type BookSelectionPolicy,
  type SeededPrng,
} from './bookPolicy';
export {
  verifyBookMoveSafety,
  type BookSafetyOptions,
  type BookSafetyResult,
} from './bookSafety';
export {
  classifyOpening,
  type OpeningInfo,
} from './openingClassification';
export {
  compileLinesToPolyglot,
  type CompileLineInput,
  type CompilePgnOptions,
  type CompiledBookResult,
} from './pgnCompiler';
export {
  DEFAULT_REPERTOIRE_LINES,
  getBundledMasterBookBinary,
  getBundledMasterBookReader,
} from './defaultRepertoire';
export {
  IndexedDbBookBinaryStore,
  MemoryBookBinaryStore,
  UnavailableBookBinaryStore,
  createDefaultBookBinaryStore,
  type BookBinaryStore,
} from './bookStorage';
export {
  BUNDLED_MASTER_BOOK_ID,
  BUNDLED_MASTER_BOOK_NAME,
  DEFAULT_OPENING_BOOK_SETTINGS,
  OpeningBookManager,
  getSharedOpeningBookManager,
  type ActiveBookPayload,
  type BookImportResult,
  type OpeningBookManagerState,
  type OpeningBookMetadata,
  type OpeningBookSettings,
  type OpeningBookSource,
} from './openingBookManager';
