# FIREBRAND — Chess Learning & Neural Evaluation Improvement Programme

## Historical Chess Dataset Pipeline: Corrected Licensing Registry & Decompression Design

> **Programme Scope Note:** This document specifies **Phases B & C** of the separate *Chess Learning & Neural Evaluation Improvement Programme*. It is **not** a numbered stage of FIREBRAND's official roadmap (`0.4.0-alpha`, Apache-2.0, author `M. Gnorizz`) and does not alter evaluation weights, search algorithms, or existing engine behaviour.

---

## 1. Corrected External Source & Licence Registry

FIREBRAND **never collapses heterogeneous third-party datasets under a single licence class**. Every source, URL, publisher, archive digest, and obligation is tracked explicitly at both source-record and dataset-manifest boundaries.

| Source ID | Source Name & URL | Format(s) | Licence Classification | Exact Licence Identifier | Mandatory Obligations & Distribution Gate |
| --- | --- | --- | --- | --- | --- |
| `lichess_standard_games` | Lichess Open Database — Standard Rated Games (`https://database.lichess.org/`) | `.pgn.zst` | `cc0_public_domain` | `CC0-1.0` | Copyright/related rights waived worldwide. **Distributable:** Allowed for internal training, evaluation, and unrestricted downstream distribution. |
| `lichess_evaluations` | Lichess Chess Evaluations (`https://database.lichess.org/#evals`) | `.jsonl.zst` | `cc0_public_domain` | `CC0-1.0` | Public domain teacher-evaluation database (`fen`, Multi-PV `cp`/`mate`, `depth`, `knodes`, `line`). **Distributable.** |
| `lichess_elite_database` | Lichess Elite Database (`https://database.nikonoel.fr/`) | `.zip` (`.pgn`) | `cc0_public_domain` | `CC0-1.0` *(filtered Lichess standard subset)* | Underlying game data is CC0-1.0. Preserve courtesy attribution note to Niko Noel & Lichess; no proprietary barrier. **Distributable.** |
| `lichess_broadcasts` | Lichess Open Database — Broadcasts (`https://database.lichess.org/broadcast/`) | `.pgn.zst`, `.zip` | `open_with_attribution_share_alike` | `CC-BY-SA-4.0` | **NOT CC0.** OTB broadcast PGNs are licensed under **Creative Commons Attribution-ShareAlike 4.0 International (`CC BY-SA 4.0`)**. Requires explicit attribution to Lichess + licence link + indication of changes, **and** enforces **ShareAlike (`SA`)** on derivative datasets or redistributed exports. Must remain strictly isolated from Apache-2.0 or unrestricted `CC0-only` export bundles unless the export bundle itself is published under `CC BY-SA 4.0` with full attribution manifests. |
| `lumbras_gigabase_broadcasts` | Lumbra's Gigabase — Lichess Broadcast Pack (`https://lumbrasgigabase.com/`) | Compressed `.pgn` | `open_with_attribution_share_alike` | `CC-BY-SA-4.0` | Attribution + **ShareAlike (`SA`)** obligations matching Lichess Broadcasts. **Blocked** from unrestricted/non-SA bundles; exportable only in `CC BY-SA 4.0` compliant manifests. |
| `lumbras_gigabase_main` | Lumbra's Gigabase — Main Database (`https://lumbrasgigabase.com/`) | Compressed `.pgn` / SCID | `internal_research_only` *(Non-Commercial)* | `CC-BY-NC-4.0` | Requires attribution and **strictly prohibits commercial use (`-NC`)**. **Blocked** from open/commercial distributable exports; restricted to non-commercial internal research profiles. |
| `twic_weekly` | The Week in Chess (`https://theweekinchess.com/`) | `.pgn` / `.zip` | `internal_research_only` | `All Rights Reserved (Personal Use Only)` | Copyright Mark Crowther / The Week In Chess. Free for personal study only; requires explicit written permission for online apps, redistribution, or commercial projects. **Blocked** from all distributable exports and automated bulk downloads. |
| `pgn_mentor` | PGN Mentor (`https://www.pgnmentor.com/`) | `.pgn` | `unclear_unverified` | `Copyright © 64 Squares (No Open Data Licence)` | Automated multi-file downloads restricted to registered software users; lacks a formal open-data licence. **Blocked** from automated harvesting and distributable exports. |
| `fics_games` | FICS Games Database (`https://www.ficsgames.org/`) | `.pgn` | `unclear_unverified` | `Community Archive (No Formal Open Licence)` | Public FICS server archive intended for chess research/analysis, but carries no formal CC0/OSI licence badge. **Blocked** from distributable exports unless formal clearance is verified. |
| `caissabase` | Caissabase | `.si4`/`.sg4`/`.sn4` (SCID), `.pgn` | `unclear_unverified` | `No Formal Open Data Licence` | Discontinued compilation incorporating TWIC and mixed archives without a formal open licence. **Blocked** from distributable exports. |
| `ccrl_pgn` | CCRL Archives (`https://www.computerchess.org.uk/`) | `.7z` (`.pgn`) | `unclear_unverified` | `No Formal Open Data Licence (Mixed Engines)` | Engine-vs-engine archive with anti-bulk-downloader rules and mixed commercial/GPL engine origins. **Excluded** from human historical corpora and distributable exports. |

### Provenance Invariants Enforced by `ProvenanceRegistry`

1. **Exact Metadata Preservation:** Every ingested dataset item references an immutable `DatasetSourceRecord` storing `sourceId`, `sourceName`, `publisher`, `url`, `retrievedAt`, `originalFilename`, `compression`, `compressedBytes`, `sha256`, `licenceClass`, `spdxLicence`, `attributionRequired`, `attributionText`, `shareAlikeRequired`, `commercialUseAllowed`, and `redistributionPolicy`.
2. **Mixed-Licence Export Guard (`evaluateExportCompatibility`):**
   - Exporting a `distributable_unrestricted` (CC0-compatible / commercial-safe) bundle **strictly rejects** `internal_research_only`, `unclear_unverified`, **and** `open_with_attribution_share_alike` (`CC BY-SA 4.0`) records.
   - Exporting a `distributable_attribution_share_alike` (`CC BY-SA 4.0`) bundle **strictly rejects** `internal_research_only` (`CC BY-NC-4.0`, TWIC) and `unclear_unverified` records, and automatically synthesises mandatory attribution notices + ShareAlike licence requirements (`CC-BY-SA-4.0`) covering every contributing source.
   - Exporting an `internal_research_only` local audit report permits `CC0`, `CC BY-SA 4.0`, and `CC BY-NC 4.0` / personal-use local inputs, while always carrying exact non-distributable warnings and blocking public/distributable package generation.
3. **No Silent Fabrication:** Unknown fields (`elo`, `eco`, `date`, `site`, `timeControl`) stay `undefined` / `null` with explicit provenance tracking. No external dataset download is ever triggered automatically without an explicit user action.

---

## 2. Streaming Decompression & Ingestion Design

### 2.1 Format Support Matrix

| Compression | Node.js CLI / Vitest | Browser / Web Worker | External npm Deps | Enforcement Model |
| --- | --- | --- | --- | --- |
| `none` (`.pgn`, `.jsonl`) | Streaming UTF-8 decoder | Streaming UTF-8 decoder | Zero | Byte count + record size caps + `AbortSignal` |
| `gzip` (`.pgn.gz`, `.jsonl.gz`) | `node:zlib` (`createGunzip` wrapped in bounded Web `ReadableStream`) & Web `DecompressionStream('gzip')` | Native Web `DecompressionStream('gzip')` | Zero | Hard compressed cap, real-time decompressed byte cap, expansion-ratio fuse (`compressedBytes * maxRatio + tolerance`), abortable pull loop |
| `deflate` / `deflate-raw` | `node:zlib` / `DecompressionStream` | Native Web `DecompressionStream('deflate')` | Zero | Same bounded streaming wrapper |
| `zstd` (`.pgn.zst`, `.jsonl.zst`) | **Standalone CLI Streaming Adapter (`zstdCliAdapter`)** spawning validated `zstd -d -c` subprocess with byte-capped stdout pipe & SHA-256 tap | **Deferred behind `ZstdStreamDecoderAdapter` modular interface** *(no unbenchmarked decoder installed yet)* | Zero | CLI adapter enforces allowlisted argv (no shell), safe path resolution, pre-spawn file stat + SHA-256 verification, real-time stdout byte & ratio caps, immediate `SIGTERM`/`SIGKILL` on abort/limit violation, honest error if `zstd` binary is unavailable |

### 2.2 Browser-Side Zstandard Pre-Selection Benchmark Requirement

Per programme requirements, FIREBRAND intentionally **defers** adding any browser-side `.zst` library until candidate implementations (e.g., streaming WASM Zstandard vs. chunked pure-TS decoders) are benchmarked in browser Workers against:
1. **True incremental streaming behaviour** (whether compressed multi-GB inputs decode chunk-by-chunk rather than buffering an entire archive into memory like single-shot `decompress(fullBuffer)` calls).
2. **Peak heap / WASM linear memory ceiling** under sustained streaming.
3. **Mid-stream byte & expansion-ratio enforcement** (immediate termination when uncompressed output exceeds configured limits).
4. **Web Worker bundling compatibility** across Vite and Node test runners without blocking UI threads.
5. **Large-file reliability** (`> 100 MB` compressed archives with concatenated Zstandard frames / skippable frames).

Until that benchmark selects and verifies a browser streaming implementation, browser callers receive a clear `UNSUPPORTED_IN_BROWSER_YET` diagnostic advising either `.pgn.gz` / `.jsonl.gz` streaming or the validated Node CLI `.zst` adapter, while adhering to the exact `ZstdStreamDecoderAdapter` contract so plugging in the future decoder requires **zero rewrites** of the PGN or JSONL parsers.

### 2.3 Streaming Parsers, Cancellation, Progress & Resumability

- **Chunked PGN Splitter (`StreamingPgnReader`):** Operates on arbitrary decoded UTF-8 chunks without holding the full file in RAM. Respects quoted `[Tag "value"]` escapes, `;` line comments, nested `{brace}` comments, and nested `(variations)` while enforcing `maxRecordBytes` and `maxHeaderBytes` so malformed runaway braces/parens cannot exhaust memory. Extracts inline move comments (`{[%eval ...]}` / `{[%clk ...]}`), NAG glyphs (`!`, `?`, `$N`), typed PGN tags (`WhiteElo`, `BlackElo`, `ECO`, `TimeControl`, `Termination`, `UTCDate`, `FEN`, `SetUp`), raw chunk digest, and byte offsets. Malformed games never halt sibling games and are preserved verbatim in a bounded error ledger with exact byte/line/game coordinates.
- **Chunked JSONL Reader (`StreamingJsonlReader`):** Splits arbitrary UTF-8 streams on `\n`/`\r\n` safely across multi-byte UTF-8 boundaries (`TextDecoder(..., {stream: true})`), enforces per-line `maxRecordBytes`, and preserves malformed JSON lines with exact line number + byte offset + error reason.
- **Native SAN Resolution (`src/chess/dataset/san.ts`):** Pure TypeScript SAN parser & disambiguation matcher built strictly over `FirebrandCore` (`getDecodedLegalMoves()`), removing `chess.js` from FIREBRAND's independent move-validation hot path.
- **Cancellation, Progress & Checkpoints:**
  - Every stage polls `AbortSignal` between chunks/records, cleans up underlying streams/subprocesses deterministically, and persists an `IngestionCheckpoint` (including `sourceId`, `sha256`, `byteOffset`, `nextIndex`, `validCount`, `errorCount`, `skippedDueToResume`). Resumed runs fast-forward to `nextIndex` / `byteOffset` without duplicate emission.

---

## 3. Phases D & E — Game Validation, Quality Filtering & Position Extraction

- **Independent `FirebrandCore` Validation (`validator.ts`):** Every game replays from `startingFen` (default standard chess, or `[FEN "..."]` + `[SetUp "1"]`) using `FirebrandCore` and FIREBRAND's pure TypeScript SAN parser (`san.ts`). Legal games rejected by rating/date/duplicate quality filters stay distinct (`validationStatus: 'valid_complete' | 'valid_incomplete'`) from illegal or malformed games.
- **Honest Quality Filtering (`filtering.ts`):** Supports rating floors without coercing missing Elo values to `0`, explicit missing-value policies (`exclude`, `include`, `only_missing`), date ranges, ply bounds, player/event/ECO filters, duplicate modes via `GameDuplicateTracker`, and full `QualityFilterAudit` records.
- **Reproducible Position Extraction (`extractor.ts`, `phaseClassification.ts`):** Yields `ExtractedPositionRecord` entries carrying `canonicalFen`, 64-bit FIREBRAND Zobrist key (`firebrandPositionKey`), neighbouring `previousMoveUci`/`nextMoveUci` and SAN equivalents, explicit `PhaseClassificationEvidence` (`opening`, `middlegame`, `endgame`, `transitional_uncertain`), honest `tacticalPositionalCategory: 'unknown_unclassified'`, and complete game/source/licence lineage.

---

## 4. Phase F — Teacher Evaluation Acquisition & External Import

- **Strict Score Separation & Normalisation (`teacherScore.ts`):**
  - Keeps **teacher evaluations**, **PGN `[%eval ...]` comments**, **FIREBRAND static evaluations**, and **human annotations** strictly separate.
  - Preserves original `rawScore` (`centipawns` or `mate`, `perspective: 'side_to_move' | 'white'`, and `bound: 'exact' | 'lowerbound' | 'upperbound'`) alongside normalised `whiteScore` (`whiteRelativeCentipawns` or `whiteRelativeMateInMoves` + `matedSide` for mate-in-0).
  - Inverting perspective from Black-to-move (`'b'`) flips the score sign and minimax bounds (`lowerbound` <-> `upperbound`), without ever substituting synthetic centipawn constants for forced mates.
- **UCI Engine Reuse & Validation (`teacherEvaluation.ts`, `node/uciProcessAdapter.ts`):**
  - Reuses `UciEngineAdapter` and `validatePersistedOptionMap` from FIREBRAND's engine manager; enforces fixed depth, fixed nodes, or fixed time budgets, validates UCI `option` handshakes, honours `AbortSignal` cancellation, emits checkpoints (`TeacherEvaluationCheckpoint`), and verifies principal variations against `FirebrandCore`.
  - Blocks labelling FIREBRAND itself as an external teacher engine (`assertValidExternalTeacherMetadata`).
  - `createBundledStockfishNodeTransport` validates SHA-256 digests of `public/engines/stockfish/stockfish-19-lite-single.{js,wasm}` against `BUNDLED_STOCKFISH_DISTRIBUTION` before spawning an isolated CommonJS `vm` child process for headless Node execution.
- **External Evaluation Import & Quality Control:**
  - `parseLichessEvalJsonlRow` + `importExternalEvaluationAnnotations` ingest White-relative evaluation records (such as Lichess `jsonl` evals) whilst checking FEN/PV legality via `FirebrandCore`.
  - `evaluateTeacherQualityBatch` checks depth/nodes/age/mate/extreme-cp/PV length policies and flags conflicting or duplicate evaluations whilst retaining underlying records cleanly.

---

## 5. Phase G — Deduplication & Leakage-Proof Splitting

- **Canonical Game Clusters & 4-Field Position Identity (`deduplication.ts`):**
  - `DatasetDeduplicator` extends `GameDuplicateTracker` into lossless `CanonicalGameGroup[]` records (exact PGN duplicates, identical move sequences with different metadata or reversed player colours, near-duplicates, unique games) without deleting original source entries.
  - `PositionDeduplicator` keys positions by exact 4-field canonical FEN (using `getEffectiveEnPassantFile` so non-capturable phantom en-passant squares canonicalise to `-`) paired with 64-bit FIREBRAND Zobrist verification, distinguishing intra-game repeats, cross-game occurrences, and distinct move-order transpositions.
- **Deterministic Leakage-Proof Splitting (`splitting.ts`):**
  - `splitDatasetLeakageProof` supports `random_grouped`, `chronological`, `tournament_grouped`, `player_grouped`, and `historical_era_aware` strategies.
  - Atomic cluster grouping keeps exact, reversed-colour, and near-duplicate games together in one split (`train`, `validation`, or `test`).
  - Emits a SHA-256-verifiable `SplitManifest` and `SplitLeakageReport` auditing cross-split duplicate clusters, tournament overlap, player connected-component independence, chronological ordering, cross-split opening/transposition recurrences, and optional `strictCanonicalPositionIsolation` mode (documenting the opening-data reduction trade-off).

---

## 6. Phase H — Dataset Analytics & Non-Destructive Balancing

- **Evidence-Backed Composition & Concentration Diagnostics (`analytics.ts`):**
  - Computes distributions across historical eras, time controls, evidence-backed tournament categories (`ExtendedEventCategory`), board phases, outcomes (`1-0`, `0-1`, `1/2-1/2`, `*`, unknown), teacher vs PGN `[%eval]` coverage, named historical masters, top players/ECOs, Herfindahl concentration (HHI), and measurable bias/gap warnings.
  - Retains `strategicTacticalCounts.unknown_unclassified` honestly rather than fabricating tactical labels.
- **Non-Destructive Balancing (`proposeSamplingPlan`) & Exports:**
  - Produces `ProposedSamplingConfig` recommendations (`nonDestructive: true`, `applied: false`) with era/time-control/phase multipliers, player/ECO caps, estimated post-sampling counts, and explicit warnings whenever zero-count categories cannot be invented by resampling.
  - Exports analytics cleanly to JSON, CSV, and Markdown summary reports tagged with `datasetId`, `datasetVersion`, `sourceManifestSha256`, and `analysisConfigDigest`.

---

## 7. Phase I — Browser & Node Storage, Licensing-Gated Export & Round-Trip Verification

- **Storage Backends (`storage.ts`, `node/fileDatasetStore.ts`):**
  - Browser/Worker side provides `IndexedDbDatasetStore`, `MemoryDatasetStore`, and `UnavailableDatasetStore` mirroring `EngineAssetStore` with zero `node:*` imports.
  - Node side provides `NodeFileDatasetStore` with streaming `O(record)` NDJSONL shard I/O, atomic `.tmp-*` writes + `fsync` + `renameSync`, dangling temp-file crash detection, overwrite protection (`allowOverwrite: false` default), confirmation-gated deletion, and read-only inspection.
- **Licensing-Gated Multi-Format Export & Round-Trip Checks (`exporter.ts`):**
  - Gates every package through `DatasetProvenanceRegistry.evaluateExportCompatibility(sourceIds, exportScope)`:
    - `CC0-1.0` sources are permitted in `distributable_unrestricted`.
    - `CC-BY-SA-4.0` broadcast sources are blocked from `distributable_unrestricted` and trigger `LICENSE_ATTRIBUTION.txt` + `CC-BY-SA-4.0` bundle metadata under `distributable_attribution_share_alike`.
    - `CC-BY-NC-4.0`, TWIC personal-use, and `unclear_unverified` sources are blocked from all distributable scopes.
  - Supports `jsonl`, `pgn`, `csv`, `epd`, teacher JSONL + metadata sidecars, `manifest.json`, `SHA256SUMS.txt`, explicit `ExportLossReportEntry[]` documentation per format, and full `verifyExportImportRoundTrip` validation.

---

## 8. Phase J — Browser Web Worker Protocol & Standalone Node CLI

### 8.1 Browser / Worker Protocol (`workerProtocol.ts`, `datasetWorker.ts`, `workerClient.ts`)

- **Zero Node Leakage:** All files under `src/chess/dataset/*.ts` compile with zero `node:*` imports; Node-specific streaming/CLI tooling remains strictly isolated under `src/chess/dataset/node/*.ts` and `scripts/dataset-cli.mjs`.
- **Typed Lifecycle Commands & Events (`DATASET_WORKER_PROTOCOL_VERSION = 1`):** Supports `inspect_archive`, `import_dataset`, `extract_positions`, `deduplicate_dataset`, `split_dataset`, `compute_analytics`, `evaluate_stockfish`, `export_dataset`, `verify_dataset`, `resume_from_checkpoint`, and `cancel`.
- **Stale-Response Protection & Cancellation:** `DatasetWorkerClient` binds every request to a unique `operationId`, ignores stale responses or post-cancel progress frames, and forwards `AbortSignal` cancellations cleanly.
- **Browser Stockfish Teacher Integration (`createBrowserStockfishTeacherHandle`):** Verifies bundled `public/engines/stockfish/stockfish-19-lite-single.{js,wasm}` SHA-256 checksums via `StreamingSha256`, instantiates an isolated `createBrowserBlobUciTransport` + `createManagedUciAdapter`, enforces `clearHashBetweenPositions`, and guarantees disposal inside `finally`.
- **Honest Progress & Checkpoint Validation:** `buildHonestProgressPayload` sets `indeterminate: true` and `estimatedRemainingMs: null` when totals or byte-rates are unmeasurable; `validateCheckpointCompatibility` verifies `schemaVersion`, `datasetId`, `sourceId`, `sourceSha256`, `contentFormat`, `compression`, and canonical `configDigestSha256` before resuming.

### 8.2 Standalone Node CLI (`src/chess/dataset/node/datasetCli.ts`, `scripts/dataset-cli.mjs`)

- **Commands:** `inspect | validate-source | import | extract | deduplicate | split | analytics | import-evals | evaluate-stockfish | export | verify | resume`.
- **Entrypoint:** `npm run dataset:cli -- <command> [options]` (or `node --import tsx scripts/dataset-cli.mjs`).
- **Safety & Exit Codes:** `0` clean success, `2` completed with warnings / rejected games / partial checkpoint, `1` fatal validation, argument, licence-gate, or overwrite error (`--overwrite` defaults to `false`; `--dry-run`, `--json`, `--quiet`, `--append`, and `SIGINT`/`SIGTERM` atomic checkpoints supported).

---

## 9. Phase K — Verified Historical Pilot Corpus, Stockfish Teacher Run & Quality Findings

### 9.1 Pilot Dataset Summary (`firebrand-historical-pilot`, v1.0.0)

Populated end-to-end via `dataset-cli` under `datasets/store/firebrand-historical-pilot/1.0.0/` and verified package export under `datasets/exported/firebrand-historical-pilot-v1/` (strictly keeping all large raw/exported artefacts outside `src/` and `public/`).

- **Contributing Verified Open Sources (10 sources total):**
  - **5 `CC0-1.0` sources:** Mikhail Tal historical games (`.pgn.gz`, testing streaming gzip ingestion), Bobby Fischer *My 60 Memorable Games*, and 3 Lichess rated tournaments (`8Wr8GaCA` ≤1500 Rapid, `Ja6e4Y0C` ≤1700 Blitz, `zsjF1XN7` ≤2000 SuperBlitz).
  - **5 `CC-BY-SA-4.0` broadcast sources:** Lichess Broadcasts for FIDE World Championship 2024 (`n3yHJI5Y`), FIDE Candidates 2024 Open (`wEuVhT9c`), FIDE Candidates 2026 Open (`BLA70Vds`), FIDE Candidates 2026 Women (`xj4qM8Nw`), and FIDE World Rapid 2026 Boards 1–30 (`wUgQa6Qd`).
- **Licence-Gate Verification:** Attempting `validate-source` or `export --scope distributable_unrestricted` against the combined bundle returned exit code `1` (`EXPORT_LICENCE_BLOCKED`), while `--scope distributable_attribution_share_alike` succeeded (`exitCode: 0`) under resulting bundle licence `CC-BY-SA-4.0` with `LICENSE_ATTRIBUTION.txt` and complete `SHA256SUMS.txt`.
- **Pipeline Counts & Audits:**
  - Raw records parsed: **2,055** (`1` malformed PGN header at record 1 of `tal_selected_games_cc0` cleanly isolated into `malformed_records.jsonl`; `100` rejected games logged in `rejected_games.jsonl`).
  - Valid accepted games stored: **1,955** (`868` White wins, `776` Black wins, `311` draws; `912` unique players; `284` unique ECO codes).
  - Deduplication: **1,951** canonical game groups (`4` duplicate collapses, including `3` cross-source Tal/Fischer matches); **44,303** extracted positions -> **37,628** unique canonical positions (`578` transposition positions).
  - Leakage-proof split (`historical_era_aware`, seed `42`): Train `1,563` games (`35,432` pos, `79.98%`), Validation `196` games (`4,376` pos, `9.88%`), Test `196` games (`4,495` pos, `10.15%`); `0` duplicate game clusters crossing splits (`passed: true`).
  - Bundled Stockfish `19.0.2` Lite WASM (`e10041c34857abfba1cacf25f81b18efee8f41577ef25ee598fcd2d00ab8642e`) teacher run: **240** total teacher evaluations (`200` at `depth=10` across checkpointed resume batches at ~`533k` NPS / `19.0ms` median; `40` at `nodes=25000` reaching depth `9–15` at ~`500k` NPS / `50.0ms` median), `0` failed, `0` invalid PVs, `231` accepted + `9` flagged duplicates across `233` unique positions. Meanwhile `11,980` positions preserve original broadcast PGN `[%eval]` annotations strictly separately from Stockfish teacher labels.

### 9.2 Honest Limitations & Coverage Findings

- **Historical Period Gaps:** Due to strict exclusion of `CC-BY-NC-4.0`, personal-use (`TWIC`), and `unclear_unverified` (`PGN Mentor`, `Caissabase`) sources, this pilot has `147` games in `era_1950_1989` and `1,808` in `era_2010_plus`, with `0` surviving games in `pre_1950` (the 1949 Tal entries in the CC0 upstream archive had upstream header/SAN defects rejected by `FirebrandCore`) and `0` in `era_1990_2009`.
- **Endgame Truncation Finding (`--max-per-game 24` at `--ply-interval 2`):** Stopping fixed-interval extraction at ply ~48 left only `318` (`0.72%`) `endgame` positions alongside `20,586` `opening` and `19,426` `middlegame` positions (`analytics.ts` explicitly warns and clamps balancing multipliers to `4.00x`). Future training runs should switch `--strategy` to `endgame_weighted` or `phase_stratified` with higher ply coverage.
- **Execution Environment Boundaries:** Browser Web Worker DOM execution (`new Worker(..., {type: 'module'})`) and browser IndexedDB persistence remain verified at the protocol/in-process runtime bridge level in headless Node (Vitest lacks a DOM Web Worker runtime and native `zstd` CLI binary in this container), while `.pgn.gz` streaming decompression, CLI file store, export round-trip integrity, and real Stockfish WASM labelling are verified end-to-end.

---

## 10. Dataset Quality Remediation & Historical Expansion (`firebrand-historical-v2`, v2.0.0)

### 10.1 Verified Defects Remediated

1. **Pilot Malformed Double-Counting (`datasetCli.ts`):** When `streamPgnGames` emitted `!rawEvent.ok` (record `tal_selected_games_cc0#1`, `PGN_MALFORMED_HEADER`), the CLI wrote it to `malformed_records.jsonl` **and** still validated/rejected it into `rejected_games.jsonl` (`invalid_pgn`). Reconciled true pilot counts are: `2,055` raw events = `1,955` accepted + `94` filter-rejected valid + `5` illegal moves + `1` malformed header (`2,049` truly valid games, NOT `2,054`). Fixed by short-circuiting `!rawEvent.ok` exclusively to `malformed_records.jsonl` and emitting `import_audit.json` with exact cumulative balance verification.
2. **Stale Store Manifest & Lost Export Rejected Counts (`datasetCli.ts`, `exporter.ts`):** Added `refreshStoreManifest()` invoked by `extract`, `deduplicate`, `split`, `analytics`, and `evaluate-stockfish`, and preserved `rejectedGames`, `filterRejectedGames`, `illegalGames`, and `malformedRecords` in exported `manifest.json`.
3. **Strict Canonical Position Isolation (`splitting.ts`, `datasetCli.ts`):** Made `strictCanonicalPositionIsolation` owner selection order-independent (`positionId` sorted inside `train -> validation -> test`), re-verified `canonicalPositionsCrossingSplits` directly on final shards, reported `excludedByPhase` and `retentionRatio`, persisted `positions_isolated.jsonl`, `excluded_positions.jsonl`, and split-specific position shards, and enforced strict shards during `export`.
4. **Endgame Truncation & Early Starvation (`extractor.ts`, `types.ts`):** Added `full_game_strided` and `endgame_weighted` whole-game extraction strategies (reserving up to 50% per-game budget for board-classified `endgame` positions from `classifyPositionGamePhase` without arbitrary ply cutoffs) and fixed `balanced_by_phase` early-game starvation when `endgame === 0`.
5. **Deterministic Observable Board-State Features (`boardFeatures.ts`):** Added pure TypeScript, browser/Worker-safe feature extraction (`inCheck`, `isDoubleCheck`, `legalMoveCount`, `forcedSingleReply`, `isCheckmate`, `isStalemate`, passed/isolated/doubled pawns, open/half-open files, bishop pair, opposite-coloured bishops, pawn/rook endgame flags, standard material count) tagged `classificationOrigin: 'deterministic_board_state'`, while keeping `tacticalPositionalCategory: 'unknown_unclassified'` with zero fabricated strategic prose.
6. **Expanded Analytics & Warnings (`analytics.ts`):** Expanded tracked historical figures from 6 to 17 (adding Steinitz, Lasker, Alekhine, Morphy, Marshall, Botvinnik, Smyslov, Petrosian, Spassky, Kramnik, Anand), added `observableFeatureCounts`, `gameLengthHistogram`, `sourceReconciliation`, `splitLeakageSummary`, and warnings for endgame under-representation (`<10%`), teacher sparsity (`<5%`), online dominance (`>50%`), modern era skew (`>70%`), and missing metadata (`>20%`).

### 10.2 Expanded Corpus (`firebrand-historical-v2`, v2.0.0)

*Environment Note:* An ephemeral container reset removed the untracked `datasets/` directory from the pilot run; `v2.0.0` was freshly downloaded and built from verified open-licensed upstream URLs into `datasets/raw/`, `datasets/store/firebrand-historical-v2/2.0.0/`, and `datasets/exported/firebrand-historical-v2/`.

- **15 Verified Open Sources:**
  - `MIT` (`jessupthefish/chess-game-db`, Copyright (c) 2026 Steven Jessup): World Championship games 1886–2008 (`949` games converted deterministically via `scripts/convert-wcc-sql-to-pgn.mjs`; placeholder `YYYY-01-01` converted to honest `YYYY.??.??`; missing `TimeControl` omitted). *Upstream provenance caveat:* repository SQL notes `-- Source: pgnmentor.com via mainali123/Chess-Dataset`.
  - `MIT` (`Dragjon/Chess-Ai-Training`, Copyright (c) 2023 Dragjon): `Capablanca.pgn` (`597`), `Morphy.pgn` (`211`), `Staunton.pgn` (`284`), `Marshall.pgn` (`1,027`).
  - `CC0-1.0`: `tal_games_cc0.pgn.gz` (`93` streamed events, `87` accepted, `5` illegal, `1` malformed), `fischer_memorable_60_cc0.pgn` (`60`), and 3 bounded Lichess rated arenas (`--max-games 150` each: Rapid ≤1500 `138`, Blitz ≤1700 `138`, SuperBlitz ≤2000 `133`).
  - `CC-BY-SA-4.0`: Lichess Broadcasts for FIDE WC 2024 (`14`), Candidates 2024 Open (`56`), Candidates 2026 Open (`56`), Candidates 2026 Women (`56`), World Rapid 2026 Open (`390`, incl. Magnus Carlsen).
- **Reconciled Totals:** `4,243` parsed events = `4,190` accepted + `47` filter-rejected valid + `5` illegal + `1` malformed (`balanced: true`). Deduplication collapsed `131` duplicates (`126` cross-source) into `4,059` canonical game groups.
- **Historical Era Coverage:** `pre_1950`: `2,495` (`59.5%`), `era_1950_1989`: `541` (`12.9%`), `era_1990_2009`: `173` (`4.1%`), `era_2010_plus`: `981` (`23.4%`), `unknown`: `0`. All 17 tracked historical champions/masters are represented.
- **Phase Coverage (`endgame_weighted`, `--min-ply 10 --max-per-game 20`):** `83,698` extracted positions (`70,525` canonical keys): `opening` `24,697` (`29.5%`), `middlegame` `32,160` (`38.4%`), `endgame` `16,808` (`20.08%`, up from pilot `0.72%`), `transitional_uncertain` `10,033` (`12.0%`).
- **Strict Split Isolation (`historical_era_aware`, seed `42`):** `train` `3,353` games / `66,977` pos, `validation` `419` games / `7,126` pos, `test` `418` games / `7,082` pos (`81,185` retained = `97.0%`); `2,513` cross-split occurrences excluded (`opening: 2,404`, `middlegame: 104`, `endgame: 0`, `transitional_uncertain: 5`); `canonicalPositionsCrossingSplits: 0` verified independently on exported `positions.jsonl`.
- **Stockfish `19.0.2` Lite WASM Teacher Evaluations:** `1,800` valid depth-10 evaluations (`1,721` non-duplicate + `79` duplicate transpositions flagged, `0` failed, `0` conflicting, `22` mate evaluations: `13` White / `9` Black, `51.9s`); `1,755` retained in strict-isolated export (`45` fell inside `excluded_positions.jsonl`). Overall coverage `2.15%` (still honestly triggers `<5%` sparsity warning).
- **Licence-Gate & Integrity Verification:** `export --scope distributable_unrestricted` correctly blocked (`exitCode: 1`); `export --scope distributable_attribution_share_alike` succeeded (`CC-BY-SA-4.0`, `LICENSE_ATTRIBUTION.txt` preserving MIT + CC BY-SA 4.0 notices, `SHA256SUMS.txt` verified `11/11`, store shards verified `3/3`).

---

## 11. Teacher Dataset Expansion & Training Readiness (`firebrand-historical-v2`, v2.1.0)

*Snapshot & Reproducibility Note:* An earlier container snapshot rollback omitted or truncated files larger than ~100 MB in `datasets/store/firebrand-historical-v2/2.0.0/` (`games.jsonl` truncated; `positions.jsonl`, `positions_isolated.jsonl`, `positions_train.jsonl` absent) and `datasets/exported/firebrand-historical-v2/`, while all 19 raw source files in `datasets/raw/`, all Stockfish `19.0.2` Lite WASM assets, and the preserved baseline `1,800` d10 `teacher_evaluations.jsonl` remained 100% intact. Version `2.1.0` was deterministically rebuilt from `datasets/raw/` using identical parameters (`--min-ply 10 --strategy endgame_weighted --ply-interval 2 --max-per-game 20 --seed 42`, `historical_era_aware` strict isolation), reproducing `2.0.0` counts exactly (`4,243` parsed, `4,190` accepted, `47` filter-rejected, `5` illegal, `1` malformed, `4,059` canonical game groups, `83,698` extracted positions, `70,525` canonical keys, `81,185` isolated positions: `train 66,977` / `validation 7,126` / `test 7,082`).

### 11.1 New Modular Architecture (Browser/Worker-Safe vs Node-Only)

- **Browser/Worker-safe pure TypeScript modules (zero `node:*` imports):**
  - `src/chess/dataset/stratifiedSampling.ts`: Defines `TEACHER_EVALUATION_PROFILES` (`preliminary` d10, `standard` d14, `extended` d18), deterministic Mulberry32 `selectMultiStratifiedPositions()` balancing era, `GamePhaseLabel`, event tier, observable feature bucket, material bucket, and side to move with per-game/per-player caps and 4-field canonical FEN deduplication, plus `selectStabilityOverlapSubset()`.
  - `src/chess/dataset/teacherConsistency.ts`: Cross-depth stability & anomaly checks (`analyzeTeacherConsistency`) comparing `d10→d14`, `d10→d18`, and `d14→d18` using exact `NormalisedWhiteScore` fields (`whiteRelativeCentipawns`, `whiteRelativeMateInMoves`) without ever converting mates to centipawns.
  - `src/chess/dataset/metadataEnrichment.ts`: Non-destructive enrichment sidecars parsing authoritative prose classical `TimeControl` headers and extracting `WhiteFideId`/`BlackFideId`/`WhiteTitle`/`BlackTitle`, while explicitly rejecting static player-table rating snapshots as per-game Elos.
  - `src/chess/dataset/trainingExport.ts`: Versioned training-export schema (`schemaVersion: 1`) separating 6 distinct data layers and implementing a 14-check rule-based `evaluateTrainingReadiness()` returning `'ready_for_preliminary_texel' | 'ready_with_caveats' | 'not_ready_blocked'` (zero arbitrary composite magic score).
- **Node-only module (`src/chess/dataset/node/`):**
  - `nodeZlibZstdAdapter.ts`: Implements `ZstdStreamDecoderAdapter` via Node `v22.24.0` native `zlib.createZstdDecompress` with hard compressed/decompressed byte limits, expansion-ratio fuse, incremental SHA-256 verification, and `AbortSignal` cancellation.

### 11.2 Multi-Depth Stockfish `19.0.2` Lite WASM Teacher Expansion

Executed across 4 isolated `worker_threads` instances (`scripts/stockfish-shard-worker.mjs`, `scripts/expand-teacher-v2-1.mjs`, combined asset SHA-256 `e10041c34857abfba1cacf25f81b18efee8f41577ef25ee598fcd2d00ab8642e`):

- **Freshly evaluated batches (`11,320/11,320` valid, `0` failed, `0` invalid PVs):**
  - `d10a`: `6,000` positions at depth `10` (`Hash 16`, `138.5s` wall, max worker RSS `291 MB`).
  - `d10b`: `4,200` positions at depth `10` (`Hash 16`, `93.8s` wall, max worker RSS `400 MB`).
  - `d14`: `1,000` positions at depth `14` (`200` d10 overlap + `800` fresh, `Hash 16`, `134.0s` wall, max worker RSS `219 MB`).
  - `d18`: `120` positions at depth `18` (`120` d10/d14 overlap, `Hash 32`, `93.5s` wall, max worker RSS `215 MB`).
- **Merged `v2.1.0` teacher store (`13,120` total records = `1,800` preserved baseline d10 + `11,320` new):**
  - `13,120/13,120` valid, `0` failed, `0` actual-below-requested depth, `0` invalid/empty PVs, `13,120` exact bounds.
  - `12,938` centipawn records + `182` forced mate records (`102` White mate, `80` Black mate, `0` terminal zero).
  - `12,718` unique 4-field canonical FENs (`12,539` unique CP + `179` unique mate, `0` overlap; `12,717` unique `canonicalPositionKey` due to 1 en-passant normalisation difference).
  - Quality batch summary: `13,016` accepted, `25` flagged cross-depth conflicts, `79` flagged duplicate transpositions (all preserved transparently for audit).
  - Depth node/time stats: `d10` (`12,000`, median `6,908` / mean `9,739.28` nodes, mean `52.38 ms`), `d14` (`1,000`, median `57,185` / mean `78,546.53` nodes, mean `482.54 ms`), `d18` (`120`, median `390,541` / mean `432,560.20` nodes, mean `2,818.28 ms`).

### 11.3 Cross-Depth Stability & Consistency Results

| Pair | Shared | CP / Mate | Mean \|Δcp\| | Median \|Δcp\| | P90 \|Δcp\| | Max \|Δcp\| | Sign Flips (%) | ≥100 cp | Mate Sign Mismatch | Mean Node Growth |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `d10→d14` | `200` | `198 / 2` | `34.68` | `14` | `78` | `385` | `10 (5.05%)` | `16` | `0` | `10.62×` |
| `d10→d18` | `120` | `119 / 1` | `48.51` | `25` | `102` | `791` | `10 (8.40%)` | `13` | `0` | `79.65×` |
| `d14→d18` | `120` | `119 / 1` | `33.17` | `13` | `76` | `785` | `5 (4.20%)` | `6` | `0` | `7.88×` |

No `cp↔mate` transitions and no mate-sign mismatches occurred across any overlap pair.

### 11.4 Non-Destructive Historical Metadata Enrichment

- Inspected `4,190` accepted games and emitted `572` sidecar records (`metadata_enrichment.jsonl`):
  - Recovered `112` authoritative classical prose `TimeControl` headers from `lichess_bc_candidates_2026_open` (`56`) and `lichess_bc_candidates_2026_women` (`56`), transparently flagging `2` Women's headers truncated upstream at `"increment of 30"`. Effective missing `TimeControl` drops from `3,321` (`79.3%`) → `3,209` (`76.6%`).
  - Extracted `572` verified `WhiteFideId`/`BlackFideId` pairs and `572` `WhiteTitle`/`BlackTitle` game pairs.
  - Explicitly **rejected** `14` static `Player.rating` snapshots in `world_championship_1886_2008_mit.sql` (no match-date provenance; never substituted for contemporary per-game Elo).

### 11.5 Training Export v1, Split Isolation & Readiness Verdict

- **`training_examples_eligible_cp.jsonl` (33.01 MB, exported in `datasets/exported/firebrand-historical-v2.1.0/`):**
  - `18,359` eligible CP occurrence rows (`train 15,858`, `validation 1,253`, `test 1,248`; `183` mate occurrence rows excluded from CP target set; `62,643` isolated positions without teacher labels; `0` invalid/conflicting/non-exact excluded).
  - By phase (occurrence rows): `opening 7,114`, `middlegame 4,888`, `endgame 4,050`, `transitional_uncertain 2,307`.
  - By era (occurrence rows): `pre_1950 7,672`, `era_1950_1989 3,374`, `era_1990_2009 1,367`, `era_2010_plus 5,946`.
  - By depth (occurrence rows): `d10 17,141`, `d14 991`, `d18 227`.
  - **Independent cross-split verification:** **`12,539` unique canonical CP positions** (`train 10,098`, `validation 1,222`, `test 1,219`; `3,997` unique games: `3,349 / 328 / 320`), **`0`** cross-split canonical position overlaps, **`0`** cross-split game overlaps.
- **Export package integrity:** All `16/16` files in `datasets/exported/firebrand-historical-v2.1.0/SHA256SUMS.txt` verified via `sha256sum -c`.
- **14-Check Readiness Verdict (`training_readiness_report.json`):** **`ready_with_caveats`** (`0` blockers, `10` passed, `4` warnings: `player_tournament_overlap` [`382` shared players, `158` shared tournaments], `teacher_conflicts` [`25`], `teacher_duplicates` [`79`], `metadata_completeness` [`76.6%` missing Elo, `79.3%` raw / `76.6%` enriched missing `TimeControl`]).

### 11.6 Zstandard Runtime Verification Status (Node vs Browser Worker)

- **Node `v22.24.0` native `zlib.createZstdDecompress` (`nodeZlibZstdAdapter.ts`):** Verified end-to-end against real RFC 8878 `.zst`-compressed PGN streams (parity vs plain PGN, SHA-256 mismatch rejection, `AbortSignal` cancellation, and expansion-ratio fuse enforcement).
- **Standalone system `zstd` binary (`zstdCliAdapter.ts`):** Not installed in this container (`NO_ZSTD_BINARY`); subprocess CLI path remains unit-verified for safe failure rather than live-invoked against system `zstd`.
- **Browser Web Worker `.zst` streaming:** Still **deferred behind `ZstdStreamDecoderAdapter`**; no headless browser/Playwright runtime exists in this container to benchmark candidate WASM/TS decoders in live browser Workers.
