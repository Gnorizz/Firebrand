import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';
import {buildReleaseInfo} from '../../scripts/build-standalone.mjs';

const ROOT_DIR = path.resolve(__dirname, '../..');
const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firebrand-release-meta-'));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(fullPath), {recursive: true});
    fs.writeFileSync(fullPath, content, 'utf8');
  }
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

describe('Stage 8 — Standalone release metadata generation (Apache-2.0)', () => {
  it('generates confirmed Apache-2.0 licence metadata and preserves pending release-readiness checks from repository files', () => {
    const metadata = buildReleaseInfo({
      rootDir: ROOT_DIR,
      builtAt: '2026-12-27T00:00:00.000Z',
      artifacts: [],
      platforms: [],
    });

    // Version and author derived from repository package.json
    expect(metadata.engine).toBe('FIREBRAND');
    expect(metadata.version).toBe('0.4.0-alpha');
    expect(metadata.author).toBe('M. Gnorizz');

    // Confirmed Apache-2.0 licence metadata
    expect(metadata.licenseStatus).toContain('Confirmed');
    expect(metadata.licenseStatus).toContain('Apache License, Version 2.0');
    expect(metadata.licenseStatus).toContain('Apache-2.0');
    expect(metadata.licenseStatus).toContain('Copyright (c) 2026 M. Gnorizz');
    expect(metadata.license).toMatchObject({
      status: 'confirmed',
      name: 'Apache License, Version 2.0',
      spdx: 'Apache-2.0',
      copyrightHolder: 'M. Gnorizz',
      copyrightYear: 2026,
      copyrightNotice: 'Copyright (c) 2026 M. Gnorizz',
      rootLicenseFile: 'LICENSE',
      rootLicenseFilePresent: true,
      packageJsonLicenseField: 'Apache-2.0',
    });

    // Unresolved requirements remain strictly pending
    expect(metadata.releaseReadinessStatus).toEqual({
      overall: 'pending',
      requirementA_windowsNative: 'blocked_no_windows_host_or_wine',
      requirementB_macosNativeAndSigning: 'blocked_no_macos_host_or_apple_credentials',
      requirementC_thirdPartyGui: 'blocked_no_gui_or_display_server',
      requirementD_repositoryLicence: 'confirmed_apache_2_0',
    });

    expect(metadata.guiIntegration.status).toBe('pending_blocked');
    expect(metadata.guiIntegration.testedApplication).toBeNull();
  });

  it('derives version and author directly from package.json in an isolated fixture', () => {
    const fixtureDir = createTempRepo({
      LICENSE: 'Apache License\nVersion 2.0, January 2004\n',
      'package.json': JSON.stringify({
        name: 'firebrand-fixture',
        version: '0.4.0-alpha',
        author: 'M. Gnorizz',
        license: 'Apache-2.0',
      }),
    });

    const metadata = buildReleaseInfo({rootDir: fixtureDir, artifacts: [], platforms: []});

    expect(metadata.version).toBe('0.4.0-alpha');
    expect(metadata.author).toBe('M. Gnorizz');
    expect(metadata.license.packageJsonLicenseField).toBe('Apache-2.0');
    expect(metadata.license.rootLicenseFile).toBe('LICENSE');
    expect(metadata.license.rootLicenseFilePresent).toBe(true);
    expect(metadata.releaseReadinessStatus.overall).toBe('pending');
  });

  it('throws a clear error instead of confirming licence when root LICENSE is missing', () => {
    const fixtureDir = createTempRepo({
      'package.json': JSON.stringify({
        name: 'firebrand-fixture',
        version: '0.4.0-alpha',
        author: 'M. Gnorizz',
        license: 'Apache-2.0',
      }),
    });

    expect(() => buildReleaseInfo({rootDir: fixtureDir})).toThrow(/Missing repository-root LICENSE/);
  });

  it('throws a clear error when package.json licence is missing or conflicts with Apache-2.0', () => {
    const missingLicenseFieldDir = createTempRepo({
      LICENSE: 'Apache License\nVersion 2.0\n',
      'package.json': JSON.stringify({
        name: 'firebrand-fixture',
        version: '0.4.0-alpha',
        author: 'M. Gnorizz',
      }),
    });
    expect(() => buildReleaseInfo({rootDir: missingLicenseFieldDir})).toThrow(
      /Missing "license" field/,
    );

    const conflictingLicenseDir = createTempRepo({
      LICENSE: 'Apache License\nVersion 2.0\n',
      'package.json': JSON.stringify({
        name: 'firebrand-fixture',
        version: '0.4.0-alpha',
        author: 'M. Gnorizz',
        license: 'MIT',
      }),
    });
    expect(() => buildReleaseInfo({rootDir: conflictingLicenseDir})).toThrow(/Licence mismatch/);
  });
});
