import { describe, expect, it, vi } from 'vitest';
import { HarnessCapabilitiesCache } from './HarnessCapabilitiesCache';
import type { HarnessCapabilities } from '../shared/types';
import type { HarnessConfig, HarnessDriver } from './drivers';

const EMPTY: HarnessCapabilities = {
  models: [],
};

function config(overrides: Partial<HarnessConfig> = {}): HarnessConfig {
  return { extraArgs: [], ...overrides };
}

/** A driver that only implements what the cache actually calls. */
function fakeDriver(probeCapabilities?: HarnessDriver['probeCapabilities']): HarnessDriver {
  return {
    id: 'claude',
    configDirEnvVar: 'CLAUDE_CONFIG_DIR',
    resolveBinary: () => 'claude',
    profileDir: () => '/home/alice/.claude',
    buildSessionArgs: () => [],
    toolPolicyProblem: () => null,
    composeEnv: (_config, base) => base,
    probeHealth: async () => ({ available: true, resolvedBinary: 'claude' }),
    probeCapabilities,
  };
}

describe('HarnessCapabilitiesCache', () => {
  it('probes once and answers the rest from memory', async () => {
    const probe = vi.fn(async () => EMPTY);
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(probe);

    await cache.get(driver, config());
    await cache.get(driver, config());

    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('coalesces callers that ask while a probe is still running', async () => {
    // The composer and a harness card can both ask on the same tick. The
    // probe starts a process and runs the user's session hooks, so a
    // second one is a real side effect, not just wasted work.
    let release: (value: HarnessCapabilities) => void = () => {};
    const probe = vi.fn(() => new Promise<HarnessCapabilities>((resolve) => (release = resolve)));
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(probe);

    const both = Promise.all([cache.get(driver, config()), cache.get(driver, config())]);
    release(EMPTY);
    const [first, second] = await both;

    expect(probe).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
  });

  it('does not remember a failure, so the next ask retries', async () => {
    // A CLI mid-upgrade or a hook that flaked must not leave the composer
    // empty for the rest of the app's life.
    const probe = vi
      .fn<NonNullable<HarnessDriver['probeCapabilities']>>()
      .mockRejectedValueOnce(new Error('spawn ENOENT'))
      .mockResolvedValueOnce(EMPTY);
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(probe);

    const failed = await cache.get(driver, config());
    const retried = await cache.get(driver, config());

    expect(failed).toEqual({ supported: false, reason: 'spawn ENOENT' });
    expect(retried.supported).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('reports a driver that cannot answer, without calling anything', async () => {
    const cache = new HarnessCapabilitiesCache();

    const result = await cache.get(fakeDriver(undefined), config());

    expect(result.supported).toBe(false);
  });

  it('probes separately for harnesses that launch differently', async () => {
    // Two harnesses pointed at different profiles are different accounts
    // with different plugins, so one answer must never stand for both.
    const probe = vi.fn(async () => EMPTY);
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(probe);

    await cache.get(driver, config({ configDir: '/one' }));
    await cache.get(driver, config({ configDir: '/two' }));

    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('shares one probe between harnesses that launch identically', async () => {
    const probe = vi.fn(async () => EMPTY);
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(probe);

    await cache.get(driver, config({ configDir: '/same', extraArgs: ['--verbose'] }));
    await cache.get(driver, config({ configDir: '/same', extraArgs: ['--verbose'] }));

    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('re-probes after a harness is edited, with no invalidation call', async () => {
    // Editing a binary or profile path changes the signature, which is
    // what makes a stale answer impossible rather than merely unlikely.
    const probe = vi.fn(async () => EMPTY);
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(probe);

    await cache.get(driver, config({ binaryPath: '/old/claude' }));
    await cache.get(driver, config({ binaryPath: '/new/claude' }));

    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('peek answers only what has settled, and starts nothing', async () => {
    let release: (value: HarnessCapabilities) => void = () => {};
    const probe = vi.fn(() => new Promise<HarnessCapabilities>((resolve) => (release = resolve)));
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(probe);

    expect(cache.peek(driver, config())).toBeUndefined();
    expect(probe).not.toHaveBeenCalled();
    const pending = cache.get(driver, config());
    expect(cache.peek(driver, config())).toBeUndefined();
    release(EMPTY);
    const answer = await pending;
    expect(cache.peek(driver, config())).toEqual(answer);
    expect(cache.peek(driver, config())).toEqual({ supported: true, ...EMPTY });
    // Keyed by what the harness launches as: another config dir has no answer.
    expect(cache.peek(driver, config({ configDir: '/home/alice/.claude-work' }))).toBeUndefined();
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('peek has no answer after a failed probe', async () => {
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(async () => {
      throw new Error('mid-upgrade');
    });
    await cache.get(driver, config());
    expect(cache.peek(driver, config())).toBeUndefined();
  });

  it('forgets one harness, so its next ask probes again and others keep their answers', async () => {
    const probe = vi.fn(async () => EMPTY);
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(probe);
    const work = config({ configDir: '/home/alice/.claude-work' });
    await cache.get(driver, config());
    await cache.get(driver, work);

    cache.forget(driver, config());
    expect(cache.peek(driver, config())).toBeUndefined();
    expect(cache.peek(driver, work)).toBeDefined();
    await cache.get(driver, config());
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('does not keep an answer that was on its way when the harness was forgotten', async () => {
    const releases: Array<(value: HarnessCapabilities) => void> = [];
    const probe = vi.fn(
      () => new Promise<HarnessCapabilities>((resolve) => releases.push(resolve)),
    );
    const cache = new HarnessCapabilitiesCache();
    const driver = fakeDriver(probe);
    const before = cache.get(driver, config());
    cache.forget(driver, config());
    const after = cache.get(driver, config());
    expect(probe).toHaveBeenCalledTimes(2);

    releases[0]({ models: [], account: { signedIn: false } });
    await before;
    expect(cache.peek(driver, config())).toBeUndefined();
    releases[1]({ models: [], account: { signedIn: true } });
    await after;
    expect(cache.peek(driver, config())).toMatchObject({ account: { signedIn: true } });
  });
});
