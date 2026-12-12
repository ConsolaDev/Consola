import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../adapters/persistence/database.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { createModelKeyStore } from '../adapters/persistence/modelKeys.js';
import { createBoundSealer } from '../adapters/sealing/secretSealer.js';
import { createModelKeys } from './modelKeys.js';
import { callerAs, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import type { ModelKeyStore } from './ports.js';

const W = 'sprocket';
const OTHER = 'acme';
const NOW = 1_795_000_000;
/** A stand-in for a customer's key: never a real one. */
const KEY = 'sk-ant-sprocket-0123456789';

let db: Database;
let close: () => Promise<void>;
let store: ModelKeyStore;
let membership: FakeMembership;

const dana = () => callerAs('person-dana', 'owner', W);
const eli = () => callerAs('person-eli', 'admin', W);
const fay = () => callerAs('person-fay', 'member', W);

const sealer = () => createBoundSealer(Buffer.alloc(32, 7).toString('base64'));

function keysWith(withSealer: boolean) {
  return createModelKeys({
    store,
    sealer: withSealer ? sealer() : null,
    clock: { nowSeconds: () => NOW },
  });
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  store = createModelKeyStore(db);
  membership = fakeMembership();
  await makeTestWorkspace(db, membership, W, [
    ['person-dana', 'owner'],
    ['person-eli', 'admin'],
    ['person-fay', 'member'],
  ]);
  await makeTestWorkspace(db, membership, OTHER, [['person-bo', 'owner']]);
});

afterEach(async () => {
  await close();
});

describe('model keys', () => {
  it('lists one view per harness, none set, with what the caller may do', async () => {
    const keys = keysWith(true);
    expect(await keys.list(fay())).toEqual({
      configured: true,
      canManage: false,
      keys: [
        { harness: 'claude', state: 'not_set', setAt: null },
        { harness: 'codex', state: 'not_set', setAt: null },
      ],
    });
    expect((await keys.list(eli())).canManage).toBe(true);
  });

  it('keeps a key an owner sets, and lists when, never the key', async () => {
    const keys = keysWith(true);
    const answer = await keys.set(dana(), 'claude', `  ${KEY}\n`);
    expect(answer).toEqual({ kind: 'ok', key: { harness: 'claude', state: 'set', setAt: NOW } });
    const listed = await keys.list(fay());
    expect(listed.keys).toEqual([
      { harness: 'claude', state: 'set', setAt: NOW },
      { harness: 'codex', state: 'not_set', setAt: null },
    ]);
    expect(JSON.stringify([answer, listed])).not.toContain(KEY);
    const [row] = await store.list(W);
    expect(row?.setBy).toBe('person-dana');
    expect(JSON.stringify(row)).not.toContain(KEY);
    expect(await keys.keyFor(W, 'claude')).toBe(KEY);
    expect(await keys.keyFor(W, 'codex')).toBeNull();
    expect(await keys.harnessesWithKeys(W)).toEqual(['claude']);
  });

  it('replaces a key, and removes it', async () => {
    const keys = keysWith(true);
    await keys.set(dana(), 'claude', KEY);
    await keys.set(eli(), 'claude', 'sk-ant-sprocket-9876543210');
    expect(await keys.keyFor(W, 'claude')).toBe('sk-ant-sprocket-9876543210');
    expect(await keys.remove(eli(), 'claude')).toEqual({ kind: 'ok' });
    expect(await keys.keyFor(W, 'claude')).toBeNull();
    expect((await keys.list(dana())).keys[0]).toEqual({
      harness: 'claude',
      state: 'not_set',
      setAt: null,
    });
    // Removing what is not set is still ok.
    expect(await keys.remove(dana(), 'claude')).toEqual({ kind: 'ok' });
  });

  it('refuses a member and writes nothing', async () => {
    const keys = keysWith(true);
    expect(await keys.set(fay(), 'claude', KEY)).toEqual({ kind: 'not_allowed' });
    expect(await store.list(W)).toEqual([]);
    await keys.set(dana(), 'claude', KEY);
    expect(await keys.remove(fay(), 'claude')).toEqual({ kind: 'not_allowed' });
    expect(await keys.keyFor(W, 'claude')).toBe(KEY);
  });

  it('names what is wrong with a key, and writes nothing', async () => {
    const keys = keysWith(true);
    expect(await keys.set(dana(), 'claude', 'x')).toEqual({
      kind: 'invalid_key',
      problem: 'too_short',
    });
    expect(await keys.set(dana(), 'claude', 'has a space in it')).toEqual({
      kind: 'invalid_key',
      problem: 'not_text',
    });
    expect(await keys.set(dana(), 'claude', 42)).toEqual({
      kind: 'invalid_key',
      problem: 'not_text',
    });
    expect(await store.list(W)).toEqual([]);
  });

  it('reads a text copied from another workspace as needing entering', async () => {
    const keys = keysWith(true);
    await createModelKeys({
      store,
      sealer: sealer(),
      clock: { nowSeconds: () => NOW },
    }).set(callerAs('person-bo', 'owner', OTHER), 'claude', KEY);
    const [theirs] = await store.list(OTHER);
    if (!theirs) throw new Error('acme has no key');
    await store.set({ ...theirs, workspaceId: W, setAt: NOW + 5 });
    expect(await keys.keyFor(W, 'claude')).toBeNull();
    expect(await keys.harnessesWithKeys(W)).toEqual([]);
    expect((await keys.list(dana())).keys[0]).toEqual({
      harness: 'claude',
      state: 'needs_entering',
      setAt: NOW + 5,
    });
  });

  it('reads a key another secrets key sealed as needing entering', async () => {
    await keysWith(true).set(dana(), 'codex', KEY);
    const rotated = createModelKeys({
      store,
      sealer: createBoundSealer(Buffer.alloc(32, 9).toString('base64')),
      clock: { nowSeconds: () => NOW },
    });
    expect(await rotated.keyFor(W, 'codex')).toBeNull();
    expect((await rotated.list(dana())).keys[1]).toEqual({
      harness: 'codex',
      state: 'needs_entering',
      setAt: NOW,
    });
  });

  it('changes nothing, and says it is not configured, without a sealer', async () => {
    await keysWith(true).set(dana(), 'claude', KEY);
    const keys = keysWith(false);
    expect((await keys.list(dana())).configured).toBe(false);
    expect((await keys.list(dana())).keys[0]).toEqual({
      harness: 'claude',
      state: 'needs_entering',
      setAt: NOW,
    });
    expect(await keys.set(dana(), 'codex', KEY)).toEqual({ kind: 'not_configured' });
    expect(await keys.remove(dana(), 'claude')).toEqual({ kind: 'not_configured' });
    // A member is refused by role before anything about the deployment is said.
    expect(await keys.set(fay(), 'codex', KEY)).toEqual({ kind: 'not_allowed' });
    expect(await keys.keyFor(W, 'claude')).toBeNull();
    expect(await keys.harnessesWithKeys(W)).toEqual([]);
    expect((await store.list(W)).map((row) => row.harness)).toEqual(['claude']);
  });

  it('readKeyFor tells a missing key apart from an unreadable key or missing sealer', async () => {
    const keys = keysWith(true);
    expect(await keys.readKeyFor(W, 'claude')).toEqual({ kind: 'not_set' });

    await keys.set(dana(), 'claude', KEY);
    expect(await keys.readKeyFor(W, 'claude')).toEqual({ kind: 'ok', key: KEY });
    expect(await keys.readKeyFor(W, 'codex')).toEqual({ kind: 'not_set' });

    const rotated = createModelKeys({
      store,
      sealer: createBoundSealer(Buffer.alloc(32, 9).toString('base64')),
      clock: { nowSeconds: () => NOW },
    });
    expect(await rotated.readKeyFor(W, 'claude')).toEqual({ kind: 'unavailable' });
    expect(await rotated.readKeyFor(W, 'codex')).toEqual({ kind: 'not_set' });

    expect(await keysWith(false).readKeyFor(W, 'claude')).toEqual({ kind: 'unavailable' });
    expect(await keysWith(false).readKeyFor(W, 'codex')).toEqual({ kind: 'unavailable' });
  });
});
