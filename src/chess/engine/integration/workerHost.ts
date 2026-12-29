/**
 * FIREBRAND Stage 4A — Typed Worker Protocol Host (Testable Without Browser Globals).
 *
 * Receives `FirebrandWorkerCommand` messages, delegates to `FirebrandEngineAdapter`,
 * and emits `FirebrandWorkerEvent` messages.
 */

import type {EngineLifecycleState} from '../engine.types';
import {FirebrandEngineAdapter, type FirebrandEngineAdapterOptions} from './engineAdapter';
import type {FirebrandWorkerCommand, FirebrandWorkerEvent} from './types';

export interface EngineWorkerHost {
  handleCommand(command: FirebrandWorkerCommand): void;
  getState(): EngineLifecycleState;
}

export function createEngineWorkerHost(
  emit: (event: FirebrandWorkerEvent) => void,
  adapterOptions?: FirebrandEngineAdapterOptions,
): EngineWorkerHost {
  const adapter = new FirebrandEngineAdapter(adapterOptions);
  let state: EngineLifecycleState = 'uninitialized';
  let activeRequestId: string | null = null;
  let stopRequestedForId: string | null = null;

  const setState = (next: EngineLifecycleState) => {
    state = next;
    emit({type: 'state', state: next});
  };

  const handleCommand = (command: FirebrandWorkerCommand): void => {
    switch (command.type) {
      case 'init': {
        if (state === 'uninitialized' || state === 'stopped' || state === 'error') {
          setState('ready');
          emit({type: 'ready', info: adapter.info});
        } else {
          emit({type: 'ready', info: adapter.info});
        }
        return;
      }

      case 'stop': {
        if (activeRequestId !== null) {
          if (!command.requestId || command.requestId === activeRequestId) {
            stopRequestedForId = activeRequestId;
          }
        }
        return;
      }

      case 'reset': {
        activeRequestId = null;
        stopRequestedForId = null;
        adapter.reset();
        setState('ready');
        return;
      }

      case 'dispose': {
        activeRequestId = null;
        stopRequestedForId = null;
        adapter.reset();
        setState('stopped');
        return;
      }

      case 'setBook': {
        adapter.setBook(command.book);
        return;
      }

      case 'search': {
        const req = command.request;
        activeRequestId = req.requestId;
        stopRequestedForId = null;
        setState('searching');

        const result = adapter.search(req, {
          shouldStop: () => stopRequestedForId === req.requestId,
          onProgress: (event) => {
            if (stopRequestedForId !== req.requestId) {
              emit({type: 'progress', event});
            }
          },
        });

        activeRequestId = null;
        stopRequestedForId = null;

        if (!result.ok && result.errorCode === 'search_failed') {
          setState('error');
          emit({
            type: 'error',
            requestId: req.requestId,
            message: result.errorMessage,
          });
        } else {
          setState('ready');
        }
        emit({type: 'result', result});
        return;
      }
    }
  };

  return {
    handleCommand,
    getState: () => state,
  };
}
