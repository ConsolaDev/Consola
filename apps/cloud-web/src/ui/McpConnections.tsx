import { useCallback, useEffect, useRef, useState } from 'react';
import { messageParts } from '../domain/factoryProblems';
import {
  MCP_LIST_START,
  mcpConnectionChecked,
  mcpReadAnswered,
  mcpReadAsked,
} from '../domain/mcpConnections';
import type { McpConnection, McpList, McpRead } from '../domain/mcpConnections';
import { TRY_AGAIN, TRYING_AGAIN } from '../domain/pluginMessages';
import { factoriesService } from '../services/factories';
import { mcpConnectionsService } from '../services/mcpConnections';
import { membersService } from '../services/members';
import './McpConnections.css';

/**
 * What the MCPs page shows of MCP connections (CON-228): the API's answer, the factories
 * the person sees (which name a factory's own connection and a grant, and are offered as owners
 * and grants; null when they could not be read), and whether a quiet read since could not
 * refresh it (`stale`).
 */
export type McpLoad = NonNullable<McpList['shown']>;

/**
 * Reads the workspace's MCP connections and the factories beside them, for the MCPs page.
 * `reload` reads both again: loud for the person's Try again, quiet (`true`) for the page's own
 * read after a change, which keeps the list when Consola Cloud does not answer; it answers whether
 * what it read is shown. `show` puts a
 * connection a Check answered in its place and reads again, since a read in flight may predate
 * the check. Only the latest read asked is shown (`mcpReadAnswered`).
 */
export function useMcpConnections(workspaceId: string) {
  const list = useRef<McpList>(MCP_LIST_START);
  const [state, setState] = useState<McpLoad | null>(null);
  // Who a signed-in connection acts as, by id: the members' names, read once with the page (a
  // name reaches a page only from accounts' own route). Null until read, or when it could not be.
  const [people, setPeople] = useState<ReadonlyMap<string, string> | null>(null);
  useEffect(() => {
    let current = true;
    void membersService.loadMembers({ id: workspaceId }).then((answer) => {
      if (current && answer.kind === 'listed') {
        setPeople(new Map(answer.members.map((member) => [member.id, member.name])));
      }
    });
    return () => {
      current = false;
    };
  }, [workspaceId]);

  const apply = useCallback((next: McpList) => {
    list.current = next;
    setState(next.shown);
  }, []);

  const answer = useCallback(
    async (asked: number, quiet: boolean) => {
      const [connections, factories] = await Promise.all([
        mcpConnectionsService.load({ id: workspaceId }),
        factoriesService.loadFactories({ id: workspaceId }),
      ]);
      const read: McpRead = {
        answer: connections,
        factories:
          factories.kind === 'listed'
            ? factories.factories.map(({ id, name }) => ({ id, name }))
            : null,
      };
      const shown = asked === list.current.asked && connections.kind === 'loaded';
      apply(mcpReadAnswered(list.current, asked, read, quiet));
      return shown;
    },
    [workspaceId, apply],
  );

  const reload = useCallback(
    async (quiet = false) => {
      const next = mcpReadAsked(list.current);
      list.current = next.list;
      return answer(next.asked, quiet);
    },
    [answer],
  );

  useEffect(() => {
    void reload();
    // A read asked after this one, never run, drops whatever is still in flight.
    return () => {
      list.current = mcpReadAsked(list.current).list;
    };
  }, [reload]);

  const show = useCallback(
    (connection: McpConnection) => {
      const next = mcpConnectionChecked(list.current, connection);
      apply(next.list);
      void answer(next.asked, true);
    },
    [answer, apply],
  );

  return { state, reload, show, people };
}

/** Words with Try again after them: what could not be read, or may be out of date. */
export function RetryNote({ words, onRetry }: { words: string; onRetry: () => Promise<unknown> }) {
  const [pending, setPending] = useState(false);
  return (
    <p className="mcp-quiet">
      <span role="status">{words}</span>{' '}
      <button
        type="button"
        className="mcp-link"
        aria-disabled={pending}
        onClick={() => {
          if (pending) return;
          setPending(true);
          void onRetry().then(() => setPending(false));
        }}
      >
        {pending ? TRYING_AGAIN : TRY_AGAIN}
      </button>
    </p>
  );
}

/** Text with what sits between backticks set as code, as every page sets a name. */
export function Words({ text }: { text: string }) {
  return (
    <>
      {messageParts(text).map((part, at) =>
        part.code ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: a sentence's parts never move.
          <code key={at} className="mcp-code">
            {part.text}
          </code>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a sentence's parts never move.
          <span key={at}>{part.text}</span>
        ),
      )}
    </>
  );
}
