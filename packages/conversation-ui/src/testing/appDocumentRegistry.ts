/**
 * How a browser test gives the tests' server of app documents (`appDocuments.ts`) an app of its
 * own: the config's `appDocument` command, in Node, registers it with the running server, which
 * serves it at an address it chose. The global setup (`hostSession.ts`) starts the server, and
 * Vite loads the config apart from it, each with its own copy of every module, so the server
 * waits for the command on `globalThis`, the one object both reach.
 */

/** A test's own app, as a browser test hands it over. */
export interface AppDocument {
  /** The app's HTML, before its policy is written in. */
  readonly html: string;
  /** The tool's policy, as an app's reference declares it (`readMcpAppCsp` reads it). */
  readonly csp?: unknown;
  /**
   * `off`: served without its bootstrap's notice that it left its page, standing in for a notice
   * that never arrives, so only the frame's check after a load can stop the app.
   */
  readonly leaveNotice?: 'off';
}

export interface AppDocumentRegistry {
  /** Serves `document` from now on, and answers its address: `<origin>/doc/<the server's id>`. */
  readonly register: (document: AppDocument) => string;
}

declare global {
  /** The running server of app documents, while the global setup has one. */
  var __conversationUiAppDocuments: AppDocumentRegistry | undefined;
}

/** Leaves `registry` for the config's command (the global setup), or takes it away (`undefined`). */
export function holdAppDocumentRegistry(registry: AppDocumentRegistry | undefined): void {
  globalThis.__conversationUiAppDocuments = registry;
}

/** Registers `document` with the running server, and answers its address. */
export function registerAppDocument(document: AppDocument): string {
  const registry = globalThis.__conversationUiAppDocuments;
  if (registry === undefined) {
    throw new Error("The tests' server of app documents is not running.");
  }
  return registry.register(document);
}
