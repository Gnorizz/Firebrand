/**
 * Unified barrel export for FIREBRAND's pure TypeScript engine architecture:
 * - Stage 2: Independent 0x88 core (`./core`)
 * - Stage 3: Independent search & evaluation (`./search`)
 * - Contracts: Future engine/arena/API boundaries (`./engine.types`, `./architecture.types`)
 */

export * from './core';
export * from './search';
export * from './engine.types';
export * from './architecture.types';
