// Codex's replay test kit (the package's `./testing` entry): its adapter over an app-server that
// replays a recorded transcript, with a provider host for tests. The orchestration's replay
// harness registers it (`CodexOrchestratorReplayHarness`, in t3's server tree), so nothing here
// names the orchestration.
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { CodexSettings } from '@consola/harness-core';
import type { ProviderReplayTranscript } from '@consola/conversation';
import {
  injectMcpAppCsp,
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_SCHEME,
  readMcpAppCsp,
  readMcpAppPermissions,
} from '@consola/conversation/mcpApp';
import type { McpAppReference } from '@consola/conversation/mcpApp';
import * as CodexClient from '@consola/codex-protocol/client';
import type * as CodexError from '@consola/codex-protocol/errors';
import * as CodexReplay from '@consola/codex-protocol/replay';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Predicate from 'effect/Predicate';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';

import * as IdAllocator from '@consola/harness-core/server/IdAllocator';
import * as ProviderAdapter from '@consola/harness-core/server/ProviderAdapter';
import { ProviderAdapterDriverCreateError } from '@consola/harness-core/server/adapterDriver';
import * as ProviderHost from '@consola/harness-core/server/ProviderHost';
import type { ProviderReplayGate } from '@consola/harness-testing/replayGate';
import * as TestProviderHost from '@consola/harness-testing/TestProviderHost';
import * as CodexAdapterV2 from './CodexAdapterV2.ts';
import { withReplayRequestId } from './CodexReplayTranscripts.testkit.ts';

const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});

export class CodexReplayTranscriptDecodeError extends Schema.TaggedError<CodexReplayTranscriptDecodeError>()(
  'CodexReplayTranscriptDecodeError',
  {
    driver: Schema.optional(Schema.String),
    protocol: Schema.optional(Schema.String),
    scenario: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode Codex app-server replay transcript for scenario ${this.scenario ?? '<unknown>'}.`;
  }
}

export const CodexOrchestratorReplayHarnessError = Schema.Union([
  CodexReplayTranscriptDecodeError,
  CodexReplay.CodexAppServerReplayError,
  ProviderAdapterDriverCreateError,
]);
export type CodexOrchestratorReplayHarnessError = typeof CodexOrchestratorReplayHarnessError.Type;

export function withCodexReplayChildMetadata(
  client: CodexClient.CodexAppServerClient['Service'],
  transcript: CodexReplay.CodexAppServerReplayTranscript,
  readMetadata: (
    threadId: string,
    method: 'thread/read' | 'thread/resume',
  ) => Effect.Effect<unknown, CodexError.CodexAppServerError> = (threadId) =>
    Effect.succeed({ thread: { id: threadId }, model: null }),
): CodexClient.CodexAppServerClient['Service'] {
  const childThreadIds = new Set(
    transcript.entries.flatMap((entry) => {
      if (entry.type !== 'emit_inbound' || !Predicate.isObject(entry.frame)) return [];
      const params = entry.frame.params;
      if (!Predicate.isObject(params) || !Predicate.isObject(params.item)) return [];
      const item = params.item;
      if (item.type === 'subAgentActivity' && typeof item.agentThreadId === 'string') {
        return [item.agentThreadId];
      }
      return item.type === 'collabAgentToolCall' && Array.isArray(item.receiverThreadIds)
        ? item.receiverThreadIds.filter(Predicate.isString)
        : [];
    }),
  );
  return {
    ...client,
    raw: {
      ...client.raw,
      request: (method, params) =>
        (method === 'thread/read' || method === 'thread/resume') &&
        Predicate.isObject(params) &&
        (method === 'thread/read' ? params.includeTurns === false : params.excludeTurns === true) &&
        typeof params.threadId === 'string' &&
        childThreadIds.has(params.threadId)
          ? readMetadata(params.threadId, method)
          : client.raw.request(method, params),
    },
  };
}

function metadataFromTranscript(transcript: ProviderReplayTranscript): {
  readonly provider?: string;
  readonly protocol?: string;
  readonly scenario?: string;
} {
  return {
    provider: transcript.provider,
    protocol: transcript.protocol,
    scenario: transcript.scenario,
  };
}

/** The document an MCP app's `resources/read` answer holds: the first HTML app document for `uri`. */
function readReplayMcpAppDocument(
  contents: readonly unknown[],
  uri: string,
): { readonly html: string; readonly ui: Record<string, unknown> } | undefined {
  for (const content of contents) {
    if (!Predicate.isObject(content)) continue;
    if (content.uri !== undefined && content.uri !== uri) continue;
    const mimeType = typeof content.mimeType === 'string' ? content.mimeType : '';
    if (mimeType.replaceAll(/\s+/g, '').toLowerCase() !== MCP_APP_MIME_TYPE) continue;
    if (typeof content.text !== 'string' || content.text.trim() === '') continue;
    const meta = Predicate.isObject(content._meta) ? content._meta.ui : undefined;
    return { html: content.text, ui: Predicate.isObject(meta) ? meta : {} };
  }
  return undefined;
}

/** Where the replay host keeps a saved MCP app's document. */
export const replayMcpAppPath = (
  host: Pick<ProviderHost.ProviderHost['Service'], 'paths'>,
  attachmentId: string,
): string => `${host.paths.attachmentsDir}/${attachmentId}.html`;

/**
 * The paths a reply embeds as images written `![alt](<path>)`, as `/!\[[^\]]*\]\(<([^>]*)>\)/g`
 * finds them, read in one pass: that expression read to the end of the reply from every `![`
 * with no embed after it.
 */
function embeddedImagePaths(text: string): Set<string> {
  const paths = new Set<string>();
  // The first `]` after the `![` last looked at, and the first `>` from where the last path
  // started (-1 once there is none), each kept while the scan is behind it.
  let close = -1;
  let angle = -2;
  let bang = text.indexOf('![');
  while (bang !== -1) {
    if (close < bang + 2) {
      close = text.indexOf(']', bang + 2);
      if (close === -1) break;
    }
    if (text.startsWith('(<', close + 1)) {
      const path = close + 3;
      if (angle === -2 || (angle !== -1 && angle < path)) angle = text.indexOf('>', path);
      if (angle === -1) break;
      if (text.charAt(angle + 1) === ')') {
        paths.add(text.slice(path, angle));
        bang = text.indexOf('![', angle + 2);
        continue;
      }
    }
    bang = text.indexOf('![', bang + 1);
  }
  return paths;
}

/**
 * The image embeds the replay host appends: one per saved path the reply does not already embed
 * by that path. The chat's own rule reads the reply with its Markdown renderer
 * (`generatedImageMarkdown.ts` in t3's `shared`, which a host fills `ProviderHost` with); a test
 * only needs a reply with one image embed per saved image.
 */
export function appendReplayImageEmbeds(text: string, savedPaths: Iterable<string>): string {
  const shown = embeddedImagePaths(text);
  let result = text;
  for (const path of savedPaths) {
    if (shown.has(path)) continue;
    shown.add(path);
    result += `${result.length > 0 ? '\n\n' : ''}![](<${path}>)`;
  }
  return result;
}

/**
 * A `ProviderHost` for a replay: harness-testing's test host (its folders in a temporary
 * directory), with an MCP app store that keeps each saved document, its content security policy
 * injected, under the attachments folder (`replayMcpAppPath`), and the replay's image embeds.
 * The server's own store is the orchestration's (`mcpApps/McpAppSnapshot.ts` in t3's server).
 */
export const makeReplayProviderHost = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const context = yield* Layer.build(TestProviderHost.layer());
  const base = Context.get(context, ProviderHost.ProviderHost);
  const saved = yield* Ref.make(0);
  const snapshotMcpApp: NonNullable<ProviderHost.ProviderHost['Service']['snapshotMcpApp']> = (
    input,
  ) =>
    Effect.gen(function* () {
      if (!input.resourceUri.startsWith(MCP_APP_RESOURCE_SCHEME)) return undefined;
      const document = readReplayMcpAppDocument(input.contents, input.resourceUri);
      if (document === undefined) return undefined;
      const attachmentId = `replay-mcp-app-${yield* Ref.getAndUpdate(saved, (n) => n + 1)}-html`;
      const csp = readMcpAppCsp(document.ui.csp);
      yield* fileSystem.writeFileString(
        replayMcpAppPath(base, attachmentId),
        injectMcpAppCsp(document.html, csp),
      );
      const permissions = readMcpAppPermissions(document.ui.permissions);
      return {
        attachmentId,
        server: input.server,
        tool: input.tool,
        resourceUri: input.resourceUri,
        ...(csp === undefined ? {} : { csp }),
        ...(permissions === undefined ? {} : { permissions }),
        ...(typeof document.ui.prefersBorder === 'boolean'
          ? { prefersBorder: document.ui.prefersBorder }
          : {}),
      } satisfies McpAppReference;
    });
  return ProviderHost.ProviderHost.of({
    ...base,
    snapshotMcpApp,
    discardMcpApp: (attachmentId) =>
      fileSystem.remove(replayMcpAppPath(base, attachmentId), { force: true }).pipe(Effect.ignore),
    appendGeneratedImageEmbeds: appendReplayImageEmbeds,
  });
});

/** `makeReplayProviderHost` as a layer. */
export const layerReplayProviderHost = Layer.effect(
  ProviderHost.ProviderHost,
  makeReplayProviderHost,
);

const decodeCodexAppServerReplayTranscript = Schema.decodeUnknownEffect(
  CodexReplay.CodexAppServerReplayTranscript,
);

/**
 * Normalizes recorded replay transcripts captured before `ensureThread`/`resumeThread`
 * prefetched `config/read` for the immediately following `turn/start`. Drops only the
 * redundant `config/read` exchange before a prefetched Turn 1 and shifts later client
 * request ids per connection. Idempotent on already-streamlined transcripts.
 */
const stripPrefetchedTurnConfigReads = (
  transcript: CodexReplay.CodexAppServerReplayTranscript,
): CodexReplay.CodexAppServerReplayTranscript => {
  const dropped = new Set<string>();
  let epoch = 0;
  let lastConfigRead:
    | { readonly id: number; readonly cwd: string | undefined; failed: boolean }
    | undefined;
  let lastFailedResumeConfig:
    | { readonly id: number; readonly cwd: string | undefined; failed: boolean }
    | undefined;
  let previousOutbound: { readonly method: string; readonly id: number } | undefined;
  let pendingThreadRequests = new Map<
    number,
    {
      readonly method: 'thread/start' | 'thread/resume';
      readonly paramsThreadId: string | undefined;
      readonly paramsCwd: string | undefined;
      readonly configRead:
        | { readonly id: number; readonly cwd: string | undefined; failed: boolean }
        | undefined;
    }
  >();
  let prefetchedThreads = new Map<unknown, string>();
  let candidateTurnConfigRead:
    | { readonly id: number; readonly cwd: string | undefined }
    | undefined;

  for (const entry of transcript.entries) {
    const frame = entry.type === 'runtime_exit' ? undefined : entry.frame;
    if (!Predicate.isObject(frame) || typeof frame.id !== 'number') continue;
    if (entry.type === 'expect_outbound' && typeof frame.method === 'string') {
      const params = Predicate.isObject(frame.params) ? frame.params : {};
      const paramsCwd = typeof params.cwd === 'string' ? params.cwd : undefined;
      if (frame.method === 'initialize') {
        epoch += 1;
        lastConfigRead = undefined;
        lastFailedResumeConfig = undefined;
        pendingThreadRequests = new Map();
        prefetchedThreads = new Map();
        candidateTurnConfigRead = undefined;
      } else if (frame.method === 'config/read') {
        lastConfigRead = { id: frame.id, cwd: paramsCwd, failed: false };
        candidateTurnConfigRead =
          prefetchedThreads.size > 0 ? { id: frame.id, cwd: paramsCwd } : undefined;
      } else if (frame.method === 'thread/start' || frame.method === 'thread/resume') {
        const configRead =
          previousOutbound?.method === 'thread/unarchive' && frame.method === 'thread/resume'
            ? lastFailedResumeConfig
            : lastConfigRead;
        lastConfigRead = undefined;
        candidateTurnConfigRead = undefined;
        pendingThreadRequests.set(frame.id, {
          method: frame.method,
          paramsThreadId: typeof params.threadId === 'string' ? params.threadId : undefined,
          paramsCwd,
          configRead,
        });
      } else if (frame.method === 'thread/unsubscribe' || frame.method === 'thread/archive') {
        prefetchedThreads.delete(params.threadId);
        candidateTurnConfigRead = undefined;
      } else if (frame.method === 'turn/start') {
        const prefetchedCwd = prefetchedThreads.get(params.threadId);
        prefetchedThreads.delete(params.threadId);
        if (
          prefetchedCwd !== undefined &&
          prefetchedCwd === paramsCwd &&
          candidateTurnConfigRead !== undefined &&
          candidateTurnConfigRead.cwd === paramsCwd
        ) {
          dropped.add(`${epoch}:${candidateTurnConfigRead.id}`);
        }
        candidateTurnConfigRead = undefined;
      } else if (frame.method !== 'thread/name/set') {
        candidateTurnConfigRead = undefined;
      }
      previousOutbound = { method: frame.method, id: frame.id };
      continue;
    }
    if (entry.type === 'emit_inbound' && frame.method === undefined) {
      if (lastConfigRead?.id === frame.id && 'error' in frame) {
        lastConfigRead.failed = true;
      }
      const pendingThread = pendingThreadRequests.get(frame.id);
      if (pendingThread !== undefined) {
        pendingThreadRequests.delete(frame.id);
        if ('error' in frame) {
          if (pendingThread.method === 'thread/resume') {
            lastFailedResumeConfig = pendingThread.configRead;
          }
        } else {
          const responseResult = Predicate.isObject(frame.result) ? frame.result : undefined;
          const responseThread =
            responseResult && Predicate.isObject(responseResult.thread)
              ? responseResult.thread
              : undefined;
          const threadId =
            (typeof responseThread?.id === 'string' ? responseThread.id : undefined) ??
            pendingThread.paramsThreadId;
          const cwd = pendingThread.paramsCwd ?? pendingThread.configRead?.cwd;
          if (
            threadId !== undefined &&
            cwd !== undefined &&
            pendingThread.configRead !== undefined &&
            !pendingThread.configRead.failed
          ) {
            prefetchedThreads.set(threadId, cwd);
          } else if (threadId !== undefined) {
            prefetchedThreads.delete(threadId);
          }
        }
      }
    }
  }

  if (dropped.size === 0) return transcript;

  const entries: CodexReplay.CodexAppServerReplayEntry[] = [];
  let rewriteEpoch = 0;
  let offset = 0;
  let clientIds = new Map<number, number>();
  for (const entry of transcript.entries) {
    const frame = entry.type === 'runtime_exit' ? undefined : entry.frame;
    if (!Predicate.isObject(frame) || typeof frame.id !== 'number') {
      entries.push(entry);
      continue;
    }
    if (entry.type === 'expect_outbound' && typeof frame.method === 'string') {
      if (frame.method === 'initialize') {
        rewriteEpoch += 1;
        offset = 0;
        clientIds = new Map();
      }
      if (dropped.has(`${rewriteEpoch}:${frame.id}`)) {
        offset -= 1;
        continue;
      }
      const mappedId = frame.id + offset;
      clientIds.set(frame.id, mappedId);
      entries.push(mappedId === frame.id ? entry : withReplayRequestId(entry, mappedId));
      continue;
    }
    if (entry.type === 'emit_inbound' && frame.method === undefined) {
      if (dropped.has(`${rewriteEpoch}:${frame.id}`)) continue;
      const mappedId = clientIds.get(frame.id);
      entries.push(
        mappedId !== undefined && mappedId !== frame.id
          ? withReplayRequestId(entry, mappedId)
          : entry,
      );
      continue;
    }
    entries.push(entry);
  }
  return { ...transcript, entries };
};

/** Reads a recorded transcript as a Codex app-server replay. */
export const decodeCodexReplayTranscript = (transcript: ProviderReplayTranscript) =>
  decodeCodexAppServerReplayTranscript(transcript).pipe(
    Effect.map(stripPrefetchedTurnConfigReads),
    Effect.mapError(
      (cause) =>
        new CodexReplayTranscriptDecodeError({
          ...metadataFromTranscript(transcript),
          cause,
        }),
    ),
  );

/**
 * Replays a transcript's app-server frames, gated by `replayGate` if a test gives one: the replay
 * driver `replayAdapter` takes.
 */
export const makeReplayDriver = (
  transcript: CodexReplay.CodexAppServerReplayTranscript,
  replayGate?: ProviderReplayGate,
) =>
  Effect.gen(function* () {
    if (replayGate !== undefined) {
      yield* Effect.addFinalizer(() => Effect.sync(() => replayGate.releaseAll()));
    }
    return yield* CodexReplay.makeReplayDriver(
      transcript,
      replayGate === undefined
        ? {}
        : {
            beforeEmitInbound: (entry) =>
              Effect.promise((signal) => replayGate.beforeEmit(entry.label, signal)),
          },
    );
  });

/**
 * Codex's adapter on its default instance, over an app-server that replays `transcript` (through
 * `driver`, when a test drives it), on `host` (the replay host, `layerReplayProviderHost`, when
 * absent): what a replay through the orchestration registers as the Codex adapter, on a host with
 * the orchestration's own MCP app store. Its services live in the caller's scope; the
 * orchestration's MCP provider sessions are the caller's to give.
 */
export const replayAdapter = (input: {
  readonly transcript: CodexReplay.CodexAppServerReplayTranscript;
  readonly driver?: CodexReplay.CodexAppServerReplayDriver;
  readonly host?: typeof layerReplayProviderHost;
}) =>
  Effect.gen(function* () {
    const layerReplay =
      input.driver === undefined
        ? CodexReplay.layerReplay(input.transcript)
        : CodexReplay.layerReplayWithDriver(input.driver);
    const layerReplayClientFactory = Layer.succeed(CodexAdapterV2.CodexAppServerClientFactory, {
      open: (openInput) =>
        Effect.gen(function* () {
          const context = yield* Layer.build(layerReplay).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterOpenSessionError({
                  driver: CodexAdapterV2.CODEX_DRIVER_KIND,
                  providerSessionId: openInput.providerSessionId,
                  cause,
                }),
            ),
          );
          return yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
            Effect.map((client) => withCodexReplayChildMetadata(client, input.transcript)),
            Effect.provide(context),
          );
        }),
    });
    const services = yield* Layer.build(
      Layer.mergeAll(
        layerReplayClientFactory,
        input.host ?? layerReplayProviderHost,
        IdAllocator.layer,
        NodeCrypto.layer,
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    );
    return yield* CodexAdapterV2.createCodexAdapterV2({
      instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
      displayName: undefined,
      environment: [],
      enabled: true,
      config: DEFAULT_CODEX_SETTINGS,
    }).pipe(Effect.provide(services));
  });
