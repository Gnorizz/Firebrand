/**
 * FIREBRAND — Node.js Dataset Pipeline Adapters (Server / CLI / Vitest Only).
 *
 * Strictly separated from `src/chess/dataset/index.ts` so browser bundles and
 * Web Workers retain zero `node:*` built-in dependencies.
 */

export * from './zstdCliAdapter';
export * from './nodeZlibZstdAdapter';
export * from './cliIngest';
export * from './uciProcessAdapter';
export * from './fileDatasetStore';
export * from './datasetCli';
