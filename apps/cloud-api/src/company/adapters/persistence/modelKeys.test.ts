import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModelKeyRow, ModelKeyStore } from '../../application/ports.js';
import type { Sealed } from '../../domain/slack.js';
import type { Database } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { createModelKeyStore } from './modelKeys.js';

let close: () => Promise<void>;
let db: Database;
let store: ModelKeyStore;

const SPROCKET = 'workspace-sprocket';
const ACME = 'workspace-acme';
const row = (over: Partial<ModelKeyRow> = {}): ModelKeyRow => ({
  workspaceId: SPROCKET,
  harness: 'claude',
  sealed: 'v2.key-1.sealed-one' as Sealed,
  setBy: 'person-dana',
  setAt: 1_700_000_000,
  ...over,
});

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  store = createModelKeyStore(db);
});
afterEach(async () => {
  await close();
});

describe('the model key store', () => {
  it('keeps a key and reads it back', async () => {
    expect(await store.get(SPROCKET, 'claude')).toBeNull();
    await store.set(row());
    expect(await store.get(SPROCKET, 'claude')).toEqual(row());
    expect(await store.get(SPROCKET, 'codex')).toBeNull();
  });

  it('replaces the key of a harness when it is set again', async () => {
    await store.set(row());
    await store.set(
      row({ sealed: 'v2.key-1.sealed-two' as Sealed, setBy: 'person-lee', setAt: 1_700_000_100 }),
    );
    expect(await store.list(SPROCKET)).toEqual([
      row({ sealed: 'v2.key-1.sealed-two' as Sealed, setBy: 'person-lee', setAt: 1_700_000_100 }),
    ]);
  });

  it('lists one workspace’s keys only', async () => {
    await store.set(row());
    await store.set(row({ harness: 'codex' }));
    await store.set(row({ workspaceId: ACME }));
    const listed = await store.list(SPROCKET);
    expect(listed.map((key) => key.harness)).toEqual(['claude', 'codex']);
    expect(listed.every((key) => key.workspaceId === SPROCKET)).toBe(true);
    expect(await store.list('workspace-nobody')).toEqual([]);
  });

  it('removes a key once', async () => {
    await store.set(row());
    expect(await store.remove(SPROCKET, 'claude')).toBe(true);
    expect(await store.remove(SPROCKET, 'claude')).toBe(false);
    expect(await store.get(SPROCKET, 'claude')).toBeNull();
  });

  it('refuses a harness that is not one of the harnesses', async () => {
    await expect(store.set(row({ harness: 'gemini' as never }))).rejects.toThrow();
  });
});
