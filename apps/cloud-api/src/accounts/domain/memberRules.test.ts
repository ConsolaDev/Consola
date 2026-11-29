import { describe, expect, it } from 'vitest';
import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import {
  mayChangeRoleTo,
  mayInviteAs,
  mayManage,
  mayManageInvitation,
  mayTakeOut,
  memberActions,
  wouldLeaveNoOwner,
} from './memberRules.js';

const ROLES: WorkspaceRole[] = ['owner', 'admin', 'member'];

describe('mayInviteAs', () => {
  it('lets each role invite up to its own', () => {
    expect(mayInviteAs('owner')).toEqual(['owner', 'admin', 'member']);
    expect(mayInviteAs('admin')).toEqual(['admin', 'member']);
    expect(mayInviteAs('member')).toEqual([]);
  });
});

describe('mayManageInvitation', () => {
  it('lets an owner manage every invitation, an admin all but an owner’s, a member none', () => {
    for (const invited of ROLES) expect(mayManageInvitation('owner', invited)).toBe(true);
    expect(mayManageInvitation('admin', 'owner')).toBe(false);
    expect(mayManageInvitation('admin', 'admin')).toBe(true);
    expect(mayManageInvitation('admin', 'member')).toBe(true);
    for (const invited of ROLES) expect(mayManageInvitation('member', invited)).toBe(false);
  });
});

describe('mayManage', () => {
  it('lets an owner manage anyone, an admin anyone but an owner, a member no one', () => {
    for (const target of ROLES) expect(mayManage('owner', target)).toBe(true);
    expect(mayManage('admin', 'owner')).toBe(false);
    expect(mayManage('admin', 'admin')).toBe(true);
    expect(mayManage('admin', 'member')).toBe(true);
    for (const target of ROLES) expect(mayManage('member', target)).toBe(false);
  });

  it('is the rule for invitations too', () => {
    for (const caller of ROLES) {
      for (const target of ROLES) {
        expect(mayManageInvitation(caller, target)).toBe(mayManage(caller, target));
      }
    }
  });
});

describe('mayChangeRoleTo', () => {
  it('gives an owner every role for anyone, an admin up to its own for all but an owner, a member none', () => {
    for (const target of ROLES) {
      expect(mayChangeRoleTo('owner', target)).toEqual(['owner', 'admin', 'member']);
    }
    expect(mayChangeRoleTo('admin', 'owner')).toEqual([]);
    expect(mayChangeRoleTo('admin', 'admin')).toEqual(['admin', 'member']);
    expect(mayChangeRoleTo('admin', 'member')).toEqual(['admin', 'member']);
    for (const target of ROLES) expect(mayChangeRoleTo('member', target)).toEqual([]);
  });
});

describe('mayTakeOut', () => {
  it('lets anyone take themselves out, and others only someone they may act on', () => {
    for (const caller of ROLES) {
      expect(mayTakeOut({ personId: 'me', role: caller }, { id: 'me', role: caller })).toBe(true);
      for (const target of ROLES) {
        expect(mayTakeOut({ personId: 'me', role: caller }, { id: 'other', role: target })).toBe(
          mayManage(caller, target),
        );
      }
    }
  });
});

describe('memberActions', () => {
  const rolesFor = (caller: WorkspaceRole, target: WorkspaceRole): WorkspaceRole[] => {
    if (caller === 'owner') return ['owner', 'admin', 'member'];
    if (caller === 'admin') return target === 'owner' ? [] : ['admin', 'member'];
    return [];
  };

  it('is a table over caller, target, self and owner count', () => {
    for (const caller of ROLES) {
      for (const target of ROLES) {
        for (const self of [true, false]) {
          for (const ownerCount of [1, 2]) {
            const lastOwner = target === 'owner' && ownerCount === 1;
            const actions = memberActions(
              { personId: 'me', role: caller },
              { id: self ? 'me' : 'other', role: target },
              ownerCount,
            );
            const label = `${caller} on ${target} self=${self} owners=${ownerCount}`;
            expect(actions.roles, label).toEqual(lastOwner ? [] : rolesFor(caller, target));
            expect(actions.remove, label).toBe(
              !self && (caller === 'owner' || (caller === 'admin' && target !== 'owner')),
            );
            expect(actions.leave, label).toBe(self && !lastOwner);
          }
        }
      }
    }
  });
});

describe('wouldLeaveNoOwner', () => {
  it('is true when the only owner is demoted or leaves, false otherwise', () => {
    expect(wouldLeaveNoOwner(['a'], { personId: 'a', role: 'admin' })).toBe(true);
    expect(wouldLeaveNoOwner(['a'], { personId: 'a', role: null })).toBe(true);
    expect(wouldLeaveNoOwner(['a', 'b'], { personId: 'a', role: null })).toBe(false);
    expect(wouldLeaveNoOwner(['a'], { personId: 'a', role: 'owner' })).toBe(false);
    expect(wouldLeaveNoOwner(['a'], { personId: 'b', role: 'member' })).toBe(false);
  });
});
