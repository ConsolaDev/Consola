import { eq } from 'drizzle-orm';
import type { PeopleStore } from '../../application/ports.js';
import type { Database } from './database.js';
import { schema } from './schema.js';

/** People in Better Auth's `user` table, read as they are stored now. */
export function createPeopleStore(db: Database): PeopleStore {
  return {
    async addressOf(userId) {
      const [user] = await db
        .select({ email: schema.user.email, emailVerified: schema.user.emailVerified })
        .from(schema.user)
        .where(eq(schema.user.id, userId));
      return user ?? null;
    },
  };
}
