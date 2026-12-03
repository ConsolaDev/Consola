import type { ReactNode } from 'react';
import type { Brand } from '../domain/brands';
import {
  ENTRY_INSTALL,
  ENTRY_INSTALLED,
  ENTRY_PENDING,
  ENTRY_PENDING_HINT,
  installWords,
  problemsWords,
  unsupportedWords,
  UPDATE_AVAILABLE,
} from '../domain/pluginMessages';
import { describe, entryState, oneLine, waitsForSync } from '../domain/plugins';
import type { AvailablePlugin, PluginSource, PluginSummary } from '../domain/plugins';
import { hashOfMcps } from '../domain/mcpsRoute';
import { hashOfPlugin } from '../domain/pluginsRoute';
import { connectWords } from '../domain/pluginsBrowse';
import { BrandTile } from './BrandTile';
import { ItemRow } from './ItemRow';
import { StateDot } from './StateDot';

/*
 * A plugin's row, installed or only listed, as Plugins and what a link leads to both draw it. It
 * opens the plugin's drawer, by its address.
 */

/** An installed plugin: what it is, and, when it has something to say, how it stands. */
export function InstalledRow({
  plugin,
  brand,
  servers,
  query,
}: {
  plugin: PluginSummary;
  brand: Brand | null;
  /** Its MCP servers that wait to be connected, by name, where the person may connect them. */
  servers: readonly string[];
  query: string;
}) {
  return (
    <ItemRow
      tile={<BrandTile brand={brand} name={plugin.title} />}
      name={oneLine(plugin.title)}
      line={describe(plugin.description)}
      query={query}
      href={hashOfPlugin(plugin.installId)}
      state={
        <>
          {plugin.updateAvailable !== null && <StateDot tone="news">{UPDATE_AVAILABLE}</StateDot>}
          {servers.length > 0 && (
            <StateDot tone="waits">
              <ConnectLinks installId={plugin.installId} servers={servers} />
            </StateDot>
          )}
          {plugin.problems > 0 && (
            <StateDot tone="waits">{problemsWords(plugin.problems)}</StateDot>
          )}
        </>
      }
    />
  );
}

/**
 * The servers a plugin waits for, in `connectWords`' words. Each opens on the MCPs page: one by the
 * whole sentence, two by their names. More open the plugin, as the rest of its row does, where each
 * has its own link.
 */
function ConnectLinks({ installId, servers }: { installId: string; servers: readonly string[] }) {
  const words = connectWords(servers);
  const linkTo = (server: string, children: ReactNode) => (
    <a
      key={server}
      className="item-state-link"
      href={hashOfMcps({ kind: 'plugin', installId, server })}
    >
      {children}
    </a>
  );
  const [first, second, ...more] = servers;
  if (first === undefined || more.length > 0) return words;
  if (second === undefined) return linkTo(first, words);
  return (
    <span>
      Connect {linkTo(first, oneLine(first, 40))} and {linkTo(second, oneLine(second, 40))} to use
      them
    </span>
  );
}

/**
 * A listed plugin, with Install where the person may. One nobody opened yet looks as any other: it
 * is read as it is opened. Only a private source's waits for that source's sync.
 */
export function ListedRow({
  plugin,
  source,
  brand,
  from,
  query,
  href,
  onInstall,
}: {
  plugin: AvailablePlugin;
  /** Where it comes from; null while that is not known. */
  source: PluginSource | null;
  brand: Brand | null;
  /** Its source's name, said where another lists a plugin of the same name. */
  from?: string;
  query: string;
  href: string;
  /** Opens its install; undefined where the person may not. */
  onInstall?: () => void;
}) {
  const state = entryState(plugin);
  const waits = state.kind === 'offered' && source !== null && waitsForSync(plugin, source);
  return (
    <ItemRow
      tile={<BrandTile brand={brand} name={plugin.title} />}
      name={oneLine(plugin.title)}
      line={describe(plugin.description)}
      query={query}
      href={href}
      quiet={state.kind === 'unsupported' || waits}
      beside={
        <>
          {from !== undefined && <span className="plugins-model">{from}</span>}
          {waits && (
            <span className="plugins-model" title={ENTRY_PENDING_HINT}>
              {ENTRY_PENDING}
            </span>
          )}
        </>
      }
      state={
        state.kind === 'installed' ? (
          <StateDot tone="good">{ENTRY_INSTALLED}</StateDot>
        ) : state.kind === 'unsupported' ? (
          <span className="item-line plugins-why" title={unsupportedWords(state.message)}>
            {unsupportedWords(state.message)}
          </span>
        ) : undefined
      }
      aside={
        state.kind === 'offered' && !waits && onInstall !== undefined ? (
          <button
            type="button"
            className="item-button"
            aria-haspopup="dialog"
            aria-label={installWords(plugin.title)}
            onClick={onInstall}
          >
            {ENTRY_INSTALL}
          </button>
        ) : undefined
      }
    />
  );
}
