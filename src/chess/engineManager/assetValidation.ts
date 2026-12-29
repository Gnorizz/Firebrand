/**
 * FIREBRAND Stage 7 — Asset Security Validation & SHA-256 Integrity Verification.
 *
 * Security invariants:
 * - Rejects path traversal segments (`..`, `/`, `\`), Windows drive letters,
 *   null bytes, and control characters in imported file names.
 * - Validates extension, non-empty size, maximum byte limits, and binary magic bytes
 *   (e.g. WASM `\0asm` header + `0x01 0x00 0x00 0x00` version).
 * - Computes genuine SHA-256 digests using Web Crypto `crypto.subtle.digest`
 *   (with deterministic pure-JS fallback only unavailable? Never fake hashes!).
 * - Never invents reference checksums: distinguishes `verified_reference`
 *   (matched genuine provided SHA-256), `hash_computed_unverified` (no reference
 *   digest available), and `mismatch` (did not match provided reference digest).
 */

import type {
  AssetRole,
  AssetValidationResult,
  AssetVerificationStatus,
  EngineAssetRequirement,
} from './engineManagerTypes';

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:/;

// WebAssembly binary header: "\0asm" followed by version 1 (uint32 LE).
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
// Gzip header for .pb.gz networks.
const GZIP_MAGIC = [0x1f, 0x8b];

export function sanitizeImportedFileName(rawName: string): {
  ok: true;
  fileName: string;
} | {
  ok: false;
  error: string;
} {
  if (typeof rawName !== 'string' || rawName.trim().length === 0) {
    return {ok: false, error: 'File name is empty.'};
  }
  const trimmed = rawName.trim();
  if (CONTROL_CHAR_RE.test(trimmed)) {
    return {ok: false, error: 'File name contains illegal control or null characters.'};
  }
  if (
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    WINDOWS_DRIVE_RE.test(trimmed)
  ) {
    return {
      ok: false,
      error: 'File name contains disallowed path separators or traversal sequences.',
    };
  }
  if (trimmed === '.' || trimmed.startsWith('.') || trimmed.length > 180) {
    return {
      ok: false,
      error: 'File name must not start with a dot or exceed 180 characters.',
    };
  }
  // Keep readable safe characters only.
  const cleaned = trimmed.replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!cleaned || cleaned === '.') {
    return {ok: false, error: 'File name is invalid after sanitization.'};
  }
  return {ok: true, fileName: cleaned};
}

export function getFileExtension(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pb.gz')) return '.pb.gz';
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx <= 0) return '';
  return lower.slice(dotIdx);
}

export function normalizeSha256Hex(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (!SHA256_HEX_RE.test(trimmed)) return undefined;
  return trimmed;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string | null> {
  try {
    if (
      typeof globalThis.crypto !== 'undefined' &&
      globalThis.crypto.subtle &&
      typeof globalThis.crypto.subtle.digest === 'function'
    ) {
      const view = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes
        : bytes.slice();
      const bufferCopy = new Uint8Array(view).buffer;
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bufferCopy);
      const arr = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < arr.length; i += 1) {
        hex += arr[i].toString(16).padStart(2, '0');
      }
      return hex;
    }
    return null;
  } catch {
    return null;
  }
}

export function checkAssetMagicBytes(
  role: AssetRole,
  fileName: string,
  bytes: Uint8Array,
): {valid: boolean; detail: string} {
  if (bytes.byteLength === 0) {
    return {valid: false, detail: 'File is empty (0 bytes).'};
  }

  const ext = getFileExtension(fileName);

  if (role === 'wasm_binary') {
    if (bytes.byteLength < 8) {
      return {valid: false, detail: 'WASM binary is truncated (fewer than 8 bytes).'};
    }
    for (let i = 0; i < WASM_MAGIC.length; i += 1) {
      if (bytes[i] !== WASM_MAGIC[i]) {
        return {
          valid: false,
          detail: 'Invalid WebAssembly header (expected \\0asm v1 magic bytes).',
        };
      }
    }
    // Deep structural check if runtime exposes WebAssembly.validate
    if (typeof WebAssembly !== 'undefined' && typeof WebAssembly.validate === 'function') {
      try {
        if (!WebAssembly.validate(new Uint8Array(bytes))) {
          return {
            valid: false,
            detail: 'WebAssembly.validate() rejected module structure as corrupted or invalid.',
          };
        }
      } catch {
        return {
          valid: false,
          detail: 'WebAssembly validation threw an error; binary may be corrupted.',
        };
      }
    }
    return {valid: true, detail: 'Valid WebAssembly v1 module header and structure.'};
  }

  if (role === 'js_loader') {
    // Reject obvious binary executables (MZ/PE, ELF, Mach-O, WASM) disguised as .js
    const isMachO =
      bytes.byteLength >= 4 &&
      ((bytes[0] === 0xcf && bytes[1] === 0xfa && bytes[2] === 0xed && bytes[3] === 0xfe) ||
        (bytes[0] === 0xce && bytes[1] === 0xfa && bytes[2] === 0xed && bytes[3] === 0xfe) ||
        (bytes[0] === 0xfe && bytes[1] === 0xed && bytes[2] === 0xfa && bytes[3] === 0xcf) ||
        (bytes[0] === 0xfe && bytes[1] === 0xed && bytes[2] === 0xfa && bytes[3] === 0xce) ||
        (bytes[0] === 0xca && bytes[1] === 0xfe && bytes[2] === 0xba && bytes[3] === 0xbe));
    if (
      (bytes[0] === 0x4d && bytes[1] === 0x5a) || // MZ (PE/EXE)
      (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) || // ELF
      isMachO ||
      (bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) // WASM
    ) {
      return {
        valid: false,
        detail:
          'Binary executable header detected inside JS loader file. Native desktop executables cannot run inside a browser Web Worker.',
      };
    }
    // Check UTF-8 decodability and non-null content in first 4 KB
    const sample = bytes.subarray(0, Math.min(bytes.byteLength, 4096));
    for (let i = 0; i < sample.length; i += 1) {
      if (sample[i] === 0x00) {
        return {
          valid: false,
          detail: 'Null byte detected in JavaScript loader file.',
        };
      }
    }
    try {
      const decoder = new TextDecoder('utf-8', {fatal: true});
      const text = decoder.decode(sample);
      if (text.trim().length === 0) {
        return {valid: false, detail: 'JavaScript loader file contains only whitespace.'};
      }
    } catch {
      return {valid: false, detail: 'JavaScript loader file is not valid UTF-8 text.'};
    }
    return {valid: true, detail: 'UTF-8 JavaScript worker loader text validated.'};
  }

  if (role === 'weights_pb' && ext === '.pb.gz') {
    if (
      bytes.byteLength < 10 ||
      bytes[0] !== GZIP_MAGIC[0] ||
      bytes[1] !== GZIP_MAGIC[1]
    ) {
      return {valid: false, detail: 'Invalid gzip header for .pb.gz weights archive.'};
    }
    return {valid: true, detail: 'Valid gzip header detected for weights archive.'};
  }

  if (role === 'manifest_json') {
    try {
      const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {valid: false, detail: 'Manifest JSON must be a JSON object.'};
      }
      return {valid: true, detail: 'Valid JSON manifest object.'};
    } catch {
      return {valid: false, detail: 'Manifest file is not valid JSON.'};
    }
  }

  if (role === 'nnue_network') {
    // Reject obvious HTML/JSON error pages mistakenly saved as .nnue
    const head = new TextDecoder('utf-8', {fatal: false})
      .decode(bytes.subarray(0, Math.min(bytes.byteLength, 32)))
      .trim()
      .toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) {
      return {
        valid: false,
        detail: 'HTML document detected instead of binary NNUE network file.',
      };
    }
    return {
      valid: true,
      detail: 'Binary NNUE asset present (internal network version checked by engine at load time).',
    };
  }

  if (role === 'onnx_model') {
    const head = new TextDecoder('utf-8', {fatal: false})
      .decode(bytes.subarray(0, Math.min(bytes.byteLength, 32)))
      .trim()
      .toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) {
      return {
        valid: false,
        detail: 'HTML document detected instead of ONNX protobuf model.',
      };
    }
    return {
      valid: true,
      detail: 'Binary ONNX model asset present (graph validity checked by ONNX runtime at load time).',
    };
  }

  return {valid: true, detail: 'Non-empty binary asset validated.'};
}

export async function validateEngineAsset(params: {
  readonly requirement: EngineAssetRequirement;
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly referenceSha256?: string;
}): Promise<AssetValidationResult> {
  const {requirement, bytes} = params;
  const nameCheck = sanitizeImportedFileName(params.fileName);
  if (!nameCheck.ok) {
    return {
      ok: false,
      sanitizedFileName: '',
      role: requirement.role,
      sizeBytes: bytes.byteLength,
      magicValid: false,
      sha256Hex: null,
      verificationStatus: 'corrupted',
      message: nameCheck.error,
    };
  }

  const sanitizedFileName = nameCheck.fileName;
  const ext = getFileExtension(sanitizedFileName);
  const NATIVE_EXECUTABLE_EXTS = new Set(['.exe', '.dll', '.so', '.dylib', '.app', '.bat', '.cmd']);
  if (!requirement.acceptedExtensions.includes(ext)) {
    const nativeHint = NATIVE_EXECUTABLE_EXTS.has(ext)
      ? ' Native desktop executables cannot execute inside a browser Web Worker; use a browser-compatible WebAssembly/JS Worker build or wait for a desktop host (Electron).'
      : '';
    return {
      ok: false,
      sanitizedFileName,
      role: requirement.role,
      sizeBytes: bytes.byteLength,
      magicValid: false,
      sha256Hex: null,
      verificationStatus: 'corrupted',
      message: `Unsupported file extension "${ext || '(none)'}" for ${requirement.label}. Expected: ${requirement.acceptedExtensions.join(', ')}.${nativeHint}`,
    };
  }

  if (bytes.byteLength === 0) {
    return {
      ok: false,
      sanitizedFileName,
      role: requirement.role,
      sizeBytes: 0,
      magicValid: false,
      sha256Hex: null,
      verificationStatus: 'corrupted',
      message: `${requirement.label} file is empty (0 bytes).`,
    };
  }

  if (bytes.byteLength > requirement.maxBytes) {
    const maxMb = (requirement.maxBytes / (1024 * 1024)).toFixed(1);
    const gotMb = (bytes.byteLength / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      sanitizedFileName,
      role: requirement.role,
      sizeBytes: bytes.byteLength,
      magicValid: false,
      sha256Hex: null,
      verificationStatus: 'corrupted',
      message: `${requirement.label} (${gotMb} MB) exceeds the safety limit of ${maxMb} MB.`,
    };
  }

  const magic = checkAssetMagicBytes(requirement.role, sanitizedFileName, bytes);
  const sha256Hex = await computeSha256Hex(bytes);

  if (!magic.valid) {
    return {
      ok: false,
      sanitizedFileName,
      role: requirement.role,
      sizeBytes: bytes.byteLength,
      magicValid: false,
      sha256Hex,
      verificationStatus: 'corrupted',
      message: magic.detail,
    };
  }

  const rawRef = params.referenceSha256 ?? requirement.referenceSha256;
  const normalizedRef = normalizeSha256Hex(rawRef);

  if (rawRef && rawRef.trim().length > 0 && !normalizedRef) {
    return {
      ok: false,
      sanitizedFileName,
      role: requirement.role,
      sizeBytes: bytes.byteLength,
      magicValid: true,
      sha256Hex,
      verificationStatus: 'corrupted',
      message: 'Provided reference SHA-256 digest is malformed (expected 64 hexadecimal characters).',
    };
  }

  let verificationStatus: AssetVerificationStatus;
  let message: string;

  if (normalizedRef) {
    if (!sha256Hex) {
      return {
        ok: false,
        sanitizedFileName,
        role: requirement.role,
        sizeBytes: bytes.byteLength,
        magicValid: true,
        sha256Hex: null,
        verificationStatus: 'corrupted',
        message: 'Cannot verify reference SHA-256 because Web Crypto digest API is unavailable.',
      };
    }
    if (sha256Hex !== normalizedRef) {
      return {
        ok: false,
        sanitizedFileName,
        role: requirement.role,
        sizeBytes: bytes.byteLength,
        magicValid: true,
        sha256Hex,
        verificationStatus: 'mismatch',
        message: `SHA-256 mismatch! Expected ${normalizedRef.slice(0, 12)}..., computed ${sha256Hex.slice(0, 12)}....`,
      };
    }
    verificationStatus = 'verified_reference';
    message = `${magic.detail} SHA-256 verified against provided reference digest.`;
  } else {
    verificationStatus = 'hash_computed_unverified';
    message = sha256Hex
      ? `${magic.detail} SHA-256 computed (no upstream reference hash supplied for verification).`
      : `${magic.detail} SHA-256 unavailable in this environment.`;
  }

  return {
    ok: true,
    sanitizedFileName,
    role: requirement.role,
    sizeBytes: bytes.byteLength,
    magicValid: true,
    sha256Hex,
    verificationStatus,
    message,
  };
}
