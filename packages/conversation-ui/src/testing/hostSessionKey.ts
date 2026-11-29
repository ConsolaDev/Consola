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
