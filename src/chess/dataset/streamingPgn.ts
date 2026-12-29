/**
 * FIREBRAND — Chunked Streaming PGN Reader (Phase C).
 *
 * Splits and parses arbitrarily large single- or multi-game PGN streams in
 * O(single game size) RAM without buffering whole files. Preserves header metadata
 * honestly (never fabricating missing tags), extracts inline move annotations
 * (`[%eval ...]`, `[%clk ...]`, NAG glyphs), enforces per-game & per-header byte
 * limits, supports `AbortSignal` and `nextRecordIndex` resumption, and preserves
 * malformed chunks verbatim in bounded error records.
 */

import {DatasetDecompressionError} from './decompression';
import {StreamingSha256} from './sha256';
import type {MalformedRecordEntry} from './types';

const TAG_PAIR_LINE_RE =
  /^\s*\[([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\s*\]\s*(?:;.*)?$/;

const VALID_RESULTS = new Set<PgnResultToken>(['1-0', '0-1', '1/2-1/2', '*']);

export type PgnResultToken = '1-0' | '0-1' | '1/2-1/2' | '*';

export interface RawPgnMetadata {
  readonly event?: string;
  readonly site?: string;
  readonly date?: string;
  readonly utcDate?: string;
  readonly utcTime?: string;
  readonly round?: string;
  readonly white?: string;
  readonly black?: string;
  readonly result?: PgnResultToken;
  readonly whiteElo?: number;
  readonly blackElo?: number;
  readonly whiteEloRaw?: string;
  readonly blackEloRaw?: string;
  readonly eco?: string;
  readonly opening?: string;
  readonly variation?: string;
  readonly timeControl?: string;
  readonly termination?: string;
  readonly variant?: string;
  readonly fen?: string;
  readonly setUp?: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface ParsedPgnMoveToken {
  readonly ply: number;
  readonly san: string;
  readonly nags: readonly string[];
  readonly evalComment?: string;
  readonly clockComment?: string;
  readonly rawComments: readonly string[];
}

export interface ParsedStreamingPgnGame {
  readonly ok: true;
  readonly recordIndex: number;
  readonly startByteOffset: number;
  readonly endByteOffset: number;
  readonly startLine: number;
  readonly rawSha256: string;
  readonly metadata: RawPgnMetadata;
  readonly explicitMovetextResult?: PgnResultToken;
  readonly resolvedResult?: PgnResultToken;
  readonly moves: readonly ParsedPgnMoveToken[];
  readonly preMoveComments: readonly string[];
  readonly hasVariations: boolean;
  readonly hasAnnotations: boolean;
  readonly warnings: readonly string[];
  readonly rawPgn: string;
}

export interface FailedStreamingPgnGame {
  readonly ok: false;
  readonly recordIndex: number;
  readonly error: MalformedRecordEntry;
}

export type StreamingPgnEvent = ParsedStreamingPgnGame | FailedStreamingPgnGame;

export interface StreamPgnOptions {
  readonly sourceId: string;
  readonly maxRecordBytes?: number;
  readonly maxHeaderBytes?: number;
  readonly maxRecords?: number;
  /** 1-based record index at which to start emitting (records < startAtRecordIndex are skipped cleanly). */
  readonly startAtRecordIndex?: number;
  readonly signal?: AbortSignal;
  readonly includeRawPgn?: boolean;
}

function sanitizeControlChars(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
}

function scanMovetextLineState(
  line: string,
  state: {inBrace: boolean; parenDepth: number},
): {endedWithResult: boolean} {
  let stripped = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (state.inBrace) {
      if (ch === '}') {
        state.inBrace = false;
      }
      continue;
    }
    if (ch === ';') {
      break;
    }
    if (ch === '{') {
      state.inBrace = true;
      continue;
    }
    if (ch === '(') {
      state.parenDepth += 1;
      continue;
    }
    if (ch === ')') {
      state.parenDepth = Math.max(0, state.parenDepth - 1);
      continue;
    }
    if (state.parenDepth === 0) {
      stripped += ch;
    }
  }
  const trimmed = stripped.trim();
  const endedWithResult =
    state.parenDepth === 0 &&
    !state.inBrace &&
    /(?:^|\s)(1-0|0-1|1\/2-1\/2|\*)\s*$/.test(trimmed);
  return {endedWithResult};
}

function parseOptionalElo(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^\d{3,4}$/.test(trimmed)) return undefined;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 100 && n <= 4000 ? n : undefined;
}

function extractInlineAnnotation(comments: readonly string[], tag: string): string | undefined {
  const re = new RegExp(`\\[%${tag}\\s+([^\\]]+)\\]`, 'i');
  for (const comment of comments) {
    const match = re.exec(comment);
    if (match) {
      return match[1].trim();
    }
  }
  return undefined;
}

export function parseRawPgnRecord(args: {
  readonly sourceId: string;
  readonly recordIndex: number;
  readonly rawPgn: string;
  readonly startByteOffset: number;
  readonly endByteOffset: number;
  readonly startLine: number;
  readonly maxHeaderBytes: number;
  readonly includeRawPgn: boolean;
}): StreamingPgnEvent {
  const sha = new StreamingSha256().updateUtf8(args.rawPgn).digestHex();
  const makeFailure = (errorCode: string, errorMessage: string): FailedStreamingPgnGame => ({
    ok: false,
    recordIndex: args.recordIndex,
    error: {
      sourceId: args.sourceId,
      recordIndex: args.recordIndex,
      startByteOffset: args.startByteOffset,
      endByteOffset: args.endByteOffset,
      startLine: args.startLine,
      errorCode,
      errorMessage,
      rawExcerpt: args.rawPgn.slice(0, 512),
      truncated: args.rawPgn.length > 512,
    },
  });

  const lines = args.rawPgn.split('\n');
  const headers: Record<string, string> = {};
  const headerLowerMap = new Map<string, string>();
  const movetextLines: string[] = [];

  let inHeaderSection = true;
  let headerBytes = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (inHeaderSection && Object.keys(headers).length > 0) {
        inHeaderSection = false;
      }
      continue;
    }
    if (trimmed.startsWith('%')) continue;

    const tagMatch = TAG_PAIR_LINE_RE.exec(line);
    if (tagMatch && inHeaderSection) {
      headerBytes += line.length + 1;
      if (headerBytes > args.maxHeaderBytes) {
        return makeFailure(
          'PGN_HEADER_LIMIT_EXCEEDED',
          `PGN header section exceeded maxHeaderBytes (${args.maxHeaderBytes} bytes).`,
        );
      }
      const key = sanitizeControlChars(tagMatch[1]);
      const val = sanitizeControlChars(
        tagMatch[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\'),
      );
      headers[key] = val;
      headerLowerMap.set(key.toLowerCase(), val);
      continue;
    }

    if (inHeaderSection && trimmed.startsWith('[')) {
      return makeFailure(
        'PGN_MALFORMED_HEADER',
        `Malformed PGN header tag near: ${trimmed.slice(0, 120)}`,
      );
    }

    inHeaderSection = false;
    movetextLines.push(line);
  }

  const setUpTag = headerLowerMap.get('setup');
  const fenTag = headerLowerMap.get('fen');
  if (setUpTag === '1' && !fenTag) {
    return makeFailure(
      'PGN_MISSING_FEN_FOR_SETUP',
      'Header [SetUp "1"] requires a matching [FEN "..."] header.',
    );
  }

  const resultTagRaw = headerLowerMap.get('result');
  let headerResult: PgnResultToken | undefined;
  if (resultTagRaw !== undefined && resultTagRaw !== '') {
    if (!VALID_RESULTS.has(resultTagRaw as PgnResultToken)) {
      return makeFailure(
        'PGN_INVALID_RESULT_TAG',
        `Invalid [Result] header "${resultTagRaw}". Expected 1-0, 0-1, 1/2-1/2, or *.`,
      );
    }
    headerResult = resultTagRaw as PgnResultToken;
  }

  // Parse movetext tokens cleanly in a single O(N) pass preserving inline comments and NAGs
  const movetext = movetextLines.join('\n');
  const moves: ParsedPgnMoveToken[] = [];
  const preMoveComments: string[] = [];
  let hasVariations = false;
  let hasAnnotations = false;
  let explicitMovetextResult: PgnResultToken | undefined;
  let pendingNags: string[] = [];
  let trailingComments: string[] = [];

  const attachCommentToLastMoveOrPreMove = (comment: string) => {
    const cleaned = sanitizeControlChars(comment);
    if (!cleaned) return;
    if (moves.length === 0) {
      preMoveComments.push(cleaned);
    } else {
      const last = moves[moves.length - 1];
      const combined = [...last.rawComments, cleaned];
      moves[moves.length - 1] = {
        ...last,
        rawComments: combined,
        evalComment: extractInlineAnnotation(combined, 'eval') ?? last.evalComment,
        clockComment: extractInlineAnnotation(combined, 'clk') ?? last.clockComment,
      };
    }
  };

  let i = 0;
  let braceOpenUnclosed = false;
  let parenDepth = 0;

  while (i < movetext.length) {
    const ch = movetext[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
      continue;
    }

    // Semicolon line comment
    if (ch === ';') {
      const start = i + 1;
      while (i < movetext.length && movetext[i] !== '\n') {
        i += 1;
      }
      attachCommentToLastMoveOrPreMove(movetext.slice(start, i));
      continue;
    }

    // Brace comment { ... }
    if (ch === '{') {
      const start = i + 1;
      i += 1;
      while (i < movetext.length && movetext[i] !== '}') {
        i += 1;
      }
      if (i >= movetext.length) {
        braceOpenUnclosed = true;
        break;
      }
      attachCommentToLastMoveOrPreMove(movetext.slice(start, i));
      i += 1;
      continue;
    }

    // Recursive Annotation Variation ( ... )
    if (ch === '(') {
      hasVariations = true;
      parenDepth = 1;
      i += 1;
      while (i < movetext.length && parenDepth > 0) {
        if (movetext[i] === '{') {
          i += 1;
          while (i < movetext.length && movetext[i] !== '}') i += 1;
        } else if (movetext[i] === '(') {
          parenDepth += 1;
        } else if (movetext[i] === ')') {
          parenDepth -= 1;
        }
        i += 1;
      }
      if (parenDepth > 0) {
        return makeFailure('PGN_UNCLOSED_VARIATION', 'Unclosed variation parenthesis "(" in PGN movetext.');
      }
      continue;
    }

    if (ch === ')') {
      return makeFailure('PGN_UNMATCHED_VARIATION', 'Unexpected closing variation parenthesis ")" in PGN movetext.');
    }

    // Read contiguous token
    const start = i;
    while (
      i < movetext.length &&
      movetext[i] !== ' ' &&
      movetext[i] !== '\t' &&
      movetext[i] !== '\n' &&
      movetext[i] !== '\r' &&
      movetext[i] !== '{' &&
      movetext[i] !== '(' &&
      movetext[i] !== ')' &&
      movetext[i] !== ';'
    ) {
      i += 1;
    }
    const token = movetext.slice(start, i);

    if (explicitMovetextResult) {
      return makeFailure(
        'PGN_TOKENS_AFTER_RESULT',
        `Unexpected token "${token}" after game termination marker "${explicitMovetextResult}".`,
      );
    }

    // Move numbers (1., 1..., 24...)
    if (/^\d+\.+$/.test(token) || /^\.+$/.test(token)) {
      continue;
    }

    // Numeric Annotation Glyph ($1, $2, etc.)
    if (/^\$\d+$/.test(token)) {
      hasAnnotations = true;
      if (moves.length > 0) {
        const last = moves[moves.length - 1];
        moves[moves.length - 1] = {
          ...last,
          nags: [...last.nags, token],
        };
      } else {
        pendingNags.push(token);
      }
      continue;
    }

    // Standalone annotation glyphs (!, ?, !!)
    if (/^[!?]+$/.test(token)) {
      hasAnnotations = true;
      if (moves.length > 0) {
        const last = moves[moves.length - 1];
        moves[moves.length - 1] = {
          ...last,
          nags: [...last.nags, token],
        };
      }
      continue;
    }

    // Game result token
    if (VALID_RESULTS.has(token as PgnResultToken)) {
      explicitMovetextResult = token as PgnResultToken;
      continue;
    }

    // Otherwise handle move number glued directly to SAN like "1.e4" or "12...Nf6"
    const glued = /^\d+\.+(.+)$/.exec(token);
    const sanRaw = glued ? glued[1] : token;
    if (!sanRaw) continue;

    // Split trailing glyphs like e4!? into SAN + NAG record while preserving raw SAN base
    const glyphSuffix = /^(.+?)([!?]+)$/.exec(sanRaw);
    const sanClean = glyphSuffix ? glyphSuffix[1] : sanRaw;
    const inlineNags = glyphSuffix ? [glyphSuffix[2], ...pendingNags] : [...pendingNags];
    if (glyphSuffix) hasAnnotations = true;
    pendingNags = [];

    moves.push({
      ply: moves.length + 1,
      san: sanClean,
      nags: inlineNags,
      rawComments: [],
    });
  }

  if (braceOpenUnclosed) {
    return makeFailure('PGN_UNCLOSED_COMMENT', 'Unclosed brace comment "{" in PGN movetext.');
  }

  if (
    moves.length === 0 &&
    Object.keys(headers).length === 0 &&
    !explicitMovetextResult &&
    trailingComments.length === 0
  ) {
    return makeFailure('PGN_EMPTY_RECORD', 'No valid PGN headers, moves, or result token found.');
  }

  if (
    headerResult &&
    explicitMovetextResult &&
    headerResult !== explicitMovetextResult
  ) {
    return makeFailure(
      'PGN_RESULT_CONFLICT',
      `Header [Result "${headerResult}"] conflicts with movetext result "${explicitMovetextResult}".`,
    );
  }

  const warnings: string[] = [];
  if (hasVariations) {
    warnings.push('Variation sidelines excluded from mainline move extraction.');
  }

  const metadata: RawPgnMetadata = {
    event: headerLowerMap.get('event'),
    site: headerLowerMap.get('site'),
    date: headerLowerMap.get('date'),
    utcDate: headerLowerMap.get('utcdate'),
    utcTime: headerLowerMap.get('utctime'),
    round: headerLowerMap.get('round'),
    white: headerLowerMap.get('white'),
    black: headerLowerMap.get('black'),
    result: headerResult,
    whiteEloRaw: headerLowerMap.get('whiteelo'),
    blackEloRaw: headerLowerMap.get('blackelo'),
    whiteElo: parseOptionalElo(headerLowerMap.get('whiteelo')),
    blackElo: parseOptionalElo(headerLowerMap.get('blackelo')),
    eco: headerLowerMap.get('eco'),
    opening: headerLowerMap.get('opening'),
    variation: headerLowerMap.get('variation'),
    timeControl: headerLowerMap.get('timecontrol'),
    termination: headerLowerMap.get('termination'),
    variant: headerLowerMap.get('variant'),
    fen: fenTag,
    setUp: setUpTag,
    headers,
  };

  return {
    ok: true,
    recordIndex: args.recordIndex,
    startByteOffset: args.startByteOffset,
    endByteOffset: args.endByteOffset,
    startLine: args.startLine,
    rawSha256: sha,
    metadata,
    explicitMovetextResult,
    resolvedResult: headerResult ?? explicitMovetextResult,
    moves,
    preMoveComments,
    hasVariations,
    hasAnnotations,
    warnings,
    rawPgn: args.includeRawPgn ? args.rawPgn : '',
  };
}

/**
 * Incrementally stream PGN games from a byte stream in bounded RAM.
 */
export async function* streamPgnGames(
  byteStream: ReadableStream<Uint8Array>,
  options: StreamPgnOptions,
): AsyncGenerator<StreamingPgnEvent, void, unknown> {
  const maxRecordBytes = options.maxRecordBytes ?? 1024 * 1024;
  const maxHeaderBytes = options.maxHeaderBytes ?? 64 * 1024;
  const startAtRecordIndex = Math.max(1, options.startAtRecordIndex ?? 1);
  const includeRawPgn = options.includeRawPgn ?? true;

  const decoder = new TextDecoder('utf-8', {fatal: false});
  const reader = byteStream.getReader();

  let pendingText = '';
  let currentLines: string[] = [];
  let currentChunkBytes = 0;
  let currentStartByteOffset = 0;
  let currentStartLine = 1;
  let totalDecodedBytes = 0;
  let lineNumber = 0;

  let hasHeaders = false;
  let hasMovetext = false;
  let endedWithResult = false;
  let sawBlankAfterResult = false;
  let sawBlankLine = false;
  const lineState = {inBrace: false, parenDepth: 0};

  let oversizedSkipping = false;
  let oversizedExcerpt = '';
  let oversizedStartByte = 0;
  let oversizedStartLine = 1;

  let recordIndex = 0;
  let yieldedCount = 0;
  let isFirstLine = true;

  const resetGameAccumulator = () => {
    currentLines = [];
    currentChunkBytes = 0;
    hasHeaders = false;
    hasMovetext = false;
    endedWithResult = false;
    sawBlankAfterResult = false;
    sawBlankLine = false;
    lineState.inBrace = false;
    lineState.parenDepth = 0;
  };

  const emitOrSkipCurrentGame = (): StreamingPgnEvent | null => {
    const joined = currentLines.join('\n').trim();
    const endByteOffset = totalDecodedBytes;
    const startByte = currentStartByteOffset;
    const startLine = currentStartLine;
    resetGameAccumulator();

    if (!joined) return null;
    recordIndex += 1;
    if (recordIndex < startAtRecordIndex) {
      return null;
    }
    yieldedCount += 1;
    return parseRawPgnRecord({
      sourceId: options.sourceId,
      recordIndex,
      rawPgn: joined,
      startByteOffset: startByte,
      endByteOffset,
      startLine,
      maxHeaderBytes,
      includeRawPgn,
    });
  };

  const emitOversizedFailure = (): StreamingPgnEvent | null => {
    oversizedSkipping = false;
    recordIndex += 1;
    if (recordIndex < startAtRecordIndex) {
      oversizedExcerpt = '';
      return null;
    }
    yieldedCount += 1;
    const event: FailedStreamingPgnGame = {
      ok: false,
      recordIndex,
      error: {
        sourceId: options.sourceId,
        recordIndex,
        startByteOffset: oversizedStartByte,
        endByteOffset: totalDecodedBytes,
        startLine: oversizedStartLine,
        errorCode: 'PGN_RECORD_SIZE_LIMIT_EXCEEDED',
        errorMessage: `Single PGN game exceeded maxRecordBytes (${maxRecordBytes} bytes).`,
        rawExcerpt: oversizedExcerpt.slice(0, 512),
        truncated: true,
      },
    };
    oversizedExcerpt = '';
    return event;
  };

  try {
    const processLine = (rawLine: string): StreamingPgnEvent[] => {
      const emitted: StreamingPgnEvent[] = [];
      let line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (isFirstLine) {
        isFirstLine = false;
        if (line.startsWith('\uFEFF')) {
          line = line.slice(1);
        }
      }
      lineNumber += 1;
      const lineBytes = line.length + 1;
      const lineStartOffset = totalDecodedBytes;
      totalDecodedBytes += lineBytes;

      const trimmed = line.trim();

      if (oversizedSkipping) {
        // Recover cleanly when the next game header tag appears
        if (TAG_PAIR_LINE_RE.test(line)) {
          const failure = emitOversizedFailure();
          if (failure) emitted.push(failure);
          // Fall through so this valid header starts the next game
        } else {
          return emitted;
        }
      }

      if (trimmed.length === 0) {
        if (currentLines.length > 0) {
          currentLines.push(line);
          currentChunkBytes += lineBytes;
          sawBlankLine = true;
          if (endedWithResult && !lineState.inBrace && lineState.parenDepth === 0) {
            sawBlankAfterResult = true;
          }
        }
        return emitted;
      }

      if (trimmed.startsWith('%') && !lineState.inBrace) {
        return emitted;
      }

      const tagMatch = TAG_PAIR_LINE_RE.exec(line);
      const isEventRecoveryHeader =
        tagMatch !== null &&
        hasMovetext &&
        (sawBlankLine || tagMatch[1].toLowerCase() === 'event');

      const isHeaderLine =
        tagMatch !== null &&
        ((!lineState.inBrace && lineState.parenDepth === 0) || isEventRecoveryHeader);

      if (isHeaderLine) {
        if (hasMovetext || (hasHeaders && sawBlankAfterResult)) {
          const gameEvent = emitOrSkipCurrentGame();
          if (gameEvent) emitted.push(gameEvent);
        }
        if (currentLines.length === 0) {
          currentStartByteOffset = lineStartOffset;
          currentStartLine = lineNumber;
        }
        hasHeaders = true;
        sawBlankAfterResult = false;
        sawBlankLine = false;
        currentLines.push(line);
        currentChunkBytes += lineBytes;
      } else {
        if (
          sawBlankAfterResult &&
          endedWithResult &&
          !lineState.inBrace &&
          lineState.parenDepth === 0
        ) {
          const gameEvent = emitOrSkipCurrentGame();
          if (gameEvent) emitted.push(gameEvent);
        }
        if (currentLines.length === 0) {
          currentStartByteOffset = lineStartOffset;
          currentStartLine = lineNumber;
        }
        hasMovetext = true;
        sawBlankAfterResult = false;
        sawBlankLine = false;
        const scan = scanMovetextLineState(line, lineState);
        endedWithResult = scan.endedWithResult;
        currentLines.push(line);
        currentChunkBytes += lineBytes;
      }

      if (currentChunkBytes > maxRecordBytes) {
        oversizedSkipping = true;
        oversizedStartByte = currentStartByteOffset;
        oversizedStartLine = currentStartLine;
        oversizedExcerpt = currentLines.join('\n').slice(0, 512);
        resetGameAccumulator();
      }

      return emitted;
    };

    while (true) {
      if (options.signal?.aborted) {
        throw new DatasetDecompressionError('ABORTED', 'PGN stream aborted by caller.');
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

      let newlineIdx = pendingText.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = pendingText.slice(0, newlineIdx);
        pendingText = pendingText.slice(newlineIdx + 1);

        for (const ev of processLine(line)) {
          yield ev;
          if (options.maxRecords !== undefined && yieldedCount >= options.maxRecords) {
            return;
          }
        }

        newlineIdx = pendingText.indexOf('\n');
      }
    }

    if (
      pendingText.length > 0 &&
      (options.maxRecords === undefined || yieldedCount < options.maxRecords)
    ) {
      for (const ev of processLine(pendingText)) {
        yield ev;
        if (options.maxRecords !== undefined && yieldedCount >= options.maxRecords) {
          return;
        }
      }
    }

    if (options.maxRecords === undefined || yieldedCount < options.maxRecords) {
      if (oversizedSkipping) {
        const ev = emitOversizedFailure();
        if (ev) yield ev;
      } else if (currentLines.length > 0) {
        const ev = emitOrSkipCurrentGame();
        if (ev) yield ev;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
