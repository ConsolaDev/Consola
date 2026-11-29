// @effect-diagnostics nodeBuiltinImport:off - The test gives the composition its own folders.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ThreadId } from '@consola/conversation';
import * as ProviderHost from '@consola/harness-core/server/ProviderHost';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as ServerConfig from '@consola/orchestration/config.ts';
import * as ProviderTurnFailures from '@consola/orchestration/orchestration-v2/ProviderTurnFailures.ts';
import * as ModelManifest from '@consola/orchestration/provider/ModelManifest.ts';
import * as ProviderSettingsCatalog from '@consola/orchestration/provider/ProviderSettingsCatalog.ts';
import * as ServerSettings from '@consola/orchestration/serverSettings.ts';
import * as TerminalManager from '@consola/orchestration/terminal/Manager.ts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { isolateMachine } from '../testing/machine.ts';
import { HOST_MANIFEST_CHECKS, HOST_SETTINGS_FORMS, HOST_TURN_FAILURES } from './drivers.ts';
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

        // What the orchestration asks of the harnesses is `Context.Reference`s whose defaults
        // know no harness, so a composition that forgot one would build and run, wrong in
        // silence: no Codex request read as unanswered (and so retried, maybe repeating a
        // write), no secret field moved to the store, every managed policy's driver unknown,
        // any fetched manifest taken. Each is the host's own value, the very one.
        expect(Context.get(context, ProviderTurnFailures.ProviderTurnFailures)).toBe(
          HOST_TURN_FAILURES,
        );
        expect(Context.get(context, ProviderSettingsCatalog.ProviderSettingsCatalog)).toBe(
          HOST_SETTINGS_FORMS,
        );
        expect(Context.get(context, ModelManifest.ModelManifestChecks)).toBe(HOST_MANIFEST_CHECKS);
        // The fourth is left at its default on purpose: it is what a harness adds to a t3
        // terminal it did not start, and the host runs no t3 terminal (`layerTerminals`, a
        // stand-in whose terminals never run). A host that runs them must fill it.
        expect(context.mapUnsafe.has(TerminalManager.TerminalProviderEnvironment.key)).toBe(false);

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

  // The harnesses reach the host's MCP app store and the other optional ports only through
  // `ProviderHost`: Claude's and Codex's adapters draw an app through `snapshotMcpApp` (Codex
  // removes one a settled row will not show with `discardMcpApp`), and Codex reads the image
  // embeds, the command stops and the web app's address there. A host that leaves one out shows
  // every app as a plain tool row, or loses what that port does, so each must be filled.
  it("fills the harnesses' optional ports with t3's own: the MCP app store, its CSP, and Codex's", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'consola-host-state-'));
    mkdirSync(join(stateDir, 'userdata'), { recursive: true });
    writeFileSync(join(stateDir, 'userdata', 'settings.json'), JSON.stringify(SETTINGS));
    try {
      await Effect.gen(function* () {
        const context = yield* Layer.build(layerOrchestration({ stateDir, harness: 'claude' }));
        const host = Context.get(context, ProviderHost.ProviderHost);
        const config = Context.get(context, ServerConfig.ServerConfig);
        const { snapshotMcpApp, discardMcpApp, appendGeneratedImageEmbeds } = host;
        if (snapshotMcpApp === undefined) throw new Error('The host saves no MCP app.');
        if (discardMcpApp === undefined) throw new Error('The host removes no MCP app.');
        if (appendGeneratedImageEmbeds === undefined) throw new Error('The host embeds no image.');
        expect(host.watchAgentCommandStops).toBeTypeOf('function');
        expect(() => new URL(host.webAppUrl ?? '')).not.toThrow();

        // The real store (`mcpApps/McpAppSnapshot.ts`): the document is saved under the session's
        // attachments with the content security policy the tool declared written into it.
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
              _meta: { ui: { csp: { connectDomains: ['https://api.sprocket.example'] } } },
            },
          ],
        });
        expect(reference).toMatchObject({
          server: 'sprocket.weather',
          tool: 'show_weather',
          resourceUri: 'ui://sprocket/weather.html',
          csp: { connectDomains: ['https://api.sprocket.example'] },
        });
        const attachmentId = reference?.attachmentId ?? '';
        expect(attachmentId).toMatch(/-html$/);
        const savedPath = join(config.attachmentsDir, `${attachmentId}.html`);
        const saved = readFileSync(savedPath, 'utf8');
        expect(saved).toContain('Acme weather');
        expect(saved).toMatch(
          /<meta http-equiv="Content-Security-Policy" content="[^"]*default-src 'none'/,
        );
        expect(saved).toContain('connect-src https://api.sprocket.example');

        // Codex's discard removes that document, and a second discard finds nothing to remove.
        yield* discardMcpApp(attachmentId);
        expect(existsSync(savedPath)).toBe(false);
        yield* discardMcpApp(attachmentId);

        // The chat's Markdown pipeline decides which saved images a reply already shows.
        const image = join(config.attachmentsDir, 'sprocket-chart.png');
        expect(appendGeneratedImageEmbeds('Here is the chart.', [image])).toContain(image);
      }).pipe(Effect.scoped, Effect.runPromise);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  }, 60_000);
});
