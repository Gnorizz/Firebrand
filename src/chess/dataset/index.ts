/**
 * FIREBRAND — Historical Chess Dataset Pipeline Barrel (Browser & Worker Safe).
 *
 * Intentionally excludes `src/chess/dataset/node/*` CLI/filesystem adapters
 * so Web Workers and Vite browser builds retain zero `node:*` dependencies.
 */

export * from './types';
export * from './sha256';
export * from './provenance';
export * from './decompression';
export * from './san';
export * from './streamingPgn';
export * from './streamingJsonl';
export * from './validator';
export * from './filtering';
export * from './phaseClassification';
export * from './boardFeatures';
export * from './extractor';
export * from './diversity';
export * from './pipeline';
export * from './teacherScore';
export * from './teacherEvaluation';
export * from './stratifiedSampling';
export * from './teacherConsistency';
export * from './metadataEnrichment';
export * from './trainingExport';
export * from './deduplication';
export * from './splitting';
export * from './analytics';
export * from './storage';
export * from './exporter';
export * from './workerProtocol';
export * from './datasetWorker';
export * from './workerClient';

