import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import type { Database } from '../adapters/persistence/database.js';
import { schema } from '../adapters/persistence/schema.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import type { InvitationMailer } from './ports.js';
import { accountToCreate, sendSignInCode, sessionRefusal } from './signIn.js';

describe('accountToCreate', () => {
  it('says why when joinRefusal turns the person away', () => {
    const sam = { emailVerified: false, name: 'Sam', email: 'sam@sprocket.test' };
    expect(accountToCreate(sam, null)).toEqual({ kind: 'refused', reason: 'email_not_verified' });
    expect(accountToCreate({ ...sam, emailVerified: true }, ['cogwheel.test'])).toEqual({
      kind: 'refused',
      reason: 'early_access_only',
    });
  });

  it('keeps what the sign-in gave, and names the account', () => {
    const account = { emailVerified: true, name: '', email: 'dana@sprocket.test', image: 'x' };
    expect(accountToCreate(account, ['sprocket.test'])).toEqual({
      kind: 'create',
      account: { ...account, name: 'dana' },
    });
    expect(accountToCreate({ ...account, name: 'Dana Ortiz' }, null)).toMatchObject({
      account: { name: 'Dana Ortiz' },
    });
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

describe('sessionRefusal', () => {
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
    expect(await sessionRefusal(stores.people, null, 'dana')).toBeNull();
    expect(await sessionRefusal(stores.people, ['sprocket.test'], 'dana')).toBeNull();
  });

  it('turns away a person whose email is not verified', async () => {
    expect(await sessionRefusal(stores.people, null, 'sam')).toBe('email_not_verified');
  });

  it('turns away a person whose domain is no longer allowed', async () => {
    expect(await sessionRefusal(stores.people, ['cogwheel.test'], 'dana')).toBe(
      'early_access_only',
    );
  });

  it('turns away a person who does not exist', async () => {
    expect(await sessionRefusal(stores.people, null, 'nobody')).toBe('email_not_verified');
  });
});
