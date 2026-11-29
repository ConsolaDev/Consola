// @effect-diagnostics nodeBuiltinImport:off - The test gives the composition its own folders.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ThreadId } from '@consola/conversation';
import * as ProviderHost from '@consola/harness-core/server/ProviderHost';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as ServerConfig from 't3/config.ts';
import * as ServerSettings from 't3/serverSettings.ts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { isolateMachine } from '../testing/machine.ts';
import { layerOrchestration } from './orchestration.ts';

/** A machine of the test's own: a temporary home and fake CLIs (`../testing/machine.ts`). */
isolateMachine();

const fetched: string[] = [];
beforeAll(() => {
  vi.stubGlobal('fetch', (input: string | URL | Request) => {
    fetched.push(String(input instanceof Request ? input.url : input));
    return Promise.reject(new Error('This test makes no network request.'));
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  expect(fetched.splice(0)).toEqual([]);
});

const SETTINGS = {
  enableProviderUpdateChecks: false,
  threadTitleInstructions: 'Name it for Acme.',
};

describe('layerOrchestration', () => {
  it('gives the drivers t3’s own provider host, over the same paths and settings', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'consola-host-state-'));
    mkdirSync(join(stateDir, 'userdata'), { recursive: true });
    writeFileSync(join(stateDir, 'userdata', 'settings.json'), JSON.stringify(SETTINGS));
    try {
      await Effect.gen(function* () {
        const context = yield* Layer.build(layerOrchestration({ stateDir, harness: 'claude' }));
        const host = Context.get(context, ProviderHost.ProviderHost);
        const config = Context.get(context, ServerConfig.ServerConfig);
        const settings = Context.get(context, ServerSettings.ServerSettingsService);

        expect(host.paths).toEqual({
          cwd: config.cwd,
          baseDir: config.baseDir,
          stateDir: config.stateDir,
          providerStatusCacheDir: config.providerStatusCacheDir,
          attachmentsDir: config.attachmentsDir,
        });
        expect(config.stateDir).toBe(join(stateDir, 'userdata'));
        expect(config.attachmentsDir).toBe(join(stateDir, 'userdata', 'attachments'));

        // One settings service: what the drivers read is the settings file.
        // A driver reads its part of them (`ProviderHostSettings`); the value is the whole file's.
        const read = yield* host.settings.get;
        const file = yield* settings.getSettings;
        expect(read).toEqual(file);
        expect(file.threadTitleInstructions).toBe(SETTINGS.threadTitleInstructions);

        // No credential is stored: t3's credential store sits on the host's secret store.
        const credentials = yield* host.credentials('claudeAgent', 'sprocket');
        expect(Option.isNone(yield* credentials.get)).toBe(true);
        const written = yield* credentials.set(new TextEncoder().encode('acme')).pipe(Effect.flip);
        expect(written).toMatchObject({ _tag: 'ProviderCredentialError', operation: 'set' });
        // Removing one succeeds (there is none), so t3's settings writes, which remove the
        // secrets their empty fields name, go through.
        yield* credentials.remove;
        expect(Option.isNone(yield* credentials.get)).toBe(true);
        const saved = yield* settings.updateSettings({ threadTitleInstructions: 'Name it, Acme.' });
        expect(saved.threadTitleInstructions).toBe('Name it, Acme.');
      }).pipe(Effect.scoped, Effect.runPromise);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  }, 60_000);

  // Claude's adapter draws an MCP app only through this save (`ProviderHost.snapshotMcpApp`);
  // a host without it shows every app as a plain tool row.
  it("gives the drivers t3's save of an MCP app's document, under the session's attachments", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'consola-host-state-'));
    mkdirSync(join(stateDir, 'userdata'), { recursive: true });
    writeFileSync(join(stateDir, 'userdata', 'settings.json'), JSON.stringify(SETTINGS));
    try {
      await Effect.gen(function* () {
        const context = yield* Layer.build(layerOrchestration({ stateDir, harness: 'claude' }));
        const host = Context.get(context, ProviderHost.ProviderHost);
        const config = Context.get(context, ServerConfig.ServerConfig);
        const snapshotMcpApp = host.snapshotMcpApp;
        if (snapshotMcpApp === undefined) throw new Error('The host saves no MCP app.');
        const reference = yield* snapshotMcpApp({
          threadId: ThreadId.make('session-sprocket-mcp-app'),
          server: 'sprocket.weather',
          tool: 'show_weather',
          resourceUri: 'ui://sprocket/weather.html',
          contents: [
            {
              uri: 'ui://sprocket/weather.html',
              mimeType: 'text/html;profile=mcp-app',
              text: '<html><body>Acme weather</body></html>',
            },
          ],
        });
        expect(reference).toMatchObject({
          server: 'sprocket.weather',
          tool: 'show_weather',
          resourceUri: 'ui://sprocket/weather.html',
        });
        expect(reference?.attachmentId).toMatch(/-html$/);
        const saved = readFileSync(
          join(config.attachmentsDir, `${reference?.attachmentId}.html`),
          'utf8',
        );
        expect(saved).toContain('Acme weather');
      }).pipe(Effect.scoped, Effect.runPromise);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  }, 60_000);
});
