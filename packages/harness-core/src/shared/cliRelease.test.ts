import { describe, expect, it } from 'vite-plus/test';

import {
  cliArchiveTarCommand,
  cliReleaseDownloadBaseUrl,
  newestCliReleaseVersion,
  parseChecksums,
  releaseAssetUrl,
} from './cliRelease.ts';
import { expectQuick, LONG } from '../testing/quick.ts';

describe('cliRelease', () => {
  it('parses sha256sum output including binary-mode markers', () => {
    const checksums = parseChecksums(
      [
        `${'a'.repeat(64)}  t3-1.2.3-linux-x64.tar.gz`,
        `${'B'.repeat(64)} *t3-1.2.3-win32-x64.zip`,
        'not a checksum line',
        '',
      ].join('\n'),
    );
    expect(checksums.get('t3-1.2.3-linux-x64.tar.gz')).toBe('a'.repeat(64));
    expect(checksums.get('t3-1.2.3-win32-x64.zip')).toBe('b'.repeat(64));
    expect(checksums.size).toBe(2);
  });

  it('extracts with the System32 bsdtar on Windows and plain tar elsewhere', () => {
    expect(cliArchiveTarCommand('linux', {})).toBe('tar');
    expect(cliArchiveTarCommand('win32', { SystemRoot: String.raw`D:\Win` })).toBe(
      String.raw`D:\Win\System32\tar.exe`,
    );
    expect(cliArchiveTarCommand('win32', {})).toBe(String.raw`C:\Windows\System32\tar.exe`);
  });

  it('picks the newest non-draft release on the requested channel', () => {
    const releases = [
      { tag_name: 'v1.2.4-preview.20260912.9', draft: true },
      { tag_name: 'v1.2.4-preview.20260912.8' },
      { tag_name: 'v1.2.4-nightly.20260912.7' },
      { tag_name: 'desktop-preview' },
      { tag_name: 'v1.2.3' },
      { tag_name: 'v1.2.3-nightly.20260911.2' },
    ];
    expect(newestCliReleaseVersion(releases, 'preview')).toBe('1.2.4-preview.20260912.8');
    expect(newestCliReleaseVersion(releases, 'nightly')).toBe('1.2.4-nightly.20260912.7');
    expect(newestCliReleaseVersion(releases, 'stable')).toBe('1.2.3');
    expect(newestCliReleaseVersion([{ tag_name: 'v1.2.3' }], 'preview')).toBeUndefined();
  });
});

describe('release download addresses', () => {
  it('join a base address without its trailing slashes', () => {
    expect(cliReleaseDownloadBaseUrl('1.2.3', ' https://mirror.test/releases/// ')).toBe(
      'https://mirror.test/releases/v1.2.3',
    );
    expect(cliReleaseDownloadBaseUrl('1.2.3', '  ')).toBe(
      cliReleaseDownloadBaseUrl('1.2.3', undefined),
    );
    expect(releaseAssetUrl('https://mirror.test/a//?token=x', 'v1', 'b c')).toBe(
      'https://mirror.test/a/v1/b%20c?token=x',
    );
  });

  it('take time in proportion to a long run of slashes that does not end the address', () => {
    const baseUrl = `https://mirror.test/${'/'.repeat(LONG)}x`;
    expectQuick(() =>
      expect(cliReleaseDownloadBaseUrl('1.2.3', baseUrl)).toBe(`${baseUrl}/v1.2.3`),
    );
  });
});
