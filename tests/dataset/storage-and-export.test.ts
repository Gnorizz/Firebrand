import {createHash} from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {createByteStreamFromBytes} from '../../src/chess/dataset/decompression';
import {
  exportDatasetPackage,
  verifyExportImportRoundTrip,
} from '../../src/chess/dataset/exporter';
import {extractPositionsFromGame} from '../../src/chess/dataset/extractor';
import {NodeFileDatasetStore} from '../../src/chess/dataset/node/fileDatasetStore';
import {
  DatasetProvenanceRegistry,
  createSourceRecordFromTemplate,
} from '../../src/chess/dataset/provenance';
import {splitDatasetLeakageProof} from '../../src/chess/dataset/splitting';
import {
  MemoryDatasetStore,
  createDefaultDatasetStore,
  deleteStoredDataset,
  inspectStoredDataset,
  loadPipelineCheckpoint,
  saveDatasetPackageToStore,
  savePipelineCheckpoint,
  verifyStoredDatasetIntegrity,
} from '../../src/chess/dataset/storage';
import {streamPgnGames} from '../../src/chess/dataset/streamingPgn';
import {
  importExternalEvaluationAnnotations,
  parseLichessEvalJsonlRow,
} from '../../src/chess/dataset/teacherEvaluation';
import {validateStreamingPgnEvent} from '../../src/chess/dataset/validator';

const tempDirsToCleanup: string[] = [];

afterEach(() => {
  while (tempDirsToCleanup.length > 0) {
    const dir = tempDirsToCleanup.pop()!;
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

async function buildSampleDataset(
  templateId: 'lichess_standard_games' | 'lichess_broadcasts' | 'twic_weekly',
) {
  const pgn = [
    `[Event "Sample Event"]\n[Date "2024.05.01"]\n[White "Alpha"]\n[Black "Beta"]\n[ECO "C50"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 1-0\n`,
    `[Event "Sample Event"]\n[Date "2024.05.02"]\n[White "Gamma"]\n[Black "Delta"]\n[ECO "D02"]\n[Result "0-1"]\n\n1. d4 d5 2. Nf3 Nf6 3. Bf4 e6 0-1\n`,
  ].join('\n');

  const bytes = new TextEncoder().encode(pgn);
  const sha = createHash('sha256').update(bytes).digest('hex');
  const source = createSourceRecordFromTemplate(templateId, {
    retrievedAt: '2026-12-28T00:00:00Z',
    originalFilename: `${templateId}.pgn`,
    compression: 'none',
    contentFormat: 'pgn',
    compressedBytes: bytes.byteLength,
    sha256: sha,
  });

  const registry = new DatasetProvenanceRegistry();
  registry.register(source);

  const games = [];
  const positions = [];
  for await (const ev of streamPgnGames(createByteStreamFromBytes(bytes, 512), {
    sourceId: source.sourceId,
  })) {
    const g = validateStreamingPgnEvent(ev, source, {retainRawPgn: true});
    games.push(g);
    positions.push(
      ...extractPositionsFromGame(g, {
        strategy: 'every_legal_position',
        includeStartingPosition: false,
      }).positions,
    );
  }

  return {source, registry, games, positions};
}

describe('Phase I — Streaming Storage, Licensing-Gated Export & Round-Trip Verification', () => {
  it('enforces licensing gates across CC0, CC BY-SA 4.0 broadcasts, and restricted TWIC/NC sources', async () => {
    const cc0 = await buildSampleDataset('lichess_standard_games');
    const sa = await buildSampleDataset('lichess_broadcasts');
    const twic = await buildSampleDataset('twic_weekly');

    // CC0 allows distributable_unrestricted
    const cc0Pkg = exportDatasetPackage({
      datasetId: 'cc0-pack',
      version: '1.0.0',
      registry: cc0.registry,
      exportScope: 'distributable_unrestricted',
      games: cc0.games,
      positions: cc0.positions,
      formats: ['jsonl', 'pgn', 'csv', 'epd'],
    });
    expect(cc0Pkg.manifest.sourceLicenceSummary.resultingBundleLicence).toBe('CC0-1.0');
    expect(cc0Pkg.lossNotes.find((l) => l.format === 'jsonl')?.lossless).toBe(true);
    expect(cc0Pkg.lossNotes.find((l) => l.format === 'pgn')?.lossless).toBe(false);
    expect(cc0Pkg.lossNotes.find((l) => l.format === 'csv')?.lossless).toBe(false);
    expect(cc0Pkg.lossNotes.find((l) => l.format === 'epd')?.lossless).toBe(false);

    // CC BY-SA 4.0 is BLOCKED from distributable_unrestricted
    expect(() =>
      exportDatasetPackage({
        datasetId: 'sa-unrestricted-attempt',
        version: '1.0.0',
        registry: sa.registry,
        exportScope: 'distributable_unrestricted',
        games: sa.games,
        positions: sa.positions,
      }),
    ).toThrow(/EXPORT_LICENCE_BLOCKED/i);

    // CC BY-SA 4.0 SUCCEEDS under distributable_attribution_share_alike with mandatory attribution file
    const saPkg = exportDatasetPackage({
      datasetId: 'sa-pack',
      version: '1.0.0',
      registry: sa.registry,
      exportScope: 'distributable_attribution_share_alike',
      games: sa.games,
      positions: sa.positions,
      formats: ['jsonl'],
    });
    expect(saPkg.manifest.sourceLicenceSummary.resultingBundleLicence).toBe('CC-BY-SA-4.0');
    expect(saPkg.manifest.sourceLicenceSummary.shareAlikeRequired).toBe(true);
    expect(saPkg.files['LICENSE_ATTRIBUTION.txt']).toContain('CC BY-SA 4.0');

    // TWIC is BLOCKED from distributable scopes
    expect(() =>
      exportDatasetPackage({
        datasetId: 'twic-attempt',
        version: '1.0.0',
        registry: twic.registry,
        exportScope: 'distributable_attribution_share_alike',
        games: twic.games,
        positions: twic.positions,
      }),
    ).toThrow(/EXPORT_LICENCE_BLOCKED/i);

    // Mixed CC0 + CC BY-SA allowed only under distributable_attribution_share_alike and keeps ShareAlike
    const mixedReg = new DatasetProvenanceRegistry();
    mixedReg.register(cc0.source);
    mixedReg.register(sa.source);
    const mixedPkg = exportDatasetPackage({
      datasetId: 'mixed-sa-pack',
      version: '1.0.0',
      registry: mixedReg,
      exportScope: 'distributable_attribution_share_alike',
      games: [...cc0.games, ...sa.games],
      positions: [...cc0.positions, ...sa.positions],
      formats: ['jsonl'],
    });
    expect(mixedPkg.manifest.sourceLicenceSummary.resultingBundleLicence).toBe('CC-BY-SA-4.0');
  });

  it('verifies full export -> import round-trip integrity including teacher evals, splits, and checksums', async () => {
    const cc0 = await buildSampleDataset('lichess_standard_games');
    const evalSource = createSourceRecordFromTemplate('lichess_evaluations', {
      retrievedAt: '2026-12-28T00:00:00Z',
      originalFilename: 'evals.jsonl',
      compression: 'none',
      contentFormat: 'jsonl',
      compressedBytes: 128,
      sha256: 'd'.repeat(64),
    });
    cc0.registry.register(evalSource);

    const pos = cc0.positions[0];
    const teImport = importExternalEvaluationAnnotations({
      items: parseLichessEvalJsonlRow({
        fen: pos.canonicalFen,
        evals: [{depth: 20, knodes: 500, pvs: [{cp: 35, line: 'e7e5 g1f3'}]}],
      }).map((i) => ({...i, datasetPositionId: pos.positionId})),
      source: evalSource,
    });

    const splitResult = splitDatasetLeakageProof({
      games: cc0.games,
      positions: cc0.positions,
      config: {datasetId: 'roundtrip-ds', strategy: 'random_grouped', seed: 123},
    });

    const pkg = exportDatasetPackage({
      datasetId: 'roundtrip-ds',
      version: '1.0.0',
      registry: cc0.registry,
      exportScope: 'distributable_unrestricted',
      games: cc0.games,
      positions: cc0.positions,
      teacherEvaluations: teImport.records,
      splitManifest: splitResult.manifest,
      formats: ['jsonl', 'pgn', 'csv', 'epd'],
    });

    expect(pkg.files['teacher_evaluations.meta.json']).toBeDefined();
    expect(pkg.files['split_manifest.json']).toBeDefined();
    expect(pkg.files['SHA256SUMS.txt']).toBeDefined();

    const roundTrip = verifyExportImportRoundTrip(pkg.files, pkg.lossNotes);
    expect(roundTrip.ok).toBe(true);
    expect(roundTrip.hashesMatched).toBe(true);
    expect(roundTrip.gamesCountMatched).toBe(true);
    expect(roundTrip.positionsCountMatched).toBe(true);
    expect(roundTrip.teacherEvalsCountMatched).toBe(true);
    expect(roundTrip.splitManifestMatched).toBe(true);
    expect(roundTrip.licenceMetadataPreserved).toBe(true);
    expect(roundTrip.observedCounts).toEqual({
      games: cc0.games.length,
      positions: cc0.positions.length,
      teacherEvaluations: teImport.records.length,
    });

    // Tampering a byte triggers immediate verification failure
    const tamperedFiles = {...pkg.files, 'positions.jsonl': pkg.files['positions.jsonl'] + ' '};
    const tamperedReport = verifyExportImportRoundTrip(tamperedFiles, pkg.lossNotes);
    expect(tamperedReport.ok).toBe(false);
    expect(tamperedReport.hashesMatched).toBe(false);
  });

  it('provides overwrite protection, confirmation-gated delete, integrity checks, and streaming Node shards', async () => {
    // 1. Browser fallback check in headless Node
    expect(createDefaultDatasetStore().backend).toBe('unavailable');

    // 2. MemoryDatasetStore lifecycle & checkpoints
    const cc0 = await buildSampleDataset('lichess_standard_games');
    const pkg = exportDatasetPackage({
      datasetId: 'mem-ds',
      version: '0.1.0',
      registry: cc0.registry,
      exportScope: 'distributable_unrestricted',
      games: cc0.games,
      positions: cc0.positions,
      formats: ['jsonl'],
    });

    const memStore = new MemoryDatasetStore();
    await saveDatasetPackageToStore(memStore, 'mem-ds', '0.1.0', pkg.files);

    // Default overwrite protection blocks silent overwrite
    await expect(
      saveDatasetPackageToStore(memStore, 'mem-ds', '0.1.0', pkg.files),
    ).rejects.toThrow(/DATASET_ALREADY_EXISTS/i);

    const inspected = await inspectStoredDataset(memStore, 'mem-ds', '0.1.0');
    expect(inspected.exists).toBe(true);
    expect(inspected.manifest?.datasetId).toBe('mem-ds');

    const integrity = await verifyStoredDatasetIntegrity(memStore, 'mem-ds', '0.1.0');
    expect(integrity.ok).toBe(true);
    expect(integrity.verifiedShards).toBe(2);

    await savePipelineCheckpoint(memStore, 'teacher', 'run-42', {
      schemaVersion: 1,
      runId: 'run-42',
      completedCount: 5,
    });
    const loadedCkpt = await loadPipelineCheckpoint<{schemaVersion: number; completedCount: number}>(
      memStore,
      'teacher',
      'run-42',
    );
    expect(loadedCkpt?.completedCount).toBe(5);

    // Confirmation-gated deletion rejects wrong confirmation
    await expect(
      deleteStoredDataset(memStore, 'mem-ds', '0.1.0', {
        confirmDatasetId: 'mem-ds',
        confirmVersion: '9.9.9',
      }),
    ).rejects.toThrow(/DATASET_DELETE_CONFIRMATION_FAILED/i);

    const delOk = await deleteStoredDataset(memStore, 'mem-ds', '0.1.0', {
      confirmDatasetId: 'mem-ds',
      confirmVersion: '0.1.0',
    });
    expect(delOk.deleted).toBe(true);

    // 3. NodeFileDatasetStore streaming shard I/O + atomic crash & corruption detection
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'firebrand-ds-store-'));
    tempDirsToCleanup.push(tmpRoot);

    const diskPkg = exportDatasetPackage({
      datasetId: 'disk-ds',
      version: '1.0.0',
      registry: cc0.registry,
      exportScope: 'distributable_unrestricted',
      games: cc0.games,
      positions: cc0.positions,
      formats: ['jsonl'],
    });
    const fsStore = new NodeFileDatasetStore(tmpRoot);
    await saveDatasetPackageToStore(fsStore, 'disk-ds', '1.0.0', diskPkg.files);

    const diskIntegrity = await fsStore.verifyDirectoryIntegrityStreaming('disk-ds', '1.0.0');
    expect(diskIntegrity.ok).toBe(true);

    // Streaming write & read of NDJSONL shard
    const shardDesc = await fsStore.writeJsonlShardStream(
      'disk-ds',
      '2.0.0',
      'positions_streamed.jsonl',
      'positions',
      cc0.positions,
    );
    expect(shardDesc.recordCount).toBe(cc0.positions.length);

    const streamedBack = [];
    for await (const rec of fsStore.readJsonlShardStream<typeof cc0.positions[number]>(
      'disk-ds',
      '2.0.0',
      'positions_streamed.jsonl',
    )) {
      streamedBack.push(rec);
    }
    expect(streamedBack).toHaveLength(cc0.positions.length);

    // Simulate dangling temp file & corrupted shard on disk-ds@1.0.0
    const datasetDir = path.join(tmpRoot, 'disk-ds', '1.0.0');
    fs.writeFileSync(path.join(datasetDir, 'games.jsonl.tmp-999-12345'), 'partial');
    fs.writeFileSync(path.join(datasetDir, 'games.jsonl'), '{"tampered":true}\n');

    const corruptedAudit = await fsStore.verifyDirectoryIntegrityStreaming('disk-ds', '1.0.0');
    expect(corruptedAudit.ok).toBe(false);
    expect(corruptedAudit.corruptedShards).toContain('games.jsonl');
    expect(corruptedAudit.danglingTempFiles).toContain('games.jsonl.tmp-999-12345');
  });
});
