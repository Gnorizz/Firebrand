#!/usr/bin/env node
/**
 * FIREBRAND — Standalone Node.js Dataset Pipeline CLI Entrypoint.
 *
 * Usage:
 *   npm run dataset:cli -- --help
 *   node --import tsx scripts/dataset-cli.mjs <command> [options]
 */

import {runDatasetCli} from '../src/chess/dataset/node/datasetCli.ts';

const abortController = new AbortController();
let signalHandled = false;

const handleSignal = (sig) => {
  if (signalHandled) return;
  signalHandled = true;
  console.error(`[dataset-cli] Received ${sig}; aborting cleanly and flushing checkpoint...`);
  abortController.abort(`Process received ${sig}`);
};

process.on('SIGINT', () => handleSignal('SIGINT'));
process.on('SIGTERM', () => handleSignal('SIGTERM'));

const result = await runDatasetCli(process.argv.slice(2), {
  signal: abortController.signal,
  repoRoot: process.cwd(),
});

process.exit(result.exitCode);
