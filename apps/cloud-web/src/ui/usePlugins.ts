import { useCallback, useRef, useState } from 'react';
import type { PluginDetail, PluginFailure, PluginsView } from '../domain/plugins';
import { pluginsService } from '../services/plugins';
import { useReading } from './useReading';

export type PluginsAnswer = { kind: 'loaded'; plugins: PluginsView } | PluginFailure;

/** The workspace's plugins, marketplaces and everything the plugins brought. */
export function usePlugins(workspaceId: string) {
  const read = useCallback(
    (): Promise<PluginsAnswer> => pluginsService.load({ id: workspaceId }),
    [workspaceId],
  );
  return useReading(read);
}

/** A plugin as it is read for its texts: on its way, read, or why it could not be. */
export type PluginTexts =
  | { kind: 'loading' }
  | { kind: 'loaded'; plugin: PluginDetail }
  | { kind: 'failed'; failure: PluginFailure };

/**
 * Installed plugins' texts, each plugin read once and only when a row of it is opened. `open` asks
 * for one, which reads it again after a failure.
 */
export function usePluginTexts(workspaceId: string) {
  const [texts, setTexts] = useState<Readonly<Record<string, PluginTexts>>>({});
  const asked = useRef(new Set<string>());

  const open = useCallback(
    async (installId: string) => {
      if (asked.current.has(installId)) return;
      asked.current.add(installId);
      setTexts((held) => ({ ...held, [installId]: { kind: 'loading' } }));
      const answer = await pluginsService.loadPlugin({ id: workspaceId }, installId);
      if (answer.kind === 'loaded') {
        setTexts((held) => ({ ...held, [installId]: answer }));
        return;
      }
      asked.current.delete(installId);
      setTexts((held) => ({ ...held, [installId]: { kind: 'failed', failure: answer } }));
    },
    [workspaceId],
  );

  return { texts, open };
}
