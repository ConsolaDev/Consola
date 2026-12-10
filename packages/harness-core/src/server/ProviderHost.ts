import type { ChatAttachment, ThreadId, TurnItemId } from '@consola/conversation';
import type { McpAppReference } from '@consola/conversation/mcpApp';
import * as Context from 'effect/Context';
import type * as Effect from 'effect/Effect';
import type * as Option from 'effect/Option';
import type * as PlatformError from 'effect/PlatformError';
import type * as Scope from 'effect/Scope';
import type * as Stream from 'effect/Stream';
import type { ProviderCompatibilityLookup } from './compatibility.ts';
import type { ProviderCredentialError } from './errors.ts';
import type { BackgroundScope } from '../background.ts';
import type { ProviderHostSettings, ServerSettingsError } from '../settings.ts';

export interface ProviderHostPaths {
  readonly cwd: string;
  readonly baseDir: string;
  readonly stateDir: string;
  readonly providerStatusCacheDir: string;
  /** Where chat attachments are stored; agents that sandbox file reads must be granted it. */
  readonly attachmentsDir: string;
}

/**
 * Agents launch with this set to their thread, and every job they start inherits it, so a server
 * one of them starts stays attributed to its thread (`trackAgent`) after the shell that launched
 * it exits or the agent settles.
 */
export const AGENT_THREAD_ENV = 'CONSOLA_THREAD_ID';

/** An MCP tool's `ui://` document, as a harness read it through the CLI's own MCP connection. */
export interface McpAppSnapshotInput {
  readonly threadId: ThreadId;
  readonly server: string;
  readonly tool: string;
  readonly resourceUri: string;
  /** The `contents` of the server's `resources/read` answer, as the CLI returned them. */
  readonly contents: readonly unknown[];
}

/** One process in the host's process table, with the start time that tells a reused pid apart. */
export interface ProviderHostProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid?: number | undefined;
  readonly startTimeMicros?: number | undefined;
}

/** Which of an agent CLI's commands a user stop is about to signal (`watchAgentCommandStops`). */
export interface AgentCommandStopWatcher {
  /** The variable the CLI sets on each command it starts, naming that command. */
  readonly variable: string;
  readonly onStop: (command: string) => Effect.Effect<void>;
  /** The signal never reached the command, so it is still running or ended by itself. */
  readonly onStopAbandoned: (command: string) => Effect.Effect<void>;
}

/** One of an agent's commands, running now. */
export interface AgentCommand {
  /** The thread its item is in: the agent's own, or one of its subagents'. */
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  /** What its adapter stops it by (`stopCommand`). */
  readonly taskId: string;
  /** The agent left it running; otherwise its turn waits on it. */
  readonly background: boolean;
}

/** Which of an agent CLI's commands a process is part of (`traceAgentCommands`). */
export interface AgentCommandTracer {
  /** The variable the CLI names each command by in its environment, where it sets one. */
  readonly variable?: string;
  readonly commandOf: (process: {
    /** The files it, and what started it, print to: its own first. */
    readonly outputs: readonly string[];
    /** What its environment holds for `variable`. */
    readonly variable: string | undefined;
  }) => Effect.Effect<AgentCommand | undefined>;
}

export interface ProviderCredentials {
  /** Instances whose bindings are equal share these credentials. */
  readonly binding: { readonly owner: 't3'; readonly key: string };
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
     * CONSOLA_THREAD_ID show under its thread. Call the returned function when it stops.
     */
    readonly trackAgent?: () => () => void;
    /**
     * Saves an MCP app's document where the conversation can draw it, with the content security
     * policy the tool declared, and returns its reference for the tool's output; undefined when
     * the contents hold no app document (or one too large). Absent, a host draws no MCP app, and
     * a harness shows the tool as a plain tool row.
     */
    readonly snapshotMcpApp?: (
      input: McpAppSnapshotInput,
    ) => Effect.Effect<McpAppReference | undefined, PlatformError.PlatformError>;
    /**
     * Every process on the machine, from a native monitor that reads them faster than `ps`, where
     * the host has one (t3's desktop resource monitor, on macOS). Absent, a harness reads `ps`.
     */
    readonly processIdentities?: Effect.Effect<readonly ProviderHostProcess[], unknown>;
    /**
     * Removes a document `snapshotMcpApp` saved, by its attachment id, when the tool row it was
     * saved for settled before the harness could attach it (Codex's capture). Nothing to remove is
     * not an error. Absent, the document stays until its thread is deleted.
     */
    readonly discardMcpApp?: (attachmentId: string) => Effect.Effect<void>;
    /**
     * Tells an agent CLI's adapter which of its commands a user stop is about to signal, so the
     * exit is not reported to the agent as the command finishing by itself. Absent, a command
     * the user stopped reads as one that finished.
     */
    readonly watchAgentCommandStops?: (
      watcher: AgentCommandStopWatcher,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /**
     * Asks an agent CLI's adapter which of its commands started a server, so the server is shown
     * with that command and stopped through it. Absent, or for one no adapter knows, a server
     * stands on its own.
     */
    readonly traceAgentCommands?: (
      tracer: AgentCommandTracer,
    ) => Effect.Effect<void, never, Scope.Scope>;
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
    /**
     * The app that runs the agents, as an agent CLI tells its vendor (Claude Code's entrypoint):
     * each host names itself (`consola-desktop`, `consola-cloud`). Absent, a harness names none,
     * and the CLI's SDK reports its own default.
     */
    readonly clientId?: string | undefined;
    readonly credentials: (
      namespace: string,
      bindingId: string,
    ) => Effect.Effect<ProviderCredentials>;
    /** A driver declares its minimum version in the policy and asks here, not in a constant. */
    readonly compatibility: ProviderCompatibilityLookup;
  }
>()('@consola/harness-core/server/ProviderHost') {}
