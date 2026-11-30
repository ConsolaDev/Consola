import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FOLLOWER_BUNDLE } from './followerContract';
import { loadFollowerModule } from './followerModule';

/**
 * Main loads its conversation follower as one CommonJS bundle (42.38, CON-206), and a bundle that
 * does not load only warns and leaves every conversation unfollowed. So this builds it as
 * `build:main` does (`scripts/bundle-follower.mjs`, into a folder of its own) and loads it as main
 * does (`loadFollowerModule`, Node's `require`): a broken bundle fails here, in the unit tests CI
 * blocks on, not only in the desktop's E2E.
 */

const APP = path.join(__dirname, '..', '..', '..');
const out = mkdtempSync(path.join(tmpdir(), 'consola-follower-bundle-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("main's conversation follower bundle", () => {
  it('builds, loads with require, and starts and stops a follower', () => {
    const file = path.join(out, FOLLOWER_BUNDLE);
    execFileSync(
      process.execPath,
      [path.join(APP, 'scripts', 'bundle-follower.mjs'), '--out', file],
      {
        cwd: APP,
        stdio: 'pipe',
      },
    );
    const followerModule = loadFollowerModule(file, createRequire(__filename));
    expect(followerModule).not.toBeNull();

    // Its runtime builds under Node: a follower waits for a port that never comes, and stops.
    const follower = followerModule?.followConversation({
      hostSessionId: 'conversation-sprocket',
      openPort: () => new Promise(() => undefined),
      onFacts: () => undefined,
      log: () => undefined,
    });
    expect(typeof follower?.send).toBe('function');
    follower?.close();
  }, 120_000);
});
