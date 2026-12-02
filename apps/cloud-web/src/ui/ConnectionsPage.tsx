import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { afterQuietRead, refreshesOnShow } from '../domain/connections';
import type { ConnectionsState } from '../domain/connections';
import {
  connectionPageOfHash,
  gitHubStatus,
  hashOfConnectionPage,
  slackStatus,
} from '../domain/connectionsCatalogue';
import type { ConnectionPageId } from '../domain/connectionsCatalogue';
import type { SlackConnectionsAnswer } from '../domain/slack';
import { currentHash, onHashChange, replaceHash } from '../services/address';
import { loadConnections } from '../services/api';
import { connectionPageReturnedTo } from '../services/connectionsAddress';
import { onPageVisibilityChange } from '../services/pageVisibility';
import { slackService } from '../services/slack';
import './ConnectionsPage.css';
import { ConnectionsOverview } from './ConnectionsOverview';
import { GitHubConnectionPage } from './GitHubConnectionPage';
import type { SectionProps } from './sections';
import { SlackConnectionPage } from './SlackConnectionPage';

/**
 * Settings' Connections page (`#/settings/connections`, CON-266): the catalogue of every service
 * Consola has or has planned (`ConnectionsOverview`), and a page of its own for each one a
 * workspace can connect, at `#/settings/connections/<service>`, where it is connected, configured
 * and disconnected (`GitHubConnectionPage`, `SlackConnectionPage`). Settings leaves whatever
 * follows its page id in the address to the page, so the page reads its own sub-path. MCP servers
 * are no connection: they are Customize's, on its MCPs page (`McpsPage`).
 *
 * The page holds what it reads of GitHub and Slack, so the overview's statuses and a service's
 * page always agree and moving between them reads nothing again; GitHub is read again, quietly,
 * as the page comes back into view (from GitHub's tab above all, where the person may have changed
 * which repositories an installation covers), unless it was read a moment ago.
 *
 * After a Connect, the API sends the person back to the overview with the result in the query
 * (`?github=`, `&choice=`, `?slack=`): the overview passes them on to the service's page, in place
 * of its own address in the history, and that page takes the result and says it. Opening a page,
 * or going back to the overview, puts the keyboard on the page's heading.
 */
export function ConnectionsPage({ workspace }: SectionProps) {
  const place = connectionPageOfHash(useSyncExternalStore(onHashChange, currentHash));
  // Where a Connect that came back belongs, shown at once while the address catches up.
  const [forwardTo, setForwardTo] = useState<ConnectionPageId | null>(() =>
    place === null ? connectionPageReturnedTo() : null,
  );
  const shown = forwardTo ?? place;
  const [github, setGitHub] = useState<ConnectionsState | null>(null);
  const [slack, setSlack] = useState<SlackConnectionsAnswer | null>(null);
  const latest = useRef(0);
  const lastReadAt = useRef<number | null>(null);
  const latestSlack = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);

  // The address moves to the service's page with no new entry in the history, so back does not
  // land on the overview only to be passed on again. Once it has moved, it names the page itself,
  // and any later move of the address is the person's own.
  useEffect(() => {
    if (forwardTo !== null && place !== forwardTo) replaceHash(hashOfConnectionPage(forwardTo));
  }, [forwardTo, place]);
  useEffect(() => onHashChange(() => setForwardTo(null)), []);

  const workspaceId = workspace.id;
  // A quiet read is the page's own: it never shows the loading state, and one that does not
  // answer keeps the connections shown (`afterQuietRead`).
  const load = useCallback(
    async (quiet = false) => {
      const asked = ++latest.current;
      lastReadAt.current = Date.now();
      const answer = await loadConnections({ id: workspaceId });
      if (asked !== latest.current) return;
      setGitHub((last) => (quiet ? afterQuietRead(last, answer) : answer));
    },
    [workspaceId],
  );

  const loadSlack = useCallback(async () => {
    const asked = ++latestSlack.current;
    const answer = await slackService.loadConnections({ id: workspaceId });
    if (asked === latestSlack.current) setSlack(answer);
  }, [workspaceId]);

  // The server answers for the session's active workspace, and refuses a call that names
  // another (`switched`). Settings mounts its page afresh for each workspace, so one load per
  // mount follows a switch.
  useEffect(() => {
    void load();
    void loadSlack();
    return () => {
      latest.current++;
      latestSlack.current++;
    };
  }, [load, loadSlack]);

  useEffect(
    () =>
      onPageVisibilityChange((visible) => {
        if (visible && refreshesOnShow(lastReadAt.current, Date.now())) void load(true);
      }),
    [load],
  );

  // A page that opens, the overview included, takes the keyboard to its heading. Not the first:
  // Settings puts the keyboard on its own list as it opens.
  const lastShown = useRef(shown);
  useEffect(() => {
    if (lastShown.current === shown) return;
    lastShown.current = shown;
    title.current?.focus();
  }, [shown]);

  const readGitHub = () => load();
  if (shown === 'github') {
    return (
      <GitHubConnectionPage
        workspaceId={workspaceId}
        state={github}
        onChanged={readGitHub}
        titleRef={title}
      />
    );
  }
  if (shown === 'slack') {
    return (
      <SlackConnectionPage
        workspaceId={workspaceId}
        answer={slack}
        onChanged={loadSlack}
        titleRef={title}
      />
    );
  }
  return (
    <ConnectionsOverview
      workspaceName={workspace.name}
      statuses={{ github: gitHubStatus(github), slack: slackStatus(slack) }}
      onRetry={{ github: readGitHub, slack: loadSlack }}
      titleRef={title}
    />
  );
}
