import { ChevronLeft, Search, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode, Ref } from 'react';
import { CLEAR_SEARCH } from '../domain/pluginMessages';
import { onSlash } from '../services/keyboard';
import './CustomizeHeader.css';

/**
 * The top of a page of Customize: back to what it came from, its title over one short line, what to
 * do at its right, then a row with its search and whatever goes beside it.
 */
export function CustomizeHeader({
  back,
  tile,
  title,
  titleRef,
  line,
  actions,
  children,
}: {
  back?: { href: string; label: string };
  tile?: ReactNode;
  title: string;
  titleRef?: Ref<HTMLHeadingElement>;
  line?: ReactNode;
  /** At the title's right. */
  actions?: ReactNode;
  /** Under the title: the search (`SearchBox`), and what goes beside it. */
  children?: ReactNode;
}) {
  return (
    <header className="customize-head">
      {back !== undefined && (
        <a className="customize-back" href={back.href}>
          <ChevronLeft size={14} aria-hidden="true" />
          {back.label}
        </a>
      )}
      <div className="customize-head-main">
        {tile}
        <div className="customize-head-text">
          <h1 ref={titleRef} tabIndex={-1} className="customize-title">
            {title}
          </h1>
          {line !== undefined && <div className="customize-line">{line}</div>}
        </div>
        {actions !== undefined && <div className="customize-actions">{actions}</div>}
      </div>
      {children !== undefined && <div className="customize-tools">{children}</div>}
    </header>
  );
}

/**
 * A page's search, which filters as the person types. `/` anywhere on the page goes to it, and
 * Escape in it empties it, then leaves it. What it found is said for a screen reader (`found`).
 */
export function SearchBox({
  label,
  value,
  onChange,
  found,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** What the search found, in words, or null while nothing is searched. */
  found: string | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(
    () =>
      onSlash(() => {
        input.current?.focus();
        input.current?.select();
      }),
    [],
  );
  return (
    <div className="search-box">
      <Search size={15} aria-hidden="true" />
      <input
        ref={input}
        type="search"
        aria-label={label}
        aria-keyshortcuts="/"
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        maxLength={120}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          if (value === '') event.currentTarget.blur();
          else onChange('');
        }}
      />
      {value === '' ? (
        <span className="search-box-key" aria-hidden="true">
          /
        </span>
      ) : (
        <button
          type="button"
          className="search-box-clear"
          aria-label={CLEAR_SEARCH}
          onClick={() => {
            onChange('');
            input.current?.focus();
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
      <span className="sr-only" role="status">
        {found}
      </span>
    </div>
  );
}
