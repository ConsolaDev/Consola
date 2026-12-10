import { ArrowRight, Check, ChevronDown, Plus, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { EMPTY_FILTER, filterPillsOf, gitHubPrEventSpec } from '../domain/factoryAutomations';
import { matchingReadyTemplates, TEMPLATE_CATEGORIES } from '../domain/factoryAutomationTemplates';
import type {
  ReadyAutomationTemplate,
  ReadyTemplateCategory,
} from '../domain/factoryAutomationTemplates';
import { ServiceMark } from './serviceMarks';

/**
 * The automation template gallery: ready-to-add GitHub PR automations, filterable by category and
 * search, with inline prompt preview, 1-click "Add", and "Customize".
 */
export function AutomationTemplatesGallery({
  existingSlugs,
  addingId,
  justAdded,
  compact = false,
  onAdd,
  onCustomize,
  onOpenExisting,
}: {
  /** Slugs already defined in this factory, so matching templates point straight to them. */
  existingSlugs: ReadonlySet<string>;
  /** Template id currently being saved, or null. */
  addingId: string | null;
  /** Map of template id -> slug added in this session, for the post-add confirmation state. */
  justAdded: ReadonlyMap<string, string>;
  /** Compact mode embeds starter templates directly inside the empty state. */
  compact?: boolean;
  onAdd: (template: ReadyAutomationTemplate) => void;
  onCustomize: (template: ReadyAutomationTemplate) => void;
  onOpenExisting: (slug: string) => void;
}) {
  const [category, setCategory] = useState<ReadyTemplateCategory | 'all'>('all');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (compact) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"], [role="menu"]')
      ) {
        return;
      }
      event.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [compact]);

  const ready = compact
    ? matchingReadyTemplates('all', '').slice(0, 3)
    : matchingReadyTemplates(category, query);

  return (
    <div className="auto-templates">
      {!compact && (
        <div className="auto-templates-toolbar">
          <label className="auto-search">
            <Search size={14} aria-hidden="true" />
            <span className="sr-only">Search templates</span>
            <input
              ref={searchRef}
              type="search"
              className="auto-search-input"
              placeholder="Search templates…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query !== '') {
                  event.preventDefault();
                  setQuery('');
                }
              }}
            />
            {query !== '' ? (
              <button
                type="button"
                className="auto-search-clear"
                aria-label="Clear search"
                onClick={() => setQuery('')}
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : (
              <span className="auto-search-key" aria-hidden="true">
                /
              </span>
            )}
          </label>

          <fieldset className="auto-categories">
            <legend className="sr-only">Filter templates by category</legend>
            <button
              type="button"
              className="auto-category-chip"
              aria-pressed={category === 'all'}
              onClick={() => setCategory('all')}
            >
              All
            </button>
            {TEMPLATE_CATEGORIES.map((item) => (
              <button
                key={item}
                type="button"
                className="auto-category-chip"
                aria-pressed={category === item}
                onClick={() => setCategory(item)}
              >
                {item}
              </button>
            ))}
          </fieldset>
        </div>
      )}

      <section className="auto-templates-section" aria-label="Templates">
        {!compact && (
          <div className="auto-section-head">
            <div>
              <h2 className="auto-section-title">GitHub pull request templates</h2>
              <p className="auto-section-sub">
                Ready-made workflows you can add straight to this factory or customize first.
              </p>
            </div>
            <span className="auto-section-count">{ready.length} templates</span>
          </div>
        )}

        {ready.length === 0 ? (
          <div className="auto-filter-empty" role="status">
            <p>No templates match “{query.trim() || category}”.</p>
            <button
              type="button"
              className="button"
              onClick={() => {
                setCategory('all');
                setQuery('');
              }}
            >
              Clear filters
            </button>
          </div>
        ) : (
          <ul className="auto-template-grid">
            {ready.map((template, index) => {
              const addedSlug = justAdded.get(template.id) ?? null;
              const alreadyIn =
                addedSlug ?? (existingSlugs.has(template.slug) ? template.slug : null);
              const expanded = expandedId === template.id;
              return (
                <li key={template.id} className="auto-stagger" data-stagger={Math.min(index, 5)}>
                  <ReadyTemplateCard
                    template={template}
                    alreadyIn={alreadyIn}
                    justAdded={addedSlug !== null}
                    adding={addingId === template.id}
                    busy={addingId !== null}
                    expanded={expanded}
                    onToggleExpand={() =>
                      setExpandedId((current) => (current === template.id ? null : template.id))
                    }
                    onAdd={() => onAdd(template)}
                    onCustomize={() => onCustomize(template)}
                    onOpenExisting={onOpenExisting}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function ReadyTemplateCard({
  template,
  alreadyIn,
  justAdded,
  adding,
  busy,
  expanded,
  onToggleExpand,
  onAdd,
  onCustomize,
  onOpenExisting,
}: {
  template: ReadyAutomationTemplate;
  alreadyIn: string | null;
  justAdded: boolean;
  adding: boolean;
  busy: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onAdd: () => void;
  onCustomize: () => void;
  onOpenExisting: (slug: string) => void;
}) {
  const eventNames = template.events.map((id) => gitHubPrEventSpec(id)?.shortLabel ?? id);
  const filterPills = template.filter ? filterPillsOf({ ...EMPTY_FILTER, ...template.filter }) : [];

  return (
    <article className="auto-template-card" data-added={justAdded || undefined}>
      <div className="auto-template-top">
        <span className="auto-template-provider">
          <ServiceMark service="github" size={14} />
          GitHub
        </span>
        <span className="auto-template-category">{template.category}</span>
      </div>

      <h3 className="auto-template-title">{template.title}</h3>
      <p className="auto-template-summary">{template.summary}</p>

      <ul className="auto-template-triggers" aria-label="Triggers">
        {eventNames.map((label) => (
          <li key={label} className="auto-chip">
            {label}
          </li>
        ))}
        {filterPills.map((pill) => (
          <li key={pill} className="auto-chip auto-chip-mono">
            {pill}
          </li>
        ))}
      </ul>

      <div className="auto-template-preview-wrap" data-open={expanded || undefined}>
        <div className="auto-template-preview-inner">
          <div className="auto-template-preview-box">
            <div className="auto-template-touches">
              {template.touches.map((item) => (
                <span key={item} className="auto-touch-pill">
                  {item}
                </span>
              ))}
            </div>
            <p className="auto-template-prompt">{template.prompt}</p>
          </div>
        </div>
      </div>

      <div className="auto-template-foot">
        <button
          type="button"
          className="auto-ghost-button"
          aria-expanded={expanded}
          onClick={onToggleExpand}
        >
          <span>{expanded ? 'Hide prompt' : 'Preview prompt'}</span>
          <ChevronDown
            size={13}
            aria-hidden="true"
            className="auto-chevron"
            data-open={expanded || undefined}
          />
        </button>

        <div className="auto-template-actions">
          {alreadyIn && !justAdded ? (
            <>
              <button
                type="button"
                className="auto-ghost-button"
                disabled={busy}
                onClick={onCustomize}
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                Add copy
              </button>
              <button
                type="button"
                className="auto-in-factory-link"
                onClick={() => onOpenExisting(alreadyIn)}
              >
                <Check size={13} aria-hidden="true" />
                <span>In factory</span>
                <ArrowRight size={12} aria-hidden="true" />
              </button>
            </>
          ) : justAdded && alreadyIn ? (
            <button
              type="button"
              className="auto-added-pill"
              onClick={() => onOpenExisting(alreadyIn)}
            >
              <Check className="auto-check-draw" size={13} aria-hidden="true" />
              <span>Added</span>
              <ArrowRight size={12} aria-hidden="true" />
            </button>
          ) : (
            <>
              <button
                type="button"
                className="button auto-small-button"
                disabled={busy}
                onClick={onCustomize}
              >
                Customize
              </button>
              <button
                type="button"
                className="button primary auto-small-button"
                disabled={busy}
                onClick={onAdd}
              >
                <Plus size={13} aria-hidden="true" />
                {adding ? 'Adding…' : 'Add'}
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}
