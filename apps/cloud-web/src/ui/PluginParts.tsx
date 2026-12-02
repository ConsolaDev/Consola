import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import { hashOfConnectionPage } from '../domain/connectionsCatalogue';
import {
  gitHubLink,
  hookTitle,
  hookTypeWords,
  messageForPluginFailure,
  needsWords,
  nothingMatches,
  PART_WORDS,
  PERSON_ONLY,
  PERSON_ONLY_HINT,
  PLUGINS_STALE,
  pointsAtGitHub,
  problemWords,
  searchLabel,
  serverReach,
  serverWords,
  TEXT_EMPTY,
  TEXT_LOADING,
} from '../domain/pluginMessages';
import { describe, oneLine, PLUGIN_PARTS, textPath } from '../domain/plugins';
import { pluginServerState } from '../domain/pluginServers';
import type {
  GitHubStanding,
  HookPart,
  McpPart,
  PluginFailure,
  PluginPart,
  PluginPartsHeld,
  PluginProblem,
  TextPart,
} from '../domain/plugins';
import './ConnectionsPage.css';
import './McpConnections.css';
import './Plugins.css';
import './SettingsDialog.css';
import { Words } from './McpConnections';

/*
 * The pieces Customize's plugin pages share, drawn with the connection pages' lists
 * (`ConnectionsPage.css`) and Settings' buttons and chips (`SettingsDialog.css`).
 */

/** A page's title, what it is for, and what to do at its right. */
export function PageHead({
  title,
  intro,
  titleRef,
  children,
}: {
  title: string;
  intro: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  return (
    <header className="plugins-head">
      <div className="plugins-head-text">
        <h1 ref={titleRef} tabIndex={-1} className="mcp-page-title">
          {title}
        </h1>
        <p className="mcp-page-intro">{intro}</p>
      </div>
      {children}
    </header>
  );
}

/** "‹ Plugins", back to the list. */
export function BackTo({ href, label }: { href: string; label: string }) {
  return (
    <a className="connections-back" href={href}>
      <ChevronLeft size={14} aria-hidden="true" />
      {label}
    </a>
  );
}

/** A link to somewhere on GitHub, or the words alone when there is nowhere to link to. */
export function GitHubLink({ href, children }: { href: string | null; children: ReactNode }) {
  if (href === null) return <span className="plugins-mono">{children}</span>;
  return (
    <a className="plugins-link plugins-mono" href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <ExternalLink size={12} aria-hidden="true" />
      <span className="connections-sr"> (opens GitHub in a new tab)</span>
    </a>
  );
}

/** Beside what a quiet read could not refresh: it may be out of date, with Try again. */
export function StaleNote({ onRetry }: { onRetry: () => Promise<void> }) {
  const [pending, setPending] = useState(false);
  return (
    <p className="connections-hint mcp-note">
      <span role="status">{PLUGINS_STALE}</span>{' '}
      <button
        type="button"
        className="mcp-link"
        aria-disabled={pending}
        onClick={() => {
          if (pending) return;
          setPending(true);
          void onRetry().then(() => setPending(false));
        }}
      >
        {pending ? 'Trying again…' : 'Try again'}
      </button>
    </p>
  );
}

/** Why a call came to nothing, with a link to GitHub's page when that is what would fix it. */
export function FailureWords({
  failure,
  gitHub,
}: {
  failure: PluginFailure;
  gitHub: GitHubStanding;
}) {
  const link = pointsAtGitHub(failure) ? gitHubLink(gitHub) : null;
  return (
    <>
      <Words text={messageForPluginFailure(failure, gitHub)} />
      {link !== null && (
        <>
          {' '}
          <a className="plugins-link" href={hashOfConnectionPage('github')}>
            {link}
          </a>
        </>
      )}
    </>
  );
}

/** A list's search. Escape empties it. */
export function SearchField({
  many,
  value,
  onChange,
}: {
  /** What is searched, as "skills". */
  many: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const label = searchLabel(many);
  return (
    <div className="plugins-search">
      <Search size={14} aria-hidden="true" />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        maxLength={120}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || value === '') return;
          event.preventDefault();
          event.stopPropagation();
          onChange('');
        }}
      />
      {value !== '' && (
        <button
          type="button"
          className="plugins-search-clear"
          aria-label="Clear the search"
          onClick={() => onChange('')}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/** What a list says when a search keeps nothing. */
export function NothingMatches({ query }: { query: string }) {
  return (
    <p className="plugins-nothing" role="status">
      {nothingMatches(query)}
    </p>
  );
}

/** What could not be read, folded under one line. */
export function Problems({
  title,
  problems,
}: {
  title: string;
  problems: readonly PluginProblem[];
}) {
  if (problems.length === 0) return null;
  return (
    <details className="plugins-problems">
      <summary>
        <TriangleAlert size={14} aria-hidden="true" />
        {title}
      </summary>
      <ul>
        {problems.map((problem, at) => {
          const { where, what } = problemWords(problem);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the problems are read once and never move.
            <li key={at}>
              {where !== '' && <span className="plugins-mono">{where}</span>}
              <span>{what}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/**
 * A question asked in place before something is removed: Keep has the keyboard as it opens, and
 * Escape answers it. Busy, its buttons keep the keyboard (`aria-disabled`), so a failure leaves it
 * where it was.
 */
export function AskFirst({
  question,
  confirm,
  pending,
  failure,
  onKeep,
  onConfirm,
}: {
  question: string;
  /** What goes, for the button: "Remove Review kit". */
  confirm: string;
  pending: boolean;
  failure: ReactNode;
  onKeep: () => void;
  onConfirm: () => void;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  return (
    <fieldset
      className="connections-confirm plugins-confirm"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        if (!pending) onKeep();
      }}
    >
      <legend className="connections-sr">{confirm}?</legend>
      <p>{question}</p>
      <div className="connections-confirm-actions">
        <button
          ref={keep}
          type="button"
          className="settings-button"
          aria-disabled={pending}
          onClick={() => {
            if (!pending) onKeep();
          }}
        >
          Keep
        </button>
        <button
          type="button"
          className="settings-button danger"
          aria-disabled={pending}
          onClick={() => {
            if (!pending) onConfirm();
          }}
        >
          {pending && <LoaderCircle className="connections-spin" size={16} aria-hidden="true" />}
          {pending ? 'Removing…' : confirm}
        </button>
      </div>
      {failure !== null && (
        <p className="connections-error" role="alert">
          {failure}
        </p>
      )}
    </fieldset>
  );
}

/** Remove's button, which the keyboard goes back to once its question was answered Keep. */
export function useAskFirst() {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const was = useRef(false);
  const back = useEffectEvent(() => button.current?.focus());
  useEffect(() => {
    if (was.current && !asking) back();
    was.current = asking;
  }, [asking]);
  return { asking, setAsking, button };
}

// The text of a skill, a subagent or a command.

/** CodeMirror is loaded only once a text is opened. */
const CodeReader = lazy(() =>
  import('./CodeReader').then((module) => ({ default: module.CodeReader })),
);

/** A file's text, in the read-only view. */
export function FileText({ path, text }: { path: string; text: string }) {
  if (text.trim() === '') return <p className="plugins-quiet">{TEXT_EMPTY}</p>;
  return (
    <Suspense fallback={<TextLoading />}>
      <CodeReader path={path} text={text} />
    </Suspense>
  );
}

export function TextLoading() {
  return (
    <p className="plugins-quiet" role="status">
      <LoaderCircle className="connections-spin" size={14} aria-hidden="true" />
      {TEXT_LOADING}
    </p>
  );
}

/**
 * A row that opens on a text in place: its name and what it is for are one button, and the plugin
 * it came from (or anything else) sits at its right, apart from it.
 */
export function TextRow({
  name,
  description,
  marks,
  aside,
  onOpen,
  children,
}: {
  name: string;
  description: string;
  /** Small words beside its name. */
  marks?: ReactNode;
  aside?: ReactNode;
  /** The row was opened: whatever its text needs is asked for. */
  onOpen?: () => void;
  /** Drawn only while the row is open. */
  children: () => ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <li className="plugins-row" data-open={open || undefined}>
      <div className="plugins-row-line">
        <button
          type="button"
          className="plugins-row-open"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            if (!open) onOpen?.();
            setOpen(!open);
          }}
        >
          <ChevronRight className="plugins-row-chevron" size={14} aria-hidden="true" />
          <RowText name={name} description={description} marks={marks} />
        </button>
        {aside}
      </div>
      <div id={id} className="plugins-row-body" hidden={!open}>
        {open && children()}
      </div>
    </li>
  );
}

/** A row's name, small words beside it, and what it is for. */
export function RowText({
  name,
  description,
  marks,
}: {
  name: string;
  description: string;
  marks?: ReactNode;
}) {
  const said = describe(description);
  return (
    <span className="plugins-row-text">
      <span className="plugins-row-name">
        <code className="plugins-name">{oneLine(name)}</code>
        {marks}
      </span>
      {said !== '' && <span className="plugins-row-description">{said}</span>}
    </span>
  );
}

/** A skill only a person may run says so. */
export function PersonOnlyMark() {
  return (
    <span className="settings-chip" title={PERSON_ONLY_HINT}>
      {PERSON_ONLY}
      <span className="connections-sr">. {PERSON_ONLY_HINT}</span>
    </span>
  );
}

/** The plugin a row came from, as a link to its page. */
export function FromPlugin({ href, plugin }: { href: string; plugin: string }) {
  return (
    <a className="plugins-from" href={href}>
      <span className="connections-sr">From the plugin </span>
      {oneLine(plugin, 60)}
    </a>
  );
}

/** A plugin's MCP server: how it is reached, what it needs, and why it cannot be connected. */
export function ServerText({ server, state }: { server: McpPart; state?: ReactNode }) {
  const reach = serverReach(server);
  const needs = needsWords(server.needs);
  const why = serverWords(pluginServerState(server, null));
  return (
    <span className="plugins-row-text">
      <span className="plugins-row-name">
        <code className="plugins-name">{oneLine(server.name)}</code>
        {state}
      </span>
      {reach !== null && (
        <span className="plugins-row-description plugins-mono" title={reach}>
          {reach}
        </span>
      )}
      {needs !== null && <span className="plugins-row-description">{needs}</span>}
      {why !== null && <span className="plugins-row-description">{why}</span>}
    </span>
  );
}

/** A hook: when it would run, and what it would run. */
export function HookText({ hook }: { hook: HookPart }) {
  return (
    <span className="plugins-row-text">
      <span className="plugins-row-name">
        <code className="plugins-name">{hookTitle(hook)}</code>
      </span>
      {hook.command === undefined ? (
        <span className="plugins-row-description">{hookTypeWords(hook.type)}</span>
      ) : (
        <span className="plugins-row-command">{oneLine(hook.command, 600)}</span>
      )}
    </span>
  );
}

/**
 * Everything a plugin brings, in a section for each kind it brings any of, as its page and the
 * preview before an install both show it. A skill, a subagent and a command open on their text.
 */
export function PartSections({
  held,
  level,
  notes,
}: {
  held: PluginPartsHeld;
  /** The sections' heading level: 2 on a page, 3 in a dialog, which has its own title. */
  level: 2 | 3;
  /** A line under a section's heading, such as where its servers are connected. */
  notes?: Partial<Record<PluginPart, ReactNode>>;
}) {
  const id = useId();
  const Heading = level === 2 ? 'h2' : 'h3';
  return PLUGIN_PARTS.filter((part) => held[part].length > 0).map((part) => (
    <section key={part} className="connections-group" aria-labelledby={`${id}-${part}`}>
      <div className="connections-group-head">
        <Heading id={`${id}-${part}`} className="connections-group-label">
          {PART_WORDS[part].title} <span className="plugins-count">{held[part].length}</span>
        </Heading>
        {notes?.[part]}
      </div>
      <ul className="connections-list">
        <PartRows held={held} part={part} />
      </ul>
    </section>
  ));
}

function PartRows({ held, part }: { held: PluginPartsHeld; part: PluginPart }) {
  switch (part) {
    case 'skills':
    case 'agents':
    case 'commands':
      return <TextRows held={held} part={part} />;
    case 'mcpServers':
      return held.mcpServers.map((server, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two servers may share a name; the list is read once.
        <li key={at} className="plugins-row flat">
          <ServerText server={server} />
        </li>
      ));
    case 'hooks':
      return held.hooks.map((hook, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two hooks may be alike; the list is read once.
        <li key={at} className="plugins-row flat">
          <HookText hook={hook} />
        </li>
      ));
  }
}

function TextRows({ held, part }: { held: PluginPartsHeld; part: TextPart }) {
  const rows: ReadonlyArray<{
    name: string;
    description: string;
    path: string;
    text: string;
    personOnly?: boolean;
    model?: string;
  }> = held[part];
  return rows.map((row, at) => (
    <TextRow
      // biome-ignore lint/suspicious/noArrayIndexKey: two parts may share a name; the list is read once.
      key={at}
      name={row.name}
      description={row.description}
      marks={
        row.personOnly ? (
          <PersonOnlyMark />
        ) : row.model !== undefined ? (
          <span className="plugins-model">{oneLine(row.model, 40)}</span>
        ) : undefined
      }
    >
      {() => <FileText path={textPath(part, row)} text={row.text} />}
    </TextRow>
  ));
}
