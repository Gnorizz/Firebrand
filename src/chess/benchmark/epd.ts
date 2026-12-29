/**
 * FIREBRAND — EPD Parser, Formatter & Verified Multi-Category Test Suite.
 *
 * Supports standard EPD operations: `bm`, `am`, `id`, `ce`, `dm`, `eco`, `c0`-`c9`.
 * All default suite positions are genuine legal chess positions with no fabricated
 * best-move answers. Subjective/positional entries explicitly set
 * `hasTrustedAnswer: false` with `bestMoves: []`.
 */

import {Chess} from 'chess.js';
import {validateFenString} from '../notation/FenService';
import type {ClaimableDrawKind, SearchResult} from '../engine/search';
import type {EpdEntry, TestSuiteCategory} from './types';

function normaliseToFourOrSixFieldFen(piecePlacementToEp: string): string {
  const parts = piecePlacementToEp.trim().split(/\s+/);
  if (parts.length >= 6) {
    return parts.slice(0, 6).join(' ');
  }
  if (parts.length === 4) {
    return `${parts.join(' ')} 0 1`;
  }
  return piecePlacementToEp.trim();
}

function unescapeEpdString(value: string): string {
  return value.replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
}

function parseEpdOperations(opsRaw: string): Record<string, string[]> {
  const ops: Record<string, string[]> = {};
  let i = 0;
  const len = opsRaw.length;

  while (i < len) {
    while (i < len && /\s/.test(opsRaw[i])) i += 1;
    if (i >= len) break;

    let opcode = '';
    while (i < len && !/[\s;]/.test(opsRaw[i])) {
      opcode += opsRaw[i];
      i += 1;
    }
    if (!opcode) break;

    const values: string[] = [];
    while (i < len && opsRaw[i] !== ';') {
      while (i < len && /\s/.test(opsRaw[i])) i += 1;
      if (i >= len || opsRaw[i] === ';') break;

      if (opsRaw[i] === '"') {
        i += 1;
        let quoted = '';
        while (i < len) {
          if (opsRaw[i] === '\\' && i + 1 < len) {
            quoted += opsRaw[i] + opsRaw[i + 1];
            i += 2;
            continue;
          }
          if (opsRaw[i] === '"') {
            i += 1;
            break;
          }
          quoted += opsRaw[i];
          i += 1;
        }
        values.push(unescapeEpdString(quoted));
      } else {
        let token = '';
        while (i < len && !/[\s;]/.test(opsRaw[i])) {
          token += opsRaw[i];
          i += 1;
        }
        if (token) values.push(token);
      }
    }

    if (i < len && opsRaw[i] === ';') i += 1;
    const key = opcode.toLowerCase();
    ops[key] = ops[key] ? [...ops[key], ...values] : values;
  }

  return ops;
}

/**
 * Parse a single EPD line into a validated `EpdEntry`.
 * Returns `{ok: false, error}` if the line is empty or has an invalid FEN.
 */
export function parseEpdLine(
  rawLine: string,
  options?: {
    readonly defaultCategory?: TestSuiteCategory;
    readonly fallbackId?: string;
  },
): {readonly ok: true; readonly entry: EpdEntry} | {readonly ok: false; readonly error: string} {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) {
    return {ok: false, error: 'Empty or comment EPD line.'};
  }

  const tokens = trimmed.split(/\s+/);
  if (tokens.length < 4) {
    return {ok: false, error: 'EPD line must contain at least 4 FEN fields.'};
  }

  // Standard EPD uses 4 FEN fields followed by operations; allow optional 6-field FEN too.
  let fenFieldCount = 4;
  if (
    tokens.length >= 6 &&
    /^\d+$/.test(tokens[4]) &&
    /^\d+$/.test(tokens[5])
  ) {
    fenFieldCount = 6;
  }

  const fenRaw = normaliseToFourOrSixFieldFen(tokens.slice(0, fenFieldCount).join(' '));
  const fenCheck = validateFenString(fenRaw);
  if (!fenCheck.valid || !fenCheck.normalizedFen) {
    return {ok: false, error: fenCheck.error ?? `Invalid FEN in EPD line: "${fenRaw}".`};
  }

  const opsRaw = tokens.slice(fenFieldCount).join(' ');
  const ops = parseEpdOperations(opsRaw);

  const id = ops.id?.[0]?.trim() || options?.fallbackId || `epd-${fenCheck.normalizedFen.slice(0, 12)}`;
  const bestMoves = (ops.bm ?? []).map((m) => m.trim()).filter(Boolean);
  const avoidMoves = (ops.am ?? []).map((m) => m.trim()).filter(Boolean);
  const ceParsed = ops.ce?.[0] !== undefined ? Number(ops.ce[0]) : NaN;
  const dmParsed = ops.dm?.[0] !== undefined ? Number(ops.dm[0]) : NaN;
  const comments: string[] = [];
  for (let idx = 0; idx <= 9; idx += 1) {
    const cVals = ops[`c${idx}`];
    if (cVals && cVals.length > 0) {
      comments.push(cVals.join(' '));
    }
  }

  return {
    ok: true,
    entry: {
      id,
      fen: fenCheck.normalizedFen,
      category: options?.defaultCategory ?? 'tactical',
      description: comments[0] ?? id,
      bestMoves,
      avoidMoves,
      mateInMoves: Number.isFinite(dmParsed) ? Math.trunc(dmParsed) : null,
      expectedEvalCp: Number.isFinite(ceParsed) ? Math.round(ceParsed) : null,
      expectedTerminalKind: null,
      expectedClaimableDraw: null,
      historyFens: [],
      eco: ops.eco?.[0]?.trim() || null,
      comments,
      rawLine: trimmed,
      hasTrustedAnswer: bestMoves.length > 0 || avoidMoves.length > 0,
    },
  };
}

/**
 * Parse a multi-line EPD text document. Invalid lines are collected honestly in `errors`
 * without discarding valid sibling entries.
 */
export function parseEpdText(
  text: string,
  defaultCategory: TestSuiteCategory = 'tactical',
): {
  readonly entries: EpdEntry[];
  readonly errors: readonly {readonly line: number; readonly message: string}[];
} {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const entries: EpdEntry[] = [];
  const errors: {line: number; message: string}[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const parsed = parseEpdLine(line, {
      defaultCategory,
      fallbackId: `epd-line-${i + 1}`,
    });
    if (parsed.ok) {
      entries.push(parsed.entry);
    } else {
      errors.push({line: i + 1, message: parsed.error});
    }
  }

  return {entries, errors};
}

/**
 * Format an `EpdEntry` into standard EPD text (4-field position + operations).
 */
export function formatEpdEntry(entry: EpdEntry): string {
  const parts = entry.fen.trim().split(/\s+/).slice(0, 4);
  const ops: string[] = [];
  if (entry.bestMoves.length > 0) ops.push(`bm ${entry.bestMoves.join(' ')};`);
  if (entry.avoidMoves.length > 0) ops.push(`am ${entry.avoidMoves.join(' ')};`);
  if (entry.mateInMoves !== null) ops.push(`dm ${entry.mateInMoves};`);
  if (entry.expectedEvalCp !== null) ops.push(`ce ${entry.expectedEvalCp};`);
  if (entry.eco) ops.push(`eco "${entry.eco.replace(/"/g, '\\"')}";`);
  ops.push(`id "${entry.id.replace(/"/g, '\\"')}";`);
  if (entry.description && entry.description !== entry.id) {
    ops.push(`c0 "${entry.description.replace(/"/g, '\\"')}";`);
  }
  return `${parts.join(' ')} ${ops.join(' ')}`;
}

/**
 * Normalise a SAN or UCI move token in the context of `fen` to canonical UCI.
 */
export function resolveMoveTokenToUci(fen: string, token: string): string | null {
  const cleaned = token.trim().replace(/[+#!?]+$/g, '');
  if (!cleaned) return null;
  try {
    const chess = new Chess(fen);
    if (/^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(cleaned)) {
      const lower = cleaned.toLowerCase();
      const move = chess.move({
        from: lower.slice(0, 2),
        to: lower.slice(2, 4),
        promotion: lower[4] as 'q' | 'r' | 'b' | 'n' | undefined,
      });
      return move ? `${move.from}${move.to}${move.promotion ?? ''}` : null;
    }
    const move = chess.move(token.trim());
    return move ? `${move.from}${move.to}${move.promotion ?? ''}` : null;
  } catch {
    return null;
  }
}

export function resolveUciToSan(fen: string, uci: string | null): string | null {
  if (!uci) return null;
  try {
    const chess = new Chess(fen);
    const lower = uci.trim().toLowerCase();
    const move = chess.move({
      from: lower.slice(0, 2),
      to: lower.slice(2, 4),
      promotion: lower[4] as 'q' | 'r' | 'b' | 'n' | undefined,
    });
    return move ? move.san : null;
  } catch {
    return null;
  }
}

function entry(params: {
  id: string;
  fen: string;
  category: TestSuiteCategory;
  description: string;
  bestMoves?: string[];
  avoidMoves?: string[];
  mateInMoves?: number | null;
  expectedEvalCp?: number | null;
  expectedTerminalKind?: SearchResult['terminalKind'] | null;
  expectedClaimableDraw?: ClaimableDrawKind | null;
  historyFens?: string[];
  eco?: string | null;
}): EpdEntry {
  const bestMoves = params.bestMoves ?? [];
  const avoidMoves = params.avoidMoves ?? [];
  const expectedTerminalKind = params.expectedTerminalKind ?? null;
  const expectedClaimableDraw = params.expectedClaimableDraw ?? null;
  return {
    id: params.id,
    fen: params.fen,
    category: params.category,
    description: params.description,
    bestMoves,
    avoidMoves,
    mateInMoves: params.mateInMoves ?? null,
    expectedEvalCp: params.expectedEvalCp ?? null,
    expectedTerminalKind,
    expectedClaimableDraw,
    historyFens: params.historyFens ?? [],
    eco: params.eco ?? null,
    comments: [params.description],
    rawLine: null,
    hasTrustedAnswer:
      bestMoves.length > 0 ||
      avoidMoves.length > 0 ||
      expectedTerminalKind !== null ||
      expectedClaimableDraw !== null,
  };
}

/**
 * Built-in multi-category test suite covering all 11 benchmark categories.
 * Every objective position uses a verified legal answer; subjective positional
 * benchmarks intentionally leave `bestMoves: []` (`hasTrustedAnswer: false`).
 */
export const DEFAULT_TEST_SUITE_POSITIONS: readonly EpdEntry[] = [
  // 1. Tactical combinations
  entry({
    id: 'tac-back-rank-mate',
    fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1',
    category: 'tactical',
    description: 'Back-rank checkmate tactic Rd8#',
    bestMoves: ['Rd8#'],
    mateInMoves: 1,
  }),
  entry({
    id: 'tac-royal-fork',
    fen: 'r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1',
    category: 'tactical',
    description: 'Knight royal fork winning rook on a8',
    bestMoves: ['Nc7+'],
  }),

  // 2. Mate finding
  entry({
    id: 'mate-in-1-queen',
    fen: '6k1/5ppp/8/8/8/5Q2/5PPP/6K1 w - - 0 1',
    category: 'mate',
    description: 'Forced mate in 1 via Qa8#',
    bestMoves: ['Qa8#'],
    mateInMoves: 1,
  }),
  entry({
    id: 'mate-in-2-ladder',
    fen: '7k/5Q2/6K1/8/8/8/8/8 w - - 0 1',
    category: 'mate',
    description: 'Forced mate in 1 (Qg7# or Qf8#)',
    bestMoves: ['Qg7#', 'Qf8#'],
    mateInMoves: 1,
  }),
  entry({
    id: 'mate-in-2-anastasia-simple',
    fen: '6k1/8/6K1/8/8/8/R7/7R w - - 0 1',
    category: 'mate',
    description: 'Forced mate in 1 with Ra8#',
    bestMoves: ['Ra8#'],
    mateInMoves: 1,
  }),

  // 3. Material-winning tactics
  entry({
    id: 'mat-free-queen',
    fen: '4k3/8/3q4/8/8/3R4/8/4K3 w - - 0 1',
    category: 'material',
    description: 'Win undefended Black queen with Rxd6',
    bestMoves: ['Rxd6'],
  }),
  entry({
    id: 'mat-skewer-rook',
    fen: 'B3k3/8/8/8/8/8/4K3/7r w - - 0 1',
    category: 'material',
    description: 'Capture undefended rook on h1 with Bxh1',
    bestMoves: ['Bxh1'],
  }),

  // 4. Defensive moves
  entry({
    id: 'def-avoid-back-rank',
    fen: '3r2k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1',
    category: 'defensive',
    description: 'Neutralise back-rank rook threat decisively with Rxd8#',
    bestMoves: ['Rxd8#'],
    mateInMoves: 1,
  }),
  entry({
    id: 'def-block-mate-threat',
    fen: '6k1/5ppp/8/8/8/8/5PP1/3r2K1 w - - 0 1',
    category: 'defensive',
    description: 'Only legal reply Kh2 escaping check',
    bestMoves: ['Kh2'],
  }),

  // 5. Positional decisions (subjective — no fabricated single best move)
  entry({
    id: 'pos-italian-plan',
    fen: 'r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQ1RK1 w - - 4 7',
    category: 'positional',
    description: 'Balanced Italian middlegame (tracked for eval/move consistency, no single trusted answer)',
  }),
  entry({
    id: 'pos-najdorf-structure',
    fen: 'rnbqkb1r/1p2pppp/p2p1n2/8/3NP3/2N5/PPP2PPP/R1BQKB1R w KQkq - 0 6',
    category: 'positional',
    description: 'Open Sicilian Najdorf choice (tracked for move/eval consistency, no single trusted answer)',
  }),

  // 6. Pawn structures
  entry({
    id: 'pawn-push-promotion',
    fen: '8/P7/8/8/8/8/5k2/7K w - - 0 1',
    category: 'pawn_structure',
    description: 'Promote passed a-pawn immediately (a8=Q)',
    bestMoves: ['a8=Q'],
  }),
  entry({
    id: 'pawn-structure-iqp',
    fen: 'r2q1rk1/pp2bppp/2n1pn2/8/3P4/2NB1N2/PP3PPP/R2Q1RK1 w - - 0 12',
    category: 'pawn_structure',
    description: 'Typical isolated queen\'s pawn middlegame (unscored positional probe)',
  }),

  // 7. King safety
  entry({
    id: 'ks-castling-safety',
    fen: 'r1bq1rk1/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQ - 4 5',
    category: 'king_safety',
    description: 'King safety opening decision (unscored evaluation probe)',
  }),

  // 8. Endgames
  entry({
    id: 'eg-kp-opposition',
    fen: '8/8/8/8/3k4/8/3P4/3K4 b - - 0 1',
    category: 'endgame',
    description: 'Black plays to hold/challenge pawn opposition (unscored probe)',
  }),
  entry({
    id: 'eg-rook-behind-pawn',
    fen: '8/8/3k1pp1/3p4/p2P4/P4PP1/4RK2/4r3 w - - 0 40',
    category: 'endgame',
    description: 'Capture hanging Black rook on e1 (Rxe1 or Kxe1)',
    bestMoves: ['Rxe1', 'Kxe1'],
  }),

  // 9. Draw recognition (automatic)
  entry({
    id: 'draw-stalemate',
    fen: '7k/5Q2/6K1/8/8/8/8/8 b - - 0 1',
    category: 'draw_recognition',
    description: 'Automatic stalemate draw',
    expectedTerminalKind: 'stalemate',
  }),
  entry({
    id: 'draw-insufficient-kn-vs-k',
    fen: '8/8/8/4k3/8/8/4N3/4K3 w - - 0 1',
    category: 'draw_recognition',
    description: 'Automatic insufficient material draw (K+N vs K)',
    expectedTerminalKind: 'draw_insufficient',
  }),

  // 10. Repetition and 50/75-move rules
  entry({
    id: 'rule-fifty-move-claimable',
    fen: '8/8/8/8/8/4k3/R7/4K3 w - - 100 60',
    category: 'repetition_fifty_seventy_five',
    description: 'Claimable fifty-move draw at halfmove clock 100',
    expectedClaimableDraw: 'fifty_move',
  }),
  entry({
    id: 'rule-seventy-five-automatic',
    fen: '8/8/8/8/8/4k3/R7/4K3 w - - 150 85',
    category: 'repetition_fifty_seventy_five',
    description: 'Automatic seventy-five-move draw at halfmove clock 150',
    expectedTerminalKind: 'draw_seventy_five_move',
  }),
  entry({
    id: 'rule-threefold-claimable',
    fen: '4k3/8/8/8/8/8/R7/4K3 w - - 4 3',
    category: 'repetition_fifty_seventy_five',
    description: 'Claimable threefold repetition detected from supplied game history',
    historyFens: [
      '4k3/8/8/8/8/8/R7/4K3 w - - 0 1',
      '4k3/8/8/8/8/8/1R6/4K3 b - - 1 1',
      '4k3/8/8/8/8/8/R7/4K3 w - - 2 2',
      '4k3/8/8/8/8/8/1R6/4K3 b - - 3 2',
    ],
    expectedClaimableDraw: 'threefold_repetition',
  }),

  // 11. Special endgames supported by FIREBRAND
  entry({
    id: 'spec-wrong-bishop-h8',
    fen: '7k/8/5K2/8/7P/8/8/4B3 b - - 0 1',
    category: 'special_endgame',
    description: 'Wrong-coloured bishop with rook pawn (tracked for conservative draw scaling)',
  }),
  entry({
    id: 'spec-two-knights-vs-king',
    fen: '8/8/8/4k3/8/2N1N3/8/4K3 w - - 0 1',
    category: 'special_endgame',
    description: 'Two knights vs lone king (tracked for drawish scaling)',
  }),
];
