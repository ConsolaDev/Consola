import { describe, expect, it } from 'vitest';
import { CANNOT_COMPARE, GIVES_NOTHING, updateStanding } from './pluginUpdate';

const file = { path: 'skills/review/SKILL.md', sha256: 's', characters: 1, text: 'a' };
const skill = { name: 'kit:review', path: file.path, files: [file] };
const carried = { refused: null, skills: [skill], shared: [] };
const empty = {
  beforeUnknown: null,
  facts: [],
  skills: [],
  files: { added: [], removed: [], changed: [] },
};
const changed = { ...empty, files: { ...empty.files, changed: [{ path: 'a.md', was: file }] } };

const NOT_GIVEN = 'What agents would be given is not what was approved.';
const UNKNOWN = 'The files of the installed version are not stored.';
const REFUSED = 'It names too many files.';

describe('updateStanding', () => {
  // Every combination of what the page knows: one line alone stands as `same`.
  for (const notGiven of [null, NOT_GIVEN]) {
    for (const beforeUnknown of [null, UNKNOWN]) {
      for (const [given, nothing] of [
        [carried, null],
        [{ ...carried, skills: [], shared: [file] }, null],
        [{ refused: REFUSED, skills: [], shared: [] }, REFUSED],
        [{ refused: null, skills: [], shared: [] }, GIVES_NOTHING],
        [{ refused: null, skills: [{ ...skill, files: [] }], shared: [] }, GIVES_NOTHING],
      ] as const) {
        for (const lists of [empty, changed]) {
          const reasons = [notGiven, nothing, beforeUnknown].filter((reason) => reason !== null);
          const expected =
            reasons.length > 0
              ? { kind: 'new', reasons }
              : { kind: lists === empty ? 'same' : 'changes' };
          it(JSON.stringify([notGiven, beforeUnknown, nothing, lists === empty]), () => {
            expect(
              updateStanding({ notGiven, carried: given, changes: { ...lists, beforeUnknown } }),
            ).toEqual(expected);
          });
        }
      }
    }
  }

  it('is changed by any one list', () => {
    for (const changes of [
      { ...empty, facts: [{ what: 'title', from: 'a', to: 'b' }] },
      { ...empty, skills: [{ path: 'skills/a', from: null, to: null }] },
      { ...empty, files: { ...empty.files, added: ['a.md'] } },
      { ...empty, files: { ...empty.files, removed: [file] } },
      changed,
    ]) {
      expect(updateStanding({ notGiven: null, carried, changes })).toEqual({ kind: 'changes' });
    }
  });

  it('is the same only as the API says, where it says', () => {
    const at = (unchanged: unknown, lists: object = empty) =>
      updateStanding({ notGiven: null, carried, changes: { ...lists, unchanged } });
    expect(at(true)).toEqual({ kind: 'same' });
    // Something changed that no list names.
    for (const other of [false, null, 'true', 1]) {
      expect(at(other), JSON.stringify(other)).toEqual({ kind: 'new', reasons: [CANNOT_COMPARE] });
    }
    // What is listed is shown, whatever is said of it.
    expect(at(true, changed)).toEqual({ kind: 'changes' });
    expect(at(false, changed)).toEqual({ kind: 'changes' });
    // It says nothing against a reason to look at everything again.
    expect(at(true, { ...empty, beforeUnknown: UNKNOWN })).toEqual({
      kind: 'new',
      reasons: [UNKNOWN],
    });
    expect(
      updateStanding({
        notGiven: NOT_GIVEN,
        carried,
        changes: { ...empty, unchanged: true },
      }),
    ).toEqual({ kind: 'new', reasons: [NOT_GIVEN] });
  });

  it('is never the same when anything is missing or not known', () => {
    const { beforeUnknown: _before, ...noBefore } = empty;
    const { files: _files, ...noFiles } = empty;
    const unknown: Array<Parameters<typeof updateStanding>[0]> = [
      { notGiven: undefined, carried, changes: empty },
      { notGiven: '', carried, changes: empty },
      { notGiven: false, carried, changes: empty },
      { notGiven: null, carried: undefined, changes: empty },
      { notGiven: null, carried: { ...carried, refused: undefined }, changes: empty },
      { notGiven: null, carried: { ...carried, refused: '' }, changes: empty },
      { notGiven: null, carried: { ...carried, skills: undefined }, changes: empty },
      { notGiven: null, carried: { ...carried, shared: 'none' }, changes: empty },
      { notGiven: null, carried, changes: undefined },
      { notGiven: null, carried, changes: noBefore },
      { notGiven: null, carried, changes: { ...empty, beforeUnknown: '' } },
      { notGiven: null, carried, changes: { ...empty, beforeUnknown: false } },
      { notGiven: null, carried, changes: noFiles },
      { notGiven: null, carried, changes: { ...empty, facts: null } },
      { notGiven: null, carried, changes: { ...empty, skills: {} } },
      { notGiven: null, carried, changes: { ...empty, files: { added: [], removed: [] } } },
    ];
    for (const facts of unknown) {
      expect(updateStanding(facts), JSON.stringify(facts)).toEqual({
        kind: 'new',
        reasons: [CANNOT_COMPARE],
      });
    }
  });

  it('says each reason once, on one line, with what nobody sees written out', () => {
    expect(
      updateStanding({
        notGiven: 'Not\nstored\u{200B}.',
        carried,
        changes: { ...empty, beforeUnknown: 'Not stored\u{200B}.' },
      }),
    ).toEqual({ kind: 'new', reasons: ['Not stored[U+200B].'] });
  });
});
