/**
 * The browser project's setup (`vitest.config.ts`), run in each test file's
 * page before the file loads. The order of the first two imports is the
 * point: the platform is pinned, then every bridge is on `window`, before any
 * renderer module loads, since some read one as they load.
 *
 * After each test, everything a test can leave behind goes: what it drew, the
 * conversations the window holds, the fake bridge's world, scripts, calls and
 * listeners, every store's state, and the page's storage.
 */
import './platform';
import { fake } from './bridge';
import { afterEach } from 'vitest';
import { keepConversationsOf, keepSessionsOf } from '../services/conversationRegistry';
import { unmountAll } from './render';
import { resetStores } from './stores';

afterEach(async () => {
  await unmountAll();
  keepConversationsOf(new Set());
  keepSessionsOf(new Set());
  fake.reset();
  resetStores();
  localStorage.clear();
  sessionStorage.clear();
});
