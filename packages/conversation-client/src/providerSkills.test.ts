// t3's tests of `providerSkills.ts`. Those of its refresh atom family test the same plan as the
// composer catalog runs it, in `state/composerCatalog.test.ts`.
import type { ServerProvider } from '@consola/harness-core';
import { ProviderDriverKind, ProviderInstanceId } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import {
  getProviderSkillsForSlashMenu,
  hasCompleteProviderWorkspaceSnapshot,
  isSkillReloadCommand,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
  resolveProvidersForCwd,
} from './providerSkills.ts';

const provider = {
  instanceId: ProviderInstanceId.make('codex'),
  driver: ProviderDriverKind.make('codex'),
  enabled: true,
  installed: true,
  version: '1.0.0',
  status: 'ready',
  auth: { status: 'authenticated' },
  checkedAt: '2026-01-01T00:00:00.000Z',
  models: [],
  slashCommands: [{ name: 'global' }],
  skills: [{ name: 'global', path: '/global/SKILL.md', enabled: true }],
  workspaceSnapshots: [
    {
      cwd: '/workspace/project-a',
      checkedAt: '2026-01-01T00:01:00.000Z',
      slashCommands: [{ name: 'project' }],
      skills: [{ name: 'project', path: '/workspace/project-a/SKILL.md', enabled: true }],
    },
  ],
} satisfies ServerProvider;

describe('getProviderSkillsForSlashMenu', () => {
  it('shows one row when enabled skills share a name', () => {
    const skills = [
      {
        name: 'babysit-pr',
        path: '/Users/matt/.codex/skills/babysit-pr/SKILL.md',
        enabled: true,
      },
      {
        name: 'browser',
        path: '/Users/matt/.agents/skills/browser/SKILL.md',
        enabled: true,
      },
      {
        name: 'babysit-pr',
        path: '/Users/matt/.agents/skills/babysit-pr/SKILL.md',
        enabled: true,
      },
    ];

    expect(getProviderSkillsForSlashMenu(skills, true).map((skill) => skill.name)).toEqual([
      'babysit-pr',
      'browser',
    ]);
  });

  it('keeps an enabled skill when a disabled duplicate appears first', () => {
    const enabledSkill = {
      name: 'babysit-pr',
      path: '/Users/matt/.agents/skills/babysit-pr/SKILL.md',
      enabled: true,
    };
    const skills = [
      {
        name: 'babysit-pr',
        path: '/Users/matt/.codex/skills/babysit-pr/SKILL.md',
        enabled: false,
      },
      enabledSkill,
    ];

    expect(getProviderSkillsForSlashMenu(skills, true)).toEqual([enabledSkill]);
  });
});

describe('isSkillReloadCommand', () => {
  it('matches only a bare reload command', () => {
    expect(isSkillReloadCommand(' /reload-skills\n')).toBe(true);
    expect(isSkillReloadCommand('/Reload-Plugins')).toBe(true);
    expect(isSkillReloadCommand('/reload-skills then use it')).toBe(false);
    expect(isSkillReloadCommand('reload-skills')).toBe(false);
  });
});

describe('workspace provider snapshots', () => {
  it('uses the cwd snapshot after a provider session has populated it', () => {
    expect(resolveProviderSkillsForCwd(provider, '/workspace/project-a')).toEqual([
      { name: 'project', path: '/workspace/project-a/SKILL.md', enabled: true },
    ]);
    expect(resolveProviderSlashCommandsForCwd(provider, '/workspace/project-a')).toEqual([
      { name: 'project' },
    ]);
  });

  it('keeps the machine snapshot before this cwd has a provider snapshot', () => {
    expect(resolveProviderSkillsForCwd(provider, '/workspace/project-b')).toEqual(provider.skills);
    expect(resolveProviderSlashCommandsForCwd(provider, null)).toEqual(provider.slashCommands);
  });

  it('uses partial workspace skills and commands while keeping discovery retryable', () => {
    const partial = {
      ...provider,
      workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
        ...snapshot,
        slashCommands: [{ name: 'compact' }],
        slashCommandsPending: true,
      })),
    } satisfies ServerProvider;
    expect(resolveProviderSkillsForCwd(partial, '/workspace/project-a')).toEqual(
      provider.workspaceSnapshots[0]?.skills,
    );
    expect(resolveProviderSlashCommandsForCwd(partial, '/workspace/project-a')).toEqual([
      { name: 'compact' },
    ]);
    expect(hasCompleteProviderWorkspaceSnapshot(partial, '/workspace/project-a')).toBe(false);
    expect(hasCompleteProviderWorkspaceSnapshot(provider, '/workspace/project-a')).toBe(true);
    expect(hasCompleteProviderWorkspaceSnapshot(provider, '/workspace/project-b')).toBe(false);
    expect(hasCompleteProviderWorkspaceSnapshot(undefined, '/workspace/project-a')).toBe(false);
    expect(hasCompleteProviderWorkspaceSnapshot(provider, null)).toBe(false);
  });

  it("lists a project's own models only for that project", () => {
    const projectModel = {
      slug: 'uni/medium-gpt',
      name: 'Medium GPT',
      isCustom: false,
      capabilities: null,
    } satisfies ServerProvider['models'][number];
    const withProjectModels = {
      ...provider,
      workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
        ...snapshot,
        models: [projectModel],
      })),
    } satisfies ServerProvider;
    const providers = [provider, withProjectModels];

    expect(resolveProvidersForCwd(providers, '/workspace/project-a').map((p) => p.models)).toEqual([
      [],
      [projectModel],
    ]);
    expect(resolveProvidersForCwd(providers, '/workspace/project-a')[0]).toBe(provider);
    expect(resolveProvidersForCwd(providers, '/workspace/project-b')).toBe(providers);
  });
});
