import { describe, expect, it } from 'vitest';
import { splitAddresses, teamNamesOf } from './members';
import type { Team } from './teams';

const team = (id: string, name: string, first: boolean, invitationIds: string[]): Team => ({
  id,
  name,
  first,
  memberIds: [],
  invitationIds,
});

describe('splitAddresses', () => {
  it('splits on commas, semicolons and whitespace, dropping empties and repeats', () => {
    expect(splitAddresses('a@x.io, B@x.io;\nb@x.io  c@x.io')).toEqual([
      'a@x.io',
      'B@x.io',
      'c@x.io',
    ]);
    expect(splitAddresses(' , ;; ')).toEqual([]);
  });
});

describe('teamNamesOf', () => {
  it('names the teams holding the invite, the first team first', () => {
    const teams = [
      team('t2', 'Platform', false, ['i-1']),
      team('t1', 'General', true, ['i-1']),
      team('t3', 'Other', false, []),
    ];
    expect(teamNamesOf('i-1', teams)).toEqual(['General', 'Platform']);
    expect(teamNamesOf('i-9', teams)).toEqual([]);
  });
});
