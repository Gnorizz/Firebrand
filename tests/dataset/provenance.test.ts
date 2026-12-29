import {describe, expect, it} from 'vitest';
import {
  DatasetProvenanceRegistry,
  KNOWN_DATASET_SOURCES,
  buildDatasetSourceRecord,
  createSourceRecordFromTemplate,
} from '../../src/chess/dataset/provenance';

const DUMMY_HASH_A = 'a'.repeat(64);
const DUMMY_HASH_B = 'b'.repeat(64);
const DUMMY_HASH_C = 'c'.repeat(64);
const DUMMY_HASH_D = 'd'.repeat(64);
const DUMMY_HASH_E = 'e'.repeat(64);

describe('Phase B — Dataset Provenance & Corrected Licence Registry', () => {
  it('distinguishes CC0 Lichess standard/evals from CC BY-SA 4.0 Lichess Broadcasts', () => {
    expect(KNOWN_DATASET_SOURCES.lichess_standard_games.licenceClass).toBe('cc0_public_domain');
    expect(KNOWN_DATASET_SOURCES.lichess_standard_games.spdxLicence).toBe('CC0-1.0');
    expect(KNOWN_DATASET_SOURCES.lichess_standard_games.shareAlikeRequired).toBe(false);

    expect(KNOWN_DATASET_SOURCES.lichess_evaluations.licenceClass).toBe('cc0_public_domain');
    expect(KNOWN_DATASET_SOURCES.lichess_evaluations.spdxLicence).toBe('CC0-1.0');

    expect(KNOWN_DATASET_SOURCES.lichess_broadcasts.licenceClass).toBe(
      'open_with_attribution_share_alike',
    );
    expect(KNOWN_DATASET_SOURCES.lichess_broadcasts.spdxLicence).toBe('CC-BY-SA-4.0');
    expect(KNOWN_DATASET_SOURCES.lichess_broadcasts.attributionRequired).toBe(true);
    expect(KNOWN_DATASET_SOURCES.lichess_broadcasts.shareAlikeRequired).toBe(true);

    // Lumbra split: CC BY-NC-4.0 main vs CC BY-SA-4.0 broadcasts
    expect(KNOWN_DATASET_SOURCES.lumbras_gigabase_main.licenceClass).toBe('internal_research_only');
    expect(KNOWN_DATASET_SOURCES.lumbras_gigabase_main.spdxLicence).toBe('CC-BY-NC-4.0');
    expect(KNOWN_DATASET_SOURCES.lumbras_gigabase_broadcasts.spdxLicence).toBe('CC-BY-SA-4.0');
  });

  it('prevents misclassifying Lichess Broadcasts as CC0 or stripping ShareAlike', () => {
    expect(() =>
      buildDatasetSourceRecord({
        templateId: 'lichess_broadcasts',
        sourceName: 'Lichess Broadcasts (Mislabelled)',
        publisher: 'lichess.org',
        url: 'https://database.lichess.org/broadcast/',
        retrievedAt: '2026-12-28T00:00:00Z',
        originalFilename: 'lichess_db_broadcast_2025-01.pgn.zst',
        compression: 'zstd',
        contentFormat: 'pgn',
        compressedBytes: 1024,
        sha256: DUMMY_HASH_A,
        licenceClass: 'cc0_public_domain',
        spdxLicence: 'CC0-1.0',
        attributionRequired: false,
        shareAlikeRequired: false,
        commercialUseAllowed: true,
      }),
    ).toThrow(/Provenance mismatch/);
  });

  it('rejects path traversal and malformed SHA-256 checksums in provenance registration', () => {
    expect(() =>
      createSourceRecordFromTemplate('lichess_standard_games', {
        retrievedAt: '2026-12-28T00:00:00Z',
        originalFilename: '../../etc/passwd',
        compression: 'zstd',
        contentFormat: 'pgn',
        compressedBytes: 100,
        sha256: DUMMY_HASH_A,
      }),
    ).toThrow(/path traversal/i);

    expect(() =>
      createSourceRecordFromTemplate('lichess_standard_games', {
        retrievedAt: '2026-12-28T00:00:00Z',
        originalFilename: 'games.pgn.zst',
        compression: 'zstd',
        contentFormat: 'pgn',
        compressedBytes: 100,
        sha256: 'not-a-valid-sha256',
      }),
    ).toThrow(/SHA-256/);
  });

  it('enforces export compatibility across CC0, CC BY-SA 4.0, CC BY-NC 4.0, and unclear sources', () => {
    const registry = new DatasetProvenanceRegistry();

    const stdGames = registry.register(
      createSourceRecordFromTemplate('lichess_standard_games', {
        retrievedAt: '2026-12-28T00:00:00Z',
        originalFilename: 'lichess_std_sample.pgn.gz',
        compression: 'gzip',
        contentFormat: 'pgn',
        compressedBytes: 2048,
        sha256: DUMMY_HASH_A,
      }),
    );

    const evals = registry.register(
      createSourceRecordFromTemplate('lichess_evaluations', {
        retrievedAt: '2026-12-28T00:00:00Z',
        originalFilename: 'lichess_eval_sample.jsonl.gz',
        compression: 'gzip',
        contentFormat: 'jsonl',
        compressedBytes: 4096,
        sha256: DUMMY_HASH_B,
      }),
    );

    const broadcasts = registry.register(
      createSourceRecordFromTemplate('lichess_broadcasts', {
        retrievedAt: '2026-12-28T00:00:00Z',
        originalFilename: 'lichess_broadcast_2025-11.pgn.zst',
        compression: 'zstd',
        contentFormat: 'pgn',
        compressedBytes: 8192,
        sha256: DUMMY_HASH_C,
      }),
    );

    const lumbrasNc = registry.register(
      createSourceRecordFromTemplate('lumbras_gigabase_main', {
        retrievedAt: '2026-12-28T00:00:00Z',
        originalFilename: 'lumbras_main.pgn.gz',
        compression: 'gzip',
        contentFormat: 'pgn',
        compressedBytes: 1024,
        sha256: DUMMY_HASH_D,
      }),
    );

    const ficsUnclear = registry.register(
      createSourceRecordFromTemplate('fics_games', {
        retrievedAt: '2026-12-28T00:00:00Z',
        originalFilename: 'fics_2024.pgn',
        compression: 'none',
        contentFormat: 'pgn',
        compressedBytes: 512,
        sha256: DUMMY_HASH_E,
      }),
    );

    // 1. CC0 + CC0 -> Unrestricted distributable OK
    const cc0Report = registry.evaluateExportCompatibility(
      [stdGames.sourceId, evals.sourceId],
      'distributable_unrestricted',
    );
    expect(cc0Report.allowed).toBe(true);
    expect(cc0Report.resultingBundleLicence).toBe('CC0-1.0');
    expect(cc0Report.attributionRequired).toBe(false);
    expect(cc0Report.shareAlikeRequired).toBe(false);

    // 2. Adding Lichess Broadcasts (CC BY-SA 4.0) is BLOCKED from unrestricted export
    const mixedUnrestricted = registry.evaluateExportCompatibility(
      [stdGames.sourceId, broadcasts.sourceId],
      'distributable_unrestricted',
    );
    expect(mixedUnrestricted.allowed).toBe(false);
    expect(mixedUnrestricted.blockedSources).toHaveLength(1);
    expect(mixedUnrestricted.blockedSources[0].sourceId).toBe(broadcasts.sourceId);
    expect(mixedUnrestricted.blockedSources[0].reason).toMatch(/ShareAlike/);

    // 3. Adding Lichess Broadcasts IS ALLOWED under distributable_attribution_share_alike with CC-BY-SA-4.0
    const saReport = registry.evaluateExportCompatibility(
      [stdGames.sourceId, broadcasts.sourceId],
      'distributable_attribution_share_alike',
    );
    expect(saReport.allowed).toBe(true);
    expect(saReport.resultingBundleLicence).toBe('CC-BY-SA-4.0');
    expect(saReport.attributionRequired).toBe(true);
    expect(saReport.shareAlikeRequired).toBe(true);
    expect(saReport.attributionNotices.length).toBeGreaterThanOrEqual(1);
    expect(saReport.attributionNotices[0]).toContain('lichess.org/broadcast');

    // 4. CC BY-NC-4.0 and unclear sources are BLOCKED from ALL distributable scopes
    const ncBlocked = registry.evaluateExportCompatibility(
      [stdGames.sourceId, lumbrasNc.sourceId],
      'distributable_attribution_share_alike',
    );
    expect(ncBlocked.allowed).toBe(false);
    expect(ncBlocked.blockedSources[0].spdxLicence).toBe('CC-BY-NC-4.0');

    const unclearBlocked = registry.evaluateExportCompatibility(
      [ficsUnclear.sourceId],
      'distributable_attribution_share_alike',
    );
    expect(unclearBlocked.allowed).toBe(false);
    expect(unclearBlocked.blockedSources[0].licenceClass).toBe('unclear_unverified');

    // 5. Internal research mode still flags non-commercial obligations clearly
    const internalReport = registry.evaluateExportCompatibility(
      [stdGames.sourceId, lumbrasNc.sourceId],
      'internal_research_only',
    );
    expect(internalReport.allowed).toBe(true);
    expect(internalReport.commercialUseAllowed).toBe(false);
    expect(internalReport.resultingBundleLicence).toBe('INTERNAL-RESEARCH-ONLY-NO-REDISTRIBUTION');

    // 6. Serialization round-trip
    const restored = DatasetProvenanceRegistry.fromJSON(registry.toJSON());
    expect(restored.list()).toHaveLength(5);
    expect(() => restored.verifyArchiveDigest(stdGames.sourceId, DUMMY_HASH_A, 2048)).not.toThrow();
    expect(() => restored.verifyArchiveDigest(stdGames.sourceId, DUMMY_HASH_B, 2048)).toThrow(
      /SHA-256/,
    );
  });
});
