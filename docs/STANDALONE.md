# FIREBRAND Standalone Chess Engine — Documentation & Release Guide

- **Engine Name:** `FIREBRAND`
- **Version:** `0.4.0-alpha`
- **Official Author:** `M. Gnorizz`
- **Protocol:** Universal Chess Interface (UCI) over standard input / standard output
- **Independence:** Self-contained original TypeScript chess core (`0x88`) and alpha-beta search engine. Requires no website, no React app, no internet connection, no account, no API key, and no external chess engines (Stockfish, Lc0, etc.).
- **Licence:** Apache License, Version 2.0 (`SPDX-License-Identifier: Apache-2.0`) — `Copyright (c) 2026 M. Gnorizz`. Full text in the repository-root `LICENSE` file.

---

## 1. Running Standalone FIREBRAND

### Native Executables (no runtime installation required)

| Platform | Artifact | Format | Build & Verification Status |
| --- | --- | --- | --- |
| Linux x64 | `dist-standalone/firebrand-linux-x64` | ELF 64-bit x86-64 | Built with Bun 1.4.5 and verified via real OS process stdin/stdout tests |
| Windows x64 | `dist-standalone/firebrand-windows-x64.exe` | PE32+ console x86-64 | Cross-compiled with Bun 1.4.5; **requires verification on Windows** |
| macOS arm64 | `dist-standalone/firebrand-macos-arm64` | Mach-O 64-bit arm64 | Cross-compiled with Bun 1.4.5; **requires verification and code signing on macOS** |
| macOS x64 | `dist-standalone/firebrand-macos-x64` | Mach-O 64-bit x86_64 | Cross-compiled with Bun 1.4.5; **requires verification and code signing on macOS** |

Run directly from a terminal:

```bash
./dist-standalone/firebrand-linux-x64
```

### Zero-Dependency Node.js Bundle

Requires Node.js >= 20 (zero external npm packages):

```bash
node dist-standalone/firebrand-uci.mjs
```

---

## 2. Connecting to Third-Party UCI Chess GUIs

Configure your GUI to add a new **UCI** engine pointing to the platform executable (or `node` with `firebrand-uci.mjs`):

- **Arena Chess GUI:** `Engines` → `Install New Engine...` → select `firebrand-windows-x64.exe` (or Linux binary) → type `UCI`.
- **Cute Chess / `cutechess-cli`:** Pass `cmd=/path/to/firebrand-linux-x64 proto=uci`.
- **Banksia GUI:** `Settings` → `Engines` → `Add` → select executable → protocol `UCI`.

*Compatibility note:* Full UCI round-trip compatibility has been verified programmatically against real OS processes (`stdin`/`stdout`) using Stage 5's `parseUciLine` parser and `chess.js` legality oracle. Live interactive testing inside Arena Chess GUI, Cute Chess, and Banksia GUI has **not** yet been run in this headless Linux environment.

---

## 3. Supported UCI Commands

| Command | Behaviour |
| --- | --- |
| `uci` | Outputs `id name FIREBRAND 0.4.0-alpha`, `id author M. Gnorizz`, supported `option` lines, and `uciok`. |
| `isready` | Outputs `readyok`. |
| `debug on \| off` | Toggles emitting `info string` diagnostic lines alongside stderr output. |
| `register` | Replies `registration ok` (FIREBRAND requires no registration or key). |
| `setoption name <id> [value <x>]` | Updates supported options; invalid or unsupported values emit warnings to **stderr** only. |
| `ucinewgame` | Cancels any active search, clears transposition/ordering tables, resets to starting position. |
| `position startpos [moves ...]` | Loads standard startpos and validates/applies every move sequentially, retaining full repetition history. |
| `position fen <fen> [moves ...]` | Loads strict FEN and validates/applies every move sequentially. Invalid FEN/moves emit diagnostics to stderr and cause `go` to return `bestmove (none)`. |
| `go [depth N] [nodes N] [movetime Ms] [wtime/btime/winc/binc/movestogo] [infinite]` | Runs iterative-deepening search inside a dedicated worker thread, emitting real `info depth ... score ... nodes ... nps ... time ... pv ...` lines and `bestmove <uci>` (or `bestmove (none)` on terminal positions). |
| `stop` | Immediately signals the worker via lock-free `SharedArrayBuffer` / `Atomics` cancellation; finishes cleanly and outputs `bestmove`. |
| `quit` | Cancels active search, disposes the worker thread, and exits with code `0`. |

Standard output (`stdout`) carries **only** valid UCI protocol lines. All errors, warnings, and diagnostic logs go strictly to standard error (`stderr`).

---

## 4. Available UCI Options

Only genuinely implemented engine controls are advertised:

| Option | Type | Default | Range | Effect |
| --- | --- | --- | --- | --- |
| `Hash` | `spin` | `3` | `1..80` | Resizes the `TranspositionTable` (`20 bytes/entry`; power-of-two capacity from `sizeBits=15` ~0.63 MB to `sizeBits=22` 80.0 MB; default `3` maps to `DEFAULT_TT_SIZE_BITS=17`, ~2.5 MB). |
| `Clear Hash` | `button` | — | — | Clears the transposition table and move-ordering tables. |
| `Use Transposition Table` | `check` | `true` | `true \| false` | Enables/disables transposition table reads and writes during search. |

Unsupported capabilities (`Threads`, `MultiPV`, `Ponder`, `OwnBook`, `SyzygyPath`) are intentionally **not** advertised.

---

## 5. Source Architecture & Developer Build Instructions

### Directory Layout

- `src/chess/engine/core/` — Independent 0x88 board, attacks, legal movegen, FEN, perft.
- `src/chess/engine/search/` — Tapered evaluation, endgame scaling, alpha-beta search, TT, Zobrist, quiescence, draw detection.
- `src/chess/standalone/` — Standalone UCI runtime (zero React, DOM, or `chess.js` deps):
  - `standaloneConstants.ts` — Engine identity (`M. Gnorizz`), real option definitions, TT sizing helpers.
  - `uciCommandParser.ts` — Crash-safe engine-side UCI command parser.
  - `timeManagement.ts` — Clock allocation and `go` parameter resolution.
  - `uciEngineServer.ts` — Framework-free UCI protocol state machine and `SyncSearchBackend`.
  - `cli.ts` — Dual-mode (`isMainThread`) stdio CLI + `worker_threads` search runner with `Atomics` cancellation.

### Reproducible Build Commands

```bash
# Build Node.js ESM bundle + host native executable
npm run build:standalone

# Build Node.js ESM bundle + attempt all native targets (Linux x64, Windows x64, macOS arm64/x64)
npm run build:standalone:all
```

Outputs are placed in `dist-standalone/` alongside:
- `SHA256SUMS.txt` — Real SHA-256 digests of every produced artifact.
- `RELEASE_INFO.json` — Build host info, artifact byte sizes, checksums, supported options, and verification flags.

### Running Tests

```bash
npm test                                    # Full suite (core, search, draw integrity, Stage 4–8)
npx vitest run tests/standalone/            # Standalone UCI unit + real OS process tests
npm run lint                                # TypeScript check (tsc --noEmit)
npm run build                               # Web application production build
```

---

## 6. WebAssembly Distribution Feasibility

No standalone `.wasm` artifact is produced in Stage 8 because:
1. The FIREBRAND core and search are authored in pure TypeScript (not Rust, C, C++, or AssemblyScript).
2. No WebAssembly compiler toolchain (`rustc`/`cargo`/`wasm-pack`, `asc`, or `emcc`) is installed in this environment.
3. No placeholder or renamed JavaScript file is shipped as `.wasm`.

In browsers, FIREBRAND already runs off the main thread via the Stage 4A Web Worker (`src/chess/engine/integration/engine.worker.ts`). A true WASM build would require either a faithful port to Rust/C++/AssemblyScript verified by perft and differential suites against `chess.js`, or a future TypeScript-to-WASM toolchain.

---

## 7. Release-Readiness Verification Procedures (External Hosts Required)

### A. Windows x64 Verification (PowerShell)

Run on a genuine Windows x64 machine outside this repository:

```powershell
# Verify checksum
Get-FileHash .\firebrand-windows-x64.exe -Algorithm SHA256
# Expected: EFC48241D6F629987B626CBE773BAED94D34FF008565D5672301C03DA38F6D91

# Check Windows version & CPU architecture
systeminfo | findstr /B /C:"OS Name" /C:"OS Version" /C:"System Type"

# Interactive / scripted UCI check (handshake, search, stop, ucinewgame, quit)
@(
  "uci"
  "isready"
  "position startpos moves e2e4 c7c5 g1f3 d7d6"
  "go depth 3"
) | .\firebrand-windows-x64.exe
```

Verify interactively: `id name FIREBRAND 0.4.0-alpha`, `id author M. Gnorizz`, 3 options (`Hash`, `Clear Hash`, `Use Transposition Table`), `readyok`, legal `bestmove`, `go infinite` followed by `stop`, `ucinewgame`, clean `quit` (exit code `0`), clean `stdout` (diagnostics on `stderr` only), and no remaining child process in Task Manager.

### B. macOS ARM64 & x64 Verification, Code Signing & Notarisation

On the corresponding macOS machine (`arm64` Apple Silicon and/or `x86_64` Intel):

1. **Confirm architecture & checksum**
   ```bash
   file ./firebrand-macos-arm64 ./firebrand-macos-x64
   shasum -a 256 ./firebrand-macos-arm64 ./firebrand-macos-x64
   ```
2. **Create `entitlements.plist`** (required by Bun/JavaScriptCore under Hardened Runtime; matches the entitlements inspected inside the upstream Bun x64 Mach-O template):
   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
   <plist version="1.0">
   <dict>
     <key>com.apple.security.cs.allow-jit</key><true/>
     <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
     <key>com.apple.security.cs.disable-executable-page-protection</key><true/>
     <key>com.apple.security.cs.allow-dyld-environment-variables</key><true/>
     <key>com.apple.security.cs.disable-library-validation</key><true/>
   </dict>
   </plist>
   ```
3. **Re-sign (required because `bun build --compile` modifies the base Bun binary and invalidates any inherited signature):**
   ```bash
   # Local verification only (ad-hoc):
   codesign --force --sign - ./firebrand-macos-arm64

   # Distribution (requires Apple Developer ID Application certificate):
   security find-identity -v -p codesigning
   codesign --force --options runtime --entitlements entitlements.plist \
     --timestamp --sign "Developer ID Application: <Name> (<TEAM_ID>)" \
     -vvvv ./firebrand-macos-arm64
   codesign --verify --deep --strict --verbose=2 ./firebrand-macos-arm64
   ```
4. **Notarise with `xcrun notarytool`:**
   ```bash
   ditto -c -k --sequesterRsrc --keepParent ./firebrand-macos-arm64 ./firebrand-macos-arm64.zip
   xcrun notarytool submit ./firebrand-macos-arm64.zip \
     --keychain-profile "<PROFILE>" --wait
   ```
   *Note on stapling:* `xcrun stapler staple` does **not** support bare Mach-O executables or `.zip` archives directly. A notarised bare Mach-O validates online via Gatekeeper; to enable offline stapled validation, package the signed binary inside a `.dmg` or `.pkg` installer, notarise that container, and staple the `.dmg`/`.pkg`.
5. **Run UCI checks** (`uci`, `isready`, `position`, `go depth 3`, `go infinite` + `stop`, `ucinewgame`, `quit`) and confirm zero leftover processes (`pgrep -fl firebrand`).

Repeat steps 1–5 separately for `firebrand-macos-x64`.

### C. Third-Party UCI GUI Checklist

In Arena Chess GUI, Cute Chess, or Banksia GUI:
1. Add the native executable as an external UCI engine.
2. Confirm engine name `FIREBRAND 0.4.0-alpha`, author `M. Gnorizz`, and options (`Hash`, `Clear Hash`, `Use Transposition Table`).
3. Play a game confirming legal moves, repeated searches, stopping/restarting analysis, starting a new game, and clean engine exit with zero hangs or protocol errors.

---

## 8. Known Limitations

- Single-threaded search only (`Threads` is not supported).
- `go searchmoves` filtering is parsed safely but not yet implemented (logs a warning to `stderr` and searches all legal moves).
- `go ponder` / `ponderhit` are not supported.
- Windows executable is unsigned (Authenticode directory size `0`) and cross-compiled only; native Windows verification is pending.
- macOS ARM64 and x64 executables carry inherited upstream Bun signatures that must be replaced via re-signing on macOS; native execution, Developer ID signing, and notarisation are pending.
- Live third-party GUI testing (Arena, Cute Chess, Banksia) has not been executed in this headless container.

---

## 9. Licensing

- **Project Licence:** FIREBRAND is distributed under the **Apache License, Version 2.0** (`SPDX-License-Identifier: Apache-2.0`).
- **Copyright:** `Copyright (c) 2026 M. Gnorizz`
- **Licence Text:** The complete, unmodified official Apache License 2.0 text is provided in the repository-root `LICENSE` file.
- **Third-Party Dependencies:** Third-party npm dependencies retain their respective licences and copyright notices (for example, `chess.js` is licensed under `BSD-2-Clause`, and other dependencies use `MIT`, `Apache-2.0`, `BSD-2-Clause`, or `ISC`).
- **Optional External Engines:** External UCI engines supplied by users (such as Stockfish or Lc0) are **not** bundled with standalone FIREBRAND, are **not** relicensed under Apache-2.0, and remain independently licensed and owned by their respective authors.

