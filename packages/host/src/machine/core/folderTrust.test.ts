import { describe, expect, it } from 'vite-plus/test';
import { FOLDER_QUESTION_LOADS_MAX, readFolderQuestion } from '@consola/runner-protocol';
import {
  argumentsIntoFolderReason,
  decideCliGate,
  decideFolder,
  decideHeldFolder,
  folderQuestion,
  versionAtLeast,
} from './folderTrust.ts';

describe('the folder-trust rule', () => {
  it("loads the folder where the CLI trusts it, else on the person's yes, and nothing on their no", () => {
    expect(decideFolder({ gate: 'host', cliTrusts: true })).toEqual({ settings: 'cli' });
    expect(decideFolder({ gate: 'host', cliTrusts: false, answer: 'yes' })).toEqual({
      settings: 'cli',
    });
    expect(decideFolder({ gate: 'host', cliTrusts: false, answer: 'no' })).toEqual({
      settings: 'none',
    });
    // The CLI's trust comes first: the person trusted the folder in a terminal since their no.
    expect(decideFolder({ gate: 'host', cliTrusts: true, answer: 'no' })).toEqual({
      settings: 'cli',
    });
  });

  it('waits for the person where the CLI does not trust the folder and they have not answered', () => {
    expect(decideFolder({ gate: 'host', cliTrusts: false })).toEqual({ ask: true });
  });

  it('asks nothing for a harness whose CLI keeps an untrusted folder out itself', () => {
    for (const answer of [undefined, 'yes', 'no'] as const) {
      expect(
        decideFolder({ gate: 'cli', cliTrusts: false, ...(answer ? { answer } : {}) }),
      ).toEqual({ settings: 'cli' });
    }
  });

  it('lets a conversation go on as it began: without its folder whatever is answered now', () => {
    for (const decision of [{ ask: true }, { settings: 'cli' }, { settings: 'none' }] as const) {
      expect(decideHeldFolder(decision, 'none', 's')).toEqual({ settings: 'none' });
      expect(decideHeldFolder(decision, null, 's')).toEqual(decision);
    }
    // With its folder only where the rule still loads it.
    expect(decideHeldFolder({ settings: 'cli' }, 'cli', 's')).toEqual({ settings: 'cli' });
    expect(decideHeldFolder({ ask: true }, 'cli', 's')).toEqual({ ask: true });
    expect(decideHeldFolder({ settings: 'none' }, 'cli', 's')).toEqual({
      refused:
        "Session s's conversation loads its folder's own settings, which the answer for its folder now refuses: start a new session there.",
    });
  });

  it('asks a question the protocol reads, its loads cut to the cap', () => {
    const question = folderQuestion('/Users/sprocket/catalog-portal', 'work', ['.mcp.json']);
    expect(readFolderQuestion(JSON.parse(JSON.stringify(question)))).toEqual({
      ok: true,
      value: {
        type: 'folder-settings',
        cwd: '/Users/sprocket/catalog-portal',
        harnessId: 'work',
        loads: ['.mcp.json'],
      },
    });
    const many = Array.from({ length: FOLDER_QUESTION_LOADS_MAX + 5 }, (_, at) => `f${at}`);
    expect(folderQuestion('/w', 'work', many).loads).toHaveLength(FOLDER_QUESTION_LOADS_MAX);
  });
});

describe('a CLI that keeps folders out itself', () => {
  it('counts a version at or after the floor, never a pre-release of it or one it cannot read', () => {
    expect(versionAtLeast('0.172.0', '0.172.0')).toBe(true);
    expect(versionAtLeast('0.173.1', '0.172.0')).toBe(true);
    expect(versionAtLeast('1.0.0', '0.172.0')).toBe(true);
    expect(versionAtLeast('0.172.1-alpha.2', '0.172.0')).toBe(true);
    expect(versionAtLeast('0.171.9', '0.172.0')).toBe(false);
    expect(versionAtLeast('0.172.0-alpha.1', '0.172.0')).toBe(false);
    expect(versionAtLeast('codex-cli 0.172.0', '0.172.0')).toBe(false);
    expect(versionAtLeast(null, '0.172.0')).toBe(false);
  });

  it('opens where the CLI trusts the folder or its gate is new enough, and refuses in words below it', () => {
    const gate = {
      harnessId: 'sprocket-codex',
      cwd: '/Users/sprocket/catalog-portal',
      since: '0.172.0',
    };
    expect(decideCliGate({ ...gate, cliTrusts: false, version: '0.172.0' })).toBe('holds');
    expect(decideCliGate({ ...gate, cliTrusts: true, version: '0.150.0' })).toBe('holds');
    expect(decideCliGate({ ...gate, cliTrusts: false, version: '0.150.0' })).toEqual({
      refused:
        "Harness sprocket-codex's CLI, 0.150.0, is older than 0.172.0, the first whose own folder-trust check was seen to keep an untrusted folder's settings out, and it does not trust /Users/sprocket/catalog-portal: update it, or trust the folder in the CLI itself, then open it again.",
    });
    expect(decideCliGate({ ...gate, cliTrusts: false, version: null })).toMatchObject({
      refused: expect.stringContaining('of a version it could not read'),
    });
  });
});

describe('arguments that could reach into the folder', () => {
  it('names each, and what would keep it out', () => {
    expect(
      argumentsIntoFolderReason('personal', [
        { flag: '--settings', value: '[x.json' },
        { flag: '--plugin-dir', value: '' },
      ]),
    ).toBe(
      'Harness personal\'s arguments give --settings "[x.json", --plugin-dir "", which its CLI could read inside the session\'s folder, whose own settings the answer for it keeps out: give each an absolute path, or a JSON object where the flag takes one.',
    );
  });
});
