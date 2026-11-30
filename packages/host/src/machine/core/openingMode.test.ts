import { describe, expect, it } from 'vite-plus/test';
import { isRuntimeMode, openingRuntimeMode, RUNTIME_MODE_ORDER } from './openingMode.ts';
import { readOpenRequest } from './requests.ts';

describe('openingRuntimeMode', () => {
  it('opens in approval-required until the person chose a mode', () => {
    expect(openingRuntimeMode(undefined, undefined)).toBe('approval-required');
    expect(openingRuntimeMode(undefined, ['full-access'])).toBe('approval-required');
  });

  it.each(RUNTIME_MODE_ORDER)(
    'opens in %s where the harness lists no modes, so offers them all',
    (mode) => {
      expect(openingRuntimeMode(mode, undefined)).toBe(mode);
      expect(openingRuntimeMode(mode, [])).toBe(mode);
    },
  );

  it('opens in the mode asked for where the harness offers it', () => {
    expect(
      openingRuntimeMode('auto-accept-edits', ['approval-required', 'auto-accept-edits']),
    ).toBe('auto-accept-edits');
  });

  it('falls back to the nearest mode below the one asked for that the harness offers', () => {
    // Pi offers no auto.
    const pi = ['approval-required', 'auto-accept-edits', 'full-access'] as const;
    expect(openingRuntimeMode('auto', pi)).toBe('auto-accept-edits');
    // Muse offers no edits mode between its two.
    expect(openingRuntimeMode('auto', ['approval-required', 'full-access'])).toBe(
      'approval-required',
    );
  });

  it('never opens a thread in more than the person chose, else in approval-required', () => {
    expect(openingRuntimeMode('auto-accept-edits', ['full-access'])).toBe('approval-required');
    expect(openingRuntimeMode('approval-required', ['auto', 'full-access'])).toBe(
      'approval-required',
    );
  });
});

describe('an open request’s access mode', () => {
  const open = {
    sessionId: 'session-sprocket',
    cwd: '/work/catalog-portal',
    harness: { id: 'personal', driverId: 'claude', extraArgs: [] },
  };

  it('is read when it is one of the wire’s modes', () => {
    for (const mode of RUNTIME_MODE_ORDER) {
      expect(isRuntimeMode(mode)).toBe(true);
      expect(readOpenRequest({ ...open, runtimeMode: mode })).toMatchObject({ runtimeMode: mode });
    }
  });

  it('is left out when main sends none', () => {
    expect(readOpenRequest(open)).not.toHaveProperty('runtimeMode');
  });

  it.each(['bypassPermissions', 'full', '', 3, null])('refuses %j', (runtimeMode) => {
    expect(readOpenRequest({ ...open, runtimeMode })).toEqual({
      problem:
        'runtimeMode, when given, must be "approval-required", "auto-accept-edits", "auto" or "full-access".',
    });
  });
});
