import { useCallback, useEffect, useRef, useState } from 'react';
import type { McpConnection } from '../domain/mcpConnections';
import type {
  AvailablePlugin,
  PluginDetail,
  PluginFailure,
  PluginSourceDetail,
  PluginsView,
} from '../domain/plugins';
import { shownOf } from '../domain/reading';
import { mcpConnectionsService } from '../services/mcpConnections';
import { pluginsService } from '../services/plugins';
import { useReading } from './useReading';

export type PluginsAnswer = { kind: 'loaded'; plugins: PluginsView } | PluginFailure;

/** The workspace's plugins, where they come from and everything they brought. */
export function usePlugins(workspaceId: string) {
  const read = useCallback(
    (): Promise<PluginsAnswer> => pluginsService.load({ id: workspaceId }),
    [workspaceId],
  );
  return useReading(read);
}

export type AvailableAnswer = { kind: 'loaded'; plugins: AvailablePlugin[] } | PluginFailure;

/** Every plugin of the lists Consola keeps and of the private sources, installed or not. */
export function useAvailablePlugins(workspaceId: string) {
  const read = useCallback(
    (): Promise<AvailableAnswer> => pluginsService.available({ id: workspaceId }),
    [workspaceId],
  );
  return useReading(read);
}

export type LinkedAnswer = { kind: 'loaded'; detail: PluginSourceDetail } | PluginFailure;

/**
 * What a GitHub link leads to; nothing while there is none to read (`sourceId` null), and never what
 * another link led to.
 */
export function useLinkedSource(workspaceId: string, sourceId: string | null) {
  const read = useCallback(async () => {
    const answer: LinkedAnswer =
      sourceId === null
        ? { kind: 'source-not-found' }
        : await pluginsService.source({ id: workspaceId }, sourceId);
    return { kind: answer.kind, of: sourceId, answer };
  }, [workspaceId, sourceId]);
  const { state, reload } = useReading(read);
  return { state: shownOf(state, sourceId), reload };
}

/**
 * The workspace's MCP connections, for a page that only says which servers wait for one: read once
 * `wanted`, and null until then, or when they could not be read.
 */
export function useConnectionsHeld(
  workspaceId: string,
  wanted: boolean,
): readonly McpConnection[] | null {
  const [held, setHeld] = useState<readonly McpConnection[] | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void mcpConnectionsService.load({ id: workspaceId }).then((answer) => {
      if (live) setHeld(answer.kind === 'loaded' ? answer.connections.connections : null);
    });
    return () => {
      live = false;
    };
  }, [workspaceId, wanted]);
  return held;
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
