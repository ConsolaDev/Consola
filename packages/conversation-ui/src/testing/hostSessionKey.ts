/** What the browser tests' global setup hands each test (`hostSession.ts`, Vitest `provide`). */
export const HOST_SESSION_KEY = 'conversationUiHost';

export interface ProvidedHost {
  /** The replay host's address, `http://127.0.0.1:<port>`. */
  readonly httpBaseUrl: string;
  /** The host's own pass (`--dev`), good for twelve hours. */
  readonly pass: string;
  /** The session the host serves; its thread has the same id. */
  readonly sessionId: string;
}
