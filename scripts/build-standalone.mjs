#!/usr/bin/env node
/**
 * FIREBRAND Stage 8 — Reproducible Standalone Engine Build & Packaging Script.
 *
 * Usage:
 *   node scripts/build-standalone.mjs          # Build Node.js bundle + host native binary
 *   node scripts/build-standalone.mjs --all    # Also attempt cross-platform Bun targets
 *
 * Outputs (in dist-standalone/):
 * - firebrand-uci.mjs            Zero-dependency Node.js (>=20) ESM bundle
 * - firebrand-<platform>-<arch>  Native self-contained executable (when Bun is available)
 * - SHA256SUMS.txt               Real SHA-256 digests for every generated artifact
 * - RELEASE_INFO.json            Honest release metadata, sizes, hashes & verification status
 *
 * Never creates placeholder or fake binaries. If a cross-target runtime cannot
 * be built in the current environment, it is recorded honestly as unavailable.
 */

import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'dist-standalone');
const ENTRYPOINT = path.join(ROOT_DIR, 'src/chess/standalone/cli.ts');

const ENGINE_NAME = 'FIREBRAND';
const APPROVED_LICENSE_NAME = 'Apache License, Version 2.0';
const APPROVED_LICENSE_SPDX = 'Apache-2.0';
const COPYRIGHT_HOLDER = 'M. Gnorizz';
const COPYRIGHT_YEAR = 2026;
const COPYRIGHT_NOTICE = `Copyright (c) ${COPYRIGHT_YEAR} ${COPYRIGHT_HOLDER}`;
const ROOT_LICENSE_FILE = 'LICENSE';
const BUILD_ALL = process.argv.includes('--all');
const isDirectExecution =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === __filename;

/**
 * Build honest standalone release metadata for RELEASE_INFO.json.
 * Derives version, author, and licence from package.json and requires the
 * repository-root LICENSE file to exist before declaring confirmed status.
 *
 * @param {{
 *   rootDir?: string;
 *   artifacts?: Array<Record<string, unknown>>;
 *   platforms?: Array<Record<string, unknown>>;
 *   builtAt?: string;
 * }} [options]
 */
export function buildReleaseInfo(options = {}) {
  const rootDir = options.rootDir ?? ROOT_DIR;
  const licensePath = path.join(rootDir, ROOT_LICENSE_FILE);
  if (!fs.existsSync(licensePath)) {
    throw new Error(
      `Missing repository-root ${ROOT_LICENSE_FILE} file at ${licensePath}. Cannot generate confirmed licence release metadata.`,
    );
  }

  const packageJsonPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(packageJsonPath)) {
    throw new Error(`Missing package.json at ${packageJsonPath}. Cannot derive release metadata.`);
  }

  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const packageLicense = typeof pkg.license === 'string' ? pkg.license.trim() : '';
  if (!packageLicense) {
    throw new Error(
      `Missing "license" field in ${packageJsonPath}. Expected "${APPROVED_LICENSE_SPDX}".`,
    );
  }
  if (packageLicense !== APPROVED_LICENSE_SPDX) {
    throw new Error(
      `Licence mismatch in ${packageJsonPath}: expected "${APPROVED_LICENSE_SPDX}", found "${packageLicense}".`,
    );
  }

  const version = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '';
  if (!version) {
    throw new Error(`Missing "version" field in ${packageJsonPath}.`);
  }

  const author =
    typeof pkg.author === 'string' && pkg.author.trim() ? pkg.author.trim() : COPYRIGHT_HOLDER;

  return {
    engine: ENGINE_NAME,
    version,
    author,
    protocol: 'UCI (Universal Chess Interface)',
    licenseStatus: `Confirmed — ${APPROVED_LICENSE_NAME} (SPDX: ${APPROVED_LICENSE_SPDX}), ${COPYRIGHT_NOTICE}. Full text in repository-root ${ROOT_LICENSE_FILE}.`,
    license: {
      status: 'confirmed',
      name: APPROVED_LICENSE_NAME,
      spdx: APPROVED_LICENSE_SPDX,
      copyrightHolder: COPYRIGHT_HOLDER,
      copyrightYear: COPYRIGHT_YEAR,
      copyrightNotice: COPYRIGHT_NOTICE,
      rootLicenseFile: ROOT_LICENSE_FILE,
      rootLicenseFilePresent: true,
      packageJsonLicenseField: packageLicense,
      thirdPartyNote:
        'Third-party dependencies (including chess.js under BSD-2-Clause) and any optional user-supplied external engines (e.g., Stockfish, Lc0) retain their respective licences.',
    },
    builtAt: options.builtAt ?? new Date().toISOString(),
    buildHost: {
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
    },
    supportedUciOptions: [
      {name: 'Hash', type: 'spin', default: 3, min: 1, max: 80},
      {name: 'Clear Hash', type: 'button'},
      {name: 'Use Transposition Table', type: 'check', default: true},
    ],
    wasmStatus: {
      built: false,
      reason:
        'No WebAssembly compiler toolchain (rustc/cargo/wasm-pack, AssemblyScript asc, or Emscripten emcc) is installed in this environment, and the engine core/search are implemented in TypeScript. Browser execution uses the existing Stage 4A Web Worker build.',
    },
    guiIntegration: {
      status: 'pending_blocked',
      testedApplication: null,
      cliTournamentHostTested: null,
      protocolRoundTripTested: false,
      note: 'No graphical UCI chess GUI (Arena, Cute Chess, Banksia), display server (DISPLAY unset, no Xvfb), or CLI tournament host (cutechess-cli, python-chess) is installed in this headless Linux sandbox, and sudo is unavailable. Run real OS stdin/stdout tests and interactive GUI verification separately.',
    },
    releaseReadinessStatus: {
      overall: 'pending',
      requirementA_windowsNative: 'blocked_no_windows_host_or_wine',
      requirementB_macosNativeAndSigning: 'blocked_no_macos_host_or_apple_credentials',
      requirementC_thirdPartyGui: 'blocked_no_gui_or_display_server',
      requirementD_repositoryLicence: 'confirmed_apache_2_0',
    },
    artifacts: options.artifacts ?? [],
    platforms: options.platforms ?? [],
  };
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    sha256: createHash('sha256').update(buf).digest('hex'),
    bytes: buf.length,
  };
}

function findExecutable(name) {
  const localBin = path.join(ROOT_DIR, 'node_modules', '.bin', name);
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  const probe = spawnSync('which', [name], {encoding: 'utf8'});
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim();
  }
  return null;
}

function getHostTarget() {
  if (process.platform === 'linux' && process.arch === 'x64') {
    return {id: 'linux-x64', bunTarget: 'bun-linux-x64', filename: 'firebrand-linux-x64'};
  }
  if (process.platform === 'linux' && process.arch === 'arm64') {
    return {id: 'linux-arm64', bunTarget: 'bun-linux-arm64', filename: 'firebrand-linux-arm64'};
  }
  if (process.platform === 'win32' && process.arch === 'x64') {
    return {id: 'windows-x64', bunTarget: 'bun-windows-x64', filename: 'firebrand-windows-x64.exe'};
  }
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    return {id: 'macos-arm64', bunTarget: 'bun-darwin-arm64', filename: 'firebrand-macos-arm64'};
  }
  if (process.platform === 'darwin' && process.arch === 'x64') {
    return {id: 'macos-x64', bunTarget: 'bun-darwin-x64', filename: 'firebrand-macos-x64'};
  }
  return null;
}

const ALL_TARGETS = [
  {id: 'linux-x64', bunTarget: 'bun-linux-x64', filename: 'firebrand-linux-x64'},
  {id: 'windows-x64', bunTarget: 'bun-windows-x64', filename: 'firebrand-windows-x64.exe'},
  {id: 'macos-arm64', bunTarget: 'bun-darwin-arm64', filename: 'firebrand-macos-arm64'},
  {id: 'macos-x64', bunTarget: 'bun-darwin-x64', filename: 'firebrand-macos-x64'},
];

function runStandaloneBuild() {
  // Validate licence & package metadata before cleaning dist-standalone/
  buildReleaseInfo({rootDir: ROOT_DIR, artifacts: [], platforms: []});

  fs.rmSync(OUT_DIR, {recursive: true, force: true});
  fs.mkdirSync(OUT_DIR, {recursive: true});

  const artifacts = [];
  const platformStatus = [];

  // 1. Build zero-dependency Node.js (>=20) ESM bundle via esbuild
  const esbuildBin = findExecutable('esbuild');
  if (!esbuildBin) {
    console.error('[build-standalone] ERROR: esbuild not found. Run npm install first.');
    process.exit(1);
  }

  const nodeBundlePath = path.join(OUT_DIR, 'firebrand-uci.mjs');
  const esbuildRes = spawnSync(
    esbuildBin,
    [
      ENTRYPOINT,
      '--bundle',
      '--platform=node',
      '--format=esm',
      '--target=node20',
      '--banner:js=#!/usr/bin/env node',
      `--outfile=${nodeBundlePath}`,
    ],
    {cwd: ROOT_DIR, stdio: 'inherit'},
  );

  if (esbuildRes.status !== 0 || !fs.existsSync(nodeBundlePath)) {
    console.error('[build-standalone] ERROR: Failed to bundle firebrand-uci.mjs.');
    process.exit(1);
  }

  fs.chmodSync(nodeBundlePath, 0o755);
  const nodeMeta = sha256File(nodeBundlePath);
  artifacts.push({
    file: 'firebrand-uci.mjs',
    kind: 'node_esm_bundle',
    runtimeRequirement: 'Node.js >= 20 (zero external npm dependencies)',
    bytes: nodeMeta.bytes,
    sha256: nodeMeta.sha256,
  });
  console.log(`[build-standalone] Built firebrand-uci.mjs (${nodeMeta.bytes} bytes)`);

  // 2. Build native standalone executable(s) via Bun if available
  const bunBin = findExecutable('bun');
  const hostTarget = getHostTarget();
  const targetsToBuild = BUILD_ALL ? ALL_TARGETS : hostTarget ? [hostTarget] : [];

  if (!bunBin) {
    console.warn('[build-standalone] WARN: bun not found; skipping native executable compilation.');
    for (const t of ALL_TARGETS) {
      platformStatus.push({
        platform: t.id,
        artifact: t.filename,
        built: false,
        verifiedOnTargetOs: false,
        note: 'Bun compiler not installed in build environment.',
      });
    }
  } else {
    const bunVerRes = spawnSync(bunBin, ['--version'], {encoding: 'utf8'});
    const bunVersion = bunVerRes.stdout.trim();
    console.log(`[build-standalone] Using Bun ${bunVersion} for native executable compilation.`);

    for (const target of targetsToBuild) {
      const isHost = hostTarget !== null && target.id === hostTarget.id;
      const outPath = path.join(OUT_DIR, target.filename);
      const args = [
        'build',
        '--compile',
        '--minify',
        '--no-compile-autoload-dotenv',
        '--no-compile-autoload-bunfig',
        '--no-compile-autoload-tsconfig',
        '--no-compile-autoload-package-json',
        ...(isHost ? [] : [`--target=${target.bunTarget}`]),
        ENTRYPOINT,
        `--outfile=${outPath}`,
      ];

      console.log(`[build-standalone] Compiling ${target.filename} (target=${target.bunTarget})...`);
      const res = spawnSync(bunBin, args, {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        timeout: 120_000,
      });

      if (res.status === 0 && fs.existsSync(outPath)) {
        if (!target.filename.endsWith('.exe')) {
          fs.chmodSync(outPath, 0o755);
        }
        const meta = sha256File(outPath);
        artifacts.push({
          file: target.filename,
          kind: 'native_executable',
          platform: target.id,
          compiler: `bun ${bunVersion}`,
          bytes: meta.bytes,
          sha256: meta.sha256,
        });
        platformStatus.push({
          platform: target.id,
          artifact: target.filename,
          built: true,
          isHostBuild: isHost,
          verifiedOnTargetOs: false,
          codeSigning: {
            status: target.id.startsWith('linux-')
              ? 'not_applicable'
              : target.id.startsWith('windows-')
                ? 'unsigned'
                : 'unsigned_for_distribution',
            signed: false,
          },
          notarization: {
            status: target.id.startsWith('macos-') ? 'not_notarized' : 'not_applicable',
            notarized: false,
          },
          note: isHost
            ? 'Compiled on host OS; run tests/standalone/uci-process.test.ts to verify execution.'
            : 'Cross-compiled; requires verification on target OS.',
        });
        console.log(`[build-standalone] Built ${target.filename} (${meta.bytes} bytes)`);
      } else {
        const errDetail = (res.stderr || res.stdout || '').trim().split('\n').slice(-4).join(' | ');
        if (fs.existsSync(outPath)) {
          fs.rmSync(outPath, {force: true});
        }
        platformStatus.push({
          platform: target.id,
          artifact: target.filename,
          built: false,
          isHostBuild: isHost,
          verifiedOnTargetOs: false,
          note: errDetail || `bun build --compile failed with exit code ${res.status}.`,
        });
        console.warn(
          `[build-standalone] SKIPPED ${target.filename}: ${errDetail || `exit ${res.status}`}`,
        );
      }
    }

    for (const t of ALL_TARGETS) {
      if (!targetsToBuild.some((x) => x.id === t.id)) {
        platformStatus.push({
          platform: t.id,
          artifact: t.filename,
          built: false,
          verifiedOnTargetOs: false,
          note: 'Not requested in default host-only build. Run with --all to attempt cross-compilation.',
        });
      }
    }
  }

  // 3. Generate SHA256SUMS.txt
  const checksumLines = artifacts.map((a) => `${a.sha256}  ${a.file}`);
  fs.writeFileSync(path.join(OUT_DIR, 'SHA256SUMS.txt'), `${checksumLines.join('\n')}\n`, 'utf8');

  // 4. Generate honest RELEASE_INFO.json
  const releaseInfo = buildReleaseInfo({
    rootDir: ROOT_DIR,
    artifacts,
    platforms: platformStatus,
  });

  fs.writeFileSync(
    path.join(OUT_DIR, 'RELEASE_INFO.json'),
    `${JSON.stringify(releaseInfo, null, 2)}\n`,
    'utf8',
  );

  console.log('[build-standalone] Wrote SHA256SUMS.txt and RELEASE_INFO.json');
}

if (isDirectExecution) {
  runStandaloneBuild();
}
