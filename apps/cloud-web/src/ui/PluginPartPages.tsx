import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  GO_TO_PLUGINS,
  messageForPluginFailure,
  PART_EMPTY,
  PART_INTROS,
  PART_WORDS,
  TEXT_GONE,
} from '../domain/pluginMessages';
import type { PartPage } from '../domain/pluginMessages';
import {
  matchesSearch,
  oneLine,
  rowKey,
  SEARCH_FROM,
  sortHooks,
  sortRows,
  textOf,
} from '../domain/plugins';
import type { HookRow, PluginsView, TextPart } from '../domain/plugins';
import { hashOfPlugin, PLUGINS_HASH_LIST } from '../domain/pluginsRoute';
import { ConnectionsLoading, NoteCard, ReadFailed, TryAgain } from './ConnectionParts';
import {
  FileText,
  FromPlugin,
  HookText,
  NothingMatches,
  PageHead,
  PersonOnlyMark,
  SearchField,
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
  const { title, many } = PART_WORDS[part];
  const [query, setQuery] = useState('');
  const { state } = plugins;
  const view = state?.answer.kind === 'loaded' ? state.answer.plugins : null;
  const count = view?.components[part].length ?? 0;

  return (
    <div className="connections mcp-page">
      <PageHead title={title} intro={PART_INTROS[part]} />
      {state === null ? (
        <ConnectionsLoading label={`Loading the ${many}…`} rows={3} />
      ) : state.answer.kind !== 'loaded' ? (
        <ReadFailed
          message={messageForPluginFailure(state.answer, 'connected')}
          onRetry={() => plugins.reload()}
        />
      ) : count === 0 ? (
        <NoteCard
          text={PART_EMPTY[part]}
          aside={
            <a className="settings-button plugins-button-link" href={PLUGINS_HASH_LIST}>
              {GO_TO_PLUGINS}
            </a>
          }
        />
      ) : (
        <div className="connections-group">
          {count >= SEARCH_FROM && <SearchField many={many} value={query} onChange={setQuery} />}
          <PartList
            workspaceId={workspaceId}
            part={part}
            components={state.answer.plugins.components}
            query={query}
          />
          {state.stale && <StaleNote onRetry={() => plugins.reload(true)} />}
        </div>
      )}
    </div>
  );
}

function PartList({
  workspaceId,
  part,
  components,
  query,
}: {
  workspaceId: string;
  part: PartPage;
  components: PluginsView['components'];
  query: string;
}) {
  return part === 'hooks' ? (
    <HookList rows={components.hooks} query={query} />
  ) : (
    <TextList workspaceId={workspaceId} part={part} rows={components[part]} query={query} />
  );
}

/** The rows a search keeps, or that it keeps none. */
function Kept({ query, rows }: { query: string; rows: ReactNode[] }) {
  if (rows.length === 0) return <NothingMatches query={query} />;
  return <ul className="connections-list">{rows}</ul>;
}

function HookList({ rows, query }: { rows: readonly HookRow[]; query: string }) {
  const kept = sortHooks(rows).filter((hook) =>
    matchesSearch(query, [hook.event, hook.matcher, hook.command, hook.type, hook.plugin]),
  );
  return (
    <Kept
      query={query}
      rows={kept.map((hook, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two hooks of one plugin may be alike.
        <li key={`${hook.installId} ${at}`} className="plugins-row flat">
          <HookText hook={hook} />
          <FromPlugin href={hashOfPlugin(hook.installId)} plugin={hook.plugin} />
        </li>
      ))}
    />
  );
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

function TextList({
  workspaceId,
  part,
  rows,
  query,
}: {
  workspaceId: string;
  part: TextPart;
  rows: readonly Row[];
  query: string;
}) {
  const { texts, open } = usePluginTexts(workspaceId);
  const kept = sortRows(rows).filter((row) =>
    matchesSearch(query, [row.name, row.description, row.plugin]),
  );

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

  return (
    <Kept
      query={query}
      rows={kept.map((row) => (
        <TextRow
          key={rowKey(row)}
          name={row.name}
          description={row.description}
          marks={
            row.personOnly ? (
              <PersonOnlyMark />
            ) : row.model !== undefined ? (
              <span className="plugins-model">{oneLine(row.model, 40)}</span>
            ) : undefined
          }
          aside={<FromPlugin href={hashOfPlugin(row.installId)} plugin={row.plugin} />}
          onOpen={() => void open(row.installId)}
        >
          {() => text(row)}
        </TextRow>
      ))}
    />
  );
}
