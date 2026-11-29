import type {
  HealthProbe,
  InvitationStore,
  MembershipStore,
  MembershipWrites,
  PeopleStore,
  SessionStore,
  WorkspaceStore,
} from '../../application/ports.js';
import type { Database } from './database.js';
import { createHealthProbe } from './healthProbe.js';
import { createInvitationStore } from './invitationStore.js';
import type { InvitationHooks } from './invitationStore.js';
import { createMembershipStore } from './membershipStore.js';
import { createMembershipWrites } from './membershipWrites.js';
import type { MembershipHooks } from './membershipWrites.js';
import { createPeopleStore } from './peopleStore.js';
import { createSessionStore } from './sessionStore.js';
import { createWorkspaceStore } from './workspaceStore.js';
import type { WorkspaceStoreHooks } from './workspaceStore.js';

/**
 * Every port accounts' use cases need, on one Drizzle database. `onCreated` runs inside the
 * transaction that makes a workspace (`createWorkspaceStore`), `onLeft` inside the one that
 * takes a person out of it (`createMembershipWrites`), and `onInvited`, `onInvitationClosed` and
 * `onJoined` inside the ones that make, close and accept an invitation (`createInvitationStore`).
 */
export function createDrizzleStores(
  db: Database,
  hooks: WorkspaceStoreHooks & MembershipHooks & InvitationHooks = {},
): {
  workspaces: WorkspaceStore;
  memberships: MembershipStore;
  membershipWrites: MembershipWrites;
  invitations: InvitationStore;
  sessions: SessionStore;
  people: PeopleStore;
  health: HealthProbe;
} {
  return {
    workspaces: createWorkspaceStore(db, hooks),
    memberships: createMembershipStore(db),
    membershipWrites: createMembershipWrites(db, hooks),
    invitations: createInvitationStore(db, hooks),
    sessions: createSessionStore(db),
    people: createPeopleStore(db),
    health: createHealthProbe(db),
  };
}
