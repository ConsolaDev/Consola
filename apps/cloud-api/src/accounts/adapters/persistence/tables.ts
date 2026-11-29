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
