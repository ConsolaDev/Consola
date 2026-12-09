/**
 * An MCP app drawn where its tool's row would be (42.42, CON-210): the tool's `ui://` document,
 * which the orchestration saved with the tool's content security policy, in a sandboxed frame,
 * talking to its host over `conversation-client`'s bridge (`mcpApps/host.ts`) and link
 * (`mcpApps/documentLink.ts`). An app is third-party HTML in Consola's window, so:
 *
 * - **The frame.** `sandbox="allow-scripts allow-forms"` (`MCP_APP_FRAME_SANDBOX`), never
 *   `allow-same-origin`, so its document's origin is opaque and it reads none of the page's
 *   cookies, storage or DOM; no top navigation, popups or downloads. It loads from the address
 *   the embedding app answers (`ConversationAppHost.documentUrl`), on an origin of its own
 *   (`appDocumentAddress`), whose server sends the tool's policy as a header and in the document
 *   (`mcpAppDocumentResponse`). No permission is delegated (`allow` is empty), and the app is told
 *   it has none. No HTML is ever set from a string (`srcdoc`).
 * - **Messages.** Only from the frame's own window, and only over the private port its first
 *   document handed over (`attachMcpAppDocumentLink`); every answer goes over that port alone, and
 *   a message over the bridge's size cap is refused (`mcpApps/host.ts`). The app is stopped once
 *   its first document leaves: when that document says so over its port, when a second document
 *   loads, and when, after any load, the first does not answer within `DOCUMENT_CHECK_MS` (it can
 *   hold its own load open and navigate, so that the only load is another document's).
 * - **Calls.** The view names each request as data and the embedding app runs it
 *   (`ConversationAppHost.run`); the host serves only an app of its session's thread, on that
 *   app's own server, and refuses tools hidden from it. A tool its server does not mark read-only
 *   asks the person first, with its name and arguments (`decideMcpAppToolCall`); a message the
 *   app asks to send asks too, and is sent as the app's (`sendAppMessage`), never as the
 *   person's. A link asks nothing, as in t3's chat, but opens only from a click in the app: while
 *   its frame holds the page's focus, and the embedding app opens it apart from the page only
 *   while the page holds that click's activation (`ConversationAppHost.openLink`). Context for the
 *   model is kept as the app's by the host.
 *
 * What cannot be drawn (no address, one refused, no bridge, an app that left its page or was
 * closed) is the plain tool row, with a line saying why when there is one to say.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import {
  clampMcpAppHeight,
  MCP_APP_COLOR_SCHEME_PARAM,
  MCP_APP_DEFAULT_HEIGHT,
  MCP_APP_FRAME_SANDBOX,
  MCP_APP_MAX_HEIGHT,
} from '@consola/conversation/mcpApp';
import type { McpAppReference } from '@consola/conversation/mcpApp';
import { errorDisplayMessage } from '@consola/conversation-client/errors';
import {
  decideMcpAppToolCall,
  makeMcpAppHost,
  McpAppHostRefusal,
} from '@consola/conversation-client/mcp-apps';
import type {
  McpAppCallToolResult,
  McpAppHost,
  McpAppHostContext,
} from '@consola/conversation-client/mcp-apps';
import { attachMcpAppDocumentLink } from '@consola/conversation-client/mcp-apps/document-link';
import type {
  McpAppDocumentLink,
  McpAppDocumentPort,
} from '@consola/conversation-client/mcp-apps/document-link';
import type { McpAppCommand } from '@consola/conversation-client/state/mcp-apps';
import { Button, useThemeContext } from '@radix-ui/themes';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { newCommandId, newMessageId } from '../composer/ids.ts';
import { ItemHeader, ItemRow, Preformatted, Tag } from '../items/parts.tsx';
import type { ConversationAppHost } from './appHost.ts';
import { appDocumentAddress } from './documentAddress.ts';

type DynamicToolItem = Extract<OrchestrationV2TurnItem, { readonly type: 'dynamic_tool' }>;

/** How much of a tool call's arguments a question shows. */
const MAX_ASK_DETAIL_CHARS = 4000;
/**
 * How long a question's yes stays disabled once it is drawn: an app can time its request to a
 * press the person was already making, and that press must not land on the yes.
 */
export const ASK_ARMING_MS = 700;
/** How soon after a question is answered an app may put another. */
export const ASK_COOLDOWN_MS = 1000;
/**
 * How long, once a document has loaded in the frame, the first document has to say it is still
 * there before the app is stopped as having left its page.
 */
export const DOCUMENT_CHECK_MS = 2000;
/** Why an app's link is refused when the person did not just click in the app (t3's words). */
export const LINK_NEEDS_A_CLICK = 'Links open only from a click in the app.';

/** A question the frame puts to the person before it acts for the app. */
interface Ask {
  readonly title: string;
  readonly detail?: string | undefined;
  readonly note?: string | undefined;
  readonly confirm: string;
  readonly decline: string;
  readonly answer: (yes: boolean) => void;
}

/** Why the app is not drawn: the plain tool row is, with this said beside it. */
type Stopped = 'no-document' | 'no-bridge' | 'navigated' | 'closed';

const STOPPED_NOTES: Record<Stopped, string | undefined> = {
  'no-document': undefined,
  'no-bridge': 'Its app could not start, so the tool is shown as it ran.',
  navigated: 'Its app left its page and was stopped.',
  closed: 'Its app was closed.',
};

/** The app as its bridge is told it: no permission is delegated to the frame. */
const withoutPermissions = (app: McpAppReference): McpAppReference => {
  const { permissions: _permissions, ...rest } = app;
  return rest;
};

const argumentsText = (args: unknown): string => {
  let text: string;
  try {
    text = JSON.stringify(args, null, 2) ?? '{}';
  } catch {
    text = '(arguments that cannot be shown)';
  }
  return text.length > MAX_ASK_DETAIL_CHARS
    ? `${text.slice(0, MAX_ASK_DETAIL_CHARS)}\n… (${text.length - MAX_ASK_DETAIL_CHARS} more characters)`
    : text;
};

/**
 * The tool's result, as the host stored it beside the app's reference (`{ t3McpApp, result }`):
 * MCP's `CallToolResult`, or, when it was too large for the wire, what the host's projection cut
 * it to (its text, or text and image blocks without their data: the orchestration's
 * `WireProjection`), handed to the app as text content. The bridge drops any block MCP does not
 * define.
 */
const resultOf = (output: unknown): McpAppCallToolResult | undefined => {
  if (typeof output !== 'object' || output === null || !('result' in output)) return undefined;
  const { result } = output;
  if (typeof result === 'string') return { content: [{ type: 'text', text: result }] };
  if (Array.isArray(result)) return { content: result };
  if (typeof result !== 'object' || result === null || !('content' in result)) return undefined;
  const { content } = result;
  return Array.isArray(content) ? { ...result, content } : undefined;
};

export interface McpAppViewProps {
  readonly item: DynamicToolItem;
  readonly app: McpAppReference;
  readonly appHost: ConversationAppHost;
  /** The tool's plain row, with a line saying why its app is not drawn. */
  readonly plain: (note?: ReactNode) => ReactNode;
}

export function McpAppView({ item, app, appHost, plain }: McpAppViewProps) {
  const [opened, setOpened] = useState(0);
  const [address, setAddress] = useState<URL | null | undefined>(undefined);
  const [stopped, setStopped] = useState<Stopped | null>(null);
  const [askedOf, setAskedOf] = useState(appHost);
  const theme = useThemeContext().appearance === 'dark' ? 'dark' : 'light';

  // A new host may now have the document (an ended session's record sealed, say): a row that
  // shows no app, while asking or for want of a document, asks it again. An app drawn is never
  // reloaded for one.
  if (askedOf !== appHost) {
    setAskedOf(appHost);
    if (address === undefined || stopped === 'no-document') {
      setStopped(null);
      setAddress(undefined);
      setOpened((value) => value + 1);
    }
  }

  // The address is asked once per opening (above, a new host may open the row again): a new
  // address would reload the app.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the address is asked once per opening, never again for a new embedding app
  useEffect(() => {
    let current = true;
    void Promise.resolve()
      .then(() => appHost.documentUrl(app))
      .then(
        (given) =>
          given === undefined ? undefined : appDocumentAddress(given, appHost.pageOrigin),
        () => undefined,
      )
      .then((url) => {
        if (!current) return;
        if (url === undefined) {
          setAddress(null);
          setStopped('no-document');
          return;
        }
        url.searchParams.set(MCP_APP_COLOR_SCHEME_PARAM, theme);
        setAddress(url);
      });
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the address is asked once per opening, never again for a new embedding app.
  }, [opened]);

  if (stopped !== null) {
    const note = STOPPED_NOTES[stopped];
    return plain(
      stopped === 'closed' ? (
        <div className="cui-item-detail cui-app-note">
          {note}{' '}
          <Button
            size="1"
            variant="ghost"
            onClick={() => {
              setStopped(null);
              setAddress(undefined);
              setOpened((value) => value + 1);
            }}
          >
            Show the app
          </Button>
        </div>
      ) : note === undefined ? undefined : (
        <div className="cui-item-detail cui-app-note">{note}</div>
      ),
    );
  }
  return (
    <McpAppFrame
      key={opened}
      item={item}
      app={app}
      appHost={appHost}
      address={address ?? null}
      theme={theme}
      onStopped={setStopped}
    />
  );
}

/**
 * A question put to the person for the app, drawn over the frame, which it covers whole and never
 * moves or resizes. Its yes is disabled for `ASK_ARMING_MS` once drawn, and then takes only a
 * press that began on it (or the keyboard), so a press the app timed its request to, begun on the
 * app before the question was there, cannot answer it.
 */
function AskOverFrame({ ask }: { readonly ask: Ask }) {
  const [armed, setArmed] = useState(false);
  const pressedOnYes = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ASK_ARMING_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="cui-app-ask" role="alertdialog" aria-label={ask.title} data-app-ask="">
      <div className="cui-app-ask-title">{ask.title}</div>
      {ask.note === undefined ? null : <div className="cui-item-detail">{ask.note}</div>}
      {ask.detail === undefined ? null : <Preformatted text={ask.detail} />}
      <div className="cui-app-ask-actions">
        <Button
          size="1"
          aria-disabled={!armed}
          data-armed={armed ? '' : undefined}
          onPointerDown={() => {
            pressedOnYes.current = armed;
          }}
          onClick={(event) => {
            // A press counts only once armed, and only when it began on this button armed; a
            // click from the keyboard has no press (`detail` 0).
            const fromKeyboard = event.detail === 0;
            if (!armed || (!fromKeyboard && !pressedOnYes.current)) return;
            ask.answer(true);
          }}
        >
          {ask.confirm}
        </Button>
        <Button size="1" variant="soft" color="gray" onClick={() => ask.answer(false)}>
          {ask.decline}
        </Button>
      </div>
    </div>
  );
}

interface McpAppFrameProps {
  readonly item: DynamicToolItem;
  readonly app: McpAppReference;
  readonly appHost: ConversationAppHost;
  readonly address: URL | null;
  readonly theme: 'light' | 'dark';
  readonly onStopped: (why: Stopped) => void;
}

function McpAppFrame({ item, app, appHost, address, theme, onStopped }: McpAppFrameProps) {
  const [height, setHeight] = useState(MCP_APP_DEFAULT_HEIGHT);
  const [ask, setAsk] = useState<Ask | null>(null);
  const hostRef = useRef<McpAppHost | null>(null);
  // The call the app was drawn for, as last known, which a bridge made later is handed at once.
  const toolCall = useRef<{
    readonly arguments: unknown;
    readonly result: McpAppCallToolResult | undefined;
  }>({ arguments: item.input, result: undefined });
  const linkRef = useRef<McpAppDocumentLink | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const loads = useRef(0);
  // The check of the first document after a load, until it is answered or runs out.
  const documentCheck = useRef<(() => void) | null>(null);
  // A height the app asked for while a question was open, applied once it is answered.
  const heldHeight = useRef<number | null>(null);
  const asking = useRef<Ask | null>(null);
  const lastAnswerAt = useRef(Number.NEGATIVE_INFINITY);
  // What the bridge reads when the app asks, without rebuilding it (which would lose the app).
  const latest = useRef<{
    readonly item: DynamicToolItem;
    readonly appHost: ConversationAppHost;
    readonly theme: 'light' | 'dark';
    readonly onStopped: (why: Stopped) => void;
    readonly width: number;
    readonly tool: unknown;
  }>({ item, appHost, theme, onStopped, width: 0, tool: undefined });
  useLayoutEffect(() => {
    latest.current = { ...latest.current, item, appHost, theme, onStopped };
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: the bridge belongs to this frame element; it reads what changes through `latest`
  const attachFrame = useCallback((frame: HTMLIFrameElement | null) => {
    if (frame === null) return undefined;
    const view = frame.ownerDocument.defaultView;
    const target = () => ({
      threadId: latest.current.item.threadId,
      itemId: latest.current.item.id,
    });

    /** Runs an app's command, its failure in words the app is shown. */
    const run = async <C extends McpAppCommand>(command: C) => {
      try {
        return await latest.current.appHost.run(command);
      } catch (failure: unknown) {
        throw new McpAppHostRefusal({
          message: errorDisplayMessage(failure) ?? 'The request failed, and no reason was given.',
        });
      }
    };

    /**
     * Asks the person, one question at a time: another while one waits is refused, and so is one
     * sooner than `ASK_COOLDOWN_MS` after the last was answered, so an app cannot put questions to
     * the person in a loop.
     */
    const askPerson = (question: Omit<Ask, 'answer'>) =>
      new Promise<boolean>((resolve, reject) => {
        if (asking.current !== null) {
          reject(new McpAppHostRefusal({ message: 'Another request is waiting for an answer.' }));
          return;
        }
        if (performance.now() - lastAnswerAt.current < ASK_COOLDOWN_MS) {
          reject(new McpAppHostRefusal({ message: 'Too many requests: wait a moment.' }));
          return;
        }
        const pending: Ask = {
          ...question,
          answer: (yes) => {
            if (asking.current !== pending) return;
            asking.current = null;
            lastAnswerAt.current = performance.now();
            setAsk(null);
            if (heldHeight.current !== null) {
              setHeight(heldHeight.current);
              heldHeight.current = null;
            }
            resolve(yes);
          },
        };
        asking.current = pending;
        setAsk(pending);
      });

    const hostContext = (): McpAppHostContext => {
      const { theme: appearance, width, tool, appHost: host } = latest.current;
      return {
        theme: appearance,
        styles: { variables: {} },
        displayMode: 'inline',
        availableDisplayModes: ['inline'],
        containerDimensions: { width, maxHeight: MCP_APP_MAX_HEIGHT },
        platform: host.platform ?? 'web',
        ...(tool === undefined ? {} : { toolInfo: { tool } }),
      };
    };

    const link = attachMcpAppDocumentLink(
      frame,
      latest.current.appHost.pageOrigin,
      (data) => host.receive(data),
      () => latest.current.onStopped('no-bridge'),
      // The first document left its page: whatever the frame shows now is not the app.
      () => {
        host.dispose();
        latest.current.onStopped('navigated');
      },
    );
    linkRef.current = link;
    const host = makeMcpAppHost({
      app: withoutPermissions(app),
      hostVersion: latest.current.appHost.hostVersion ?? '0.0.0',
      post: link.post,
      hostContext,
      callTool: async ({ name, arguments: args }) => {
        const info = await run({ type: 'tool-info', input: { ...target(), name } });
        const decision = decideMcpAppToolCall(info);
        if (decision === 'refuse') {
          throw new McpAppHostRefusal({ message: 'This app cannot call that tool.' });
        }
        if (decision === 'ask') {
          const allowed = await askPerson({
            title: `Allow the ${app.server} app to run ${name}?`,
            note: 'Its server does not say this tool only reads, so it may change things.',
            detail: argumentsText(args),
            confirm: 'Allow',
            decline: "Don't allow",
          });
          if (!allowed) throw new McpAppHostRefusal({ message: 'The person did not allow it.' });
        }
        return run({ type: 'call-tool', input: { ...target(), name, arguments: args } });
      },
      readResource: ({ uri }) => run({ type: 'read-resource', input: { ...target(), uri } }),
      // As t3's chat: no question, but only right after the person clicked in the app. The frame
      // holds the page's focus then; the embedding app checks the click's activation itself, which
      // the view may not read, and refuses in its own words. Nothing here waits before it opens.
      openLink: async (url) => {
        const openApart = latest.current.appHost.openLink;
        if (openApart === undefined) {
          throw new McpAppHostRefusal({ message: 'Links cannot be opened here.' });
        }
        if (frame.ownerDocument.activeElement !== frame) {
          throw new McpAppHostRefusal({ message: LINK_NEEDS_A_CLICK });
        }
        try {
          openApart(url);
        } catch (failure: unknown) {
          throw new McpAppHostRefusal({
            message:
              failure instanceof Error && failure.message.trim() !== ''
                ? failure.message
                : 'The link could not be opened.',
          });
        }
      },
      sendMessage: async (text) => {
        const allowed = await askPerson({
          title: `Send this message from the ${app.server} app?`,
          note: 'It is sent as the app’s, not as yours.',
          detail: text,
          confirm: 'Send',
          decline: "Don't send",
        });
        if (!allowed) throw new McpAppHostRefusal({ message: 'The person did not send it.' });
        await run({
          type: 'send-message',
          input: {
            threadId: latest.current.item.threadId,
            app: { server: app.server, tool: app.tool, itemId: latest.current.item.id },
            messageId: newMessageId(),
            commandId: newCommandId(),
            text,
          },
        });
      },
      updateModelContext: async (context) => {
        await run({
          type: 'update-model-context',
          input: { ...target(), ...context, conversationThreadId: latest.current.item.threadId },
        });
      },
      requestDisplayMode: async () => 'inline',
      onRequestTeardown: () => {
        void host.teardown().then(() => latest.current.onStopped('closed'));
      },
      onSizeChanged: (size) => {
        if (size.height === undefined) return;
        const next = clampMcpAppHeight(size.height);
        // While a question is open the frame keeps its size: the timeline keeps to its end, so a
        // frame that grew or shrank would move the question, its armed yes included, under the
        // person's pointer. The last height asked for is applied once it is answered.
        if (asking.current === null) setHeight(next);
        else heldHeight.current = next;
      },
    });
    hostRef.current = host;
    // The call may be known before the bridge is made: the frame mounts only once its address
    // comes, and a result read whole (`drawn-call`) can come first.
    host.setToolCall(toolCall.current);

    const onMessage = (event: MessageEvent) =>
      link.receive({
        source: event.source,
        data: event.data,
        ports: event.ports as unknown as readonly McpAppDocumentPort[],
      });
    view?.addEventListener('message', onMessage);

    // The tool's definition, which the app reads from its host context.
    void run({ type: 'tool-info', input: { ...target(), name: app.tool } }).then(
      (info) => {
        latest.current = { ...latest.current, tool: info.tool };
        host.updateHostContext();
      },
      () => undefined,
    );

    return () => {
      view?.removeEventListener('message', onMessage);
      void host.teardown();
      hostRef.current = null;
      linkRef.current = null;
      documentCheck.current?.();
      documentCheck.current = null;
      asking.current?.answer(false);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- the bridge belongs to this frame element; it reads what changes through `latest`.
  }, []);

  // The box's width, which the app reads as its container's.
  useEffect(() => {
    const box = boxRef.current;
    if (box === null) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      latest.current = { ...latest.current, width: Math.round(entry.contentRect.width) };
      hostRef.current?.updateHostContext();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new appearance is what the app is told again, read through `latest`
  useEffect(() => {
    hostRef.current?.updateHostContext();
  }, [theme]);

  // The call the app was drawn for: its arguments, then its result once the tool has run. The
  // thread's projection leaves a tool's result out (`outputOmitted`), so the row is read whole
  // once its tool has ended (`drawn-call`).
  const projected = resultOf(item.output);
  const [stored, setStored] = useState<McpAppCallToolResult | undefined>(undefined);
  const ended = item.status === 'completed' || item.status === 'failed';
  useEffect(() => {
    if (projected !== undefined || !ended) return undefined;
    let current = true;
    void latest.current.appHost
      .run({ type: 'drawn-call', input: { threadId: item.threadId, itemId: item.id } })
      .then(
        (answer) => {
          if (!current || answer.item?.type !== 'dynamic_tool') return;
          setStored(resultOf(answer.item.output));
        },
        () => undefined,
      );
    return () => {
      current = false;
    };
  }, [projected, ended, item.threadId, item.id]);
  const result = projected ?? stored;
  useEffect(() => {
    toolCall.current = { arguments: item.input, result };
    hostRef.current?.setToolCall(toolCall.current);
  }, [item.input, result]);

  // A frame's window outlives its document, so every load is checked: a second load is the app
  // leaving its page, and so is a load after which the first document does not answer. That one
  // can hold its own load open (a resource that never answers) and navigate, so that the only
  // load is another document's, which cannot answer for it.
  const onLoad = () => {
    const left = () => {
      documentCheck.current?.();
      documentCheck.current = null;
      hostRef.current?.dispose();
      onStopped('navigated');
    };
    loads.current += 1;
    if (loads.current > 1) {
      left();
      return;
    }
    const link = linkRef.current;
    if (link === null) return;
    documentCheck.current?.();
    // A frame whose document never handed its port over (no bootstrap: not a saved document) is an
    // app that could not start, not one that left.
    const timer = setTimeout(
      () => (link.status() === 'waiting' ? onStopped('no-bridge') : left()),
      DOCUMENT_CHECK_MS,
    );
    const cancel = link.confirmDocument(() => {
      clearTimeout(timer);
      documentCheck.current = null;
    });
    documentCheck.current = () => {
      clearTimeout(timer);
      cancel();
    };
  };

  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <div className="cui-app" data-mcp-app={`${app.server}.${app.tool}`}>
        <ItemHeader label={`${app.server} · ${app.tool}`} status={item.status}>
          <Tag color="gray">App</Tag>
        </ItemHeader>
        <div ref={boxRef} className="cui-app-box" style={{ height }}>
          {address === null ? null : (
            <iframe
              ref={attachFrame}
              src={address.href}
              title={`The ${app.server} app`}
              sandbox={MCP_APP_FRAME_SANDBOX}
              allow=""
              referrerPolicy="no-referrer"
              onLoad={onLoad}
              // While a question is open the app takes no press, key or focus.
              inert={ask !== null}
              className="cui-app-frame"
              style={{ colorScheme: theme }}
            />
          )}
          {ask === null ? null : <AskOverFrame ask={ask} />}
        </div>
      </div>
    </ItemRow>
  );
}
