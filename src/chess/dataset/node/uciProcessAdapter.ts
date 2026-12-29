/**
 * FIREBRAND — Standalone Node.js UCI Engine Process & Stockfish WASM Adapter (Phase F).
 *
 * Bridges real OS child-process UCI binaries and the genuine bundled
 * Stockfish 19.0.2 Lite WASM distribution (`public/engines/stockfish/*`) onto
 * `UciTransportLike` cleanly without touching browser bundles.
 */

import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';
import type {UciTransportLike} from '../../arena/uci/uciAdapter';
import {BUNDLED_STOCKFISH_DISTRIBUTION} from '../../engineManager/bundledStockfish';
import {hasPathTraversalSegment} from '../provenance';

function verifyFileSha256(filePath: string, expectedSha256Hex?: string): string {
  const bytes = fs.readFileSync(filePath);
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (expectedSha256Hex && actual !== expectedSha256Hex.toLowerCase()) {
    throw new Error(
      `SHA-256 verification failed for "${filePath}": expected ${expectedSha256Hex}, observed ${actual}.`,
    );
  }
  return actual;
}

export function createNodeProcessUciTransport(params: {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
}): UciTransportLike {
  const child: ChildProcessWithoutNullStreams = spawn(params.command, [...params.args], {
    cwd: params.cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const lineListeners = new Set<(line: string) => void>();
  const errorListeners = new Set<(message: string) => void>();
  let closed = false;

  const rl = createInterface({input: child.stdout});
  rl.on('line', (line) => {
    const trimmed = line.replace(/\r$/, '').trim();
    if (!trimmed) return;
    for (const listener of lineListeners) {
      listener(trimmed);
    }
  });

  child.stderr.on('data', (chunk: Buffer) => {
    const msg = chunk.toString('utf8').trim();
    if (!msg) return;
    for (const listener of errorListeners) {
      listener(msg);
    }
  });

  child.on('error', (err) => {
    for (const listener of errorListeners) {
      listener(err.message);
    }
  });

  return {
    send(command: string) {
      if (closed || child.killed || !child.stdin.writable) return;
      child.stdin.write(`${command}\n`);
    },
    onLine(listener: (line: string) => void) {
      lineListeners.add(listener);
      return () => lineListeners.delete(listener);
    },
    onError(listener: (message: string) => void) {
      errorListeners.add(listener);
      return () => errorListeners.delete(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      rl.close();
      try {
        if (child.stdin.writable) {
          child.stdin.end();
        }
      } catch {
        // Ignore
      }
      if (!child.killed && child.exitCode === null) {
        child.kill('SIGTERM');
      }
    },
  };
}

/**
 * Spawns the repository's genuine unmodified `Stockfish 19 Lite WASM` bundle
 * inside an isolated Node.js CommonJS child process after verifying both JS loader
 * and WASM binary SHA-256 digests against `BUNDLED_STOCKFISH_DISTRIBUTION`.
 */
export function createBundledStockfishNodeTransport(options?: {
  readonly repoRoot?: string;
}): {
  readonly transport: UciTransportLike;
  readonly assetHashes: Readonly<Record<string, string>>;
  readonly combinedSha256: string;
} {
  const root = path.resolve(options?.repoRoot ?? process.cwd());
  const stockfishDir = path.join(root, 'public', 'engines', 'stockfish');

  const jsSpec = BUNDLED_STOCKFISH_DISTRIBUTION.assets.find((a) => a.role === 'js_loader');
  const wasmSpec = BUNDLED_STOCKFISH_DISTRIBUTION.assets.find((a) => a.role === 'wasm_binary');
  if (!jsSpec || !wasmSpec) {
    throw new Error('Bundled Stockfish manifest is incomplete.');
  }

  if (hasPathTraversalSegment(jsSpec.fileName) || hasPathTraversalSegment(wasmSpec.fileName)) {
    throw new Error('Invalid Stockfish asset path.');
  }

  const jsPath = path.join(stockfishDir, jsSpec.fileName);
  const wasmPath = path.join(stockfishDir, wasmSpec.fileName);
  if (!fs.existsSync(jsPath) || !fs.existsSync(wasmPath)) {
    throw new Error(
      `Bundled Stockfish assets not found under "${stockfishDir}".`,
    );
  }

  const jsHash = verifyFileSha256(jsPath, jsSpec.sha256Hex);
  const wasmHash = verifyFileSha256(wasmPath, wasmSpec.sha256Hex);
  const combinedSha256 = createHash('sha256')
    .update(`${jsHash}:${wasmHash}`)
    .digest('hex');

  // Execute the unmodified CJS Stockfish Emscripten runner cleanly even when
  // the repo root package.json sets "type": "module".
  const bootstrapCode = [
    'const fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");',
    `const p=${JSON.stringify(jsPath)};`,
    'const code=fs.readFileSync(p,"utf8");',
    'const mod={id:p,filename:p,loaded:true,exports:{}};',
    'const req=Object.assign(require,{main:mod});',
    'const fn=vm.runInThisContext("(function(exports,require,module,__filename,__dirname){"+code+"\\n})",{filename:p});',
    'fn(mod.exports,req,mod,p,path.dirname(p));',
  ].join('');

  const transport = createNodeProcessUciTransport({
    command: process.execPath,
    args: ['--input-type=commonjs', '-e', bootstrapCode],
    cwd: root,
  });

  return {
    transport,
    assetHashes: {
      [jsSpec.fileName]: jsHash,
      [wasmSpec.fileName]: wasmHash,
    },
    combinedSha256,
  };
}
