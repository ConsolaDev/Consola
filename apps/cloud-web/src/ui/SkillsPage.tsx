import { useState } from 'react';
import {
  CLEAR_SEARCH,
  GO_TO_PLUGINS,
  loadingWords,
  messageForPluginFailure,
  nothingMatches,
  PART_WORDS,
  plural,
  searchLabel,
  SKILLS_EMPTY,
  SKILLS_INTRO,
  TEXT_GONE,
} from '../domain/pluginMessages';
import { matchesSearch, rowKey, SEARCH_FROM, sortRows, textOf } from '../domain/plugins';
import type { SkillRow } from '../domain/plugins';
import { hashOfPlugin, PLUGINS_HASH_LIST } from '../domain/pluginsRoute';
import { ConnectionsLoading, ReadFailed, TryAgain } from './ConnectionParts';
import { CustomizeHeader, SearchBox } from './CustomizeHeader';
import { NothingFound } from './ItemRow';
import { FileText, FromPlugin, SkillMark, StaleNote, TextLoading, TextRow } from './PluginParts';
import type { SectionProps } from './sections';
import { usePlugins, usePluginTexts } from './usePlugins';

/*
 * Customize › Skills (CON-268): the skills every installed plugin brought, in one list, every row
 * naming the plugin it came from. A row opens on its text, which is read only then. Every member
 * sees them; nothing is changed here.
 */

const { title, one, many } = PART_WORDS.skills;

export function SkillsPage({ workspace }: SectionProps) {
  const plugins = usePlugins(workspace.id);
  const [query, setQuery] = useState('');
  const { state } = plugins;
  const rows = state?.answer.kind === 'loaded' ? state.answer.plugins.components.skills : [];
  const found = skillsKept(rows, query);

  return (
    <div className="connections mcp-page">
      <CustomizeHeader title={title} line={SKILLS_INTRO}>
        {rows.length >= SEARCH_FROM && (
          <SearchBox
            label={searchLabel(many)}
            value={query}
            onChange={setQuery}
            found={query.trim() === '' ? null : `${plural(found.length, one, many)}.`}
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
      ) : rows.length === 0 ? (
        <div className="item-nothing">
          <p>{SKILLS_EMPTY}</p>
          <a className="item-button" href={PLUGINS_HASH_LIST}>
            {GO_TO_PLUGINS}
          </a>
        </div>
      ) : found.length === 0 ? (
        <NothingFound
          words={nothingMatches(query)}
          clear={CLEAR_SEARCH}
          onClear={() => setQuery('')}
        />
      ) : (
        <div className="item-group">
          {state.stale && <StaleNote onRetry={() => plugins.reload(true)} />}
          <ul className="plugins-rows">
            <SkillRows workspaceId={workspace.id} rows={found} />
          </ul>
        </div>
      )}
    </div>
  );
}

/** The skills a search keeps, by name. */
function skillsKept(rows: readonly SkillRow[], query: string): SkillRow[] {
  return sortRows(rows).filter((row) =>
    matchesSearch(query, [row.name, row.description, row.plugin]),
  );
}

function SkillRows({ workspaceId, rows }: { workspaceId: string; rows: readonly SkillRow[] }) {
  const { texts, open } = usePluginTexts(workspaceId);

  function text(row: SkillRow) {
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
    const file = textOf(held.plugin, 'skills', row);
    if (file === null) return <p className="plugins-quiet">{TEXT_GONE}</p>;
    return <FileText path={file.path} text={file.text} />;
  }

  return rows.map((row) => (
    <TextRow
      key={rowKey(row)}
      name={row.name}
      description={row.description}
      marks={<SkillMark personOnly={row.personOnly} />}
      aside={<FromPlugin href={hashOfPlugin(row.installId)} plugin={row.plugin} />}
      onOpen={() => void open(row.installId)}
    >
      {() => text(row)}
    </TextRow>
  ));
}
