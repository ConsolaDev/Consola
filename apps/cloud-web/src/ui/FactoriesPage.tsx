import { ArrowRight, Factory as FactoryIcon, Plus, Search, SearchX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { owningTeam } from '../domain/factories';
import type { TemplatesAnswer } from '../domain/factories';
import {
  messageForFactoriesState,
  NEW_FACTORY,
  NO_FACTORIES_TITLE,
  NO_FACTORIES_WORDS,
  newFactoryNamed,
  noFactoryMatches,
  SEARCH_FACTORIES,
  sourceName,
  teamLabel,
  versionWords,
  whenSaved,
} from '../domain/factoryMessages';
import { hashOfFactoryPage } from '../domain/factoryNav';
import { SCRATCH } from '../domain/factoryOnboarding';
import { factoriesMatching, newFactoryNameOf } from '../domain/factoryPicker';
import { isStarred } from '../domain/factoryStars';
import { fullTime } from '../domain/runWords';
import { factoriesService } from '../services/factories';
import { useHeldFactories } from './factoriesContext';
import { TemplateTile } from './FactoryOnboardingParts';
import { FactoryTile } from './FactoryTile';
import { Highlighted } from './Highlighted';
import type { SectionProps } from './sections';
import { StarButton } from './StarButton';
import { useNow } from './usePoll';
import './FactoriesPage.css';

/**
 * The Factories page (`#/factories`), after Entire's Projects page: a search at the top left and
 * New factory at the right, then a row for each factory the API lists, exactly as it lists them:
 * its tile, its name (its alias beside it, quiet) over its team, and quiet facts at the right that the list itself says (where
 * its files come from, its latest version and when that was saved; no count of its runs, which
 * would cost a read of Runs per factory). A row opens the factory's
 * definition. Its star, at its end, beside the link and never inside it, shows filled while the
 * person starred the factory, and otherwise while the row is pointed at or holds the keyboard; a
 * press that did not hold is said above the rows. The search narrows the rows as it is typed, by a factory's name, alias or team's name
 * (`factoriesMatching`), the part that matched marked; `/` from anywhere on the page puts the
 * keyboard there, as on Runs.
 *
 * The list is the dashboard's (`useHeldFactories`), so the panel, the bar and this page agree.
 * It says when it is still loading, could not be read (with Try again), holds no factory yet
 * (inviting the first), or holds none that matches (offering one by the name typed).
 */
export function FactoriesPage({ workspace }: SectionProps) {
  const { state, reload, create, setStar, starFailure } = useHeldFactories();
  const [query, setQuery] = useState('');
  const [templates, setTemplates] = useState<TemplatesAnswer | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const now = useNow(60_000);

  const needsTemplates = state?.kind === 'listed' && state.factories.length === 0;
  useEffect(() => {
    if (!needsTemplates) return;
    let live = true;
    void factoriesService.loadTemplates({ id: workspace.id }).then((answer) => {
      if (live) setTemplates(answer);
    });
    return () => {
      live = false;
    };
  }, [needsTemplates, workspace.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      const inField =
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"], [role="menu"]');
      if (inField) return;
      event.preventDefault();
      search.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const listed = state?.kind === 'listed' ? state : null;
  const shown = listed ? factoriesMatching(listed.factories, listed.teams, query) : [];
  const named = newFactoryNameOf(query);
  const listedTemplates = templates?.kind === 'listed' ? templates.templates : [];
  const templateChoices = [
    ...listedTemplates.map((template) => ({
      id: template.id,
      name: template.name,
      summary: template.summary,
    })),
    { id: SCRATCH.id, name: SCRATCH.name, summary: SCRATCH.summary },
  ];

  return (
    <div className="factories-page">
      <h1 className="sr-only">Factories</h1>
      <div className="factories-head">
        <label className="factories-search">
          <Search size={14} aria-hidden="true" />
          <span className="sr-only">Search factories</span>
          <input
            ref={search}
            type="search"
            className="factories-search-input"
            placeholder={SEARCH_FACTORIES}
            value={query}
            disabled={!listed || listed.factories.length === 0}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query !== '') {
                event.preventDefault();
                setQuery('');
              }
            }}
          />
          {query === '' && (
            <span className="factories-search-key" aria-hidden="true">
              /
            </span>
          )}
        </label>
        <button type="button" className="button" disabled={!listed} onClick={() => create()}>
          <Plus size={14} aria-hidden="true" />
          {NEW_FACTORY}
        </button>
      </div>

      {starFailure && (
        <p className="factories-star-failure" role="alert">
          {starFailure.line}{' '}
          <button type="button" className="factories-star-retry" onClick={starFailure.retry}>
            Try again
          </button>
        </p>
      )}

      {state === null ? (
        <div className="factories-skeleton" role="status" aria-busy="true">
          <span className="sr-only">Loading the factories…</span>
          {[58, 42, 66, 50].map((width) => (
            <div key={width} className="factories-skeleton-row">
              <span className="factories-skeleton-tile" />
              <span className="factories-skeleton-lines">
                <span className="factories-skeleton-bar" style={{ width: `${width}%` }} />
                <span className="factories-skeleton-bar factories-skeleton-short" />
              </span>
            </div>
          ))}
        </div>
      ) : state.kind !== 'listed' ? (
        <div className="factories-notice" role="alert">
          <p>{messageForFactoriesState(state)}</p>
          {state.kind === 'unavailable' && (
            <button type="button" className="button" onClick={() => void reload()}>
              Try again
            </button>
          )}
        </div>
      ) : state.factories.length === 0 ? (
        <div className="factories-empty factories-empty-starters">
          <span className="factories-empty-tile" aria-hidden="true">
            <FactoryIcon size={20} />
          </span>
          <h2 className="factories-empty-title">{NO_FACTORIES_TITLE}</h2>
          <p className="factories-empty-words">{NO_FACTORIES_WORDS}</p>
          <section className="factories-starters" aria-label="Start from a template">
            {templateChoices.map((choice) => (
              <button
                key={choice.id}
                type="button"
                className="factories-starter-row"
                onClick={() => create({ templateId: choice.id })}
              >
                <TemplateTile id={choice.id} size={28} />
                <span className="factories-starter-text">
                  <span className="factories-starter-name">{choice.name}</span>
                  <span className="factories-starter-summary">{choice.summary}</span>
                </span>
                <span className="factories-starter-use">
                  Use
                  <ArrowRight size={13} aria-hidden="true" />
                </span>
              </button>
            ))}
          </section>
        </div>
      ) : shown.length === 0 ? (
        <div className="factories-empty" role="status">
          <span className="factories-empty-tile" aria-hidden="true">
            <SearchX size={20} />
          </span>
          <h2 className="factories-empty-title">{noFactoryMatches(query)}</h2>
          <div className="factories-empty-actions">
            {named && (
              <button type="button" className="button" onClick={() => create(named)}>
                <Plus size={14} aria-hidden="true" />
                <span className="factories-empty-name">{newFactoryNamed(named)}</span>
              </button>
            )}
            <button type="button" className="button" onClick={() => setQuery('')}>
              Clear search
            </button>
          </div>
        </div>
      ) : (
        <ul className="factories-list" aria-label="Factories">
          {shown.map((factory) => {
            const saved = whenSaved(factory.updatedAt, new Date(now));
            return (
              <li key={factory.id} className="factories-item">
                <a className="factories-row" href={hashOfFactoryPage(factory.id)}>
                  <FactoryTile factory={factory} size={32} />
                  <span className="factories-row-text">
                    <span className="factories-row-name">
                      <Highlighted text={factory.name} query={query} />
                      {factory.alias !== '' && (
                        <span className="factories-row-alias">
                          <span className="sr-only">, alias </span>
                          <Highlighted text={factory.alias} query={query} />
                        </span>
                      )}
                    </span>
                    <span className="factories-row-team">
                      <span className="sr-only">Team: </span>
                      <Highlighted
                        text={teamLabel(owningTeam(factory, state.teams))}
                        query={query}
                      />
                    </span>
                  </span>
                  <span className="factories-row-facts">
                    <span>{sourceName(factory.source.kind)}</span>
                    <span>
                      {versionWords(factory.latestVersion)}
                      {saved && (
                        <>
                          , saved{' '}
                          <time dateTime={factory.updatedAt} title={fullTime(factory.updatedAt)}>
                            {saved}
                          </time>
                        </>
                      )}
                    </span>
                  </span>
                </a>
                <StarButton
                  factory={factory}
                  starred={isStarred(factory)}
                  onStar={setStar}
                  className="factories-star"
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
