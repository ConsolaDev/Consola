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
import { describe, entryState, oneLine } from '../domain/plugins';
import type { AvailablePlugin, PluginSummary } from '../domain/plugins';
import { hashOfPlugin } from '../domain/pluginsRoute';
import { connectWords } from '../domain/pluginsBrowse';
import { BrandTile } from './BrandTile';
import { ItemRow } from './ItemRow';
import { StateDot } from './StateDot';

/*
 * A plugin's row, installed or only listed, as Plugins and a marketplace's page both draw it. It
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
  /** Its MCP servers that wait to be connected, where the person may connect them. */
  servers: readonly string[];
  query: string;
}) {
  const connect = connectWords(servers);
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
          {connect !== null && <StateDot tone="waits">{connect}</StateDot>}
          {plugin.problems > 0 && (
            <StateDot tone="waits">{problemsWords(plugin.problems)}</StateDot>
          )}
        </>
      }
    />
  );
}

/** A plugin a marketplace lists, with Install where the person may. */
export function ListedRow({
  plugin,
  brand,
  from,
  query,
  href,
  onInstall,
}: {
  plugin: AvailablePlugin;
  brand: Brand | null;
  /** Its marketplace, said where another lists a plugin of the same name. */
  from?: string;
  query: string;
  href: string;
  /** Opens its install; undefined where the person may not. */
  onInstall?: () => void;
}) {
  const state = entryState(plugin);
  return (
    <ItemRow
      tile={<BrandTile brand={brand} name={plugin.title} />}
      name={oneLine(plugin.title)}
      line={describe(plugin.description)}
      query={query}
      href={href}
      quiet={state.kind === 'unsupported' || state.kind === 'pending'}
      beside={
        <>
          {from !== undefined && <span className="plugins-model">{from}</span>}
          {state.kind === 'pending' && (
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
        state.kind === 'offered' && onInstall !== undefined ? (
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
