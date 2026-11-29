import { describe, expect, it } from 'vitest';
import {
  FOLDER_QUESTION_LOADS_MAX,
  isFolderAnswer,
  readFolderQuestion,
  readMachineRefusal,
} from './folderQuestion.js';

/** What the other side reads: the value after `JSON.stringify` and `JSON.parse`. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const question = {
  type: 'folder-settings',
  cwd: '/Users/sprocket/catalog-portal',
  harnessId: 'claude-work',
  loads: ['.claude/settings.json', '.mcp.json'],
};

describe('isFolderAnswer', () => {
  it('takes yes and no alone', () => {
    expect(isFolderAnswer('yes')).toBe(true);
    expect(isFolderAnswer('no')).toBe(true);
    for (const other of ['Yes', 'trusted', '', true, null, undefined]) {
      expect(isFolderAnswer(other)).toBe(false);
    }
  });
});

describe('readFolderQuestion', () => {
  it('reads a question, an empty loads included', () => {
    expect(readFolderQuestion(wire(question))).toEqual({ ok: true, value: question });
    expect(readFolderQuestion(wire({ ...question, loads: [] }))).toEqual({
      ok: true,
      value: { ...question, loads: [] },
    });
  });

  it.each([
    ['not an object', ['a'], 'the question is not an object'],
    ['a missing field', { ...question, loads: undefined }, 'the question has no `loads`'],
    [
      'a field it does not name',
      { ...question, email: 'someone@sprocket.example' },
      'the question has `email`, which the contract does not name',
    ],
    ['another type', { ...question, type: 'trust' }, '`type` is not `folder-settings`'],
    ['a relative cwd', { ...question, cwd: 'catalog-portal' }, '`cwd` is not an absolute path'],
    ['a cwd on two lines', { ...question, cwd: '/a\n/b' }, '`cwd` is not an absolute path'],
    [
      'a harness id with a slash',
      { ...question, harnessId: 'a/b' },
      "`harnessId` is not a harness's id",
    ],
    [
      'an absolute entry',
      { ...question, loads: ['/etc/passwd'] },
      `\`loads\` is not a list of at most ${FOLDER_QUESTION_LOADS_MAX} relative paths`,
    ],
    [
      'too many entries',
      { ...question, loads: Array.from({ length: FOLDER_QUESTION_LOADS_MAX + 1 }, () => 'x') },
      `\`loads\` is not a list of at most ${FOLDER_QUESTION_LOADS_MAX} relative paths`,
    ],
  ])('refuses %s', (_, value, reason) => {
    expect(readFolderQuestion(wire(value))).toEqual({ ok: false, reason });
  });
});

describe('readMachineRefusal', () => {
  it('reads a refusal with a question, and one without', () => {
    expect(readMachineRefusal(wire({ error: 'Ask first.', question }))).toEqual({
      ok: true,
      value: { error: 'Ask first.', question },
    });
    expect(readMachineRefusal(wire({ error: 'Harness x is not run here.' }))).toEqual({
      ok: true,
      value: { error: 'Harness x is not run here.' },
    });
  });

  it.each([
    ['not an object', 'no', 'the refusal is not an object'],
    ['no error', { question }, 'the refusal has no `error`'],
    ['a blank error', { error: ' ' }, '`error` is not words'],
    [
      'a field it does not name',
      { error: 'x', status: 409 },
      'the refusal has `status`, which the contract does not name',
    ],
    [
      'a bad question',
      { error: 'x', question: { ...question, type: 'x' } },
      '`type` is not `folder-settings`',
    ],
  ])('refuses %s', (_, value, reason) => {
    expect(readMachineRefusal(wire(value))).toEqual({ ok: false, reason });
  });
});
