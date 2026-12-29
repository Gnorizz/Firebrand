/**
 * FIREBRAND — Chunked Streaming JSONL Reader (Phase C).
 *
 * Parses newline-delimited JSON streams (e.g., Lichess `lichess_db_eval.jsonl`)
 * in O(single line size) RAM with multi-byte UTF-8 boundary safety, strict
 * per-line byte caps, malformed line preservation, `AbortSignal`, and
 * deterministic `startAtRecordIndex` resumability.
 */

import {DatasetDecompressionError} from './decompression';
import {StreamingSha256} from './sha256';
import type {MalformedRecordEntry} from './types';

export interface ParsedStreamingJsonlRecord {
  readonly ok: true;
  readonly recordIndex: number;
  readonly lineNumber: number;
  readonly startByteOffset: number;
  readonly endByteOffset: number;
  readonly rawSha256: string;
  readonly value: Record<string, unknown>;
}

export interface FailedStreamingJsonlRecord {
  readonly ok: false;
  readonly recordIndex: number;
  readonly error: MalformedRecordEntry;
}

export type StreamingJsonlEvent = ParsedStreamingJsonlRecord | FailedStreamingJsonlRecord;

export interface StreamJsonlOptions {
  readonly sourceId: string;
  readonly maxRecordBytes?: number;
  readonly maxRecords?: number;
  readonly startAtRecordIndex?: number;
  readonly signal?: AbortSignal;
}

export async function* streamJsonlRecords(
  byteStream: ReadableStream<Uint8Array>,
  options: StreamJsonlOptions,
): AsyncGenerator<StreamingJsonlEvent, void, unknown> {
  const maxRecordBytes = options.maxRecordBytes ?? 1024 * 1024;
  const startAtRecordIndex = Math.max(1, options.startAtRecordIndex ?? 1);

  const decoder = new TextDecoder('utf-8', {fatal: false});
  const reader = byteStream.getReader();

  let pendingText = '';
  let oversizedDiscarding = false;
  let oversizedExcerpt = '';
  let oversizedStartByte = 0;
  let oversizedStartLine = 1;

  let totalDecodedBytes = 0;
  let lineNumber = 0;
  let recordIndex = 0;
  let yieldedCount = 0;
  let isFirstLine = true;

  const parseNonEmptyLine = (
    rawLine: string,
    startByteOffset: number,
    endByteOffset: number,
    ln: number,
  ): StreamingJsonlEvent | null => {
    const trimmed = rawLine.trim();
    if (!trimmed) return null;

    recordIndex += 1;
    if (recordIndex < startAtRecordIndex) {
      return null;
    }
    yieldedCount += 1;

    const sha = new StreamingSha256().updateUtf8(trimmed).digestHex();
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          ok: false,
          recordIndex,
          error: {
            sourceId: options.sourceId,
            recordIndex,
            startByteOffset,
            endByteOffset,
            startLine: ln,
            errorCode: 'JSONL_NON_OBJECT_ROW',
            errorMessage: 'JSONL line must decode to a JSON object.',
            rawExcerpt: trimmed.slice(0, 512),
            truncated: trimmed.length > 512,
          },
        };
      }
      return {
        ok: true,
        recordIndex,
        lineNumber: ln,
        startByteOffset,
        endByteOffset,
        rawSha256: sha,
        value: parsed as Record<string, unknown>,
      };
    } catch (err) {
      return {
        ok: false,
        recordIndex,
        error: {
          sourceId: options.sourceId,
          recordIndex,
          startByteOffset,
          endByteOffset,
          startLine: ln,
          errorCode: 'JSONL_PARSE_ERROR',
          errorMessage: err instanceof Error ? err.message : 'Invalid JSON syntax.',
          rawExcerpt: trimmed.slice(0, 512),
          truncated: trimmed.length > 512,
        },
      };
    }
  };

  try {
    while (true) {
      if (options.signal?.aborted) {
        throw new DatasetDecompressionError('ABORTED', 'JSONL stream aborted by caller.');
      }
      if (options.maxRecords !== undefined && yieldedCount >= options.maxRecords) {
        break;
      }

      const {done, value} = await reader.read();
      if (done) {
        pendingText += decoder.decode();
        break;
      }
      if (!value || value.byteLength === 0) continue;

      pendingText += decoder.decode(value, {stream: true});

      while (true) {
        const nlIdx = pendingText.indexOf('\n');
        if (nlIdx === -1) {
          // Guard runaway lines without newline before buffering further
          if (!oversizedDiscarding && pendingText.length > maxRecordBytes) {
            lineNumber += 1;
            oversizedDiscarding = true;
            oversizedStartByte = totalDecodedBytes;
            oversizedStartLine = lineNumber;
            oversizedExcerpt = pendingText.slice(0, 512);
            totalDecodedBytes += pendingText.length;
            pendingText = '';
          } else if (oversizedDiscarding) {
            totalDecodedBytes += pendingText.length;
            pendingText = '';
          }
          break;
        }

        const segment = pendingText.slice(0, nlIdx);
        pendingText = pendingText.slice(nlIdx + 1);

        if (oversizedDiscarding) {
          totalDecodedBytes += segment.length + 1;
          oversizedDiscarding = false;
          recordIndex += 1;
          if (recordIndex >= startAtRecordIndex) {
            yieldedCount += 1;
            yield {
              ok: false,
              recordIndex,
              error: {
                sourceId: options.sourceId,
                recordIndex,
                startByteOffset: oversizedStartByte,
                endByteOffset: totalDecodedBytes,
                startLine: oversizedStartLine,
                errorCode: 'JSONL_RECORD_SIZE_LIMIT_EXCEEDED',
                errorMessage: `JSONL line exceeded maxRecordBytes (${maxRecordBytes} bytes).`,
                rawExcerpt: oversizedExcerpt,
                truncated: true,
              },
            };
          }
          oversizedExcerpt = '';
          if (options.maxRecords !== undefined && yieldedCount >= options.maxRecords) {
            return;
          }
          continue;
        }

        lineNumber += 1;
        let cleanLine = segment.endsWith('\r') ? segment.slice(0, -1) : segment;
        if (isFirstLine) {
          isFirstLine = false;
          if (cleanLine.startsWith('\uFEFF')) cleanLine = cleanLine.slice(1);
        }

        const startOffset = totalDecodedBytes;
        const endOffset = startOffset + segment.length + 1;
        totalDecodedBytes = endOffset;

        if (cleanLine.length > maxRecordBytes) {
          recordIndex += 1;
          if (recordIndex >= startAtRecordIndex) {
            yieldedCount += 1;
            yield {
              ok: false,
              recordIndex,
              error: {
                sourceId: options.sourceId,
                recordIndex,
                startByteOffset: startOffset,
                endByteOffset: endOffset,
                startLine: lineNumber,
                errorCode: 'JSONL_RECORD_SIZE_LIMIT_EXCEEDED',
                errorMessage: `JSONL line exceeded maxRecordBytes (${maxRecordBytes} bytes).`,
                rawExcerpt: cleanLine.slice(0, 512),
                truncated: true,
              },
            };
          }
        } else {
          const ev = parseNonEmptyLine(cleanLine, startOffset, endOffset, lineNumber);
          if (ev) {
            yield ev;
          }
        }

        if (options.maxRecords !== undefined && yieldedCount >= options.maxRecords) {
          return;
        }
      }
    }

    if (
      oversizedDiscarding &&
      (options.maxRecords === undefined || yieldedCount < options.maxRecords)
    ) {
      recordIndex += 1;
      if (recordIndex >= startAtRecordIndex) {
        yield {
          ok: false,
          recordIndex,
          error: {
            sourceId: options.sourceId,
            recordIndex,
            startByteOffset: oversizedStartByte,
            endByteOffset: totalDecodedBytes,
            startLine: oversizedStartLine,
            errorCode: 'JSONL_RECORD_SIZE_LIMIT_EXCEEDED',
            errorMessage: `JSONL line exceeded maxRecordBytes (${maxRecordBytes} bytes).`,
            rawExcerpt: oversizedExcerpt,
            truncated: true,
          },
        };
      }
    } else if (
      pendingText.length > 0 &&
      (options.maxRecords === undefined || yieldedCount < options.maxRecords)
    ) {
      lineNumber += 1;
      let cleanLine = pendingText.endsWith('\r') ? pendingText.slice(0, -1) : pendingText;
      if (isFirstLine) {
        isFirstLine = false;
        if (cleanLine.startsWith('\uFEFF')) cleanLine = cleanLine.slice(1);
      }
      const startOffset = totalDecodedBytes;
      const endOffset = startOffset + pendingText.length;
      if (cleanLine.length > maxRecordBytes) {
        recordIndex += 1;
        if (recordIndex >= startAtRecordIndex) {
          yield {
            ok: false,
            recordIndex,
            error: {
              sourceId: options.sourceId,
              recordIndex,
              startByteOffset: startOffset,
              endByteOffset: endOffset,
              startLine: lineNumber,
              errorCode: 'JSONL_RECORD_SIZE_LIMIT_EXCEEDED',
              errorMessage: `JSONL line exceeded maxRecordBytes (${maxRecordBytes} bytes).`,
              rawExcerpt: cleanLine.slice(0, 512),
              truncated: true,
            },
          };
        }
      } else {
        const ev = parseNonEmptyLine(cleanLine, startOffset, endOffset, lineNumber);
        if (ev) yield ev;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
