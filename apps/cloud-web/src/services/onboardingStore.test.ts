import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearActiveCloudOnboarding,
  clearGitHubReturnIntent,
  clearInvitedWorkspace,
  isInvitedWelcomePending,
  isSetupHubDismissed,
  markInvitedWorkspace,
  ONBOARDING_TTL_MS,
  readActiveCloudOnboarding,
  readGitHubReturnIntent,
  saveActiveCloudOnboarding,
  saveGitHubReturnIntent,
  setSetupHubDismissed,
} from './onboardingStore';

/** The tests run in Node, so the page's `window` is a stand-in with just what the module reads. */
function storage(items: Map<string, string> = new Map()) {
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    },
  });
  return items;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('onboardingStore', () => {
  it('remembers setup hub dismissal per workspace and lets it be restored', () => {
    storage();
    expect(isSetupHubDismissed('ws-sprocket')).toBe(false);
    expect(isSetupHubDismissed('ws-other')).toBe(false);

    setSetupHubDismissed('ws-sprocket', true);
    expect(isSetupHubDismissed('ws-sprocket')).toBe(true);
    expect(isSetupHubDismissed('ws-other')).toBe(false);

    setSetupHubDismissed('ws-sprocket', false);
    expect(isSetupHubDismissed('ws-sprocket')).toBe(false);
  });

  it('tracks newly joined invited workspaces per workspace and retires them cleanly', () => {
    storage();
    expect(isInvitedWelcomePending('ws-sprocket')).toBe(false);

    markInvitedWorkspace('ws-sprocket');
    expect(isInvitedWelcomePending('ws-sprocket')).toBe(true);
    expect(isInvitedWelcomePending('ws-other')).toBe(false);

    clearInvitedWorkspace('ws-sprocket');
    expect(isInvitedWelcomePending('ws-sprocket')).toBe(false);
  });

  it('persists active full-canvas cloud onboarding state, scopes by workspace, expires after 30 minutes, and clears cleanly', () => {
    const items = storage();
    const t0 = 1_700_000_000_000;

    saveActiveCloudOnboarding(
      {
        workspaceId: 'ws-sprocket',
        step: 'github',
        originId: 'code-review-team',
        factoryName: 'PR Reviewer',
        nameEdited: true,
        teamId: 'team-general',
        harness: 'claude',
        repositories: ['sprocket/catalog-portal'],
      },
      t0,
    );

    expect(readActiveCloudOnboarding('ws-sprocket', t0 + 1000)).toEqual({
      workspaceId: 'ws-sprocket',
      step: 'github',
      originId: 'code-review-team',
      factoryName: 'PR Reviewer',
      nameEdited: true,
      teamId: 'team-general',
      harness: 'claude',
      repositories: ['sprocket/catalog-portal'],
      savedAt: t0,
    });

    // Different workspace does not read another workspace's onboarding state.
    expect(readActiveCloudOnboarding('ws-other', t0 + 1000)).toBeNull();

    // Past the 30-minute TTL, stale state is dropped automatically.
    expect(readActiveCloudOnboarding('ws-sprocket', t0 + ONBOARDING_TTL_MS + 1)).toBeNull();
    expect(items.size).toBe(0);

    // Explicit clear removes immediately.
    saveActiveCloudOnboarding(
      {
        workspaceId: 'ws-sprocket',
        step: 'goal',
        originId: null,
        factoryName: '',
        nameEdited: false,
        teamId: null,
        harness: 'codex',
        repositories: [],
      },
      t0,
    );
    clearActiveCloudOnboarding();
    expect(readActiveCloudOnboarding('ws-sprocket', t0 + 100)).toBeNull();
  });

  it('persists and validates all four GitHub return intent kinds with workspace scoping and TTL', () => {
    const items = storage();
    const t0 = 1_700_000_000_000;

    // 1. cloud-onboarding
    saveGitHubReturnIntent({ kind: 'cloud-onboarding', workspaceId: 'ws-sprocket' }, t0);
    expect(readGitHubReturnIntent('ws-sprocket', t0 + 5000)).toEqual({
      kind: 'cloud-onboarding',
      workspaceId: 'ws-sprocket',
      savedAt: t0,
    });
    expect(readGitHubReturnIntent('ws-other', t0 + 5000)).toBeNull();

    // 2. factory-dialog
    saveGitHubReturnIntent(
      {
        kind: 'factory-dialog',
        workspaceId: 'ws-sprocket',
        step: 'github',
        originId: 'bug-fixer',
        factoryName: 'Bug triage',
        nameEdited: true,
        teamId: 'team-eng',
        harness: 'codex',
        repositories: ['sprocket/catalog-portal'],
        firstRun: false,
        behindHash: '#/factories',
      },
      t0,
    );
    expect(readGitHubReturnIntent('ws-sprocket', t0 + 5000)).toEqual({
      kind: 'factory-dialog',
      workspaceId: 'ws-sprocket',
      step: 'github',
      originId: 'bug-fixer',
      factoryName: 'Bug triage',
      nameEdited: true,
      teamId: 'team-eng',
      harness: 'codex',
      repositories: ['sprocket/catalog-portal'],
      firstRun: false,
      behindHash: '#/factories',
      savedAt: t0,
    });

    // 3. overview-hub
    saveGitHubReturnIntent({ kind: 'overview-hub', workspaceId: 'ws-sprocket' }, t0);
    expect(readGitHubReturnIntent('ws-sprocket', t0 + 5000)).toEqual({
      kind: 'overview-hub',
      workspaceId: 'ws-sprocket',
      savedAt: t0,
    });

    // 4. factory-session
    saveGitHubReturnIntent(
      { kind: 'factory-session', workspaceId: 'ws-sprocket', factoryId: 'fac-1' },
      t0,
    );
    expect(readGitHubReturnIntent('ws-sprocket', t0 + 5000)).toEqual({
      kind: 'factory-session',
      workspaceId: 'ws-sprocket',
      factoryId: 'fac-1',
      savedAt: t0,
    });

    // Expired intent clears itself.
    expect(readGitHubReturnIntent('ws-sprocket', t0 + ONBOARDING_TTL_MS + 1)).toBeNull();
    expect(items.size).toBe(0);

    // Explicit clear removes immediately.
    saveGitHubReturnIntent({ kind: 'overview-hub', workspaceId: 'ws-sprocket' }, t0);
    clearGitHubReturnIntent();
    expect(readGitHubReturnIntent('ws-sprocket', t0 + 100)).toBeNull();
  });

  it('drops corrupted or malformed persisted records cleanly', () => {
    const items = storage();
    items.set('consola-cloud.onboarding.active-cloud', '{not json');
    items.set('consola-cloud.onboarding.github-return', JSON.stringify({ kind: 'bogus' }));

    expect(readActiveCloudOnboarding('ws-sprocket')).toBeNull();
    expect(readGitHubReturnIntent('ws-sprocket')).toBeNull();
    expect(items.size).toBe(0);
  });

  it('defaults to empty/false and never throws when storage refuses', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('SecurityError');
        },
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
        removeItem: () => {
          throw new Error('SecurityError');
        },
      },
    });
    expect(isSetupHubDismissed('ws-sprocket')).toBe(false);
    expect(isInvitedWelcomePending('ws-sprocket')).toBe(false);
    expect(readActiveCloudOnboarding('ws-sprocket')).toBeNull();
    expect(readGitHubReturnIntent('ws-sprocket')).toBeNull();
    expect(() => setSetupHubDismissed('ws-sprocket', true)).not.toThrow();
    expect(() => markInvitedWorkspace('ws-sprocket')).not.toThrow();
    expect(() => clearInvitedWorkspace('ws-sprocket')).not.toThrow();
    expect(() =>
      saveActiveCloudOnboarding({
        workspaceId: 'ws-sprocket',
        step: 'goal',
        originId: null,
        factoryName: '',
        nameEdited: false,
        teamId: null,
        harness: 'claude',
        repositories: [],
      }),
    ).not.toThrow();
    expect(() => clearActiveCloudOnboarding()).not.toThrow();
    expect(() =>
      saveGitHubReturnIntent({ kind: 'overview-hub', workspaceId: 'ws-sprocket' }),
    ).not.toThrow();
    expect(() => clearGitHubReturnIntent()).not.toThrow();
  });
});
