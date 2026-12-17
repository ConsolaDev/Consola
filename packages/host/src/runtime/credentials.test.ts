// @effect-diagnostics nodeBuiltinImport:off - The test writes a fake home with a CLI's login.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { ProviderInstanceId } from '@consola/conversation';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as HttpClient from 'effect/http/HttpClient';
import * as Layer from 'effect/Layer';
import type * as Path from 'effect/Path';
import * as Result from 'effect/Result';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { withoutCliCredentials, withoutCliCredentialsDriver } from './credentials.ts';
import { AcpRegistryDriver } from '@consola/harness-acp-registry/server';
import { AntigravityDriver } from '@consola/harness-antigravity/server';
import { ClaudeDriver, ClaudeResetCredits } from '@consola/harness-claude/server';
import { CodexDriver } from '@consola/harness-codex/server';
import { OpenCodeDriver } from '@consola/harness-opencode/server';
import { PiDriver } from '@consola/harness-pi/server';
import { HOST_DRIVERS } from './drivers.ts';

/** t3's own drivers, unguarded, in t3's order. */
const UNGUARDED_DRIVERS = [
  CodexDriver,
  ClaudeDriver,
  AntigravityDriver,
  OpenCodeDriver,
  PiDriver,
  AcpRegistryDriver,
];

const DUMMY_TOKEN = 'sprocket-dummy-oauth-token';

/** Every request made through `fetch`, which t3's HTTP client uses; each one is refused. */
const fetched: Array<{ url: string; authorization: string | null }> = [];
beforeAll(() => {
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    fetched.push({ url: request.url, authorization: request.headers.get('authorization') });
    return Promise.resolve(new Response('{}', { status: 500 }));
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  fetched.splice(0);
});

/**
 * A fake home with a signed-in Claude on Linux: `.credentials.json` holding an OAuth token, and
 * `.claude.json` naming the account's organization.
 */
const withClaudeLogin = <A>(use: (configDir: string) => Promise<A>) => {
  const home = mkdtempSync(join(tmpdir(), 'consola-host-login-'));
  const configDir = join(home, '.claude');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: DUMMY_TOKEN } }),
  );
  writeFileSync(
    join(configDir, '.claude.json'),
    JSON.stringify({ oauthAccount: { organizationUuid: '00000000-0000-4000-8000-000000000001' } }),
  );
  return use(configDir).finally(() => rmSync(home, { recursive: true, force: true }));
};

/**
 * What t3's Claude driver runs with the login: its status probe's reset-credit read and its
 * reset-credit claim (`ClaudeDriver.ts`), on a platform that keeps the login in a file.
 */
const claudeResetCredits = (configDir: string) =>
  Effect.all({
    read: ClaudeResetCredits.readClaudeResetCredits(configDir, '2.1.0'),
    claim: ClaudeResetCredits.consumeClaudeResetCredit({
      configDir,
      accountConfigPath: join(configDir, '.claude.json'),
      version: '2.1.0',
      grantId: 'grant_a',
      requestId: 'r-1',
    }).pipe(Effect.result),
  }).pipe(Effect.provideService(HostProcess.Platform, 'linux'));

const run = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | HttpClient.HttpClient | Path.Path>,
) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))),
  );

describe('withoutCliCredentials', () => {
  it('t3 reads the login and calls Anthropic with it when nothing guards it (the control)', () =>
    withClaudeLogin(async (configDir) => {
      await run(claudeResetCredits(configDir));
      expect(fetched.map((request) => new URL(request.url).hostname)).toContain(
        'api.anthropic.com',
      );
      expect(fetched.map((request) => request.authorization)).toContain(`Bearer ${DUMMY_TOKEN}`);
    }));

  it('reads no .credentials.json and calls no api.anthropic.com on a non-darwin platform', () =>
    withClaudeLogin(async (configDir) => {
      const { read, claim } = await run(withoutCliCredentials(claudeResetCredits(configDir)));

      expect(read).toBeUndefined();
      // `signedOut` is t3's answer when it found no token: the file read as missing. With the
      // file read, the token is found and the claim is sent.
      expect(Result.isFailure(claim) && claim.failure).toMatchObject({ reason: 'signedOut' });
      expect(fetched).toEqual([]);
    }));

  it('refuses every credentialed host and every login file, whatever reads it', () =>
    withClaudeLogin(async (configDir) => {
      writeFileSync(join(configDir, 'acp_token.json'), JSON.stringify({ token: DUMMY_TOKEN }));
      writeFileSync(join(configDir, 'oauth_creds.json'), JSON.stringify({ token: DUMMY_TOKEN }));
      const outcome = await run(
        withoutCliCredentials(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const http = yield* HttpClient.HttpClient;
            const login = yield* fs
              .readFileString(join(configDir, '.credentials.json'))
              .pipe(Effect.result);
            const agyToken = yield* fs
              .readFileString(join(configDir, 'acp_token.json'))
              .pipe(Effect.result);
            const agyOauth = yield* fs
              .readFileString(join(configDir, 'oauth_creds.json'))
              .pipe(Effect.result);
            const account = yield* fs.readFileString(join(configDir, '.claude.json'));
            const requests = yield* Effect.forEach(
              [
                'https://api.anthropic.com/api/oauth/usage',
                'https://opencode.ai/zen/go/v1/usage',
                'https://api.openai.com/v1/models',
              ],
              (url) => http.get(url).pipe(Effect.result),
            );
            return { login, agyToken, agyOauth, account, requests };
          }),
        ),
      );

      expect(Result.isFailure(outcome.login)).toBe(true);
      expect(Result.isFailure(outcome.agyToken)).toBe(true);
      expect(Result.isFailure(outcome.agyOauth)).toBe(true);
      // Account metadata is not a credential, and stays readable.
      expect(outcome.account).toContain('organizationUuid');
      expect(outcome.requests.every(Result.isFailure)).toBe(true);
      expect(fetched).toEqual([]);
    }));
});

describe('HOST_DRIVERS', () => {
  it('create every instance under the guard', () => {
    expect(HOST_DRIVERS.map((driver) => driver.driverKind)).toEqual(
      UNGUARDED_DRIVERS.map((driver) => driver.driverKind),
    );
    for (const [index, driver] of HOST_DRIVERS.entries()) {
      expect(driver.create).not.toBe(UNGUARDED_DRIVERS[index]?.create);
    }
  });

  it('create every instance with usage access refused, whatever its settings allow', async () => {
    // t3's drivers read a CLI's login only with usage access (`withUsageAccess`), OpenCode Go's
    // key among them, from OpenCode's own database, opened with node:sqlite, which no file
    // system guard sees. The guard answers no for every instance.
    const asked: Array<boolean | undefined> = [];
    const recording = withoutCliCredentialsDriver({
      ...OpenCodeDriver,
      create: Effect.fn('create')(function* (input) {
        asked.push(input.usageAccess === undefined ? undefined : yield* input.usageAccess);
        return yield* Effect.die('recorded');
      }),
    });
    await run(
      Effect.scoped(
        recording.create({
          instanceId: ProviderInstanceId.make('opencode'),
          displayName: undefined,
          environment: [],
          enabled: true,
          usageAccess: Effect.succeed(true),
          config: OpenCodeDriver.defaultConfig(),
        }),
      ).pipe(Effect.exit),
    );
    expect(asked).toEqual([false]);
  });

  it('include an OpenCode driver that reads OpenCode Go usage only with usage access', () => {
    // So the guard's answer is what keeps OpenCode's credential database closed.
    const driver = readFileSync(
      fileURLToPath(new URL('../../../harness-opencode/src/server/driver.ts', import.meta.url)),
      'utf8',
    );
    expect(driver).toMatch(/withUsageAccess\(\s*usageAccess,\s*readOpenCodeGoUsageLimits\(/);
  });
});
