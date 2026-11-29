import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import type { Database } from '../adapters/persistence/database.js';
import { schema } from '../adapters/persistence/schema.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import type { InvitationMailer } from './ports.js';
import { accountToCreate, mayCreateAccount, mayStartSession, sendSignInCode } from './signIn.js';

describe('mayCreateAccount', () => {
  it('asks mayJoin', () => {
    expect(mayCreateAccount({ emailVerified: true })).toBe(true);
    expect(mayCreateAccount({ emailVerified: false })).toBe(false);
  });
});

describe('accountToCreate', () => {
  it('is null when mayJoin turns the person away', () => {
    expect(
      accountToCreate({ emailVerified: false, name: 'Sam', email: 'sam@sprocket.test' }),
    ).toBeNull();
  });

  it('keeps what the sign-in gave, and names the account', () => {
    const account = { emailVerified: true, name: '', email: 'dana@sprocket.test', image: 'x' };
    expect(accountToCreate(account)).toEqual({ ...account, name: 'dana' });
    expect(accountToCreate({ ...account, name: 'Dana Ortiz' })?.name).toBe('Dana Ortiz');
  });
});

describe('sendSignInCode', () => {
  it('sends the code in its own words to the address, naming the web app', async () => {
    const sent: Array<Parameters<InvitationMailer['send']>[0]> = [];
    const mailer: InvitationMailer = {
      send: async (message) => {
        sent.push(message);
        return 'sent';
      },
    };
    const answer = await sendSignInCode(
      { mailer, publicUrl: 'https://cloud.sprocket.test' },
      { email: 'dana@sprocket.test', code: '482915', idempotencyKey: 'key-1' },
    );
    expect(answer).toBe('sent');
    expect(sent).toEqual([
      expect.objectContaining({
        to: 'dana@sprocket.test',
        subject: '482915 is your Consola Cloud sign-in code',
        idempotencyKey: 'key-1',
      }),
    ]);
    expect(sent[0]?.text).toContain('cloud.sprocket.test');
  });

  it('answers what the mailer answered', async () => {
    const mailer: InvitationMailer = { send: async () => 'failed' };
    expect(
      await sendSignInCode(
        { mailer, publicUrl: 'http://localhost:5175' },
        { email: 'dana@sprocket.test', code: '482915', idempotencyKey: 'key-1' },
      ),
    ).toBe('failed');
  });
});

describe('mayStartSession', () => {
  let db: Database;
  let close: () => Promise<void>;
  let stores: ReturnType<typeof createDrizzleStores>;

  beforeEach(async () => {
    ({ db, close } = await openTestDatabase());
    await db.insert(schema.user).values([
      { id: 'dana', name: 'Dana', email: 'dana@sprocket.test', emailVerified: true },
      { id: 'sam', name: 'Sam', email: 'sam@sprocket.test', emailVerified: false },
    ]);
    stores = createDrizzleStores(db);
  });

  afterEach(async () => {
    await close();
  });

  it('lets a person whose email is verified in', async () => {
    expect(await mayStartSession(stores.people, 'dana')).toBe(true);
  });

  it('turns away a person whose email is not verified', async () => {
    expect(await mayStartSession(stores.people, 'sam')).toBe(false);
  });

  it('turns away a person who does not exist', async () => {
    expect(await mayStartSession(stores.people, 'nobody')).toBe(false);
  });
});
