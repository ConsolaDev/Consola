import { useId, useRef } from 'react';
import type { Factory } from '../domain/factories';
import type { NamedFactory } from '../domain/dashboardPlace';
import { STARRED } from '../domain/factoryMessages';
import { FactoryTile } from './FactoryTile';
import { StarButton } from './StarButton';
import type { StarFailure } from './useFactoryStars';

/**
 * The Agents panel's Starred group, after Entire's Favorites: the factories the person starred,
 * in the order they starred them (`starredOf`), each its tile and its name. A row picks its
 * factory in the Factory group under it, by the picker's rule (`hrefOf`: `destinationOfPick`, so
 * the kind of page stays), and is a link, so it opens in a new tab too. The current factory's row
 * is marked (`aria-current`). A row's star, at its end while it is pointed at or holds the
 * keyboard, takes the factory out; with the keyboard on it, the keyboard goes to the next row's
 * star (or the one before), or to the factory picker's trigger once none is left.
 *
 * It shows only while something is starred, or a press of a star did not hold: that is said in
 * one quiet line under the heading, with Try again.
 */
export function StarredGroup({
  starred,
  currentId,
  hrefOf,
  onChoose,
  onStar,
  failure,
}: {
  /** The starred factories, in the order they were starred. */
  starred: readonly Factory[];
  /** The factory the Factory group shows, or null. */
  currentId: string | null;
  hrefOf: (factory: NamedFactory) => string;
  /** The person chose a row: its factory is the one last picked. */
  onChoose: (factory: NamedFactory) => void;
  onStar: (factory: NamedFactory, starred: boolean) => void;
  failure: StarFailure | null;
}) {
  const headingId = useId();
  const list = useRef<HTMLUListElement>(null);
  if (starred.length === 0 && !failure) return null;

  /** Takes `factory` out, handing the keyboard on when it was on the star that goes. */
  const unstar = (factory: NamedFactory) => {
    const items = list.current;
    if (items?.contains(document.activeElement)) {
      const at = starred.findIndex((each) => each.id === factory.id);
      const neighbour = starred[at + 1] ?? starred[at - 1];
      const stars = [...items.querySelectorAll<HTMLElement>('.starred-row-star')];
      const next = neighbour ? stars[starred.indexOf(neighbour)] : undefined;
      (next ?? items.closest('.sidebar')?.querySelector<HTMLElement>('.factory-trigger'))?.focus();
    }
    onStar(factory, false);
  };

  return (
    <section className="sidebar-group starred-group" aria-labelledby={headingId}>
      <div className="sidebar-group-header">
        <h2 id={headingId} className="sidebar-group-title">
          {STARRED}
        </h2>
      </div>
      {failure && (
        <p className="sidebar-note" role="alert">
          {failure.line}{' '}
          <button type="button" className="sidebar-note-action" onClick={failure.retry}>
            Try again
          </button>
        </p>
      )}
      {starred.length > 0 && (
        <ul ref={list} className="nav-list" aria-labelledby={headingId}>
          {starred.map((factory) => (
            <li key={factory.id} className="starred-item">
              <a
                className="nav-row starred-row"
                href={hrefOf(factory)}
                aria-current={factory.id === currentId ? 'true' : undefined}
                onClick={() => onChoose(factory)}
              >
                <FactoryTile factory={factory} size={16} />
                <span className="nav-row-label">{factory.name}</span>
              </a>
              <StarButton factory={factory} starred onStar={unstar} className="starred-row-star" />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
