/** What the browser tests' global setup hands each test (`hostSession.ts`, Vitest `provide`). */
export const HOST_SESSION_KEY = 'conversationUiHost';

/** A second replay host, whose thread has no message yet: the composer's test sends it. */
export const COMPOSER_HOST_KEY = 'conversationUiComposerHost';

export interface ProvidedHost {
  /** The replay host's address, `http://127.0.0.1:<port>`. */
  readonly httpBaseUrl: string;
  /** The host's own pass (`--dev`), good for twelve hours. */
  readonly pass: string;
  /** The session the host serves; its thread has the same id. */
  readonly sessionId: string;
}

export interface ProvidedComposerHost extends ProvidedHost {
  /** The fixture's first message, which the replay plays only when it is sent as recorded. */
  readonly text: string;
  /** The model the fixture's message runs on (`ModelSelection`'s JSON). */
  readonly modelSelection: { readonly instanceId: string; readonly model: string };
}

/**
 * A third replay host, whose fixture's Claude calls an MCP tool drawn as an app
 * (`@consola/host`'s `testing/mcpAppReplay.ts`, with `apps.ts`' `REPLAY_APP`). Its message is sent
 * when the test asks (`appMessage.ts`).
 */
export const APP_HOST_KEY = 'conversationUiAppHost';

export interface ProvidedAppHost extends ProvidedHost {
  /** The tests' server of app documents (`appDocuments.ts`), `http://127.0.0.1:<port>`. */
  readonly appDocumentsOrigin: string;
}
