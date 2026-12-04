import { describe, expect, it } from 'vitest';
import type { HarnessUpdates } from '../../shared/harness';
import type { Label, WorkspaceUpdates } from '../../shared/workspace';
import {
  allowedGroupUpdates,
  allowedHarnessUpdates,
  allowedLabelRecord,
  allowedLabelUpdates,
  allowedScopeUpdates,
  allowedSessionUpdates,
  allowedWorkspaceUpdates,
} from './updateFilters';
import type { SessionUpdates } from './updateFilters';

describe('allowedHarnessUpdates', () => {
  it('passes through a normal update', () => {
    const result = allowedHarnessUpdates({ name: 'Work', accentColor: '#3b82f6' });

    expect(result).toEqual({ name: 'Work', accentColor: '#3b82f6' });
  });

  it('preserves an explicit binaryPath: undefined as an own key, so a clear reaches the service', () => {
    const result = allowedHarnessUpdates({ binaryPath: undefined });

    // Not `result.binaryPath === undefined` — that also passes when the key was
    // dropped entirely, which is exactly the bug that shipped.
    expect('binaryPath' in result).toBe(true);
    expect(result.binaryPath).toBeUndefined();
  });

  it('omits binaryPath entirely when the key is absent from the input', () => {
    const result = allowedHarnessUpdates({ name: 'Work' });

    expect('binaryPath' in result).toBe(false);
  });

  it('drops every forbidden field', () => {
    // Cast through `as unknown as HarnessUpdates` to model what IPC can
    // deliver once TypeScript's `Pick<>` is gone: a stale or untrusted
    // renderer is not held to the compile-time contract.
    const payload = {
      id: 'attacker-controlled',
      driverId: 'claude',
      isBuiltIn: true,
      archived: true,
      name: 'Legit rename',
    } as unknown as HarnessUpdates;

    const result = allowedHarnessUpdates(payload);

    expect(result).not.toHaveProperty('id');
    expect(result).not.toHaveProperty('driverId');
    expect(result).not.toHaveProperty('isBuiltIn');
    expect(result).not.toHaveProperty('archived');
    expect(result.name).toBe('Legit rename');
  });

  it('drops an explicit name: undefined rather than clobbering a real name', () => {
    const result = allowedHarnessUpdates({ name: undefined });

    expect('name' in result).toBe(false);
  });
});

describe('allowedWorkspaceUpdates', () => {
  it('rebuilds title settings from the allow-list and rejects invalid ones', () => {
    expect(
      allowedWorkspaceUpdates({
        sessionTitles: { source: 'pinned', harnessId: 'h', extra: 1 } as never,
      }),
    ).toEqual({ sessionTitles: { source: 'pinned', harnessId: 'h' } });
    expect(() => allowedWorkspaceUpdates({ sessionTitles: { source: 'pinned' } })).toThrow(
      'Choose valid title settings.',
    );
  });

  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

  it('accepts embedded images and strips extra uploaded fields', () => {
    const icon = { type: 'image' as const, dataUrl: png, sourcePath: '/private/logo.png' };
    expect(allowedWorkspaceUpdates({ icon })).toEqual({ icon: { type: 'image', dataUrl: png } });
  });

  it.each([
    'file:///private/logo.png',
    'https://example.com/logo.png',
    'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    'data:image/png;base64,invalid',
    `data:image/png;base64,iVBORw0KGgo${'A'.repeat(100_000)}`,
  ])('rejects non-PNG or oversized embedded images', (dataUrl) => {
    expect(() => allowedWorkspaceUpdates({ icon: { type: 'image', dataUrl } })).toThrow();
  });

  it('accepts icons and preserves reset intent without resetting on unrelated edits', () => {
    expect(allowedWorkspaceUpdates({ icon: 'emoji-rocket' })).toEqual({ icon: 'emoji-rocket' });
    expect(allowedWorkspaceUpdates({ icon: 'briefcase' })).toEqual({ icon: 'briefcase' });
    expect(allowedWorkspaceUpdates({ icon: undefined })).toHaveProperty('icon', undefined);
    expect(allowedWorkspaceUpdates({ name: 'Renamed' })).not.toHaveProperty('icon');
  });

  it.each(['unknown', '', null, 42, { id: 'rocket' }])(
    'rejects invalid icon payload %j',
    (icon) => {
      const payload = { icon } as unknown as Parameters<typeof allowedWorkspaceUpdates>[0];
      expect(() => allowedWorkspaceUpdates(payload)).toThrow('Choose a valid workspace icon.');
    },
  );

  it('drops forbidden fields', () => {
    const payload = {
      id: 'attacker-controlled',
      sessions: [],
      name: 'Legit rename',
    } as unknown as Parameters<typeof allowedWorkspaceUpdates>[0];

    const result = allowedWorkspaceUpdates(payload);

    expect(result).not.toHaveProperty('id');
    expect(result).not.toHaveProperty('sessions');
    expect(result.name).toBe('Legit rename');
  });

  it('drops an explicit name: undefined rather than clobbering a real name', () => {
    const result = allowedWorkspaceUpdates({ name: undefined });

    expect('name' in result).toBe(false);
  });

  it('turns agent browser access off, and back on by removing the field', () => {
    expect(allowedWorkspaceUpdates({ browserAgentAccess: 'off' })).toEqual({
      browserAgentAccess: 'off',
    });
    const on = allowedWorkspaceUpdates({ browserAgentAccess: undefined });
    expect('browserAgentAccess' in on && on.browserAgentAccess === undefined).toBe(true);
    expect(allowedWorkspaceUpdates({ name: 'x' })).not.toHaveProperty('browserAgentAccess');
    expect(() =>
      allowedWorkspaceUpdates({
        browserAgentAccess: 'on',
      } as unknown as WorkspaceUpdates),
    ).toThrow('Agent access to the browser is either off or absent.');
  });

  it('starts new conversations in a new worktree, and back in the current checkout by removing the field', () => {
    expect(allowedWorkspaceUpdates({ conversationCheckout: 'new-worktree' })).toEqual({
      conversationCheckout: 'new-worktree',
    });
    const current = allowedWorkspaceUpdates({ conversationCheckout: undefined });
    expect('conversationCheckout' in current && current.conversationCheckout === undefined).toBe(
      true,
    );
    expect(allowedWorkspaceUpdates({ name: 'x' })).not.toHaveProperty('conversationCheckout');
    expect(() =>
      allowedWorkspaceUpdates({
        conversationCheckout: 'previous-worktree',
      } as unknown as WorkspaceUpdates),
    ).toThrow('New conversations start in the current checkout or a new worktree.');
  });
});

describe('allowedScopeUpdates', () => {
  it('passes a rename through', () => {
    expect(allowedScopeUpdates({ name: 'renamed' })).toEqual({ name: 'renamed' });
  });

  it('allows a path change but drops derived metadata and identity', () => {
    const payload = {
      name: 'Legit rename',
      path: '/attacker/controlled',
      isGitRepo: false,
      id: 'attacker-controlled',
    } as unknown as Parameters<typeof allowedScopeUpdates>[0];

    const result = allowedScopeUpdates(payload);

    expect(result.path).toBe('/attacker/controlled');
    expect(result).not.toHaveProperty('isGitRepo');
    expect(result).not.toHaveProperty('id');
    expect(result.name).toBe('Legit rename');
  });

  it('drops an explicit name: undefined rather than clobbering a real name', () => {
    expect('name' in allowedScopeUpdates({ name: undefined })).toBe(false);
  });
});

describe('allowedGroupUpdates', () => {
  it('passes a rename through', () => {
    expect(allowedGroupUpdates({ name: 'renamed' })).toEqual({ name: 'renamed' });
  });

  it('drops conductorSessionId and archivedAt even alongside a legitimate rename', () => {
    const payload = {
      name: 'Legit rename',
      conductorSessionId: 'attacker-controlled',
      archivedAt: undefined,
      parentGroupId: 'attacker-controlled',
    } as unknown as Parameters<typeof allowedGroupUpdates>[0];

    const result = allowedGroupUpdates(payload);

    // archivedAt has its own archive/restore verbs; an explicitly-undefined
    // key here must not become a silent un-archive through the rename door.
    expect(result).not.toHaveProperty('conductorSessionId');
    expect(result).not.toHaveProperty('archivedAt');
    expect(result).not.toHaveProperty('parentGroupId');
    expect(result.name).toBe('Legit rename');
  });

  it('drops an explicit name: undefined rather than clobbering a real name', () => {
    expect('name' in allowedGroupUpdates({ name: undefined })).toBe(false);
  });
});

describe('allowedLabelRecord', () => {
  it('rebuilds the label and keeps nothing else the memento carried', () => {
    const payload = {
      id: 'l1',
      name: 'Flaky',
      emoji: '🐛',
      archivedAt: 1,
      conductorSessionId: 'c',
    } as unknown as Label;

    expect(allowedLabelRecord(payload)).toEqual({ id: 'l1', name: 'Flaky', emoji: '🐛' });
  });

  it('drops an emoji or colour that is not a string', () => {
    const payload = { id: 'l1', name: 'Flaky', emoji: 5, color: {} } as unknown as Label;

    expect(allowedLabelRecord(payload)).toEqual({ id: 'l1', name: 'Flaky' });
  });
});

describe('worktree cleanup fields', () => {
  it('takes a workspace override rebuilt from known keys, and undefined as Inherit', () => {
    expect(allowedWorkspaceUpdates({ worktreeCleanup: { mode: 'off' } })).toEqual({
      worktreeCleanup: { mode: 'off' },
    });
    const custom = allowedWorkspaceUpdates({
      worktreeCleanup: {
        mode: 'custom',
        rules: { prFinished: true, stray: 1 },
      } as unknown as WorkspaceUpdates['worktreeCleanup'],
    });
    expect(custom).toEqual({
      worktreeCleanup: {
        mode: 'custom',
        rules: {
          prFinished: true,
          sessionDeleted: false,
          settledDays: 0,
          runFinished: { enabled: false, afterMinutes: 60 },
        },
      },
    });
    const inherit = allowedWorkspaceUpdates({ worktreeCleanup: undefined });
    expect('worktreeCleanup' in inherit && inherit.worktreeCleanup === undefined).toBe(true);
    expect(allowedWorkspaceUpdates({ name: 'x' })).not.toHaveProperty('worktreeCleanup');
    expect(() =>
      allowedWorkspaceUpdates({
        worktreeCleanup: { mode: 'sometimes' } as unknown as WorkspaceUpdates['worktreeCleanup'],
      }),
    ).toThrow(/Inherit, Off or Custom/);
  });

  it('takes the session opt-out, and never the removed-worktree record', () => {
    expect(allowedSessionUpdates({ autoRemoveWorktree: 'never' })).toEqual({
      autoRemoveWorktree: 'never',
    });
    expect(() =>
      allowedSessionUpdates({ autoRemoveWorktree: 'sometimes' } as unknown as SessionUpdates),
    ).toThrow();
    const smuggled = {
      name: 'x',
      removedWorktree: { path: '/wt/a' },
    } as unknown as SessionUpdates;
    expect(allowedSessionUpdates(smuggled)).toEqual({ name: 'x' });
  });
});

describe('allowedSessionUpdates', () => {
  it('accepts labelIds and autoSettle', () => {
    const result = allowedSessionUpdates({ labelIds: ['a', 'b'], autoSettle: 'never' });

    expect(result).toEqual({ labelIds: ['a', 'b'], autoSettle: 'never' });
  });

  it('passes an explicitly-undefined labelIds or autoSettle through as a clear', () => {
    const result = allowedSessionUpdates({ labelIds: undefined, autoSettle: undefined });

    expect(Object.keys(result).sort()).toEqual(['autoSettle', 'labelIds']);
  });

  it('rejects a parentSessionId that names a session: re-parenting stays impossible', () => {
    const payload = {
      parentSessionId: 'attacker-chosen',
      name: 'Legit rename',
    } as unknown as SessionUpdates;

    const result = allowedSessionUpdates(payload);

    expect(result).not.toHaveProperty('parentSessionId');
    expect(result.name).toBe('Legit rename');
  });

  it('allows clearing parentSessionId, which is the one way out of a conductor', () => {
    const result = allowedSessionUpdates({ parentSessionId: undefined });

    expect(Object.keys(result)).toEqual(['parentSessionId']);
    expect(result.parentSessionId).toBeUndefined();
  });

  it('refuses a malformed label list or auto-settle value', () => {
    expect(() => allowedSessionUpdates({ labelIds: 'x' } as unknown as SessionUpdates)).toThrow();
    expect(() => allowedSessionUpdates({ labelIds: [1] } as unknown as SessionUpdates)).toThrow();
    expect(() =>
      allowedSessionUpdates({ autoSettle: 'always' } as unknown as SessionUpdates),
    ).toThrow();
  });

  it('passes through a normal update', () => {
    const result = allowedSessionUpdates({ name: 'Refactor the parser', hasStarted: true });

    expect(result).toEqual({ name: 'Refactor the parser', hasStarted: true });
  });

  it('drops harnessId even alongside a legitimate field', () => {
    // Cast through `as unknown as SessionUpdates` to model what IPC can deliver
    // once TypeScript's `Pick<>` is gone. This is the invariant that matters
    // most here: the transcript lives in the harness's config directory, so a
    // rewritten harnessId would resume against the wrong profile — or nothing.
    const payload = { harnessId: 'other', name: 'Legit rename' } as unknown as SessionUpdates;

    const result = allowedSessionUpdates(payload);

    expect(result).not.toHaveProperty('harnessId');
    expect(result.name).toBe('Legit rename');
  });

  it('drops priorConversations even alongside a legitimate field', () => {
    // Only a harness switch knows what a session left behind; a renderer
    // naming conversations here would rewrite where handoffs point back to.
    const payload = {
      priorConversations: [{ harnessId: 'x', claudeSessionId: 'y', endedAt: 1, carried: 'native' }],
      name: 'Legit rename',
    } as unknown as SessionUpdates;

    const result = allowedSessionUpdates(payload);

    expect(result).not.toHaveProperty('priorConversations');
    expect(result.name).toBe('Legit rename');
  });

  it('drops model even alongside a legitimate field', () => {
    // Same invariant as harnessId, one layer along: the model is replayed on
    // every relaunch, so a rewritten one would silently move a conversation
    // onto a different model part-way through.
    const payload = { model: 'haiku', name: 'Legit rename' } as unknown as SessionUpdates;

    const result = allowedSessionUpdates(payload);

    expect(result).not.toHaveProperty('model');
    expect(result.name).toBe('Legit rename');
  });

  it("drops a step's grants", () => {
    // What a step's agent was granted is compiled by main at launch and
    // replayed on every launch: no window may write or widen it.
    const grants = {
      driverId: 'claude',
      servers: [{ name: 'grafana' }],
      skills: [],
      strict: true,
      allowedTools: ['mcp__grafana__*'],
    };
    expect(allowedSessionUpdates({ grants } as unknown as SessionUpdates)).toEqual({});
  });

  it('drops maxTurns', () => {
    // A step's turn cap, from its file, is replayed on every unattended
    // launch: like the tool policy, fixed for the session's life.
    expect(allowedSessionUpdates({ maxTurns: 9 } as unknown as SessionUpdates)).toEqual({});
  });

  it('drops every field that names the session or its terminal, and the retired lastActiveAt', () => {
    const payload = {
      id: 'attacker-controlled',
      workspaceId: 'somewhere-else',
      instanceId: 'someone-elses-pty',
      claudeSessionId: '11111111-1111-4111-8111-111111111111',
      createdAt: 0,
      lastActiveAt: 42,
    } as unknown as SessionUpdates;

    const result = allowedSessionUpdates(payload);

    expect(result).toEqual({});
  });

  it('drops an explicit name: undefined rather than clobbering a real name', () => {
    const result = allowedSessionUpdates({ name: undefined });

    expect('name' in result).toBe(false);
  });

  it('passes nameIsUserSet through alongside the rename that sets it', () => {
    const result = allowedSessionUpdates({ name: 'My name', nameIsUserSet: true });

    expect(result).toEqual({ name: 'My name', nameIsUserSet: true });
  });

  it('drops an explicit nameIsUserSet: undefined — the flag is set, never cleared', () => {
    const result = allowedSessionUpdates({ nameIsUserSet: undefined });

    expect('nameIsUserSet' in result).toBe(false);
  });

  it('passes groupId through — regrouping is organizational, not identity', () => {
    const result = allowedSessionUpdates({ groupId: 'g1' });

    expect(result).toEqual({ groupId: 'g1' });
  });

  it('preserves an explicit groupId: undefined as an own key, so leaving a group reaches the service', () => {
    const result = allowedSessionUpdates({ groupId: undefined });

    // Same mechanism as harness binaryPath: presence separates "clear this"
    // from "leave it alone".
    expect('groupId' in result).toBe(true);
    expect(result.groupId).toBeUndefined();
  });

  it('omits groupId entirely when the key is absent from the input', () => {
    const result = allowedSessionUpdates({ name: 'Renamed' });

    expect('groupId' in result).toBe(false);
  });

  it('drops scopeId, cwd and kind even alongside a legitimate field — but passes workItem through', () => {
    // The session's place, working directory and nature are fixed at
    // creation, exactly like harnessId and model: immutable by omission.
    // The work item is the one identity-adjacent field that moves: linking
    // a session to an item after the fact is an act of triage, not a change
    // of where or how it runs.
    const workItem = { provider: 'github', repo: 'a/b', type: 'pr', number: 1 } as const;
    const payload = {
      scopeId: 'other-scope',
      cwd: '/somewhere/else',
      kind: 'conductor',
      workItem,
      name: 'Legit rename',
    } as unknown as SessionUpdates;

    const result = allowedSessionUpdates(payload);

    expect(result).not.toHaveProperty('scopeId');
    expect(result).not.toHaveProperty('cwd');
    expect(result).not.toHaveProperty('kind');
    expect(result.workItem).toEqual(workItem);
    expect(result.name).toBe('Legit rename');
  });

  it('preserves an explicit workItem: undefined as an own key, so unlinking reaches the service', () => {
    const result = allowedSessionUpdates({ workItem: undefined });

    // Same mechanism as groupId: presence separates "unlink" from "leave it".
    expect('workItem' in result).toBe(true);
    expect(result.workItem).toBeUndefined();
  });

  it('omits workItem entirely when the key is absent from the input', () => {
    expect('workItem' in allowedSessionUpdates({ name: 'Renamed' })).toBe(false);
  });
});

describe('group emoji updates', () => {
  it('distinguishes an absent emoji from an explicit removal across IPC', () => {
    expect(allowedGroupUpdates({ emoji: '🇸🇪' })).toEqual({ emoji: '🇸🇪' });
    expect(allowedGroupUpdates({ name: 'Nordics' })).not.toHaveProperty('emoji');
    expect(allowedGroupUpdates({ emoji: undefined })).toHaveProperty('emoji', undefined);
  });
});

describe('allowedLabelUpdates', () => {
  it('passes name, emoji and colour and drops everything else, the id included', () => {
    const payload = { id: 'x', name: 'Bug', emoji: '🐛', color: '#f00' } as unknown as Parameters<
      typeof allowedLabelUpdates
    >[0];

    expect(allowedLabelUpdates(payload)).toEqual({ name: 'Bug', emoji: '🐛', color: '#f00' });
  });

  it('keeps an explicitly-undefined emoji as a clear', () => {
    expect(Object.keys(allowedLabelUpdates({ emoji: undefined }))).toEqual(['emoji']);
  });
});
