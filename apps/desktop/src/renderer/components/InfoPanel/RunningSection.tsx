import { useEffect, useSyncExternalStore } from 'react';
import type { Session } from '../../../shared/workspace';
import { useHeldRunning } from '../../hooks/useHeldRunning';
import { runningCount, runningGroups } from '../../infoPanel/runningLines';
import { isInfoSectionOpen, useSettingsStore } from '../../stores/settingsStore';
import { SessionRunningRows } from '../Conversation';
import { InfoSection } from './InfoSection';

const onVisibility = (changed: () => void) => {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
};
const isVisible = () => document.visibilityState === 'visible';

/** How often a folded section looks for servers, so one that has only those can be opened. */
const FOLDED_LOOK_MS = 30_000;

/**
 * The info panel's Background section: the commands a session's agent left running
 * (`listedCommands`: not one a turn still waits on, which the chat shows) and its local servers,
 * only while there are any. It reads what the window holds of the conversation, and never opens
 * one. The host keeps looking for servers only while this is open and on screen; folded, it looks
 * once as it appears and then every `FOLDED_LOOK_MS`, so its heading is there to open.
 */
export function RunningSection({ session }: { session: Session }) {
  const running = useHeldRunning(session);
  const open = useSettingsStore((state) => isInfoSectionOpen(state.infoSectionOpen, 'running'));
  const onScreen = useSyncExternalStore(onVisibility, isVisible);
  const follow = open && onScreen ? running?.actions.followServers : undefined;
  useEffect(() => follow?.(), [follow]);
  const look = !open && onScreen ? running?.actions.lookForServers : undefined;
  useEffect(() => {
    if (look === undefined) return undefined;
    look();
    const timer = setInterval(look, FOLDED_LOOK_MS);
    return () => clearInterval(timer);
  }, [look]);

  if (running === null) return null;
  const { commands, servers } = running;
  if (commands.length === 0 && servers.length === 0) return null;
  const count = commands.length + runningGroups(commands, servers).alone.length;
  return (
    <InfoSection id="running" title="Background" note={runningCount(count)}>
      <SessionRunningRows key={session.id} session={session} running={running} />
    </InfoSection>
  );
}
