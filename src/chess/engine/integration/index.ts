/**
 * Public exports for FIREBRAND Stage 4A engine integration foundation.
 */

export {
  FirebrandEngineAdapter,
  type FirebrandEngineAdapterOptions,
} from './engineAdapter';
export {
  EngineSearchSession,
  createBrowserEngineSession,
  type EngineSearchSessionOptions,
} from './searchSession';
export {
  createEngineWorkerHost,
  type EngineWorkerHost,
} from './workerHost';
export {
  validateEngineResult,
  validateEngineResultForController,
  verifyMoveAgainstChessJs,
} from './rulesValidation';
export {
  DEFAULT_MAX_DEPTH,
  createPositionIdentity,
  extractPositionKey,
  isSamePositionIdentity,
  mapScore,
  mapSearchResultToDiagnostics,
  mapStopReasonToStatus,
  parseUciMove,
  validateSearchConfig,
} from './validation';
export {
  FIREBRAND_ENGINE_INFO,
  type BookExitReason,
  type EnginePositionIdentity,
  type FirebrandWorkerCommand,
  type FirebrandWorkerEvent,
  type IntegrationBookDiagnostics,
  type IntegrationBookInfo,
  type IntegrationDiagnostics,
  type IntegrationErrorCode,
  type IntegrationProgressEvent,
  type IntegrationProgressHandler,
  type IntegrationScore,
  type IntegrationSearchRequest,
  type IntegrationSearchResult,
  type IntegrationSearchStatus,
  type IntegrationTtStats,
  type MoveAcceptanceResult,
  type OpeningBookSearchConfig,
  type ValidatedSearchConfig,
  type WorkerLike,
} from './types';
