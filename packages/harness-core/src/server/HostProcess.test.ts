import { describe, expect, it, vi } from 'vite-plus/test';
import { detectLinuxLibc } from './HostProcess.ts';

describe('HostProcess.detectLinuxLibc', () => {
  it('detects gnu libc from /proc/self/maps without invoking process.report.getReport', () => {
    const getReport = vi.fn(() => ({ header: { glibcVersionRuntime: '2.39' } }));
    const maps = [
      '7f8b1c000000-7f8b1c028000 r--p 00000000 08:01 1234 /usr/lib/x86_64-linux-gnu/libc.so.6',
      '7f8b1c200000-7f8b1c202000 r--p 00000000 08:01 1235 /usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2',
    ].join('\n');

    expect(
      detectLinuxLibc({
        platform: 'linux',
        readProcMaps: () => maps,
        getReport,
      }),
    ).toBe('gnu');
    expect(getReport).not.toHaveBeenCalled();
  });

  it('detects musl libc from /proc/self/maps without invoking process.report.getReport', () => {
    const getReport = vi.fn(() => undefined);
    const maps = '7f9000000000-7f90000a0000 r-xp 00000000 08:01 99 /lib/ld-musl-x86_64.so.1\n';

    expect(
      detectLinuxLibc({
        platform: 'linux',
        readProcMaps: () => maps,
        getReport,
      }),
    ).toBe('musl');
    expect(getReport).not.toHaveBeenCalled();
  });

  it('falls back to process.report.getReport when /proc/self/maps is unreadable or inconclusive', () => {
    const gnuReport = vi.fn(() => ({ header: { glibcVersionRuntime: '2.36' } }));
    expect(
      detectLinuxLibc({
        platform: 'linux',
        readProcMaps: () => {
          throw new Error('EACCES');
        },
        getReport: gnuReport,
      }),
    ).toBe('gnu');
    expect(gnuReport).toHaveBeenCalledTimes(1);

    const muslReport = vi.fn(() => ({ header: {} }));
    expect(
      detectLinuxLibc({
        platform: 'linux',
        readProcMaps: () => '00400000-00500000 r-xp 00000000 00:00 0 [vdso]\n',
        getReport: muslReport,
      }),
    ).toBe('musl');
    expect(muslReport).toHaveBeenCalledTimes(1);
  });

  it('returns musl without reading /proc/self/maps or calling getReport on non-linux hosts', () => {
    const readProcMaps = vi.fn(() => '');
    const getReport = vi.fn(() => ({ header: { glibcVersionRuntime: '2.39' } }));

    expect(
      detectLinuxLibc({
        platform: 'darwin',
        readProcMaps,
        getReport,
      }),
    ).toBe('musl');
    expect(readProcMaps).not.toHaveBeenCalled();
    expect(getReport).not.toHaveBeenCalled();
  });
});
