import {Chess} from 'chess.js';
import type {GameMetadata, GameStatusInfo} from '../types/chess.types';
import {isStartingFen, STARTING_FEN, validateFenString} from './FenService';

const STANDARD_HEADER_KEYS = new Set([
  'event',
  'site',
  'date',
  'round',
  'white',
  'black',
  'result',
  'setup',
  'fen',
  'termination',
]);

const VALID_PGN_RESULTS = new Set<GameStatusInfo['result']>([
  '1-0',
  '0-1',
  '1/2-1/2',
  '*',
]);

export function sanitizePgnTextValue(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

function sanitizeHeaderForExport(value: string): string {
  return sanitizePgnTextValue(value)
    .replace(/[\r\n]+/g, ' ')
    .replace(/"/g, "'");
}

function sanitizeCommentForExport(value: string): string {
  return sanitizePgnTextValue(value)
    .replace(/[\r\n]+/g, ' ')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')');
}

export function getTodayPgnDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}.${month}.${day}`;
}

export function createDefaultMetadata(date: Date = new Date()): GameMetadata {
  return {
    event: 'Casual Game',
    site: 'FIREBRAND Studio',
    date: getTodayPgnDate(date),
    round: '-',
    white: 'White',
    black: 'Black',
  };
}

export interface PgnExportInput {
  startingFen: string;
  movesSan: string[];
  metadata: GameMetadata;
  result: GameStatusInfo['result'];
  termination?: string;
  extraHeaders?: Record<string, string>;
  commentsByPly?: Record<number, string>;
}

export function exportGamePgn(input: PgnExportInput): string {
  const {
    startingFen,
    movesSan,
    metadata,
    result,
    termination,
    extraHeaders,
    commentsByPly,
  } = input;
  const isCustomStart = !isStartingFen(startingFen);
  const chess = isCustomStart ? new Chess(startingFen) : new Chess(STARTING_FEN);

  if (commentsByPly && typeof commentsByPly[0] === 'string' && commentsByPly[0].trim()) {
    chess.setComment(sanitizeCommentForExport(commentsByPly[0]));
  }

  for (let i = 0; i < movesSan.length; i += 1) {
    chess.move(movesSan[i]);
    const ply = i + 1;
    const comment = commentsByPly?.[ply];
    if (typeof comment === 'string' && comment.trim().length > 0) {
      chess.setComment(sanitizeCommentForExport(comment));
    }
  }

  chess.setHeader('Event', sanitizeHeaderForExport(metadata.event) || '?');
  chess.setHeader('Site', sanitizeHeaderForExport(metadata.site) || '?');
  chess.setHeader('Date', sanitizeHeaderForExport(metadata.date) || '????.??.??');
  chess.setHeader('Round', sanitizeHeaderForExport(metadata.round) || '?');
  chess.setHeader('White', sanitizeHeaderForExport(metadata.white) || 'White');
  chess.setHeader('Black', sanitizeHeaderForExport(metadata.black) || 'Black');
  chess.setHeader('Result', VALID_PGN_RESULTS.has(result) ? result : '*');

  if (termination && termination.trim().length > 0) {
    chess.setHeader('Termination', sanitizeHeaderForExport(termination));
  }

  if (isCustomStart) {
    chess.setHeader('SetUp', '1');
    chess.setHeader('FEN', sanitizeHeaderForExport(startingFen));
  }

  if (extraHeaders) {
    for (const [rawKey, rawVal] of Object.entries(extraHeaders)) {
      const key = sanitizePgnTextValue(rawKey).replace(/[^A-Za-z0-9_]/g, '');
      const val = sanitizeHeaderForExport(String(rawVal ?? ''));
      if (!key || !val || STANDARD_HEADER_KEYS.has(key.toLowerCase())) {
        continue;
      }
      chess.setHeader(key, val);
    }
  }

  return chess.pgn({newline: '\n', maxWidth: 80});
}

export function exportMultiGamePgn(inputs: readonly PgnExportInput[]): string {
  if (inputs.length === 0) return '';
  return inputs.map((item) => exportGamePgn(item).trim()).join('\n\n') + '\n';
}

export function buildPgnFilename(metadata: GameMetadata): string {
  const sanitize = (value: string) =>
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'player';

  const white = sanitize(metadata.white);
  const black = sanitize(metadata.black);
  const datePart = metadata.date.replace(/[^0-9]+/g, '') || 'game';
  return `firebrand-${white}-vs-${black}-${datePart}.pgn`;
}

export function buildBatchPgnFilename(
  count: number,
  date: Date = new Date(),
): string {
  const datePart = getTodayPgnDate(date).replace(/[^0-9]+/g, '');
  const label = count === 1 ? '1-game' : `${count}-games`;
  return `firebrand-library-${label}-${datePart}.pgn`;
}

export interface PgnDownloadResult {
  initiated: boolean;
  filename: string;
  error?: string;
}

/**
 * Initiates a client-side file download for PGN text.
 * Never claims download succeeded unless browser download initiation completed without throwing.
 */
export function triggerPgnDownload(
  pgnText: string,
  filename: string,
): PgnDownloadResult {
  if (!pgnText || pgnText.trim().length === 0) {
    return {
      initiated: false,
      filename,
      error: 'No PGN content available to export.',
    };
  }
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return {
      initiated: false,
      filename,
      error: 'Browser file download is unavailable in this environment.',
    };
  }

  let url: string | null = null;
  let anchor: HTMLAnchorElement | null = null;
  try {
    const content = pgnText.endsWith('\n') ? pgnText : `${pgnText}\n`;
    const blob = new Blob([content], {
      type: 'application/x-chess-pgn;charset=utf-8',
    });
    url = URL.createObjectURL(blob);
    anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    return {
      initiated: true,
      filename,
    };
  } catch (error) {
    return {
      initiated: false,
      filename,
      error:
        error instanceof Error
          ? error.message
          : 'Failed to initiate PGN file download.',
    };
  } finally {
    if (anchor && anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
    if (url) {
      const objectUrl = url;
      if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      } else {
        URL.revokeObjectURL(objectUrl);
      }
    }
  }
}

export interface ParsedPgnResult {
  success: boolean;
  startingFen?: string;
  finalFen?: string;
  movesSan?: string[];
  metadata?: GameMetadata;
  result?: GameStatusInfo['result'];
  termination?: string;
  extraHeaders?: Record<string, string>;
  commentsByPly?: Record<number, string>;
  warnings?: string[];
  canonicalPgn?: string;
  error?: string;
}

export interface ParsedMultiPgnGameItem extends ParsedPgnResult {
  index: number;
  rawPgn: string;
}

export interface MultiPgnParseResult {
  totalDetected: number;
  validCount: number;
  errorCount: number;
  games: ParsedMultiPgnGameItem[];
}

const TAG_PAIR_LINE_RE =
  /^\s*\[([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\s*\]\s*(?:;.*)?$/;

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

/**
 * Splits single- or multi-game PGN documents into individual game strings
 * while respecting brace comments, variations, and quoted header strings.
 */
export function splitPgnGames(rawText: string): string[] {
  const normalized = rawText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  const chunks: string[] = [];
  let currentLines: string[] = [];
  let hasHeaders = false;
  let hasMovetext = false;
  let endedWithResult = false;
  let sawBlankAfterResult = false;
  const lineState = {inBrace: false, parenDepth: 0};

  const flush = () => {
    const joined = currentLines.join('\n').trim();
    if (joined.length > 0) {
      chunks.push(joined);
    }
    currentLines = [];
    hasHeaders = false;
    hasMovetext = false;
    endedWithResult = false;
    sawBlankAfterResult = false;
    lineState.inBrace = false;
    lineState.parenDepth = 0;
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      if (currentLines.length > 0) {
        currentLines.push(line);
        if (endedWithResult && !lineState.inBrace && lineState.parenDepth === 0) {
          sawBlankAfterResult = true;
        }
      }
      continue;
    }

    // Ignore PGN "%" escape lines at start of lines unless inside a comment
    if (trimmed.startsWith('%') && !lineState.inBrace) {
      continue;
    }

    const isHeaderLine =
      !lineState.inBrace &&
      lineState.parenDepth === 0 &&
      TAG_PAIR_LINE_RE.test(line);

    if (isHeaderLine) {
      if (hasMovetext || (hasHeaders && sawBlankAfterResult)) {
        flush();
      }
      hasHeaders = true;
      sawBlankAfterResult = false;
      currentLines.push(line);
      continue;
    }

    // Headerless multi-game PGN: previous game explicitly terminated + blank line + new movetext
    if (
      sawBlankAfterResult &&
      endedWithResult &&
      !lineState.inBrace &&
      lineState.parenDepth === 0
    ) {
      flush();
    }

    hasMovetext = true;
    sawBlankAfterResult = false;
    const scan = scanMovetextLineState(line, lineState);
    endedWithResult = scan.endedWithResult;
    currentLines.push(line);
  }

  flush();
  return chunks;
}

interface RawInspection {
  headers: Record<string, string>;
  hasMalformedHeaderLine: boolean;
  malformedHeaderExcerpt?: string;
  hasVariations: boolean;
  hasAnnotations: boolean;
  hasSemicolonComments: boolean;
  mainlineBodyWithoutHeadersOrComments: string;
  explicitMovetextResult: GameStatusInfo['result'] | null;
}

function inspectRawPgnChunk(chunk: string): RawInspection {
  const lines = chunk.split('\n');
  const headers: Record<string, string> = {};
  let hasMalformedHeaderLine = false;
  let malformedHeaderExcerpt: string | undefined;

  let inHeaderSection = true;
  let hasVariations = false;
  let hasAnnotations = false;
  let hasSemicolonComments = false;

  const movetextLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (inHeaderSection && Object.keys(headers).length > 0) {
        inHeaderSection = false;
      }
      continue;
    }
    if (trimmed.startsWith('%')) continue;

    const match = TAG_PAIR_LINE_RE.exec(line);
    if (match) {
      const key = sanitizePgnTextValue(match[1]);
      const val = sanitizePgnTextValue(
        match[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\'),
      );
      headers[key] = val;
      continue;
    }

    if (inHeaderSection && trimmed.startsWith('[')) {
      hasMalformedHeaderLine = true;
      malformedHeaderExcerpt = trimmed.slice(0, 80);
    }

    inHeaderSection = false;
    movetextLines.push(line);
  }

  const rawMovetext = movetextLines.join('\n');
  let cleanMainline = '';
  let inBrace = false;
  let parenDepth = 0;

  for (let i = 0; i < rawMovetext.length; i += 1) {
    const ch = rawMovetext[i];
    if (inBrace) {
      if (ch === '}') {
        inBrace = false;
      }
      continue;
    }
    if (ch === ';') {
      hasSemicolonComments = true;
      // Skip to end of line
      while (i < rawMovetext.length && rawMovetext[i] !== '\n') {
        i += 1;
      }
      cleanMainline += ' ';
      continue;
    }
    if (ch === '{') {
      inBrace = true;
      continue;
    }
    if (ch === '(') {
      hasVariations = true;
      parenDepth += 1;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      continue;
    }
    if (parenDepth === 0) {
      cleanMainline += ch;
    }
  }

  if (/\$\d+/.test(cleanMainline) || /[!?]{1,2}/.test(cleanMainline)) {
    hasAnnotations = true;
  }

  const normalizedMainline = cleanMainline.replace(/\s+/g, ' ').trim();
  const resultMatch = /(?:^|\s)(1-0|0-1|1\/2-1\/2|\*)$/.exec(normalizedMainline);
  const explicitMovetextResult = resultMatch
    ? (resultMatch[1] as GameStatusInfo['result'])
    : null;

  return {
    headers,
    hasMalformedHeaderLine,
    malformedHeaderExcerpt,
    hasVariations,
    hasAnnotations,
    hasSemicolonComments,
    mainlineBodyWithoutHeadersOrComments: normalizedMainline,
    explicitMovetextResult,
  };
}

function getHeaderCaseInsensitive(
  headers: Record<string, string>,
  targetKey: string,
): {key: string; value: string} | null {
  const lower = targetKey.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return {key: k, value: v};
    }
  }
  return null;
}

export function parsePgnString(pgn: string): ParsedPgnResult {
  if (!pgn || pgn.trim().length === 0) {
    return {success: false, error: 'PGN input cannot be empty.'};
  }

  const chunks = splitPgnGames(pgn);
  if (chunks.length === 0) {
    return {success: false, error: 'PGN input cannot be empty.'};
  }
  if (chunks.length > 1) {
    return {
      success: false,
      error: `Found ${chunks.length} games in PGN input; single-game loader expects 1 game.`,
    };
  }

  return parseSinglePgnChunk(chunks[0]);
}

function parseSinglePgnChunk(chunk: string): ParsedPgnResult {
  const inspection = inspectRawPgnChunk(chunk);
  if (inspection.hasMalformedHeaderLine) {
    return {
      success: false,
      error: `Malformed PGN header tag near: ${inspection.malformedHeaderExcerpt}`,
    };
  }

  const setupTag = getHeaderCaseInsensitive(inspection.headers, 'SetUp');
  const fenTag = getHeaderCaseInsensitive(inspection.headers, 'FEN');

  if (setupTag?.value === '1' && !fenTag) {
    return {
      success: false,
      error: 'Header [SetUp "1"] requires a matching [FEN "..."] header.',
    };
  }

  let validatedStartingFen = STARTING_FEN;
  if (fenTag) {
    if (!fenTag.value) {
      return {
        success: false,
        error: '[FEN ""] header cannot be empty.',
      };
    }
    const fenCheck = validateFenString(fenTag.value);
    if (!fenCheck.valid || !fenCheck.normalizedFen) {
      return {
        success: false,
        error: `Invalid [FEN] header: ${fenCheck.error ?? 'malformed FEN string.'}`,
      };
    }
    validatedStartingFen = fenCheck.normalizedFen;
  }

  const resultTag = getHeaderCaseInsensitive(inspection.headers, 'Result');
  if (
    resultTag &&
    !VALID_PGN_RESULTS.has(resultTag.value as GameStatusInfo['result'])
  ) {
    return {
      success: false,
      error: `Invalid [Result] header "${resultTag.value}". Expected 1-0, 0-1, 1/2-1/2, or *.`,
    };
  }

  if (
    resultTag &&
    inspection.explicitMovetextResult &&
    resultTag.value !== inspection.explicitMovetextResult
  ) {
    return {
      success: false,
      error: `Header [Result "${resultTag.value}"] conflicts with movetext result "${inspection.explicitMovetextResult}".`,
    };
  }

  try {
    const chess = new Chess();
    chess.loadPgn(chunk, {strict: false});

    const parsedHeaders = chess.getHeaders();
    // Merge exact tag values from raw inspection so sanitized headers remain authoritative
    const mergedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsedHeaders)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        mergedHeaders[k] = sanitizePgnTextValue(v);
      }
    }
    for (const [k, v] of Object.entries(inspection.headers)) {
      if (v.trim().length > 0) {
        mergedHeaders[k] = v;
      }
    }

    const movesSan = chess.history();
    const headerCount = Object.keys(inspection.headers).length;
    if (
      movesSan.length === 0 &&
      headerCount === 0 &&
      inspection.mainlineBodyWithoutHeadersOrComments.length > 0 &&
      !VALID_PGN_RESULTS.has(
        inspection.mainlineBodyWithoutHeadersOrComments as GameStatusInfo['result'],
      )
    ) {
      return {
        success: false,
        error: 'No valid PGN headers or legal chess moves found.',
      };
    }

    // Verify all moves replay cleanly from validatedStartingFen and capture comments per ply
    const rawComments = chess.getComments();
    const commentByFen = new Map<string, string>();
    let commentCollision = false;
    for (const entry of rawComments) {
      const cleanedComment = sanitizePgnTextValue(entry.comment);
      if (!cleanedComment) continue;
      if (commentByFen.has(entry.fen)) {
        commentCollision = true;
      }
      commentByFen.set(entry.fen, cleanedComment);
    }

    const verifyChess = new Chess(validatedStartingFen);
    const commentsByPly: Record<number, string> = {};
    const startComment = commentByFen.get(verifyChess.fen());
    if (startComment) {
      commentsByPly[0] = startComment;
    }

    for (let i = 0; i < movesSan.length; i += 1) {
      verifyChess.move(movesSan[i]);
      const commentAtPly = commentByFen.get(verifyChess.fen());
      if (commentAtPly) {
        commentsByPly[i + 1] = commentAtPly;
      }
    }

    const defaults = createDefaultMetadata();
    const getH = (name: string) => getHeaderCaseInsensitive(mergedHeaders, name)?.value;

    const metadata: GameMetadata = {
      event: getH('Event') || defaults.event,
      site: getH('Site') || defaults.site,
      date: getH('Date') || '????.??.??',
      round: getH('Round') || defaults.round,
      white: getH('White') || defaults.white,
      black: getH('Black') || defaults.black,
    };

    const termination = getH('Termination');
    const finalResult: GameStatusInfo['result'] =
      (resultTag?.value as GameStatusInfo['result'] | undefined) ??
      inspection.explicitMovetextResult ??
      (verifyChess.isCheckmate()
        ? verifyChess.turn() === 'w'
          ? '0-1'
          : '1-0'
        : verifyChess.isDraw()
          ? '1/2-1/2'
          : '*');

    const extraHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(mergedHeaders)) {
      if (!STANDARD_HEADER_KEYS.has(k.toLowerCase()) && v.trim().length > 0) {
        extraHeaders[k] = v;
      }
    }

    const warnings: string[] = [];
    if (inspection.hasVariations) {
      warnings.push(
        'Contains variation sidelines (...), which are not preserved; only the mainline moves are imported.',
      );
    }
    if (inspection.hasAnnotations) {
      warnings.push(
        'Contains move annotation glyphs (!, ?, $N), which are not preserved.',
      );
    }
    if (inspection.hasSemicolonComments) {
      warnings.push(
        'Semicolon line comments (;) were normalized to standard {brace} comments.',
      );
    }
    if (commentCollision) {
      warnings.push(
        'Multiple comments occurred on an identical repeated board position; only one comment per repeated position can be preserved.',
      );
    }

    const hasComments = Object.keys(commentsByPly).length > 0;
    const hasExtraHeaders = Object.keys(extraHeaders).length > 0;
    const canonicalPgn = exportGamePgn({
      startingFen: validatedStartingFen,
      movesSan,
      metadata,
      result: finalResult,
      termination,
      extraHeaders: hasExtraHeaders ? extraHeaders : undefined,
      commentsByPly: hasComments ? commentsByPly : undefined,
    });

    return {
      success: true,
      startingFen: validatedStartingFen,
      finalFen: verifyChess.fen(),
      movesSan,
      metadata,
      result: finalResult,
      termination,
      extraHeaders: hasExtraHeaders ? extraHeaders : undefined,
      commentsByPly: hasComments ? commentsByPly : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
      canonicalPgn,
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : 'Unable to parse the provided PGN.',
    };
  }
}

/**
 * Parses one or more PGN games from pasted or uploaded file text.
 * Never rejects valid sibling games if one game in a multi-game PGN is malformed.
 */
export function parseMultiPgn(rawText: string): MultiPgnParseResult {
  if (!rawText || rawText.trim().length === 0) {
    return {
      totalDetected: 0,
      validCount: 0,
      errorCount: 1,
      games: [
        {
          index: 1,
          rawPgn: '',
          success: false,
          error: 'Game #1: PGN input cannot be empty.',
        },
      ],
    };
  }

  const chunks = splitPgnGames(rawText);
  if (chunks.length === 0) {
    return {
      totalDetected: 0,
      validCount: 0,
      errorCount: 1,
      games: [
        {
          index: 1,
          rawPgn: rawText.trim(),
          success: false,
          error: 'Game #1: No valid PGN games detected.',
        },
      ],
    };
  }

  const games: ParsedMultiPgnGameItem[] = chunks.map((chunk, idx) => {
    const index = idx + 1;
    const parsed = parseSinglePgnChunk(chunk);
    if (!parsed.success) {
      return {
        index,
        rawPgn: chunk,
        success: false,
        error: `Game #${index}: ${parsed.error ?? 'Invalid PGN.'}`,
      };
    }
    return {
      index,
      rawPgn: chunk,
      ...parsed,
    };
  });

  const validCount = games.filter((g) => g.success).length;
  const errorCount = games.length - validCount;

  return {
    totalDetected: games.length,
    validCount,
    errorCount,
    games,
  };
}
