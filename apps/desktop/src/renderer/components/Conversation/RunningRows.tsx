import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Eye, Globe, Square, SquareTerminal } from 'lucide-react';
import {
  TERMINAL_PALETTES,
  terminalOutputSpans,
} from '@consola/conversation-client/shared/terminal-output';
import { commandDisplayText } from '@consola/conversation-client/work-log/command-label';
import { Elapsed } from '@consola/conversation-ui';
import type { Session } from '../../../shared/workspace';
import type { SessionRunning } from '../../hooks/useHeldRunning';
import { commandName, runningGroups, serverName } from '../../infoPanel/runningLines';
import type { HeldRunning, RunningOutput } from '../../services/conversationRunning';
import { isMac } from '../../utils/platform';
import { openInSessionBrowser } from '../Browser/browserActions';
import { InfoRow } from '../InfoPanel/InfoRow';
import { useKeyboardKeptOnLeaving } from '../InfoPanel/useKeyboardKeptOnLeaving';

const ICON_SIZE = 14;
/** How near its end, in pixels, the output still counts as followed. */
const FOLLOW_SLACK_PX = 8;
/** How long a stop that was taken reads as under way before it may be asked for again. */
const STOPPING_MS = 8000;

type Command = SessionRunning['commands'][number];
type Server = SessionRunning['servers'][number];

/**
 * The info panel's Background section: a row for each command it lists (`listedCommands`), which
 * opens in place, with the servers that command runs under it, then a row for each other local
 * server. A server opens in the browser. Loaded with the conversation's view, whose clock it draws
 * (`Conversation/index.tsx`).
 */
export default function RunningRows({
  session,
  running,
}: {
  session: Session;
  running: SessionRunning;
}) {
  const { commands, servers, actions } = running;
  const { groups, alone } = runningGroups(commands, servers);
  return (
    <>
      {groups.map((group) => (
        <CommandRow
          key={group.command.key}
          command={group.command}
          servers={group.servers}
          session={session}
          actions={actions}
        />
      ))}
      {alone.map((server) => (
        <RunningRow
          key={`${server.pid}:${server.port}`}
          name={serverName(server)}
          stop={server.canStop ? () => actions.stopServer(server) : undefined}
          row={<ServerRow server={server} session={session} />}
        />
      ))}
    </>
  );
}

function CommandRow({
  command,
  servers,
  session,
  actions,
}: {
  command: Command;
  servers: readonly Server[];
  session: Session;
  actions: HeldRunning;
}) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  // As the chat shows it: without the shell Codex runs each command through. For display alone.
  const shown = command.command === null ? null : commandDisplayText(command.command);
  const name = commandName({ description: command.description, command: shown });
  const Icon = command.kind === 'monitor' ? Eye : SquareTerminal;
  return (
    <RunningRow
      name={name}
      stop={command.canStop ? () => actions.stopCommand(command) : undefined}
      row={
        <InfoRow
          icon={<Icon size={ICON_SIZE} />}
          label={
            <span className={command.description === null ? 'info-running-code' : undefined}>
              {name}
            </span>
          }
          value={command.startedAt && <Elapsed from={command.startedAt.epochMilliseconds} />}
          title={shown ?? name}
          aria-expanded={open}
          aria-controls={open ? detailId : undefined}
          onActivate={() => setOpen(!open)}
        />
      }
    >
      {/* Ended with the command, whose Stop the agent is told of. */}
      {servers.map((server) => (
        <div key={`${server.pid}:${server.port}`} className="info-running-server">
          <ServerRow server={server} session={session} />
        </div>
      ))}
      {open && (
        <div id={detailId} className="info-running-detail">
          {shown !== null && <pre className="info-running-command">{shown}</pre>}
          <CommandOutput command={command} actions={actions} />
        </div>
      )}
    </RunningRow>
  );
}

/** A local server: a press opens it in the session's Browser tab. */
function ServerRow({ server, session }: { server: Server; session: Session }) {
  const name = serverName(server);
  const open = (event: MouseEvent) => {
    // A new window is refused in the app, and its address handed to the person's own browser.
    if (isMac ? event.metaKey : event.ctrlKey) window.open(server.url, '_blank');
    else void openInSessionBrowser(session.id, server.url);
  };
  return (
    <InfoRow
      icon={<Globe size={ICON_SIZE} />}
      label={name}
      value={server.processName}
      title={`Open ${name}. ${isMac ? '⌘' : 'Ctrl+'}click opens it in your own browser.`}
      ariaLabel={`Open ${name} in the browser`}
      aria-description={server.processName ?? undefined}
      onActivate={open}
    />
  );
}

/** A row, the Stop that shows while it is pointed at or has the keyboard, and what is under it. */
function RunningRow({
  name,
  row,
  stop,
  children,
}: {
  name: string;
  row: ReactNode;
  stop: (() => Promise<void>) | undefined;
  children?: ReactNode;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  useKeyboardKeptOnLeaving(rowRef);
  const [stopping, setStopping] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => {
    if (!stopping) return undefined;
    const timer = setTimeout(() => setStopping(false), STOPPING_MS);
    return () => clearTimeout(timer);
  }, [stopping]);

  const press = () => {
    if (stopping || stop === undefined) return;
    setStopping(true);
    setRefusal(null);
    stop().catch((error: unknown) => {
      setStopping(false);
      setRefusal(error instanceof Error ? error.message : 'It could not be stopped.');
    });
  };
  return (
    <div ref={rowRef}>
      <div className="info-running-line">
        {row}
        {stop !== undefined && (
          <button
            type="button"
            className="info-running-stop"
            aria-label={`Stop ${name}`}
            title="Stop"
            // Never `disabled`, which would drop the keyboard to the page.
            aria-disabled={stopping}
            data-stopping={stopping || undefined}
            onClick={press}
          >
            <Square size={10} fill="currentColor" aria-hidden="true" />
            {stopping ? 'Stopping' : 'Stop'}
          </button>
        )}
      </div>
      {refusal !== null && (
        <p className="info-running-refusal" role="alert">
          {refusal}
        </p>
      )}
      {children}
    </div>
  );
}

const plainText = (text: string): string =>
  terminalOutputSpans(text, TERMINAL_PALETTES.light)
    .map((span) => span.text)
    .join('');

/** What a command prints, as it prints it, following its end while the person is there. */
function CommandOutput({ command, actions }: { command: Command; actions: HeldRunning }) {
  const [output, setOutput] = useState<RunningOutput | null>(null);
  const box = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  const { threadId, itemId } = command.output ?? {};

  // biome-ignore lint/correctness/useExhaustiveDependencies: the same item's output is the same, whatever else of the command changed
  useEffect(() => actions.followOutput(command, setOutput), [actions, threadId, itemId]);
  const view = output !== null && 'view' in output ? output.view : null;
  const text = view === null ? '' : plainText(view.output.text);

  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs after the text grew
  useLayoutEffect(() => {
    const element = box.current;
    if (element !== null && following.current) element.scrollTop = element.scrollHeight;
  }, [text]);

  const words =
    output !== null && 'error' in output
      ? output.error
      : !actions.hasOutput(command)
        ? 'Its output is not shown.'
        : text === ''
          ? 'No output yet.'
          : view?.output.truncated
            ? 'Earlier output is not shown.'
            : null;
  return (
    <>
      {words !== null && (
        <p
          className="info-running-note"
          data-tone={output !== null && 'error' in output ? 'error' : undefined}
        >
          {words}
        </p>
      )}
      {text !== '' && (
        <pre
          ref={box}
          className="info-running-output"
          onScroll={({ currentTarget }) => {
            const { scrollHeight, scrollTop, clientHeight } = currentTarget;
            following.current = scrollHeight - scrollTop - clientHeight <= FOLLOW_SLACK_PX;
          }}
        >
          {text}
        </pre>
      )}
    </>
  );
}
