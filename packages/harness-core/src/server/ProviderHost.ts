import type { ChatAttachment, ThreadId } from "@consola/conversation";
import type { McpAppReference } from "@consola/conversation/mcpApp";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";
import type { ProviderCompatibilityLookup } from "./compatibility.ts";
import type { ProviderCredentialError } from "./errors.ts";
import type { BackgroundScope } from "../background.ts";
import type { ProviderHostSettings, ServerSettingsError } from "../settings.ts";

export interface ProviderHostPaths {
  readonly cwd: string;
  readonly baseDir: string;
  readonly stateDir: string;
  readonly providerStatusCacheDir: string;
  /** Where chat attachments are stored; agents that sandbox file reads must be granted it. */
  readonly attachmentsDir: string;
}

/**
 * Agents launch with this set to their thread, and every job they start inherits it, so a
 * server stays attributed after its launching shell exits or the agent settles. The host's port
 * discovery reads it (t3's `preview/PortScanner.ts`).
 */
export const AGENT_THREAD_ENV = "T3CODE_THREAD_ID";

/** Which of an agent CLI's commands a user stop is about to signal (`watchAgentCommandStops`). */
export interface AgentCommandStopWatcher {
  /** The variable the CLI sets on each command it starts, naming that command. */
  readonly variable: string;
  readonly onStop: (command: string) => Effect.Effect<void>;
  /** The signal never reached the command, so it is still running or ended by itself. */
  readonly onStopAbandoned: (command: string) => Effect.Effect<void>;
}

/** An MCP tool's `ui://` document, as the CLI read it back for a tool row (MCP Apps). */
export interface McpAppDocumentInput {
  readonly threadId: ThreadId;
  readonly server: string;
  readonly tool: string;
  readonly resourceUri: string;
  /** The `resources/read` answer's `contents`, as the CLI returned them. */
  readonly contents: ReadonlyArray<unknown>;
}

/**
 * Where a harness keeps the MCP apps it captures: the host saves a tool's `ui://` document with
 * the content security policy the tool asked for, as an attachment served as a sandboxed document,
 * and removes one the tool row will not show. The orchestration owns the saving
 * (`mcpApps/McpAppSnapshot.ts` in t3's server); a harness only reads the document through its CLI.
 */
export interface ProviderMcpApps {
  /** The saved app, or undefined when the contents hold no app document (or one too large). */
  readonly save: (
    input: McpAppDocumentInput,
  ) => Effect.Effect<McpAppReference | undefined, PlatformError.PlatformError>;
  /** Removes a saved document by its attachment id; nothing to remove is not an error. */
  readonly discard: (attachmentId: string) => Effect.Effect<void>;
}

export interface ProviderCredentials {
  /** Instances whose bindings are equal share these credentials. */
  readonly binding: { readonly owner: "t3"; readonly key: string };
  readonly get: Effect.Effect<Option.Option<Uint8Array>, ProviderCredentialError>;
  readonly set: (credentials: Uint8Array) => Effect.Effect<void, ProviderCredentialError>;
  readonly remove: Effect.Effect<void, ProviderCredentialError>;
}

export class ProviderHost extends Context.Service<
  ProviderHost,
  {
    readonly paths: ProviderHostPaths;
    /** The part of the server's settings a harness reads; the server's own satisfy it. */
    readonly settings: {
      readonly get: Effect.Effect<ProviderHostSettings, ServerSettingsError>;
      /** Runs `use` on a settings snapshot that no settings write can change until it finishes. */
      readonly withSnapshot: <A, E, R>(
        use: (settings: ProviderHostSettings) => Effect.Effect<A, E, R>,
      ) => Effect.Effect<A, E | ServerSettingsError, R>;
      readonly changes: Stream.Stream<ProviderHostSettings>;
      /** Changes buffered from the moment the scoped subscription is acquired. */
      readonly subscribe: Effect.Effect<Stream.Stream<ProviderHostSettings>, never, Scope.Scope>;
    };
    readonly shouldRunBackgroundWork: (scope: BackgroundScope) => Effect.Effect<boolean>;
    /** Completes once server startup finishes; first provider checks wait for it. */
    readonly awaitServerReady?: Effect.Effect<void>;
    /** Absolute attachment path, or null if the ID does not resolve inside attachmentsDir. */
    readonly resolveAttachmentPath: (attachment: ChatAttachment) => string | null;
    readonly resolveExtractedTextPath?: (path: string) => Effect.Effect<string | undefined>;
    /**
     * Counts a running agent for local server discovery, so listeners carrying its
     * T3CODE_THREAD_ID show under its thread. Call the returned function when it stops.
     */
    readonly trackAgent?: () => () => void;
    /**
     * Tells an agent CLI's adapter which of its commands a user stop is about to signal, so the
     * exit is not reported to the agent as the command finishing by itself. Absent, a command
     * the user stopped reads as one that finished.
     */
    readonly watchAgentCommandStops?: (
      watcher: AgentCommandStopWatcher,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** Absent, a tool's MCP app is not captured and its row stays a plain tool row. */
    readonly mcpApps?: ProviderMcpApps;
    /**
     * Appends a Markdown image embed for each saved image a reply does not already show, read
     * as the chat's Markdown renderer reads the reply (Codex saves the images it generates to
     * files). The renderer's pipeline is the chat's, which no harness carries, so the host
     * answers it; absent, a reply is left as the CLI wrote it.
     */
    readonly appendGeneratedImageEmbeds?: (text: string, savedPaths: Iterable<string>) => string;
    /**
     * Where this server's web app answers (its dev server, else its own origin): the page a
     * sign-in that leaves the app (Codex's managed ChatGPT sign-in) returns to by default.
     */
    readonly webAppUrl?: string;
    readonly credentials: (
      namespace: string,
      bindingId: string,
    ) => Effect.Effect<ProviderCredentials>;
    /** A driver declares its minimum version in the policy and asks here, not in a constant. */
    readonly compatibility: ProviderCompatibilityLookup;
  }
>()("@consola/harness-core/server/ProviderHost") {}
