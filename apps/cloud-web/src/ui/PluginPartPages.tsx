import { useState } from 'react';
import {
  CLEAR_SEARCH,
  GO_TO_PLUGINS,
  loadingWords,
  messageForPluginFailure,
  nothingMatches,
  PART_EMPTY,
  PART_INTROS,
  PART_WORDS,
  plural,
  searchLabel,
  TEXT_GONE,
} from '../domain/pluginMessages';
import type { PartPage } from '../domain/pluginMessages';
import { matchesSearch, rowKey, SEARCH_FROM, sortHooks, sortRows, textOf } from '../domain/plugins';
import type { HookRow, PluginsView, TextPart } from '../domain/plugins';
import { hashOfPlugin, PLUGINS_HASH_LIST } from '../domain/pluginsRoute';
import { ConnectionsLoading, ReadFailed, TryAgain } from './ConnectionParts';
import { CustomizeHeader, SearchBox } from './CustomizeHeader';
import { NothingFound } from './ItemRow';
import {
  FileText,
  FromPlugin,
  HookText,
  PartMark,
  StaleNote,
  TextLoading,
  TextRow,
} from './PluginParts';
import type { SectionProps } from './sections';
import { usePlugins, usePluginTexts } from './usePlugins';

/*
 * Customize › Skills, Subagents, Commands and Hooks (CON-268): what every installed plugin brought,
 * in one list each, every row naming the plugin it came from. A row opens on its text, which is
 * read only then. Every member sees them; nothing is changed here.
 */

export function SkillsPage({ workspace }: SectionProps) {
  return <PluginPartPage workspaceId={workspace.id} part="skills" />;
}

export function SubagentsPage({ workspace }: SectionProps) {
  return <PluginPartPage workspaceId={workspace.id} part="agents" />;
}

export function CommandsPage({ workspace }: SectionProps) {
  return <PluginPartPage workspaceId={workspace.id} part="commands" />;
}

export function HooksPage({ workspace }: SectionProps) {
  return <PluginPartPage workspaceId={workspace.id} part="hooks" />;
}

function PluginPartPage({ workspaceId, part }: { workspaceId: string; part: PartPage }) {
  const plugins = usePlugins(workspaceId);
  const { title, one, many } = PART_WORDS[part];
  const [query, setQuery] = useState('');
  const { state } = plugins;
  const view = state?.answer.kind === 'loaded' ? state.answer.plugins : null;
  const count = view?.components[part].length ?? 0;
  const found = view === null ? 0 : keptOf(view.components, part, query).length;

  return (
    <div className="connections mcp-page">
      <CustomizeHeader title={title} line={PART_INTROS[part]}>
        {count >= SEARCH_FROM && (
          <SearchBox
            label={searchLabel(many)}
            value={query}
            onChange={setQuery}
            found={query.trim() === '' ? null : `${plural(found, one, many)}.`}
          />
        )}
      </CustomizeHeader>
      {state === null ? (
        <ConnectionsLoading label={loadingWords(many)} rows={3} />
      ) : state.answer.kind !== 'loaded' ? (
        <ReadFailed
          message={messageForPluginFailure(state.answer, 'connected')}
          onRetry={() => plugins.reload()}
        />
      ) : count === 0 ? (
        <div className="item-nothing">
          <p>{PART_EMPTY[part]}</p>
          <a className="item-button" href={PLUGINS_HASH_LIST}>
            {GO_TO_PLUGINS}
          </a>
        </div>
      ) : found === 0 ? (
        <NothingFound
          words={nothingMatches(query)}
          clear={CLEAR_SEARCH}
          onClear={() => setQuery('')}
        />
      ) : (
        <div className="item-group">
          {state.stale && <StaleNote onRetry={() => plugins.reload(true)} />}
          <ul className="plugins-rows">
            {part === 'hooks' ? (
              <HookRows rows={hooksKept(state.answer.plugins.components.hooks, query)} />
            ) : (
              <TextRows
                workspaceId={workspaceId}
                part={part}
                rows={rowsKept(state.answer.plugins.components[part], query)}
              />
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The hooks a search keeps, by their event. */
function hooksKept(rows: readonly HookRow[], query: string): HookRow[] {
  return sortHooks(rows).filter((hook) =>
    matchesSearch(query, [hook.event, hook.matcher, hook.command, hook.type, hook.plugin]),
  );
}

/** The skills, subagents or commands a search keeps, by name. */
function rowsKept(rows: readonly Row[], query: string): Row[] {
  return sortRows(rows).filter((row) =>
    matchesSearch(query, [row.name, row.description, row.plugin]),
  );
}

function keptOf(
  components: PluginsView['components'],
  part: PartPage,
  query: string,
): ReadonlyArray<Row | HookRow> {
  return part === 'hooks' ? hooksKept(components.hooks, query) : rowsKept(components[part], query);
}

function HookRows({ rows }: { rows: readonly HookRow[] }) {
  return rows.map((hook, at) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: two hooks of one plugin may be alike.
    <li key={`${hook.installId} ${at}`} className="plugins-row flat">
      <HookText hook={hook} />
      <FromPlugin href={hashOfPlugin(hook.installId)} plugin={hook.plugin} />
    </li>
  ));
}

/** A row of skills, subagents or commands. */
type Row = {
  installId: string;
  plugin: string;
  name: string;
  description: string;
  path: string;
  personOnly?: boolean;
  model?: string;
};

function TextRows({
  workspaceId,
  part,
  rows,
}: {
  workspaceId: string;
  part: TextPart;
  rows: readonly Row[];
}) {
  const { texts, open } = usePluginTexts(workspaceId);

  function text(row: Row) {
    const held = texts[row.installId];
    if (held === undefined || held.kind === 'loading') return <TextLoading />;
    if (held.kind === 'failed') {
      return (
        <div className="plugins-text-failed">
          <p className="connections-error" role="alert">
            {messageForPluginFailure(held.failure, 'connected')}
          </p>
          <TryAgain pending={false} onPress={() => void open(row.installId)} />
        </div>
      );
    }
    const file = textOf(held.plugin, part, row);
    if (file === null) return <p className="plugins-quiet">{TEXT_GONE}</p>;
    return <FileText path={file.path} text={file.text} />;
  }

  return rows.map((row) => (
    <TextRow
      key={rowKey(row)}
      name={row.name}
      description={row.description}
      marks={<PartMark part={part} row={row} />}
      aside={<FromPlugin href={hashOfPlugin(row.installId)} plugin={row.plugin} />}
      onOpen={() => void open(row.installId)}
    >
      {() => text(row)}
    </TextRow>
  ));
}
