import { describe, expect, it } from 'vitest';
import {
  CANNOT_COMPARE,
  GAVE_NOTHING,
  GIVES_NOTHING,
  installedGiven,
  NOT_KNOWN_GIVEN,
  updateStanding,
} from './pluginUpdate';
import type { InstalledGiven } from './pluginUpdate';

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

const NOT_APPROVED = 'What agents would be given is not what was approved.';
const UNKNOWN = 'The files of the installed version are not stored.';
const REFUSED = 'It names too many files.';

const GIVEN: InstalledGiven = { kind: 'given' };
const AGAIN: InstalledGiven = { kind: 'again', reason: NOT_APPROVED };

describe('installedGiven', () => {
  it('reads each word the API has, with its reason', () => {
    expect(installedGiven({ given: 'given', notGiven: null })).toEqual({ kind: 'given' });
    expect(installedGiven({ given: 'nothing', notGiven: null })).toEqual({ kind: 'nothing' });
    expect(installedGiven({ given: 'refused', notGiven: REFUSED })).toEqual({
      kind: 'refused',
      reason: REFUSED,
    });
    for (const given of ['not_approved', 'missing']) {
      expect(installedGiven({ given, notGiven: 'Not\nstored\u{200B}.' })).toEqual({
        kind: 'again',
        reason: 'Not stored[U+200B].',
      });
    }
  });

  it('is one to approve again when the word is not known, or does not go with the reason', () => {
    for (const given of [undefined, null, '', 'perhaps', 'Given', true]) {
      expect(installedGiven({ given, notGiven: null }), String(given)).toEqual({
        kind: 'again',
        reason: NOT_KNOWN_GIVEN,
      });
      expect(installedGiven({ given, notGiven: REFUSED })).toEqual({
        kind: 'again',
        reason: REFUSED,
      });
    }
    for (const given of ['given', 'nothing']) {
      expect(installedGiven({ given, notGiven: REFUSED }).kind).toBe('again');
      expect(installedGiven({ given, notGiven: undefined }).kind).toBe('again');
      expect(installedGiven({ given, notGiven: '' }).kind).toBe('again');
    }
    for (const given of ['refused', 'not_approved', 'missing']) {
      for (const notGiven of [null, undefined, '', 7]) {
        expect(installedGiven({ given, notGiven })).toEqual({
          kind: 'again',
          reason: NOT_KNOWN_GIVEN,
        });
      }
    }
  });
});

describe('updateStanding', () => {
  // Every combination of what the page knows. Only given, known, something and unlisted is `same`.
  for (const installed of [
    GIVEN,
    AGAIN,
    { kind: 'refused', reason: 'Refused as it was approved.' },
    { kind: 'nothing' },
  ] satisfies InstalledGiven[]) {
    for (const beforeUnknown of [null, UNKNOWN]) {
      for (const [given, nothing] of [
        [carried, null],
        [{ ...carried, skills: [], shared: [file] }, null],
        [{ refused: REFUSED, skills: [], shared: [] }, REFUSED],
        [{ refused: null, skills: [], shared: [] }, GIVES_NOTHING],
        [{ refused: null, skills: [{ ...skill, files: [] }], shared: [] }, GIVES_NOTHING],
      ] as const) {
        for (const lists of [empty, changed]) {
          for (const unchanged of [true, false, undefined]) {
            const said = 'reason' in installed ? installed.reason : null;
            const gave = installed.kind === 'nothing' && nothing === null ? GAVE_NOTHING : null;
            const unlisted = lists === empty && unchanged === false;
            const words = [said, nothing, gave, beforeUnknown].filter((reason) => reason !== null);
            const reasons = words.length === 0 && unlisted ? [CANNOT_COMPARE] : words;
            const toApprove =
              installed.kind === 'again' ||
              beforeUnknown !== null ||
              lists === changed ||
              unchanged === false;
            it(
              JSON.stringify([installed, beforeUnknown, nothing, lists === empty, unchanged]),
              () => {
                expect(
                  updateStanding({
                    installed,
                    carried: given,
                    changes: { ...lists, beforeUnknown, unchanged },
                  }),
                ).toEqual(
                  reasons.length > 0
                    ? { kind: 'new', reasons, toApprove }
                    : { kind: lists === empty ? 'same' : 'changes' },
                );
              },
            );
          }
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
      expect(updateStanding({ installed: GIVEN, carried, changes })).toEqual({ kind: 'changes' });
    }
  });

  it('offers nothing again for a plugin that gives nothing, and is the same', () => {
    const none = { refused: null, skills: [], shared: [] };
    const changes = { ...empty, unchanged: true };
    expect(updateStanding({ installed: { kind: 'nothing' }, carried: none, changes })).toEqual({
      kind: 'new',
      reasons: [GIVES_NOTHING],
      toApprove: false,
    });
    // Refused, the same reason is said once.
    expect(
      updateStanding({
        installed: { kind: 'refused', reason: REFUSED },
        carried: { ...none, refused: REFUSED },
        changes,
      }),
    ).toEqual({ kind: 'new', reasons: [REFUSED], toApprove: false });
  });

  it('is never the same when anything is missing or not known', () => {
    const { beforeUnknown: _before, ...noBefore } = empty;
    const { files: _files, ...noFiles } = empty;
    const installed = GIVEN;
    const unknown: Array<Parameters<typeof updateStanding>[0]> = [
      ...[false, null, 'true', 1].map((unchanged) => ({
        installed,
        carried,
        changes: { ...empty, unchanged },
      })),
      { installed, carried: undefined, changes: empty },
      { installed, carried: { ...carried, refused: undefined }, changes: empty },
      { installed, carried: { ...carried, refused: '' }, changes: empty },
      { installed, carried: { ...carried, skills: undefined }, changes: empty },
      { installed, carried: { ...carried, shared: 'none' }, changes: empty },
      { installed, carried, changes: undefined },
      { installed, carried, changes: noBefore },
      { installed, carried, changes: { ...empty, beforeUnknown: '' } },
      { installed, carried, changes: { ...empty, beforeUnknown: false } },
      { installed, carried, changes: noFiles },
      { installed, carried, changes: { ...empty, facts: null } },
      { installed, carried, changes: { ...empty, skills: {} } },
      { installed, carried, changes: { ...empty, files: { added: [], removed: [] } } },
    ];
    for (const facts of unknown) {
      expect(updateStanding(facts), JSON.stringify(facts)).toMatchObject({
        kind: 'new',
        reasons: [CANNOT_COMPARE],
      });
    }
  });

  it('says each reason once, on one line, with what nobody sees written out', () => {
    expect(
      updateStanding({
        installed: installedGiven({ given: 'missing', notGiven: 'Not\nstored\u{200B}.' }),
        carried,
        changes: { ...empty, beforeUnknown: 'Not stored\u{200B}.' },
      }),
    ).toEqual({ kind: 'new', reasons: ['Not stored[U+200B].'], toApprove: true });
  });
});
