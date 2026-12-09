import { createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { memoryLog } from '@consola/logging/testing';
import { describe, expect, it } from 'vitest';
import { composeApi } from './compose.js';
import { loadConfig } from './config.js';
import { CONNECT_TIMEOUT_MS, openDatabase } from './persistence/database.js';

/** What a query or a transaction that gets no connection fails with. */
const NO_CONNECTION =
  'Could not get a database connection: the database is not answering, or every pooled connection is busy.';

/** A stand-in password, never a real one, which no line may quote. */
const PASSWORD = 'sprocket-db-password-0123456789abcdef';

/**
 * A Postgres that takes each connection and never says a word, as a wedged Cloud SQL looks to the
 * pool: on this machine, so the test reaches nothing beyond it.
 */
async function silentPostgres() {
  const sockets: Socket[] = [];
  const server = createServer((socket) => void sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `postgres://sprocket:${PASSWORD}@127.0.0.1:${port}/catalog_portal`,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('a database that never answers', () => {
  it('fails each request in seconds with the usual 500, and logs that it got no connection', async () => {
    const postgres = await silentPostgres();
    const config = loadConfig({
      DATABASE_URL: postgres.url,
      BETTER_AUTH_SECRET: 'sprocket-test-secret-that-is-long-enough-to-sign-with',
      PUBLIC_URL: 'http://localhost:5175',
      GOOGLE_CLIENT_ID: 'sprocket-test-client-id',
      GOOGLE_CLIENT_SECRET: 'sprocket-test-client-secret',
    });
    // No secrets to scrub, so what is checked is what each line holds, not what a scrub hides.
    const logged = memoryLog({ service: 'cloud-api' });
    const db = openDatabase(config.databaseUrl, logged.log);
    const { app } = await composeApi({ db, config, mailer: null, makeLog: () => logged.log });
    try {
      const started = performance.now();
      // An invite link's preview needs no session, and reads the database: the pool's ten
      // connections, and an eleventh request that waits for one of them.
      const answers = await Promise.all(
        Array.from({ length: 11 }, () => app.request('/api/invitations/sprocket-invite')),
      );
      expect(performance.now() - started).toBeLessThan(CONNECT_TIMEOUT_MS * 3);

      for (const answer of answers) {
        expect(answer.status).toBe(500);
        expect(await answer.json()).toEqual({ error: 'internal_error' });
      }
      const threw = logged.lines().filter((line) => line.msg === 'A route threw: it answers 500.');
      expect(threw).toHaveLength(11);
      for (const line of threw) {
        expect(line).toMatchObject({
          level: 'error',
          route: '/api/invitations/:token',
          err: { cause: { message: NO_CONNECTION } },
        });
      }
      expect(logged.text()).not.toContain(PASSWORD);
      expect(logged.text()).not.toContain(postgres.url);
    } finally {
      await db.close();
      await postgres.close();
    }
  });

  it('fails a transaction the same way: it takes its connection apart from a query', async () => {
    const postgres = await silentPostgres();
    const db = openDatabase(postgres.url, memoryLog({ service: 'cloud-api' }).log);
    try {
      await expect(db.accounts.transaction(async () => {})).rejects.toMatchObject({
        message: NO_CONNECTION,
        cause: expect.any(Error),
      });
    } finally {
      await db.close();
      await postgres.close();
    }
  });
});
