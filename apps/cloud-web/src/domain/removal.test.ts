import { describe, expect, it } from 'vitest';
import { removalOf, removedNotice } from './removal';
import type { MyWorkspace } from './workspace';

const workspace = (id: string, name: string): MyWorkspace =>
  ({ id, name, slug: id, region: 'eu', role: 'member', icon: null }) as MyWorkspace;

const acme = workspace('w1', 'Acme');
const globex = workspace('w2', 'Globex');

describe('removedNotice', () => {
  it('names the workspace', () => {
    expect(removedNotice('Acme')).toBe('You’re no longer in Acme.');
  });
});

describe('removalOf', () => {
  it('moves to another workspace the person is in', () => {
    expect(removalOf({ removedId: 'w1', active: acme, workspaces: [acme, globex] })).toEqual({
      notice: 'You’re no longer in Acme.',
      moveTo: 'w2',
    });
  });

  it('moves to the create page when there is no other workspace', () => {
    expect(removalOf({ removedId: 'w1', active: acme, workspaces: [] })?.moveTo).toBeNull();
    expect(removalOf({ removedId: 'w1', active: acme, workspaces: null })?.moveTo).toBeNull();
  });

  it('ignores a refusal for a workspace that is not the open one', () => {
    expect(removalOf({ removedId: 'w2', active: acme, workspaces: [acme, globex] })).toBeNull();
    expect(removalOf({ removedId: 'w1', active: null, workspaces: [] })).toBeNull();
  });
});
