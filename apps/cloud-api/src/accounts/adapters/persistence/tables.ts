// Accounts' own tables, beside Better Auth's generated ones (`auth-schema.ts`), exported from here
// so `drizzle-kit generate` finds them (drizzle.config.ts).

import { index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import { invitation, organization, user } from './auth-schema.js';

/**
 * One row per invite email sent, so the send limits (per sender, per workspace, per invitation,
 * each over 24 hours) are counted from rows, not remembered. A row goes with its invitation, its
 * workspace and its sender.
 */
export const invitationSends = pgTable(
  'invitation_send',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    invitationId: text('invitation_id')
      .notNull()
      .references(() => invitation.id, { onDelete: 'cascade' }),
    senderId: text('sender_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    sentAt: timestamp('sent_at').notNull(),
  },
  (table) => [
    index('invitation_send_sender_idx').on(table.senderId, table.sentAt),
    index('invitation_send_organization_idx').on(table.organizationId, table.sentAt),
    index('invitation_send_invitation_idx').on(table.invitationId, table.sentAt),
  ],
);

/**
 * A person's own settings: one row per person who has chosen something, which goes with their
 * account. Someone with no row has the defaults (`DEFAULT_PREFERENCES`), so nobody is written a
 * row for choosing nothing. `theme` is one of `THEMES`; anything else read back is the default.
 */
export const personPreferences = pgTable('person_preference', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  theme: text('theme').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
});
