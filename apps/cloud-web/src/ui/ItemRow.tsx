import { useId } from 'react';
import type { ReactNode, Ref } from 'react';
import { matchedParts } from '../domain/highlight';
import './ItemRow.css';

/** A text with the letters a search matched marked. */
export function Matched({ text, query }: { text: string; query?: string }) {
  if (query === undefined || query.trim() === '') return text;
  return matchedParts(text, query).map(({ text: part, matched }, at) =>
    matched ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the pieces are the text's own, in its order.
      <mark key={at} className="item-matched">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

/** A group of items: its title, how many, what it is for or what to do at its right, then them. */
export function ItemGroup({
  title,
  count,
  aside,
  titleRef,
  children,
}: {
  title: string;
  count?: number;
  aside?: ReactNode;
  /** Takes the keyboard when what had it goes away. */
  titleRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="item-group" aria-labelledby={id}>
      <div className="item-group-head">
        <h2 ref={titleRef} id={id} tabIndex={-1} className="item-group-title">
          {title}
          {count !== undefined && <span className="item-group-count">{count}</span>}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * The rows of a group: two columns where there is room (`columns` 2), else one. `dense` rows are one
 * line where there is room: a small tile, the name, and at its right how it stands.
 */
export function ItemGrid({
  columns = 2,
  dense = false,
  children,
}: {
  columns?: 1 | 2;
  dense?: boolean;
  children: ReactNode;
}) {
  return (
    <ul className="item-grid" data-columns={columns} data-dense={dense || undefined}>
      {children}
    </ul>
  );
}

/**
 * One compact row: a tile, a name and one line, with a state under them only when it says
 * something. The whole row is the link, or the button, that opens it (`href` or `onOpen`); what to
 * do with it sits at its right, over that, shown as the row is pointed at or holds the keyboard
 * (always where nothing can point), or all the time (`asideStays`).
 */
export function ItemRow({
  tile,
  name,
  line,
  query,
  mono = false,
  href,
  onOpen,
  beside,
  state,
  aside,
  asideStays = false,
  quiet = false,
}: {
  tile: ReactNode;
  name: string;
  /** One line under its name, cut where the row ends. */
  line?: string;
  /** The search whose letters are marked. */
  query?: string;
  /** Its name is what files call it. */
  mono?: boolean;
  href?: string;
  onOpen?: () => void;
  /** Small words beside its name. */
  beside?: ReactNode;
  /** How it stands, as `StateDot`. */
  state?: ReactNode;
  aside?: ReactNode;
  asideStays?: boolean;
  /** It can't be used, or not yet. */
  quiet?: boolean;
}) {
  const id = useId();
  const said = line !== undefined && line !== '';
  const described = said ? `${id}-line` : undefined;
  const words = <Matched text={name} query={query} />;
  const opens = href !== undefined || onOpen !== undefined;
  return (
    <li
      className="item-row"
      data-opens={opens || undefined}
      data-quiet={quiet || undefined}
      data-aside={aside === undefined ? undefined : asideStays ? 'stays' : 'shows'}
    >
      {tile}
      <div className="item-text">
        <span className="item-name-line">
          {href !== undefined ? (
            <a
              className="item-name"
              data-mono={mono || undefined}
              href={href}
              aria-describedby={described}
            >
              {words}
            </a>
          ) : onOpen !== undefined ? (
            <button
              type="button"
              className="item-name"
              data-mono={mono || undefined}
              aria-describedby={described}
              onClick={onOpen}
            >
              {words}
            </button>
          ) : (
            <span className="item-name" data-mono={mono || undefined}>
              {words}
            </span>
          )}
          {beside}
        </span>
        {said && (
          <span id={described} className="item-line" title={line}>
            <Matched text={line} query={query} />
          </span>
        )}
        {state}
      </div>
      {aside !== undefined && <div className="item-aside">{aside}</div>}
    </li>
  );
}

/** Said when a search keeps nothing, with what empties it. */
export function NothingFound({
  words,
  clear,
  onClear,
}: {
  words: string;
  clear: string;
  onClear: () => void;
}) {
  return (
    <div className="item-nothing">
      <p>{words}</p>
      <button type="button" className="item-button" onClick={onClear}>
        {clear}
      </button>
    </div>
  );
}

/** Rows on their way, in the shape they will have; `label` unless something else says so. */
export function ItemsLoading({ label, rows = 4 }: { label?: string; rows?: number }) {
  const isSaid = label !== undefined;
  return (
    <div
      className="item-grid"
      data-columns={2}
      role={isSaid ? 'status' : undefined}
      aria-hidden={!isSaid || undefined}
    >
      {isSaid && <span className="sr-only">{label}</span>}
      {Array.from({ length: rows }, (_, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: shapes with nothing of their own.
        <div key={at} className="item-row" aria-hidden="true">
          <span className="item-bone tile" />
          <div className="item-text">
            <span className="item-bone name" />
            <span className="item-bone line" />
          </div>
        </div>
      ))}
    </div>
  );
}
