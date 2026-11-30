import { useEffect, useMemo, useState } from 'react';
import type { Session } from '../../shared/workspace';
import { harnessBridge } from '../services/harnessBridge';
import { useHarnessStore } from '../stores/harnessStore';

/**
 * Read runtime metadata without changing the model pinned for future launches.
 *
 * Only a terminal session's: the driver reads the model from the CLI's transcript, which the CLI
 * keeps under the session's `claudeSessionId`. A conversation on the machine host has none there
 * (its id is the host's thread), so it shows the model it was opened on and asks nothing.
 */
export function useSessionModel(session: Session, enabled: boolean): string | undefined {
  const harnesses = useHarnessStore((state) => state.harnesses);
  const getLaunchFields = useHarnessStore((state) => state.getLaunchFields);
  const fields = useMemo(
    () => getLaunchFields(session.harnessId),
    [harnesses, getLaunchFields, session.harnessId],
  );
  const [runtime, setRuntime] = useState<{ key: string; model: string }>();
  const key = JSON.stringify([session.claudeSessionId, fields]);
  const readsTranscript = enabled && session.onMachineHost !== true;

  useEffect(() => {
    if (!readsTranscript || !session.claudeSessionId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const model = await harnessBridge.getSessionModel(session.claudeSessionId, fields);
        if (!cancelled && model) setRuntime({ key, model });
      } catch {
        // Keep the last known model while the transcript is unavailable.
      } finally {
        if (!cancelled) timer = setTimeout(() => void refresh(), 5000);
      }
    };
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [readsTranscript, session.claudeSessionId, fields, key]);

  return runtime?.key === key ? runtime.model : session.model;
}
