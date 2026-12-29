/**
 * FIREBRAND — Teacher Evaluation Acquisition, External Import & Quality Control (Phase F).
 *
 * Strictly reuses FIREBRAND's existing `UciEngineAdapter`, `optionManager`, and
 * `FirebrandCore` for:
 * 1. Live or protocol-backed UCI teacher engine evaluations (prioritising Stockfish).
 * 2. Importing genuinely documented external evaluation datasets (e.g. Lichess JSONL evals).
 * 3. Validating PV legality, engine options, depth/nodes, score bounds, conflicts,
 *    and duplicate evaluations while keeping teacher labels separate from PGN evals
 *    and never mislabelling FIREBRAND itself as an external teacher.
 */

import type {UciEngineAdapter} from '../arena/uci/uciAdapter';
import type {UciOptionValue} from '../engineManager/engineManagerTypes';
import {validatePersistedOptionMap} from '../engineManager/optionManager';
import {FirebrandCore} from '../engine/core/FirebrandCore';
import type {EnginePosition} from '../engine/core/position';
import {CoreColor} from '../engine/core/types';
import {
  computeZobristKey,
  getEffectiveEnPassantFile,
  zobristKeyToHex,
} from '../engine/search/zobrist';
import {resolveUciMove} from './san';
import {StreamingSha256} from './sha256';
import {
  areWhiteScoresConflicting,
  normaliseScoreToWhitePerspective,
  parseTeacherScoreFromUci,
} from './teacherScore';
import {
  DATASET_TEACHER_EVAL_SCHEMA_VERSION,
  type DatasetSourceRecord,
  type ExtractedPositionRecord,
  type ScorePerspective,
  type TeacherEngineMetadata,
  type TeacherEvaluationCheckpoint,
  type TeacherEvaluationProgress,
  type TeacherEvaluationRecord,
  type TeacherQualityAssessment,
  type TeacherQualityFilterConfig,
  type TeacherQualityStatus,
  type TeacherRawScore,
  type TeacherSearchLimits,
} from './types';

/**
 * Derive unambiguous 4-field canonical FEN key (placement, active color, castling,
 * effective en-passant square only when legally capturable by pawn) plus 6-field
 * FEN and FIREBRAND 64-bit Zobrist hex key.
 */
export function resolveCanonicalPositionIdentity(rawFen: string): {
  readonly canonicalFen: string;
  readonly canonicalPositionKey: string;
  readonly firebrandPositionKey: string;
  readonly sideToMove: 'w' | 'b';
  readonly legalMoveCount: number;
  readonly isInCheck: boolean;
} {
  const core = FirebrandCore.fromFen(rawFen, {strict: true});
  const canonicalFen = core.toFen();
  const fields = canonicalFen.split(/\s+/);
  const snap = core.snapshot();
  const epFile = getEffectiveEnPassantFile(snap as unknown as EnginePosition);
  const canonicalEp = epFile >= 0 ? (fields[3] ?? '-') : '-';
  const zHex = zobristKeyToHex(computeZobristKey(snap as unknown as EnginePosition));
  const canonicalPositionKey = `${fields[0]} ${fields[1]} ${fields[2]} ${canonicalEp}`;
  return {
    canonicalFen,
    canonicalPositionKey,
    firebrandPositionKey: zHex,
    sideToMove: core.getSideToMove() === CoreColor.White ? 'w' : 'b',
    legalMoveCount: core.getLegalMoves().length,
    isInCheck: core.isInCheck(),
  };
}

/**
 * Validate every move in a UCI principal variation sequentially from `fen`
 * using `FirebrandCore`, returning canonical SAN equivalents.
 */
export function validateAndConvertPvToSan(
  fen: string,
  pvUci: readonly string[],
):
  | {readonly ok: true; readonly pvUci: readonly string[]; readonly pvSan: readonly string[]}
  | {readonly ok: false; readonly error: string; readonly validPrefixSan: readonly string[]} {
  let core: FirebrandCore;
  try {
    core = FirebrandCore.fromFen(fen, {strict: true});
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid FEN for PV verification.',
      validPrefixSan: [],
    };
  }

  const normalizedUci: string[] = [];
  const pvSan: string[] = [];

  for (let i = 0; i < pvUci.length; i += 1) {
    const rawMove = pvUci[i];
    if (core.getLegalMoves().length === 0) {
      return {
        ok: false,
        error: `PV move #${i + 1} ("${rawMove}") follows a terminal checkmate or stalemate position.`,
        validPrefixSan: pvSan,
      };
    }
    const resolved = resolveUciMove(core, rawMove);
    if (!resolved.ok || !resolved.move || !resolved.canonicalSan) {
      return {
        ok: false,
        error: `PV move #${i + 1} ("${rawMove}") is illegal: ${resolved.error ?? 'unknown error'}`,
        validPrefixSan: pvSan,
      };
    }
    core.makeMove(resolved.move.encoded);
    normalizedUci.push(resolved.move.uci);
    pvSan.push(resolved.canonicalSan);
  }

  return {
    ok: true,
    pvUci: normalizedUci,
    pvSan,
  };
}

export function assertValidExternalTeacherMetadata(engine: {
  readonly engineId?: string;
  readonly engineName: string;
}): void {
  const idLower = (engine.engineId ?? '').trim().toLowerCase();
  const nameLower = engine.engineName.trim().toLowerCase();
  if (
    idLower === 'firebrand' ||
    idLower.startsWith('firebrand-') ||
    /\bfirebrand\b/.test(nameLower)
  ) {
    throw new Error(
      'Forbidden teacher substitution: FIREBRAND cannot be labelled as an external teacher engine.',
    );
  }
}

function buildEvaluationId(parts: {
  readonly origin: string;
  readonly positionId: string;
  readonly engineName: string;
  readonly depth: number;
  readonly timestampOrTag: string;
  readonly attempt: number;
}): string {
  const digest = new StreamingSha256()
    .updateUtf8(
      `${parts.origin}|${parts.positionId}|${parts.engineName}|${parts.depth}|${parts.attempt}|${parts.timestampOrTag}`,
    )
    .digestHex()
    .slice(0, 16);
  return `eval_${digest}`;
}

export interface AcquireTeacherEvaluationsOptions {
  readonly positions: readonly ExtractedPositionRecord[];
  readonly adapter: UciEngineAdapter;
  readonly engineFamily?: TeacherEngineMetadata['engineFamily'];
  readonly binaryOrAssetSha256?: string;
  readonly requestedOptions?: Readonly<Record<string, UciOptionValue>>;
  readonly strictOptionValidation?: boolean;
  readonly searchLimits: TeacherSearchLimits;
  readonly maxAttempts?: number;
  readonly clearHashBetweenPositions?: boolean;
  readonly runId?: string;
  readonly resumeFromCheckpoint?: TeacherEvaluationCheckpoint;
  readonly checkpointInterval?: number;
  readonly signal?: AbortSignal;
  readonly onEvaluation?: (record: TeacherEvaluationRecord) => void | Promise<void>;
  readonly onProgress?: (progress: TeacherEvaluationProgress) => void;
  readonly onCheckpoint?: (checkpoint: TeacherEvaluationCheckpoint) => void | Promise<void>;
}

export interface AcquireTeacherEvaluationsResult {
  readonly status: 'completed' | 'cancelled' | 'failed';
  readonly engineMetadata: TeacherEngineMetadata;
  readonly records: readonly TeacherEvaluationRecord[];
  readonly validCount: number;
  readonly failedCount: number;
  readonly skippedFromCheckpoint: number;
  readonly rejectedRequestedOptions: readonly {readonly name: string; readonly reason: string}[];
  readonly checkpoint: TeacherEvaluationCheckpoint;
  readonly elapsedMs: number;
  readonly failureReason?: string;
}

export async function acquireTeacherEvaluations(
  options: AcquireTeacherEvaluationsOptions,
): Promise<AcquireTeacherEvaluationsResult> {
  const startedAt = Date.now();
  const runId = options.runId ?? `teacher-${startedAt.toString(36)}`;
  const maxAttempts = Math.max(1, options.maxAttempts ?? 1);
  const checkpointInterval = Math.max(1, options.checkpointInterval ?? 25);
  const strictOptions = options.strictOptionValidation ?? true;

  assertValidExternalTeacherMetadata({
    engineId: options.adapter.identity.id,
    engineName: options.adapter.identity.name,
  });

  if (options.searchLimits.mode === 'fixed_depth' && !options.adapter.capabilities.maxDepth) {
    throw new Error(
      `Teacher engine "${options.adapter.identity.name}" does not declare fixed-depth search support.`,
    );
  }
  if (options.searchLimits.mode === 'fixed_nodes' && !options.adapter.capabilities.maxNodes) {
    throw new Error(
      `Teacher engine "${options.adapter.identity.name}" does not declare fixed-node search support.`,
    );
  }
  if (options.searchLimits.mode === 'fixed_time' && !options.adapter.capabilities.maxTimeMs) {
    throw new Error(
      `Teacher engine "${options.adapter.identity.name}" does not declare fixed-time search support.`,
    );
  }

  options.onProgress?.({
    phase: 'initializing',
    totalPositions: options.positions.length,
    completedPositions: 0,
    validEvaluations: 0,
    failedEvaluations: 0,
    skippedFromCheckpoint: 0,
    elapsedMs: 0,
  });

  await options.adapter.initialize();
  assertValidExternalTeacherMetadata({
    engineId: options.adapter.identity.id,
    engineName: options.adapter.identity.name,
  });

  const discoveredOptions = options.adapter.getDiscoveredOptions();
  const requested = options.requestedOptions ?? {};
  const {validOptions, rejected} = validatePersistedOptionMap(discoveredOptions, requested);

  if (strictOptions && rejected.length > 0) {
    throw new Error(
      `Teacher engine option validation failed: ${rejected.map((r) => `${r.name}: ${r.reason}`).join('; ')}`,
    );
  }

  for (const [optName, optValue] of Object.entries(validOptions)) {
    options.adapter.setOption(optName, optValue);
  }
  if (Object.keys(validOptions).length > 0) {
    await options.adapter.waitForReady();
  }

  const engineMetadata: TeacherEngineMetadata = {
    engineId: options.adapter.identity.id,
    engineName: options.adapter.identity.name,
    engineAuthor: options.adapter.identity.author,
    engineVersion: options.adapter.identity.version,
    engineFamily: options.engineFamily ?? 'custom_uci',
    binaryOrAssetSha256: options.binaryOrAssetSha256,
    configuredOptions: {...validOptions},
    declaredOptionsCount: discoveredOptions.length,
  };

  const completedSet = new Set<string>(
    options.resumeFromCheckpoint?.completedPositionIds ?? [],
  );
  let validCount = options.resumeFromCheckpoint?.validCount ?? 0;
  let failedCount = options.resumeFromCheckpoint?.failedCount ?? 0;
  let skippedFromCheckpoint = 0;

  const records: TeacherEvaluationRecord[] = [];
  let status: AcquireTeacherEvaluationsResult['status'] = 'completed';
  let failureReason: string | undefined;

  const buildCheckpoint = (nextIdx: number): TeacherEvaluationCheckpoint => ({
    schemaVersion: 1,
    runId,
    engineName: engineMetadata.engineName,
    searchLimits: options.searchLimits,
    nextPositionIndex: nextIdx,
    completedPositionIds: Array.from(completedSet),
    validCount,
    failedCount,
    updatedAt: new Date().toISOString(),
  });

  let processedInSession = 0;
  let lastIndex = 0;

  const abortListener = () => {
    void options.adapter.stop().catch(() => undefined);
  };
  options.signal?.addEventListener('abort', abortListener, {once: true});

  try {
    for (let idx = 0; idx < options.positions.length; idx += 1) {
      lastIndex = idx;
      if (options.signal?.aborted) {
        status = 'cancelled';
        failureReason = 'Teacher evaluation run aborted by caller.';
        break;
      }

      const pos = options.positions[idx];
      if (completedSet.has(pos.positionId)) {
        skippedFromCheckpoint += 1;
        continue;
      }

      if (options.clearHashBetweenPositions) {
        await options.adapter.notifyNewGame(pos.canonicalFen);
      }

      let resolvedIdentity: ReturnType<typeof resolveCanonicalPositionIdentity> | null = null;
      let identityError: string | null = null;
      try {
        resolvedIdentity = resolveCanonicalPositionIdentity(pos.canonicalFen);
      } catch (err) {
        identityError = err instanceof Error ? err.message : 'Invalid position FEN.';
      }

      if (!resolvedIdentity || resolvedIdentity.legalMoveCount === 0) {
        const evalRecord: TeacherEvaluationRecord = {
          schemaVersion: DATASET_TEACHER_EVAL_SCHEMA_VERSION,
          evaluationId: buildEvaluationId({
            origin: 'acquired_uci_engine',
            positionId: pos.positionId,
            engineName: engineMetadata.engineName,
            depth: 0,
            timestampOrTag: new Date().toISOString(),
            attempt: 1,
          }),
          origin: 'acquired_uci_engine',
          datasetPositionId: pos.positionId,
          canonicalFen: pos.canonicalFen,
          canonicalPositionKey:
            resolvedIdentity?.canonicalPositionKey ??
            pos.canonicalFen.split(/\s+/).slice(0, 4).join(' '),
          firebrandPositionKey: resolvedIdentity?.firebrandPositionKey ?? pos.firebrandPositionKey,
          sideToMove: resolvedIdentity?.sideToMove ?? pos.sideToMove,
          engine: engineMetadata,
          searchLimits: options.searchLimits,
          depth: 0,
          pvUci: [],
          pvSan: [],
          evaluatedAt: new Date().toISOString(),
          sourceId: pos.sourceId,
          sourceGameId: pos.gameId,
          licenceClass: pos.licenceClass,
          spdxLicence: pos.spdxLicence,
          attributionRequired: pos.attributionRequired,
          attributionNotice: pos.attributionNotice,
          shareAlikeRequired: pos.shareAlikeRequired,
          commercialUseAllowed: pos.commercialUseAllowed,
          originalPgnEvalComment: undefined,
          status: 'unavailable',
          diagnostics: [
            identityError ??
              'Terminal position (zero legal moves) cannot be meaningfully evaluated via UCI search.',
          ],
          attemptNumber: 1,
        };
        failedCount += 1;
        records.push(evalRecord);
        await options.onEvaluation?.(evalRecord);
        completedSet.add(pos.positionId);
        processedInSession += 1;
        continue;
      }

      let finalRecord: TeacherEvaluationRecord | null = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (options.signal?.aborted) {
          status = 'cancelled';
          failureReason = 'Teacher evaluation run aborted by caller.';
          break;
        }

        const reqId = `${runId}:${pos.positionId}:a${attempt}`;
        const res = await options.adapter.search({
          requestId: reqId,
          startingFen: resolvedIdentity.canonicalFen,
          currentFen: resolvedIdentity.canonicalFen,
          movesUci: [],
          historyFens: [resolvedIdentity.canonicalFen],
          config: {
            maxDepth:
              options.searchLimits.mode === 'fixed_depth'
                ? options.searchLimits.depth
                : undefined,
            maxNodes:
              options.searchLimits.mode === 'fixed_nodes'
                ? options.searchLimits.nodes
                : undefined,
            maxTimeMs:
              options.searchLimits.mode === 'fixed_time'
                ? options.searchLimits.timeMs
                : options.searchLimits.timeMs,
          },
        });

        const evaluatedAt = new Date().toISOString();

        if (!res.ok) {
          const failureStatus: TeacherEvaluationRecord['status'] =
            res.failureKind === 'timeout'
              ? 'timeout'
              : res.failureKind === 'cancelled'
                ? 'cancelled'
                : 'failed';
          finalRecord = {
            schemaVersion: DATASET_TEACHER_EVAL_SCHEMA_VERSION,
            evaluationId: buildEvaluationId({
              origin: 'acquired_uci_engine',
              positionId: pos.positionId,
              engineName: engineMetadata.engineName,
              depth: 0,
              timestampOrTag: evaluatedAt,
              attempt,
            }),
            origin: 'acquired_uci_engine',
            datasetPositionId: pos.positionId,
            canonicalFen: resolvedIdentity.canonicalFen,
            canonicalPositionKey: resolvedIdentity.canonicalPositionKey,
            firebrandPositionKey: resolvedIdentity.firebrandPositionKey,
            sideToMove: resolvedIdentity.sideToMove,
            engine: engineMetadata,
            searchLimits: options.searchLimits,
            depth: 0,
            pvUci: [],
            pvSan: [],
            evaluatedAt,
            sourceId: pos.sourceId,
            sourceGameId: pos.gameId,
            licenceClass: pos.licenceClass,
            spdxLicence: pos.spdxLicence,
            attributionRequired: pos.attributionRequired,
            attributionNotice: pos.attributionNotice,
            shareAlikeRequired: pos.shareAlikeRequired,
            commercialUseAllowed: pos.commercialUseAllowed,
            status: failureStatus,
            diagnostics: [res.errorMessage],
            attemptNumber: attempt,
          };
          if (res.failureKind === 'cancelled') {
            status = 'cancelled';
            failureReason = res.errorMessage;
            break;
          }
          continue;
        }

        const tel = res.telemetry;
        const parsedRaw = parseTeacherScoreFromUci(tel.score, 'side_to_move');
        if (!parsedRaw.ok) {
          finalRecord = {
            schemaVersion: DATASET_TEACHER_EVAL_SCHEMA_VERSION,
            evaluationId: buildEvaluationId({
              origin: 'acquired_uci_engine',
              positionId: pos.positionId,
              engineName: engineMetadata.engineName,
              depth: tel.depth,
              timestampOrTag: evaluatedAt,
              attempt,
            }),
            origin: 'acquired_uci_engine',
            datasetPositionId: pos.positionId,
            canonicalFen: resolvedIdentity.canonicalFen,
            canonicalPositionKey: resolvedIdentity.canonicalPositionKey,
            firebrandPositionKey: resolvedIdentity.firebrandPositionKey,
            sideToMove: resolvedIdentity.sideToMove,
            engine: engineMetadata,
            searchLimits: options.searchLimits,
            depth: tel.depth,
            selectiveDepth: tel.selectiveDepth,
            nodes: tel.nodes > 0 ? tel.nodes : undefined,
            timeMs: tel.elapsedMs,
            nodesPerSecond: tel.nodesPerSecond > 0 ? tel.nodesPerSecond : undefined,
            pvUci: tel.pvUci,
            pvSan: [],
            evaluatedAt,
            sourceId: pos.sourceId,
            sourceGameId: pos.gameId,
            licenceClass: pos.licenceClass,
            spdxLicence: pos.spdxLicence,
            attributionRequired: pos.attributionRequired,
            attributionNotice: pos.attributionNotice,
            shareAlikeRequired: pos.shareAlikeRequired,
            commercialUseAllowed: pos.commercialUseAllowed,
            status: 'invalid_score',
            diagnostics: [parsedRaw.error],
            attemptNumber: attempt,
          };
          continue;
        }

        const normalised = normaliseScoreToWhitePerspective(
          parsedRaw.raw,
          resolvedIdentity.sideToMove,
        );
        if (!normalised.ok) {
          finalRecord = {
            schemaVersion: DATASET_TEACHER_EVAL_SCHEMA_VERSION,
            evaluationId: buildEvaluationId({
              origin: 'acquired_uci_engine',
              positionId: pos.positionId,
              engineName: engineMetadata.engineName,
              depth: tel.depth,
              timestampOrTag: evaluatedAt,
              attempt,
            }),
            origin: 'acquired_uci_engine',
            datasetPositionId: pos.positionId,
            canonicalFen: resolvedIdentity.canonicalFen,
            canonicalPositionKey: resolvedIdentity.canonicalPositionKey,
            firebrandPositionKey: resolvedIdentity.firebrandPositionKey,
            sideToMove: resolvedIdentity.sideToMove,
            engine: engineMetadata,
            searchLimits: options.searchLimits,
            depth: tel.depth,
            selectiveDepth: tel.selectiveDepth,
            nodes: tel.nodes > 0 ? tel.nodes : undefined,
            timeMs: tel.elapsedMs,
            nodesPerSecond: tel.nodesPerSecond > 0 ? tel.nodesPerSecond : undefined,
            rawScore: parsedRaw.raw,
            pvUci: tel.pvUci,
            pvSan: [],
            evaluatedAt,
            sourceId: pos.sourceId,
            sourceGameId: pos.gameId,
            licenceClass: pos.licenceClass,
            spdxLicence: pos.spdxLicence,
            attributionRequired: pos.attributionRequired,
            attributionNotice: pos.attributionNotice,
            shareAlikeRequired: pos.shareAlikeRequired,
            commercialUseAllowed: pos.commercialUseAllowed,
            status: 'invalid_score',
            diagnostics: [normalised.error],
            attemptNumber: attempt,
          };
          continue;
        }

        const pvUci = tel.pvUci.length > 0 ? tel.pvUci : res.bestMoveUci ? [res.bestMoveUci] : [];
        const pvCheck = validateAndConvertPvToSan(resolvedIdentity.canonicalFen, pvUci);

        finalRecord = {
          schemaVersion: DATASET_TEACHER_EVAL_SCHEMA_VERSION,
          evaluationId: buildEvaluationId({
            origin: 'acquired_uci_engine',
            positionId: pos.positionId,
            engineName: engineMetadata.engineName,
            depth: tel.depth,
            timestampOrTag: evaluatedAt,
            attempt,
          }),
          origin: 'acquired_uci_engine',
          datasetPositionId: pos.positionId,
          canonicalFen: resolvedIdentity.canonicalFen,
          canonicalPositionKey: resolvedIdentity.canonicalPositionKey,
          firebrandPositionKey: resolvedIdentity.firebrandPositionKey,
          sideToMove: resolvedIdentity.sideToMove,
          engine: engineMetadata,
          searchLimits: options.searchLimits,
          depth: tel.depth,
          selectiveDepth: tel.selectiveDepth,
          nodes: tel.nodes > 0 ? tel.nodes : undefined,
          timeMs: tel.elapsedMs,
          nodesPerSecond: tel.nodesPerSecond > 0 ? tel.nodesPerSecond : undefined,
          rawScore: parsedRaw.raw,
          whiteScore: normalised.whiteScore,
          pvUci: pvCheck.ok ? pvCheck.pvUci : pvUci,
          pvSan: pvCheck.ok ? pvCheck.pvSan : pvCheck.validPrefixSan,
          evaluatedAt,
          sourceId: pos.sourceId,
          sourceGameId: pos.gameId,
          licenceClass: pos.licenceClass,
          spdxLicence: pos.spdxLicence,
          attributionRequired: pos.attributionRequired,
          attributionNotice: pos.attributionNotice,
          shareAlikeRequired: pos.shareAlikeRequired,
          commercialUseAllowed: pos.commercialUseAllowed,
          status: pvCheck.ok ? 'valid' : 'invalid_pv',
          diagnostics: pvCheck.ok ? [] : [pvCheck.error],
          attemptNumber: attempt,
        };
        if (pvCheck.ok) {
          break;
        }
      }

      if (status === 'cancelled') {
        if (finalRecord) {
          records.push(finalRecord);
          failedCount += 1;
          await options.onEvaluation?.(finalRecord);
        }
        break;
      }

      if (finalRecord) {
        if (finalRecord.status === 'valid') {
          validCount += 1;
        } else {
          failedCount += 1;
        }
        records.push(finalRecord);
        await options.onEvaluation?.(finalRecord);
        completedSet.add(pos.positionId);
        processedInSession += 1;
      }

      options.onProgress?.({
        phase: 'evaluating',
        totalPositions: options.positions.length,
        completedPositions: completedSet.size,
        validEvaluations: validCount,
        failedEvaluations: failedCount,
        skippedFromCheckpoint,
        elapsedMs: Date.now() - startedAt,
        currentPositionId: pos.positionId,
      });

      if (processedInSession % checkpointInterval === 0) {
        await options.onCheckpoint?.(buildCheckpoint(idx + 1));
      }
    }
  } finally {
    options.signal?.removeEventListener('abort', abortListener);
  }

  const finalCheckpoint = buildCheckpoint(
    status === 'completed' ? options.positions.length : lastIndex,
  );
  await options.onCheckpoint?.(finalCheckpoint);

  options.onProgress?.({
    phase: status === 'cancelled' ? 'cancelled' : 'completed',
    totalPositions: options.positions.length,
    completedPositions: completedSet.size,
    validEvaluations: validCount,
    failedEvaluations: failedCount,
    skippedFromCheckpoint,
    elapsedMs: Date.now() - startedAt,
  });

  return {
    status,
    engineMetadata,
    records,
    validCount,
    failedCount,
    skippedFromCheckpoint,
    rejectedRequestedOptions: rejected,
    checkpoint: finalCheckpoint,
    elapsedMs: Date.now() - startedAt,
    failureReason,
  };
}

// ---------------------------------------------------------------------------
// External Evaluation Annotation Import (Phase F5 — e.g., Lichess JSONL evals)
// ---------------------------------------------------------------------------

export interface ImportExternalEvalInput {
  readonly fen: string;
  readonly datasetPositionId?: string;
  readonly engineName: string;
  readonly engineVersion?: string;
  readonly depth: number;
  readonly nodes?: number;
  readonly timeMs?: number;
  readonly cp?: number;
  readonly mate?: number;
  readonly perspective: ScorePerspective;
  readonly pvUci: readonly string[];
  readonly evaluatedAt?: string;
  readonly originalPgnEvalComment?: string;
}

/**
 * Parse a Lichess `lichess_db_eval.jsonl` object row into normalised
 * `ImportExternalEvalInput` items (picking the deepest verified eval entry).
 * Note: Lichess evaluations (`https://database.lichess.org/#evals`) are published
 * in **White's perspective**.
 */
export function parseLichessEvalJsonlRow(
  row: Record<string, unknown>,
  options?: {
    readonly engineName?: string;
    readonly engineVersion?: string;
    readonly evaluatedAt?: string;
  },
): ImportExternalEvalInput[] {
  if (typeof row.fen !== 'string' || !Array.isArray(row.evals) || row.evals.length === 0) {
    return [];
  }

  const out: ImportExternalEvalInput[] = [];
  for (const ev of row.evals) {
    if (!ev || typeof ev !== 'object') continue;
    const evObj = ev as Record<string, unknown>;
    const depth = typeof evObj.depth === 'number' ? evObj.depth : Number.NaN;
    const knodes = typeof evObj.knodes === 'number' ? evObj.knodes : undefined;
    const pvs = Array.isArray(evObj.pvs) ? evObj.pvs : [];
    const primaryPv = pvs[0];
    if (!primaryPv || typeof primaryPv !== 'object') continue;
    const pvObj = primaryPv as Record<string, unknown>;
    const line = typeof pvObj.line === 'string' ? pvObj.line.trim().split(/\s+/).filter(Boolean) : [];
    const cp = typeof pvObj.cp === 'number' ? pvObj.cp : undefined;
    const mate = typeof pvObj.mate === 'number' ? pvObj.mate : undefined;

    out.push({
      fen: row.fen,
      engineName: options?.engineName ?? 'Stockfish (Lichess Cloud Eval)',
      engineVersion: options?.engineVersion ?? 'Lichess JSONL Archive',
      depth,
      nodes: knodes !== undefined ? Math.round(knodes * 1000) : undefined,
      cp,
      mate,
      perspective: 'white',
      pvUci: line,
      evaluatedAt: options?.evaluatedAt ?? '1970-01-01T00:00:00.000Z',
    });
  }

  return out;
}

export function importExternalEvaluationAnnotations(params: {
  readonly items: readonly ImportExternalEvalInput[];
  readonly source: DatasetSourceRecord;
  readonly expectedPositionIndex?: ReadonlyMap<string, ExtractedPositionRecord>;
}): {
  readonly records: readonly TeacherEvaluationRecord[];
  readonly validCount: number;
  readonly invalidCount: number;
  readonly duplicateCount: number;
} {
  const seenKeys = new Set<string>();
  const records: TeacherEvaluationRecord[] = [];
  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;

  for (let i = 0; i < params.items.length; i += 1) {
    const item = params.items[i];
    const diagnostics: string[] = [];

    assertValidExternalTeacherMetadata({engineName: item.engineName});

    let identity: ReturnType<typeof resolveCanonicalPositionIdentity> | null = null;
    try {
      identity = resolveCanonicalPositionIdentity(item.fen);
    } catch (err) {
      diagnostics.push(
        `Invalid FEN: ${err instanceof Error ? err.message : 'unparseable FEN'}`,
      );
    }

    const matchedPos =
      identity && params.expectedPositionIndex
        ? params.expectedPositionIndex.get(identity.canonicalPositionKey)
        : undefined;

    if (params.expectedPositionIndex && identity && !matchedPos && item.datasetPositionId) {
      diagnostics.push(
        `Imported evaluation position key "${identity.canonicalPositionKey}" does not match expected dataset position.`,
      );
    }

    if (!Number.isFinite(item.depth) || item.depth < 1) {
      diagnostics.push(`Invalid or missing evaluation depth (${String(item.depth)}).`);
    }

    let rawScore: TeacherRawScore | undefined;
    if (item.cp !== undefined && item.mate !== undefined) {
      diagnostics.push('Ambiguous imported evaluation carries both cp and mate scores.');
    } else if (item.cp !== undefined) {
      if (!Number.isFinite(item.cp) || !Number.isInteger(item.cp)) {
        diagnostics.push(`Invalid imported centipawn value "${String(item.cp)}".`);
      } else {
        rawScore = {
          type: 'centipawns',
          centipawns: item.cp,
          perspective: item.perspective,
          bound: 'exact',
        };
      }
    } else if (item.mate !== undefined) {
      if (!Number.isFinite(item.mate) || !Number.isInteger(item.mate)) {
        diagnostics.push(`Invalid imported mate value "${String(item.mate)}".`);
      } else {
        rawScore = {
          type: 'mate',
          mateInMoves: item.mate,
          perspective: item.perspective,
          bound: 'exact',
        };
      }
    } else {
      diagnostics.push('Imported evaluation specifies neither centipawn nor mate score.');
    }

    let whiteScore: TeacherEvaluationRecord['whiteScore'];
    if (rawScore && identity) {
      const norm = normaliseScoreToWhitePerspective(rawScore, identity.sideToMove);
      if (norm.ok) {
        whiteScore = norm.whiteScore;
      } else {
        diagnostics.push(norm.error);
      }
    }

    const isTerminalCheckmate =
      identity !== null &&
      identity.legalMoveCount === 0 &&
      identity.isInCheck &&
      item.mate === 0;

    let pvCheck: ReturnType<typeof validateAndConvertPvToSan> | null = null;
    if (identity && item.pvUci.length > 0) {
      pvCheck = validateAndConvertPvToSan(identity.canonicalFen, item.pvUci);
      if (!pvCheck.ok) {
        diagnostics.push(pvCheck.error);
      }
    } else if (item.pvUci.length === 0 && !isTerminalCheckmate) {
      diagnostics.push('Imported evaluation has an empty principal variation.');
    }

    const posId =
      item.datasetPositionId ?? matchedPos?.positionId ?? `${params.source.sourceId}#extpos:${i}`;
    const canonicalKey =
      identity?.canonicalPositionKey ?? item.fen.split(/\s+/).slice(0, 4).join(' ');
    const dedupKey = `${canonicalKey}|${item.engineName.trim().toLowerCase()}|${item.depth}|${item.pvUci.join(' ')}`;

    if (seenKeys.has(dedupKey)) {
      duplicateCount += 1;
      diagnostics.push('Duplicate imported annotation for same position, engine, depth, and PV.');
    } else {
      seenKeys.add(dedupKey);
    }

    const hasInvalidPv = pvCheck !== null && !pvCheck.ok;
    const hasInvalidScore = !whiteScore;
    let status: TeacherEvaluationRecord['status'] = 'valid';
    if (!identity || hasInvalidScore || diagnostics.some((d) => d.startsWith('Invalid or missing evaluation depth'))) {
      status = 'invalid_score';
    } else if (hasInvalidPv || (item.pvUci.length === 0 && !isTerminalCheckmate)) {
      status = 'invalid_pv';
    }

    if (status === 'valid') {
      validCount += 1;
    } else {
      invalidCount += 1;
    }

    records.push({
      schemaVersion: DATASET_TEACHER_EVAL_SCHEMA_VERSION,
      evaluationId: buildEvaluationId({
        origin: 'imported_external_annotation',
        positionId: posId,
        engineName: item.engineName,
        depth: Number.isFinite(item.depth) ? Math.trunc(item.depth) : 0,
        timestampOrTag: `${i}:${item.pvUci.slice(0, 3).join('-')}`,
        attempt: 1,
      }),
      origin: 'imported_external_annotation',
      datasetPositionId: posId,
      canonicalFen: identity?.canonicalFen ?? item.fen,
      canonicalPositionKey: canonicalKey,
      firebrandPositionKey: identity?.firebrandPositionKey ?? '',
      sideToMove: identity?.sideToMove ?? 'w',
      engine: {
        engineId: `imported:${params.source.sourceId}`,
        engineName: item.engineName,
        engineVersion: item.engineVersion ?? 'External Annotation',
        engineFamily: 'external_imported',
        configuredOptions: {},
      },
      depth: Number.isFinite(item.depth) ? Math.trunc(item.depth) : 0,
      nodes: item.nodes,
      timeMs: item.timeMs,
      rawScore,
      whiteScore,
      pvUci: pvCheck && pvCheck.ok ? pvCheck.pvUci : item.pvUci,
      pvSan: pvCheck && pvCheck.ok ? pvCheck.pvSan : pvCheck ? pvCheck.validPrefixSan : [],
      evaluatedAt: item.evaluatedAt ?? params.source.retrievedAt,
      sourceId: params.source.sourceId,
      sourceGameId: matchedPos?.gameId,
      licenceClass: params.source.licenceClass,
      spdxLicence: params.source.spdxLicence,
      attributionRequired: params.source.attributionRequired,
      attributionNotice: params.source.attributionNotice,
      shareAlikeRequired: params.source.shareAlikeRequired,
      commercialUseAllowed: params.source.commercialUseAllowed,
      originalPgnEvalComment: item.originalPgnEvalComment,
      status,
      diagnostics,
      attemptNumber: 1,
    });
  }

  return {records, validCount, invalidCount, duplicateCount};
}

// ---------------------------------------------------------------------------
// Phase F6 — Configurable Quality Control & Conflict Retention
// ---------------------------------------------------------------------------

export function evaluateTeacherQualityBatch(
  records: readonly TeacherEvaluationRecord[],
  config: TeacherQualityFilterConfig = {},
): {
  readonly assessments: readonly TeacherQualityAssessment[];
  readonly statusCounts: Readonly<Record<TeacherQualityStatus, number>>;
} {
  const rejectInvalidPv = config.rejectInvalidPv ?? true;
  const conflictThreshold = config.conflictCentipawnThreshold ?? 150;
  const deduplicateMode = config.deduplicateMode ?? 'flag_duplicates';
  const refMs = config.referenceTimestamp
    ? Date.parse(config.referenceTimestamp)
    : Date.now();

  // First pass: check individual validity & filter criteria
  const validByPosition = new Map<string, TeacherEvaluationRecord[]>();
  for (const r of records) {
    if (r.status === 'valid' && r.whiteScore) {
      const list = validByPosition.get(r.canonicalPositionKey);
      if (list) list.push(r);
      else validByPosition.set(r.canonicalPositionKey, [r]);
    }
  }

  // Detect conflicting pairs & duplicate pairs across the batch without deleting records
  const conflictsByEvalId = new Map<string, string[]>();
  const duplicateTargetByEvalId = new Map<string, string>();

  for (const list of validByPosition.values()) {
    // Check conflicts across differing evaluations of the same position
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i];
        const b = list[j];
        if (
          a.whiteScore &&
          b.whiteScore &&
          areWhiteScoresConflicting(a.whiteScore, b.whiteScore, conflictThreshold)
        ) {
          conflictsByEvalId.set(a.evaluationId, [
            ...(conflictsByEvalId.get(a.evaluationId) ?? []),
            b.evaluationId,
          ]);
          conflictsByEvalId.set(b.evaluationId, [
            ...(conflictsByEvalId.get(b.evaluationId) ?? []),
            a.evaluationId,
          ]);
        }
      }
    }

    if (deduplicateMode === 'flag_duplicates') {
      const seenSig = new Map<string, string>();
      for (const rec of list) {
        const scoreSig =
          rec.whiteScore?.type === 'centipawns'
            ? `cp:${rec.whiteScore.whiteRelativeCentipawns}`
            : `mate:${rec.whiteScore?.whiteRelativeMateInMoves}`;
        const sig = `${rec.engine.engineName.toLowerCase()}|${rec.depth}|${scoreSig}|${rec.pvUci[0] ?? ''}`;
        const firstId = seenSig.get(sig);
        if (firstId) {
          duplicateTargetByEvalId.set(rec.evaluationId, firstId);
        } else {
          seenSig.set(sig, rec.evaluationId);
        }
      }
    }
  }

  const statusCounts: Record<TeacherQualityStatus, number> = {
    accepted: 0,
    excluded_low_depth: 0,
    excluded_low_nodes: 0,
    excluded_stale_age: 0,
    excluded_mate_policy: 0,
    excluded_extreme_score: 0,
    excluded_incomplete_pv: 0,
    rejected_invalid_pv: 0,
    rejected_invalid_evaluation: 0,
    flagged_conflicting_teacher: 0,
    flagged_duplicate_evaluation: 0,
  };

  const assessments: TeacherQualityAssessment[] = [];

  for (const r of records) {
    const reasons: string[] = [];
    let status: TeacherQualityStatus = 'accepted';

    if (r.status === 'invalid_pv' && rejectInvalidPv) {
      status = 'rejected_invalid_pv';
      reasons.push(...(r.diagnostics.length > 0 ? r.diagnostics : ['Invalid principal variation.']));
    } else if (r.status !== 'valid' || !r.whiteScore) {
      status = 'rejected_invalid_evaluation';
      reasons.push(...(r.diagnostics.length > 0 ? r.diagnostics : [`Status is "${r.status}".`]));
    } else {
      if (config.minDepth !== undefined && r.depth < config.minDepth) {
        status = 'excluded_low_depth';
        reasons.push(`Search depth ${r.depth} < minimum ${config.minDepth}.`);
      }
      if (
        config.minNodes !== undefined &&
        (r.nodes === undefined || r.nodes < config.minNodes)
      ) {
        if (status === 'accepted') status = 'excluded_low_nodes';
        reasons.push(`Node count ${r.nodes ?? 'missing'} < minimum ${config.minNodes}.`);
      }
      if (config.maxAgeDays !== undefined) {
        const evalMs = Date.parse(r.evaluatedAt);
        if (!Number.isFinite(evalMs)) {
          if (status === 'accepted') status = 'excluded_stale_age';
          reasons.push(`Invalid evaluation timestamp "${r.evaluatedAt}".`);
        } else {
          const ageDays = (refMs - evalMs) / (1000 * 60 * 60 * 24);
          if (ageDays > config.maxAgeDays) {
            if (status === 'accepted') status = 'excluded_stale_age';
            reasons.push(`Evaluation age (${ageDays.toFixed(1)}d) > max ${config.maxAgeDays}d.`);
          }
        }
      }
      const matePolicy = config.matePolicy ?? 'include';
      if (matePolicy === 'exclude' && r.whiteScore.type === 'mate') {
        if (status === 'accepted') status = 'excluded_mate_policy';
        reasons.push('Mate score excluded by matePolicy="exclude".');
      } else if (matePolicy === 'only_mate' && r.whiteScore.type !== 'mate') {
        if (status === 'accepted') status = 'excluded_mate_policy';
        reasons.push('Non-mate score excluded by matePolicy="only_mate".');
      }
      if (
        config.maxAbsCentipawns !== undefined &&
        r.whiteScore.type === 'centipawns' &&
        Math.abs(r.whiteScore.whiteRelativeCentipawns) > config.maxAbsCentipawns
      ) {
        if (status === 'accepted') status = 'excluded_extreme_score';
        reasons.push(
          `Centipawn score ${r.whiteScore.whiteRelativeCentipawns} exceeds +/-${config.maxAbsCentipawns} cp.`,
        );
      }
      if (config.minPvMoves !== undefined && r.pvUci.length < config.minPvMoves) {
        if (status === 'accepted') status = 'excluded_incomplete_pv';
        reasons.push(`PV length ${r.pvUci.length} < minimum ${config.minPvMoves}.`);
      }

      const dupOf = duplicateTargetByEvalId.get(r.evaluationId);
      if (dupOf) {
        if (status === 'accepted') status = 'flagged_duplicate_evaluation';
        reasons.push(`Duplicate evaluation matching "${dupOf}".`);
      }

      const conflicts = conflictsByEvalId.get(r.evaluationId) ?? [];
      if (conflicts.length > 0) {
        if (status === 'accepted') status = 'flagged_conflicting_teacher';
        reasons.push(
          `Conflicts with teacher evaluation(s): ${conflicts.join(', ')}.`,
        );
      }
    }

    statusCounts[status] += 1;
    assessments.push({
      evaluationId: r.evaluationId,
      datasetPositionId: r.datasetPositionId,
      qualityStatus: status,
      accepted: status === 'accepted',
      reasons,
      conflictingEvaluationIds: conflictsByEvalId.get(r.evaluationId) ?? [],
      duplicateOfEvaluationId: duplicateTargetByEvalId.get(r.evaluationId),
      record: r,
    });
  }

  return {assessments, statusCounts};
}
