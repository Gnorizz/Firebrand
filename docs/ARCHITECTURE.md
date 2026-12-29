# FIREBRAND — Website-First Architecture & Roadmap

This document defines the long-term architectural boundaries for FIREBRAND extending the Stage 1 foundation. **Stage 1 remains strictly limited to the chess foundation, rules, notation, local library, and engine boundary.** None of the Stage 2+ features described here are implemented yet.

---

## 1. Website-First Strategy

- **Primary product**: FIREBRAND is built first as a standalone React + TypeScript + Vite web application (`FIREBRAND Studio`).
- **Desktop readiness**: All chess rules, engine adapters, game orchestration, and notation logic live outside React (`src/chess/*`), enabling future desktop packaging (e.g., native shell wrapping the built web assets and spawning sandboxed local UCI subprocesses) without rewriting domain logic.
- **No premature desktop dependencies**: Electron, Tauri, native binaries, and OS-specific packages are intentionally excluded during website stages.

---

## 2. Eight Architectural Boundaries

Each layer communicates only through typed interfaces and must not bypass neighboring boundaries:

1. **Chess Rules & Position Representation** (`src/chess/game/ChessGame.ts`, `src/chess/notation/*`)
   - *Status*: **Implemented & verified in Stage 1** (backed by `chess.js@1.4.0`).
   - Authoritative legal move generation, FEN/PGN handling, terminal state detection.
2. **FIREBRAND Engine Implementation** *(planned standalone core)*
   - *Status*: **Not implemented (Stage 2+ roadmap)**.
   - Independent move generation, evaluation, search, opening recognition, endgame evaluation, and benchmarking.
   - Must never wrap or silently substitute Stockfish or another third-party engine.
   - Must compile both to standalone UCI executables (Windows, Linux, macOS) and, where feasible, WebAssembly (WASM) for in-browser execution inside Web Workers.
3. **External Engine Adapters** *(planned)*
   - *Status*: **Contract only** (`src/chess/engine/engine.types.ts`, `src/chess/engine/architecture.types.ts`).
   - Uses **UCI (Universal Chess Interface)** as the interoperability standard.
   - Isolated behind `ChessEngineAdapter` so third-party engines (Stockfish, Leela Chess Zero, user-imported UCI engines) run identically to FIREBRAND from the perspective of game orchestration.
4. **Game Orchestration** (`src/chess/game/GameController.ts`)
   - *Status*: **Human vs Human implemented & verified in Stage 1**; multi-participant / clock / engine orchestration is **planned**.
   - Coordinates turn progression, move history, undo/redo, time controls, and PGN recording across any combination of human or engine participants.
5. **Tournament Management (Engine Arena)** *(planned)*
   - *Status*: **Contract only / roadmap plan**.
   - Manages engine registrations, match scheduling, concurrent isolated game instances, pause/resume/stop controls, W/D/L statistics, estimated rating calculations, opening book selection, and reproducible match records (exact FEN, engine IDs, versions, UCI options, time controls).
   - **Concurrency invariant**: Every active game session holds its own independent `ChessGame` state and dedicated engine instance/worker handle (never sharing mutable transposition tables, search state, or global singletons between concurrent games).
6. **Web Application (`FIREBRAND Studio`)** (`src/app/*`, `src/components/*`)
   - *Status*: **Stage 1 shell implemented** (`Play`, `Game Library`, `Settings`, honest empty states for `Analysis`, `Openings`, `Training`).
   - Consumes orchestration snapshots and dispatches user actions; contains no chess legality logic and no engine search code.
7. **Hosted Developer API** *(separate future deployment)*
   - *Status*: **Contract only / roadmap plan**.
   - Separate backend service providing developer registration, API key lifecycle (creation, hashed storage, revocation, rotation), authenticated FEN analysis and best-move requests, structured evaluations, usage tracking, rate limiting, quotas, documentation, and clear error responses.
   - **Credential rule**: Private API credentials are never embedded in browser bundles.
   - **Independence rule**: Local standalone engine and browser WASM execution never require a FIREBRAND API key.
8. **Desktop Packaging** *(future optional distribution)*
   - *Status*: **Roadmap plan only**.
   - Wraps the same frontend build with a native bridge solely for executing user-approved local UCI binaries in a controlled, sandboxed subprocess environment.

---

## 3. Planned Play Modes

The orchestration layer is structured to support all seven modes in later stages:

1. Human vs Human *(active in Stage 1)*
2. Human vs FIREBRAND *(planned)*
3. FIREBRAND vs FIREBRAND *(planned)*
4. FIREBRAND vs external engine *(planned)*
5. External engine vs external engine *(planned)*
6. Configurable engine tournaments *(planned)*
7. Position-based engine challenges *(planned)*

---

## 4. External Engine Manager — Security & Licensing Rules

When implemented in later stages, the External Engine Manager must enforce:

- **Controlled execution**: External UCI engines run isolated from the UI thread (Web Worker for WASM; sandboxed subprocess with strict stdio, timeout, and cancellation limits for future desktop builds).
- **No automatic execution of untrusted binaries**: User-imported executables require explicit user selection, validation via UCI handshake (`uci` / `uciok`), and clear trust warnings before execution.
- **Authorised distribution only**: Any downloadable engine catalogue must link strictly to verified official or otherwise authorised releases.
- **Attribution & licence compliance**: Store and display engine author, licence identifier, source-code URL, and redistribution obligations. Never assume proprietary engines are freely redistributable.

---

## 5. Standalone FIREBRAND Engine Distribution Plan

Long-term release artefacts (independent of the website):

- UCI-compatible native executables for Windows, Linux, and macOS.
- WebAssembly (WASM) build for offline browser Web Worker execution.
- Full source code, reproducible build instructions, version metadata, licence file, and reproducible benchmark documentation.

---

## 6. Stage Implementation Status Matrix

| Capability | Status | Location / Notes |
| --- | --- | --- |
| Chess rules, legal moves, special moves, draws | **Implemented & verified** | `src/chess/game/ChessGame.ts`, Vitest suite (42 passing tests) |
| Move timeline, undo/redo, branching, restart, flip | **Implemented & verified** | `src/chess/game/GameController.ts` |
| FEN validation/import/export & PGN export/import | **Implemented & verified** | `src/chess/notation/FenService.ts`, `PgnService.ts` |
| Interactive chessboard, Promotion modal, Studio shell | **Implemented (compiled & type-checked)** | `src/components/*`, `src/app/*` (no headless browser tests yet) |
| Local Game Library & Settings persistence | **Implemented (compiled & type-checked)** | `src/chess/storage/localStorageService.ts` |
| Engine adapter contract & future roadmap types | **Contract only (no implementation)** | `src/chess/engine/engine.types.ts`, `architecture.types.ts` |
| FIREBRAND standalone/WASM engine | **Not implemented** | Planned for Stage 2+ |
| External Engine Manager & UCI subprocess host | **Not implemented** | Roadmap plan |
| Engine Arena & concurrent tournament runner | **Not implemented** | Roadmap plan |
| Hosted Developer API & API key management | **Not implemented** | Separate future deployment |
| Desktop packaging (Windows/Linux/macOS app) | **Not implemented** | Future packaging phase |
