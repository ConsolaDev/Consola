import { useState } from 'react';
import { isEnded } from '../domain/cloudSession';
import { messageForStopAnswer } from '../domain/cloudSessionMessages';
import type { MyWorkspace } from '../domain/workspace';
import { cloudSessionsService } from '../services/cloudSessions';
import type { HeldSession } from './useCloudSession';

type Stopping = 'idle' | 'asking' | 'stopping';

/**
 * Stop, in a run's header, while the session its conversation is held in starts or runs: whoever
 * the API shows the session to may stop it. It asks first, in place, since what was not pushed is
 * lost. Once stopped, the page shows the session ended at once (`showStopped`) and reads the run
 * again (`onStopped`). A stop that failed leaves Stop there to press again and says why through
 * `onFailed`, which is told null as the next one goes.
 */
export function RunStop({
  workspace,
  held,
  onStopped,
  onFailed,
}: {
  workspace: MyWorkspace;
  held: HeldSession;
  onStopped: () => void;
  onFailed: (message: string | null) => void;
}) {
  const [stopping, setStopping] = useState<Stopping>('idle');
  const session = held.view.kind === 'shown' ? held.view.session : null;
  if (session === null || isEnded(session.status)) return null;

  const stop = async () => {
    setStopping('stopping');
    onFailed(null);
    const answer = await cloudSessionsService.stopSession(workspace, session.id);
    setStopping('idle');
    if (answer.kind !== 'stopped') {
      onFailed(messageForStopAnswer(answer));
      return;
    }
    held.showStopped(answer.session);
    onStopped();
  };

  if (stopping === 'asking') {
    return (
      <div className="run-stop">
        <span>Stop this run?</span>
        <button type="button" className="button" onClick={() => setStopping('idle')}>
          Keep it
        </button>
        <button type="button" className="button danger" onClick={() => void stop()}>
          Stop run
        </button>
      </div>
    );
  }
  return (
    <div className="run-stop">
      <button
        type="button"
        className="button"
        disabled={stopping === 'stopping'}
        aria-busy={stopping === 'stopping'}
        onClick={() => setStopping('asking')}
      >
        {stopping === 'stopping' ? 'Stopping…' : 'Stop'}
      </button>
    </div>
  );
}
