/**
 * FIREBRAND Stage 7 — Official Bundled Stockfish Browser WASM Distribution Manifest.
 *
 * Source package: npm `stockfish@19.0.2` (https://github.com/nmrugg/stockfish.js)
 * License: GPL-3.0 (see /engines/stockfish/Copying.txt)
 * Build flavor: Single-threaded Lite WASM (`lite-single`) with embedded NNUE.
 *
 * - Requires zero COOP/COEP headers or SharedArrayBuffer
 * - Runs CPU-only inside a dedicated browser Web Worker
 * - All digests and sizes below are measured from the unmodified upstream files
 *   stored in `public/engines/stockfish/`.
 */

import {STOCKFISH_ENGINE_ID} from '../arena/engineRegistry';
import type {AssetRole, ImportAssetFileInput} from './engineManagerTypes';

export interface BundledStockfishAssetSpec {
  readonly role: Extract<AssetRole, 'js_loader' | 'wasm_binary'>;
  readonly fileName: string;
  readonly publicUrl: string;
  readonly mimeType: string;
  readonly expectedBytes: number;
  readonly sha256Hex: string;
}

export const BUNDLED_STOCKFISH_DISTRIBUTION = {
  engineId: STOCKFISH_ENGINE_ID,
  packageName: 'stockfish',
  packageVersion: '19.0.2',
  flavor: 'lite-single',
  displayName: 'Stockfish 19 Lite WASM (Single-Threaded)',
  license: 'GPL-3.0',
  licenseUrl: '/engines/stockfish/Copying.txt',
  sourceUrl: 'https://github.com/nmrugg/stockfish.js',
  npmTarballUrl: 'https://registry.npmjs.org/stockfish/-/stockfish-19.0.2.tgz',
  assets: [
    {
      role: 'js_loader',
      fileName: 'stockfish-19-lite-single.js',
      publicUrl: '/engines/stockfish/stockfish-19-lite-single.js',
      mimeType: 'application/javascript',
      expectedBytes: 28_360,
      sha256Hex:
        '2ecba87750dc4dbd47085c1975610980f0cedba87ebab2e47a91f43ba5c3404c',
    },
    {
      role: 'wasm_binary',
      fileName: 'stockfish-19-lite-single.wasm',
      publicUrl: '/engines/stockfish/stockfish-19-lite-single.wasm',
      mimeType: 'application/wasm',
      expectedBytes: 1_845_971,
      sha256Hex:
        'ee4f115bdb2d32cadf96cada104a05b5ec257d7ad6f57582190b49bc71f096de',
    },
  ] as readonly BundledStockfishAssetSpec[],
} as const;

export type BundledFetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  headers?: {get(name: string): string | null};
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/**
 * Fetches the unmodified upstream Stockfish 19 Lite single-threaded assets
 * from the app's same-origin static asset directory and prepares them for
 * standard SHA-256 verification and IndexedDB persistence via `importEngineAssets`.
 */
export async function fetchBundledStockfishAssets(
  fetchFn?: BundledFetchLike,
): Promise<ImportAssetFileInput[]> {
  const fetcher: BundledFetchLike | undefined =
    fetchFn ??
    (typeof globalThis.fetch === 'function'
      ? (input, init) => globalThis.fetch(input, init)
      : undefined);

  if (!fetcher) {
    throw new Error(
      'Fetch API is unavailable to retrieve bundled Stockfish WASM assets.',
    );
  }

  const results: ImportAssetFileInput[] = [];
  for (const spec of BUNDLED_STOCKFISH_DISTRIBUTION.assets) {
    const response = await fetcher(spec.publicUrl, {cache: 'no-store'});
    if (!response.ok) {
      throw new Error(
        `Failed to load ${spec.fileName} from ${spec.publicUrl} (HTTP ${response.status} ${response.statusText}).`,
      );
    }

    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength !== spec.expectedBytes) {
      throw new Error(
        `Bundled ${spec.fileName} size mismatch: expected ${spec.expectedBytes} bytes, received ${bytes.byteLength} bytes.`,
      );
    }

    results.push({
      role: spec.role,
      fileName: spec.fileName,
      mimeType: spec.mimeType,
      bytes,
      referenceSha256: spec.sha256Hex,
    });
  }

  return results;
}
