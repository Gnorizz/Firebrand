/**
 * FIREBRAND — Dataset Source & Provenance Registry (Phase B).
 *
 * Maintains verified licensing classifications, explicit attribution and
 * ShareAlike obligations, archive SHA-256 verification metadata, and strict
 * export-compatibility gates.
 *
 * Key distinction enforced here:
 * - Lichess standard rated games & Lichess computer evaluations -> CC0-1.0
 * - Lichess Broadcasts -> CC-BY-SA-4.0 (attribution + ShareAlike required)
 * - Lumbra's Gigabase -> split explicitly between CC-BY-NC-4.0 (main DB)
 *   and CC-BY-SA-4.0 (Lichess broadcast pack)
 */

import type {
  DatasetSourceInput,
  DatasetSourceRecord,
  ExportCompatibilityReport,
  ExportCompatibilitySourceDecision,
  ExportScope,
  KnownDatasetSourceTemplate,
  LicenceClass,
  RedistributionPolicy,
} from './types';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))?$/;

/**
 * Curated external source registry audited during Phase A/B.
 * Never alters or collapses differing licences under a single label.
 */
export const KNOWN_DATASET_SOURCES: Readonly<Record<string, KnownDatasetSourceTemplate>> = {
  lichess_standard_games: {
    templateId: 'lichess_standard_games',
    sourceName: 'Lichess Open Database — Standard Rated Games',
    publisher: 'lichess.org (Lichess)',
    homepageUrl: 'https://database.lichess.org/',
    expectedFormats: ['.pgn.zst'],
    licenceClass: 'cc0_public_domain',
    spdxLicence: 'CC0-1.0',
    attributionRequired: false,
    shareAlikeRequired: false,
    commercialUseAllowed: true,
    automatedBulkDownloadAllowed: true,
    notes:
      'Monthly rated human standard/blitz/bullet/rapid/classical archives released under Creative Commons CC0 1.0 Universal.',
  },
  lichess_evaluations: {
    templateId: 'lichess_evaluations',
    sourceName: 'Lichess Open Database — Chess Position Evaluations',
    publisher: 'lichess.org (Lichess)',
    homepageUrl: 'https://database.lichess.org/#evals',
    expectedFormats: ['.jsonl.zst'],
    licenceClass: 'cc0_public_domain',
    spdxLicence: 'CC0-1.0',
    attributionRequired: false,
    shareAlikeRequired: false,
    commercialUseAllowed: true,
    automatedBulkDownloadAllowed: true,
    notes:
      'Streaming JSONL Stockfish evaluation records (fen, evals[].depth/knodes/pvs) released under CC0 1.0 Universal.',
  },
  lichess_elite_database: {
    templateId: 'lichess_elite_database',
    sourceName: 'Lichess Elite Database',
    publisher: 'Niko Noel (filtered from Lichess Open Database)',
    homepageUrl: 'https://database.nikonoel.fr/',
    expectedFormats: ['.zip', '.pgn'],
    licenceClass: 'cc0_public_domain',
    spdxLicence: 'CC0-1.0',
    attributionRequired: false,
    attributionNotice:
      'Curated subset sourced from Lichess Open Database via database.nikonoel.fr (courtesy attribution).',
    shareAlikeRequired: false,
    commercialUseAllowed: true,
    automatedBulkDownloadAllowed: true,
    notes:
      'High-rated subset extracted directly from CC0 Lichess standard archives; preserves courtesy attribution metadata.',
  },
  lichess_broadcasts: {
    templateId: 'lichess_broadcasts',
    sourceName: 'Lichess Open Database — Broadcasts (OTB Tournaments)',
    publisher: 'lichess.org (Lichess Broadcasts)',
    homepageUrl: 'https://database.lichess.org/broadcast/',
    expectedFormats: ['.pgn.zst', '.zip'],
    licenceClass: 'open_with_attribution_share_alike',
    spdxLicence: 'CC-BY-SA-4.0',
    attributionRequired: true,
    attributionNotice:
      'Contains tournament broadcast data from lichess.org/broadcast, licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Changes tracked via FIREBRAND manifest.',
    shareAlikeRequired: true,
    commercialUseAllowed: true,
    automatedBulkDownloadAllowed: true,
    notes:
      'Over-the-board tournament relays published strictly under CC BY-SA 4.0 (NOT CC0). Must preserve attribution and ShareAlike obligations on derivative datasets.',
  },
  dragjon_chess_ai_training_mit: {
    templateId: 'dragjon_chess_ai_training_mit',
    sourceName: 'Dragjon/Chess-Ai-Training — Historical Master PGN Compilations',
    publisher: 'Dragjon (GitHub)',
    homepageUrl: 'https://github.com/Dragjon/Chess-Ai-Training',
    expectedFormats: ['.pgn'],
    licenceClass: 'open_with_attribution',
    spdxLicence: 'MIT',
    attributionRequired: true,
    attributionNotice:
      'Historical PGN compilation sourced from github.com/Dragjon/Chess-Ai-Training, licensed under the MIT License (Copyright (c) 2023 Dragjon). Factual chess move sequences are preserved; MIT copyright and permission notice applies to the repository compilation.',
    shareAlikeRequired: false,
    commercialUseAllowed: true,
    automatedBulkDownloadAllowed: true,
    notes:
      'MIT License verified directly from repository LICENSE file. Provides pre-1950 classical master corpora (Capablanca, Morphy, Marshall, Staunton).',
  },
  jessupthefish_chess_game_db_mit: {
    templateId: 'jessupthefish_chess_game_db_mit',
    sourceName: 'jessupthefish/chess-game-db — World Chess Championships (1886–2008)',
    publisher: 'Steven Jessup (GitHub)',
    homepageUrl: 'https://github.com/jessupthefish/chess-game-db',
    expectedFormats: ['.pgn', '.sql'],
    licenceClass: 'open_with_attribution',
    spdxLicence: 'MIT',
    attributionRequired: true,
    attributionNotice:
      'World Chess Championship game compilation (1886–2008) sourced from github.com/jessupthefish/chess-game-db, licensed under the MIT License (Copyright (c) 2026 Steven Jessup). Converted deterministically to PGN without inventing missing TimeControl headers.',
    shareAlikeRequired: false,
    commercialUseAllowed: true,
    automatedBulkDownloadAllowed: true,
    notes:
      'MIT License verified directly from repository LICENSE file. Covers classical World Chess Championship matches from Steinitz (1886) through Anand–Kramnik (2008).',
  },
  lumbras_gigabase_broadcasts: {
    templateId: 'lumbras_gigabase_broadcasts',
    sourceName: "Lumbra's Gigabase — Lichess Broadcast Package",
    publisher: "Lumbra's Gigabase / Lichess Broadcasts",
    homepageUrl: 'https://lumbrasgigabase.com/',
    expectedFormats: ['.pgn', '.pgn.gz', '.7z'],
    licenceClass: 'open_with_attribution_share_alike',
    spdxLicence: 'CC-BY-SA-4.0',
    attributionRequired: true,
    attributionNotice:
      "Lumbra's Gigabase Lichess Broadcast package sourced from lichess.org, licensed under CC BY-SA 4.0.",
    shareAlikeRequired: true,
    commercialUseAllowed: true,
    automatedBulkDownloadAllowed: false,
    notes: 'Subject to CC BY-SA 4.0 attribution and ShareAlike constraints.',
  },
  lumbras_gigabase_main: {
    templateId: 'lumbras_gigabase_main',
    sourceName: "Lumbra's Gigabase — Main Database",
    publisher: "Lumbra's Gigabase",
    homepageUrl: 'https://lumbrasgigabase.com/',
    expectedFormats: ['.pgn', '.scid', '.7z'],
    licenceClass: 'internal_research_only',
    spdxLicence: 'CC-BY-NC-4.0',
    attributionRequired: true,
    attributionNotice: "Lumbra's Gigabase main database, licensed under CC BY-NC 4.0 (NonCommercial).",
    shareAlikeRequired: false,
    commercialUseAllowed: false,
    automatedBulkDownloadAllowed: false,
    notes:
      'CC BY-NC 4.0 prohibits commercial use and unrestricted redistribution. Restricted to internal non-commercial research workflows.',
  },
  twic_weekly: {
    templateId: 'twic_weekly',
    sourceName: 'The Week in Chess (TWIC)',
    publisher: 'Mark Crowther / The Week In Chess',
    homepageUrl: 'https://theweekinchess.com/',
    expectedFormats: ['.pgn', '.zip'],
    licenceClass: 'internal_research_only',
    spdxLicence: 'PROPRIETARY-PERSONAL-USE-ONLY',
    attributionRequired: true,
    attributionNotice: '© The Week In Chess — personal use only without written permission.',
    shareAlikeRequired: false,
    commercialUseAllowed: false,
    automatedBulkDownloadAllowed: false,
    notes:
      'Explicit copyright ("All rights are reserved"). Free for personal use only; blocked from automated downloads and distributable exports.',
  },
  pgn_mentor: {
    templateId: 'pgn_mentor',
    sourceName: 'PGN Mentor Archives',
    publisher: '64 Squares',
    homepageUrl: 'https://www.pgnmentor.com/',
    expectedFormats: ['.pgn'],
    licenceClass: 'unclear_unverified',
    spdxLicence: 'UNSPECIFIED',
    attributionRequired: false,
    shareAlikeRequired: false,
    commercialUseAllowed: false,
    automatedBulkDownloadAllowed: false,
    notes:
      'Site and software copyrighted (© 64 Squares); restricts automated multi-file downloads and specifies no open-data licence. Blocked from distributable exports.',
  },
  fics_games: {
    templateId: 'fics_games',
    sourceName: 'FICS Games Database',
    publisher: 'FICS Games Database Maintainers',
    homepageUrl: 'https://www.ficsgames.org/',
    expectedFormats: ['.pgn'],
    licenceClass: 'unclear_unverified',
    spdxLicence: 'UNSPECIFIED',
    attributionRequired: false,
    shareAlikeRequired: false,
    commercialUseAllowed: false,
    automatedBulkDownloadAllowed: false,
    notes:
      'Community research archive without a formal CC0/OSI licence declaration. Blocked from distributable exports.',
  },
  caissabase: {
    templateId: 'caissabase',
    sourceName: 'Caissabase',
    publisher: 'Caissabase Community Archive',
    homepageUrl: 'http://caissabase.co.uk/',
    expectedFormats: ['.si4', '.pgn'],
    licenceClass: 'unclear_unverified',
    spdxLicence: 'UNSPECIFIED',
    attributionRequired: false,
    shareAlikeRequired: false,
    commercialUseAllowed: false,
    automatedBulkDownloadAllowed: false,
    notes:
      'Discontinued compilation including upstream TWIC/mixed sources without a formal open-data licence. Blocked from distributable exports.',
  },
  ccrl_pgn: {
    templateId: 'ccrl_pgn',
    sourceName: 'CCRL Engine Rating Archives',
    publisher: 'Computer Chess Rating Lists',
    homepageUrl: 'https://www.computerchess.org.uk/ccrl/',
    expectedFormats: ['.7z', '.pgn'],
    licenceClass: 'unclear_unverified',
    spdxLicence: 'UNSPECIFIED',
    attributionRequired: false,
    shareAlikeRequired: false,
    commercialUseAllowed: false,
    automatedBulkDownloadAllowed: false,
    notes:
      'Engine-vs-engine matches without a formal open licence and explicit anti-bulk-downloader rules. Excluded from human game datasets and distributable exports.',
  },
};

export function hasPathTraversalSegment(rawPathOrFilename: string): boolean {
  const normalized = rawPathOrFilename.replace(/\\/g, '/');
  if (normalized.includes('\0')) return true;
  const parts = normalized.split('/');
  return parts.some((segment) => segment === '..');
}

export function deriveRedistributionPolicy(input: {
  licenceClass: LicenceClass;
  attributionRequired: boolean;
  shareAlikeRequired: boolean;
  commercialUseAllowed: boolean;
}): RedistributionPolicy {
  switch (input.licenceClass) {
    case 'cc0_public_domain':
      return input.commercialUseAllowed
        ? 'allowed_unrestricted'
        : 'blocked_internal_research_only';
    case 'open_with_attribution':
      if (!input.commercialUseAllowed) {
        return 'blocked_internal_research_only';
      }
      return input.shareAlikeRequired
        ? 'allowed_with_attribution_and_share_alike'
        : 'allowed_with_attribution';
    case 'open_with_attribution_share_alike':
      return input.commercialUseAllowed
        ? 'allowed_with_attribution_and_share_alike'
        : 'blocked_internal_research_only';
    case 'internal_research_only':
      return 'blocked_internal_research_only';
    case 'unclear_unverified':
    default:
      return 'blocked_unclear_licence';
  }
}

export function computeAllowedExportScopes(policy: RedistributionPolicy): readonly ExportScope[] {
  switch (policy) {
    case 'allowed_unrestricted':
      return [
        'distributable_unrestricted',
        'distributable_attribution_share_alike',
        'internal_research_only',
      ];
    case 'allowed_with_attribution':
      return [
        'distributable_unrestricted',
        'distributable_attribution_share_alike',
        'internal_research_only',
      ];
    case 'allowed_with_attribution_and_share_alike':
      return ['distributable_attribution_share_alike', 'internal_research_only'];
    case 'blocked_internal_research_only':
    case 'blocked_unclear_licence':
    default:
      return ['internal_research_only'];
  }
}

export function validateSourceInput(input: DatasetSourceInput): void {
  if (!input.sourceName || !input.sourceName.trim()) {
    throw new Error('Dataset provenance requires a non-empty sourceName.');
  }
  if (!input.publisher || !input.publisher.trim()) {
    throw new Error('Dataset provenance requires a non-empty publisher.');
  }
  if (!input.url || !input.url.trim()) {
    throw new Error('Dataset provenance requires an exact source URL or local origin URI.');
  }
  if (!ISO_DATE_RE.test(input.retrievedAt.trim())) {
    throw new Error(
      `Dataset provenance retrievedAt must be an ISO-8601 date/timestamp, received "${input.retrievedAt}".`,
    );
  }
  if (!input.originalFilename || !input.originalFilename.trim()) {
    throw new Error('Dataset provenance requires a non-empty originalFilename.');
  }
  if (hasPathTraversalSegment(input.originalFilename)) {
    throw new Error(
      `Unsafe originalFilename "${input.originalFilename}": path traversal or null byte rejected.`,
    );
  }
  if (!Number.isInteger(input.compressedBytes) || input.compressedBytes < 0) {
    throw new Error(
      `Invalid compressedBytes (${input.compressedBytes}): must be a non-negative integer.`,
    );
  }
  const normalizedHash = input.sha256.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(normalizedHash)) {
    throw new Error(
      `Invalid SHA-256 digest "${input.sha256}": expected 64 lowercase hexadecimal characters.`,
    );
  }

  // Enforce strict template consistency when a curated templateId is specified
  if (input.templateId) {
    const template = KNOWN_DATASET_SOURCES[input.templateId];
    if (!template) {
      throw new Error(`Unknown dataset source templateId "${input.templateId}".`);
    }
    if (input.licenceClass !== template.licenceClass) {
      throw new Error(
        `Provenance mismatch for "${input.templateId}": expected licenceClass "${template.licenceClass}" (${template.spdxLicence}), received "${input.licenceClass}".`,
      );
    }
    if (template.shareAlikeRequired && !input.shareAlikeRequired) {
      throw new Error(
        `Provenance mismatch for "${input.templateId}": ShareAlike obligation (${template.spdxLicence}) cannot be stripped.`,
      );
    }
    if (template.attributionRequired && !input.attributionRequired) {
      throw new Error(
        `Provenance mismatch for "${input.templateId}": Attribution obligation (${template.spdxLicence}) cannot be stripped.`,
      );
    }
  }

  if (input.licenceClass === 'open_with_attribution_share_alike') {
    if (!input.attributionRequired || !input.shareAlikeRequired) {
      throw new Error(
        'Sources classified as open_with_attribution_share_alike must set attributionRequired=true and shareAlikeRequired=true.',
      );
    }
    if (!input.attributionNotice || !input.attributionNotice.trim()) {
      throw new Error(
        'Sources classified as open_with_attribution_share_alike must provide an explicit attributionNotice.',
      );
    }
  }

  if (input.licenceClass === 'open_with_attribution') {
    if (!input.attributionRequired || !input.attributionNotice?.trim()) {
      throw new Error(
        'Sources classified as open_with_attribution must provide attributionRequired=true and attributionNotice.',
      );
    }
  }
}

export function createSourceRecordFromTemplate(
  templateId: string,
  overrides: Omit<
    DatasetSourceInput,
    | 'templateId'
    | 'sourceName'
    | 'publisher'
    | 'url'
    | 'licenceClass'
    | 'spdxLicence'
    | 'attributionRequired'
    | 'attributionNotice'
    | 'shareAlikeRequired'
    | 'commercialUseAllowed'
  > & {
    readonly url?: string;
    readonly sourceName?: string;
    readonly attributionNotice?: string;
  },
): DatasetSourceRecord {
  const template = KNOWN_DATASET_SOURCES[templateId];
  if (!template) {
    throw new Error(`Unknown curated source templateId "${templateId}".`);
  }
  return buildDatasetSourceRecord({
    ...overrides,
    templateId,
    sourceName: overrides.sourceName ?? template.sourceName,
    publisher: template.publisher,
    url: overrides.url ?? template.homepageUrl,
    licenceClass: template.licenceClass,
    spdxLicence: template.spdxLicence,
    attributionRequired: template.attributionRequired,
    attributionNotice: overrides.attributionNotice ?? template.attributionNotice,
    shareAlikeRequired: template.shareAlikeRequired,
    commercialUseAllowed: template.commercialUseAllowed,
    notes: overrides.notes ?? template.notes,
  });
}

export function buildDatasetSourceRecord(input: DatasetSourceInput): DatasetSourceRecord {
  validateSourceInput(input);
  const sha256 = input.sha256.trim().toLowerCase();
  const sourceId =
    input.sourceId?.trim() ||
    `${input.templateId ?? slugifySourceName(input.sourceName)}:${sha256.slice(0, 12)}`;

  const redistributionPolicy = deriveRedistributionPolicy({
    licenceClass: input.licenceClass,
    attributionRequired: input.attributionRequired,
    shareAlikeRequired: input.shareAlikeRequired,
    commercialUseAllowed: input.commercialUseAllowed,
  });
  const allowedExportScopes = computeAllowedExportScopes(redistributionPolicy);

  return {
    sourceId,
    templateId: input.templateId,
    sourceName: input.sourceName.trim(),
    publisher: input.publisher.trim(),
    url: input.url.trim(),
    retrievedAt: input.retrievedAt.trim(),
    originalFilename: input.originalFilename.trim(),
    compression: input.compression,
    contentFormat: input.contentFormat,
    compressedBytes: input.compressedBytes,
    sha256,
    licenceClass: input.licenceClass,
    spdxLicence: input.spdxLicence.trim(),
    attributionRequired: input.attributionRequired,
    attributionNotice: input.attributionNotice?.trim() || undefined,
    shareAlikeRequired: input.shareAlikeRequired,
    commercialUseAllowed: input.commercialUseAllowed,
    redistributionPolicy,
    allowedExportScopes,
    notes: input.notes?.trim() || undefined,
  };
}

function slugifySourceName(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'source'
  );
}

/**
 * In-memory provenance registry holding verified source records and gating
 * dataset export compatibility across mixed-licence inputs.
 */
export class DatasetProvenanceRegistry {
  private readonly sources = new Map<string, DatasetSourceRecord>();

  public register(input: DatasetSourceInput | DatasetSourceRecord): DatasetSourceRecord {
    const record: DatasetSourceRecord =
      'redistributionPolicy' in input ? buildDatasetSourceRecord(input) : buildDatasetSourceRecord(input);
    const existing = this.sources.get(record.sourceId);
    if (existing && existing.sha256 !== record.sha256) {
      throw new Error(
        `Source ID collision for "${record.sourceId}": existing sha256=${existing.sha256}, new sha256=${record.sha256}.`,
      );
    }
    this.sources.set(record.sourceId, record);
    return record;
  }

  public get(sourceId: string): DatasetSourceRecord | undefined {
    return this.sources.get(sourceId);
  }

  public require(sourceId: string): DatasetSourceRecord {
    const found = this.sources.get(sourceId);
    if (!found) {
      throw new Error(`Unregistered dataset sourceId "${sourceId}". Register provenance first.`);
    }
    return found;
  }

  public list(): DatasetSourceRecord[] {
    return Array.from(this.sources.values());
  }

  public verifyArchiveDigest(sourceId: string, observedSha256: string, observedBytes?: number): void {
    const record = this.require(sourceId);
    const normalized = observedSha256.trim().toLowerCase();
    if (record.sha256 !== normalized) {
      throw new Error(
        `SHA-256 checksum verification failed for source "${sourceId}": expected ${record.sha256}, observed ${normalized}.`,
      );
    }
    if (observedBytes !== undefined && record.compressedBytes !== observedBytes) {
      throw new Error(
        `Byte length verification failed for source "${sourceId}": expected ${record.compressedBytes} bytes, observed ${observedBytes}.`,
      );
    }
  }

  /**
   * Evaluate whether a combination of registered sources may legally participate
   * in an export of `targetScope`. Strictly prevents silent relicensing, mixing
   * CC BY-SA 4.0 broadcasts into CC0-unrestricted exports, or exporting unverified/NC data.
   */
  public evaluateExportCompatibility(
    sourceIds: readonly string[],
    targetScope: ExportScope,
  ): ExportCompatibilityReport {
    if (sourceIds.length === 0) {
      throw new Error('Cannot evaluate export compatibility for an empty source list.');
    }

    const uniqueIds = Array.from(new Set(sourceIds));
    const records = uniqueIds.map((id) => this.require(id));

    const decisions: ExportCompatibilitySourceDecision[] = [];
    const blockedSources: ExportCompatibilitySourceDecision[] = [];
    const attributionNotices: string[] = [];
    const warnings: string[] = [];

    let anyAttributionRequired = false;
    let anyShareAlikeRequired = false;
    let allCommercialAllowed = true;

    for (const src of records) {
      if (src.attributionRequired) {
        anyAttributionRequired = true;
        if (src.attributionNotice) {
          attributionNotices.push(src.attributionNotice);
        }
      }
      if (src.shareAlikeRequired) {
        anyShareAlikeRequired = true;
      }
      if (!src.commercialUseAllowed) {
        allCommercialAllowed = false;
      }

      const isAllowed = src.allowedExportScopes.includes(targetScope);
      let reason: string | undefined;
      if (!isAllowed) {
        if (src.licenceClass === 'unclear_unverified') {
          reason = `Blocked: licence is "${src.licenceClass}" (${src.spdxLicence}); unverified sources cannot enter distributable datasets.`;
        } else if (src.licenceClass === 'internal_research_only') {
          reason = `Blocked: licence "${src.spdxLicence}" permits internal research only (non-commercial / personal use) and forbids "${targetScope}".`;
        } else if (src.shareAlikeRequired && targetScope === 'distributable_unrestricted') {
          reason = `Blocked: source "${src.sourceName}" carries ShareAlike obligation (${src.spdxLicence}) and cannot be mixed into an unrestricted/non-ShareAlike export.`;
        } else {
          reason = `Blocked: redistribution policy "${src.redistributionPolicy}" excludes "${targetScope}".`;
        }
      }

      const decision: ExportCompatibilitySourceDecision = {
        sourceId: src.sourceId,
        sourceName: src.sourceName,
        licenceClass: src.licenceClass,
        spdxLicence: src.spdxLicence,
        allowed: isAllowed,
        reason,
      };
      decisions.push(decision);
      if (!isAllowed) {
        blockedSources.push(decision);
      }
    }

    if (anyShareAlikeRequired && targetScope === 'distributable_attribution_share_alike') {
      warnings.push(
        'Combined bundle triggers CC BY-SA 4.0 ShareAlike obligation: all derivative exports and manifests must carry CC-BY-SA-4.0 licence and full attribution.',
      );
    }

    if (!allCommercialAllowed && targetScope === 'internal_research_only') {
      warnings.push(
        'Dataset includes non-commercial or personal-use sources; strictly prohibited from commercial use or public redistribution.',
      );
    }

    const resultingBundleLicence = determineResultingBundleLicence({
      records,
      targetScope,
      blockedCount: blockedSources.length,
      anyShareAlikeRequired,
      anyAttributionRequired,
      allCommercialAllowed,
    });

    return {
      targetScope,
      allowed: blockedSources.length === 0,
      resultingBundleLicence,
      attributionRequired: anyAttributionRequired,
      attributionNotices: Array.from(new Set(attributionNotices)),
      shareAlikeRequired: anyShareAlikeRequired,
      commercialUseAllowed: allCommercialAllowed,
      blockedSources,
      decisions,
      warnings,
    };
  }

  public toJSON(): {schemaVersion: 1; sources: DatasetSourceRecord[]} {
    return {
      schemaVersion: 1,
      sources: this.list(),
    };
  }

  public static fromJSON(payload: {schemaVersion: number; sources: DatasetSourceRecord[]}): DatasetProvenanceRegistry {
    if (payload.schemaVersion !== 1 || !Array.isArray(payload.sources)) {
      throw new Error('Invalid DatasetProvenanceRegistry JSON snapshot.');
    }
    const registry = new DatasetProvenanceRegistry();
    for (const src of payload.sources) {
      registry.register(src);
    }
    return registry;
  }
}

function determineResultingBundleLicence(args: {
  readonly records: readonly DatasetSourceRecord[];
  readonly targetScope: ExportScope;
  readonly blockedCount: number;
  readonly anyShareAlikeRequired: boolean;
  readonly anyAttributionRequired: boolean;
  readonly allCommercialAllowed: boolean;
}): string {
  if (args.blockedCount > 0) {
    return `BLOCKED_INCOMPATIBLE_FOR_${args.targetScope.toUpperCase()}`;
  }
  if (args.targetScope === 'internal_research_only' || !args.allCommercialAllowed) {
    return 'INTERNAL-RESEARCH-ONLY-NO-REDISTRIBUTION';
  }
  if (args.anyShareAlikeRequired) {
    return 'CC-BY-SA-4.0';
  }
  if (args.anyAttributionRequired) {
    const firstAttribution = args.records.find((r) => r.attributionRequired);
    return firstAttribution?.spdxLicence ?? 'OPEN-WITH-ATTRIBUTION';
  }
  return 'CC0-1.0';
}
