/**
 * FIREBRAND Stage 4A — Browser Web Worker Entry Point.
 *
 * Executes the independent synchronous FIREBRAND engine off the browser's
 * main thread so the UI stays responsive during search. Hard cancellation is
 * performed by the host calling `worker.terminate()` when a search is active.
 */

import type {FirebrandWorkerCommand, FirebrandWorkerEvent} from './types';
import {createEngineWorkerHost} from './workerHost';

interface WorkerGlobalScopeLike {
  postMessage(message: FirebrandWorkerEvent): void;
  addEventListener(
    type: 'message',
    listener: (event: {data: FirebrandWorkerCommand}) => void,
  ): void;
}

const workerScope = globalThis as unknown as WorkerGlobalScopeLike;

const host = createEngineWorkerHost((event) => {
  workerScope.postMessage(event);
});

workerScope.addEventListener('message', (event) => {
  host.handleCommand(event.data);
});
