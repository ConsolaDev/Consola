import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  LoaderCircle,
  RotateCw,
  TriangleAlert,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { hashOfConnectionPage } from '../domain/connectionsCatalogue';
import {
  gitHubLink,
  GIVEN_TO_AGENTS,
  GIVEN_TO_AGENTS_HINT,
  KEEP,
  messageForPluginFailure,
  needsWords,
  NOT_GIVEN,
  NOT_GIVEN_HINT,
  OPENS_GITHUB,
  PART_WORDS,
  PERSON_ONLY,
  PERSON_ONLY_HINT,
  PLUGINS_STALE,
  pointsAtGitHub,
  problemWords,
  REMOVING,
  serverReach,
  serverWords,
  showAllWords,
  shownWords,
  sourceFindings,
  sourceProblems,
  sourceWords,
  TEXT_EMPTY,
  TEXT_HOLDS_UNSEEN,
  TEXT_LOADING,
  TRY_AGAIN,
  tryAgainAtWords,
  TRYING_AGAIN,
  uncheckedWords,
} from '../domain/pluginMessages';
import type { MarkdownView } from '../domain/markdownView';
import { shownAtFirst, spanEnd } from '../domain/pluginGiven';
import type { LineSpan } from '../domain/pluginGiven';
import {
  describe,
  limitedUntil,
  oneLine,
  PLUGIN_PARTS,
  sourceUrl,
  textPath,
} from '../domain/plugins';
import { pluginServerState } from '../domain/pluginServers';
import { holdsDeceiving } from '../domain/unseen';
import type {
  GitHubStanding,
  McpPart,
  PluginFailure,
  PluginPart,
  PluginPartsHeld,
  PluginProblem,
  PluginSource,
} from '../domain/plugins';
import './ConnectionsPage.css';
import './McpConnections.css';
import './Plugins.css';
import './SettingsDialog.css';
import { Words } from './McpConnections';
import { StateDot } from './StateDot';

/*
 * The pieces Customize's plugin pages share, drawn with the connection pages' lists
 * (`ConnectionsPage.css`) and Settings' buttons and chips (`SettingsDialog.css`).
 */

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
      {/* A word joiner in a box that never wraps, so the mark never sits on a line of its own. */}
      <span className="plugins-link-mark">
        {'\u{2060}'}
        <ExternalLink size={12} aria-hidden="true" />
      </span>
      <span className="connections-sr">{OPENS_GITHUB}</span>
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
        {pending ? TRYING_AGAIN : TRY_AGAIN}
      </button>
    </p>
  );
}

/** Try again under what could not be read, its arrow turning while the read is on its way. */
export function ReadAgain({ onRetry }: { onRetry: () => Promise<void> }) {
  const [pending, setPending] = useState(false);
  return (
    <button
      type="button"
      className="item-button"
      aria-disabled={pending}
      onClick={() => {
        if (pending) return;
        setPending(true);
        void onRetry().then(() => setPending(false));
      }}
    >
      <RotateCw className={pending ? 'connections-spin' : undefined} size={14} aria-hidden="true" />
      {pending ? TRYING_AGAIN : TRY_AGAIN}
    </button>
  );
}

/**
 * Why a call came to nothing, with a link to Settings › Connections' GitHub page when that is what
 * would fix it. A dialog it sits in closes as the link is followed (`onLeave`), so Settings opens
 * over the page rather than under the dialog.
 */
export function FailureWords({
  failure,
  gitHub,
  onLeave,
}: {
  failure: PluginFailure;
  gitHub: GitHubStanding;
  onLeave?: () => void;
}) {
  const link = pointsAtGitHub(failure) ? gitHubLink(gitHub) : null;
  // A limit is said in the API's own words, which are text: no part of them is drawn as code.
  if (failure.kind === 'github-rate-limited') {
    const now = new Date();
    const until = limitedUntil(failure, now);
    return (
      <>
        {messageForPluginFailure(failure, gitHub)}
        {until !== null && ` ${tryAgainAtWords(until, now)}`}
      </>
    );
  }
  return (
    <>
      <Words text={messageForPluginFailure(failure, gitHub)} />
      {link !== null && (
        <>
          {' '}
          <a className="plugins-link" href={hashOfConnectionPage('github')} onClick={onLeave}>
            {link}
          </a>
        </>
      )}
    </>
  );
}

/**
 * Where a plugin's files are, as a link to its folder at its commit on GitHub: the commit it is
 * pinned to, which an install or an update approves. Under it, for files from another repository
 * than its source's, that the commit is the source's choice (`uncheckedCommit`).
 */
export function SourceLink({
  plugin,
}: {
  plugin: { repository: string; path: string; commit: string; uncheckedCommit: string | null };
}) {
  const unchecked = uncheckedWords(plugin.uncheckedCommit);
  return (
    <>
      <p className="plugins-source">
        <GitHubLink href={sourceUrl(plugin.repository, plugin.commit, plugin.path)}>
          {sourceWords(plugin)}
        </GitHubLink>
      </p>
      {unchecked !== null && <p className="plugins-unchecked">{unchecked}</p>}
    </>
  );
}

/**
 * Whether a limit for reading GitHub still holds after `failure`, so nothing that asks GitHub
 * again (Try again, Add, Refresh, Install, Update) is offered yet. The page draws itself again
 * as the limit resets.
 */
export function useLimited(failure: PluginFailure | null): boolean {
  const [, setResets] = useState(0);
  const until = limitedUntil(failure, new Date())?.getTime() ?? null;
  useEffect(() => {
    if (until === null) return;
    // A timer holds at most about 24 days; a later reset is read again then.
    const wait = Math.min(until - Date.now() + 250, 2_000_000_000);
    const timer = setTimeout(() => setResets((count) => count + 1), Math.max(wait, 0));
    return () => clearTimeout(timer);
  }, [until]);
  return until !== null;
}

/** What a list or a link says of itself, under when it was last read; `name` says which, beside others. */
export function SourceFindings({ source, name }: { source: PluginSource; name?: string }) {
  const { unread, problems } = sourceFindings(source);
  const named = (words: string) => (name === undefined ? words : `${oneLine(name)}: ${words}`);
  return (
    <>
      {unread !== null && <p className="plugins-finding">{named(unread)}</p>}
      <Problems title={named(sourceProblems(problems.length))} problems={problems} />
    </>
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
          {KEEP}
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
          {pending ? REMOVING : confirm}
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

/**
 * Hands the keyboard to `to` when what had it is gone: Try again, once what it asked for changed
 * (`kind`) what is shown.
 */
export function useKeyboardKept(kind: string, to: () => HTMLElement | null | undefined): void {
  const last = useRef(kind);
  const hand = useEffectEvent(() => to()?.focus({ preventScroll: true }));
  useEffect(() => {
    if (last.current === kind) return;
    last.current = kind;
    if (document.activeElement === null || document.activeElement === document.body) hand();
  }, [kind]);
}

/** What a plugin brings, on its way, in the shape of a heading over its skills. */
export function PartsLoading() {
  return (
    <div className="plugins-reading" aria-hidden="true">
      <span className="item-bone" />
      {[0, 1].map((at) => (
        <div key={at} className="plugins-reading-part">
          <span className="item-bone" />
          <span className="item-bone" />
        </div>
      ))}
    </div>
  );
}

// The text of a skill, or of any file of a plugin.

/** CodeMirror is loaded only once a text is opened. */
const CodeReader = lazy(() =>
  import('./CodeReader').then((module) => ({ default: module.CodeReader })),
);

/**
 * A file's text, in the read-only view, which marks every character a person cannot see; one that
 * holds tag characters or bidirectional controls, which can make it read other than it does, says
 * so over it, whether or not the part drawn does. A long text is drawn from its start until the
 * person asks for all of it, and never cut before the lines that changed. A preview's opens in
 * Source (`startIn`).
 */
export function FileText({
  path,
  text,
  startIn,
  side,
  changed,
}: {
  path: string;
  text: string;
  startIn?: MarkdownView;
  /** Which of two texts it is, "Before" or "After". */
  side?: string;
  /** The lines that differ from the other text. */
  changed?: LineSpan;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  // All of it drawn, Show all is gone: the keyboard goes to the text.
  useEffect(() => {
    if (all) box.current?.querySelector<HTMLElement>('.cm-content')?.focus();
  }, [all]);
  if (/^[ \t\r\n]*$/.test(text)) {
    return (
      <p className="plugins-quiet">{side === undefined ? TEXT_EMPTY : `${side}: ${TEXT_EMPTY}`}</p>
    );
  }
  const start = shownAtFirst(text, changed === undefined ? 0 : spanEnd(text, changed));
  const shown = all ? text : start;
  return (
    <div ref={box} className="plugins-text">
      {holdsDeceiving(text) && (
        <p className="plugins-unseen">
          <TriangleAlert size={14} aria-hidden="true" />
          {TEXT_HOLDS_UNSEEN}
        </p>
      )}
      <Suspense fallback={<TextLoading />}>
        <CodeReader path={path} text={shown} startIn={startIn} side={side} changed={changed} />
      </Suspense>
      {shown.length < text.length && (
        <p className="plugins-cut">
          <span>{shownWords(shown.length, text.length)}</span>
          <button type="button" className="settings-button" onClick={() => setAll(true)}>
            {showAllWords(text.length)}
          </button>
        </p>
      )}
    </div>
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

/**
 * Whether a skill is given to agents, or only a person can run it; `withheld`, agents are given
 * nothing of its plugin, whatever the skill says.
 */
export function SkillMark({
  personOnly,
  withheld = false,
}: {
  personOnly: boolean;
  withheld?: boolean;
}) {
  const [said, hint] = personOnly
    ? [PERSON_ONLY, PERSON_ONLY_HINT]
    : withheld
      ? [NOT_GIVEN, NOT_GIVEN_HINT]
      : [GIVEN_TO_AGENTS, GIVEN_TO_AGENTS_HINT];
  const given = !personOnly && !withheld;
  return (
    <span title={hint}>
      <StateDot tone={given ? 'good' : 'quiet'}>
        {said}
        <span className="connections-sr">. {hint}</span>
      </StateDot>
    </span>
  );
}

/**
 * The plugin a row came from, as a link to its page: at a row's right, or `inline` in a line of
 * words that says "From" itself.
 */
export function FromPlugin({
  href,
  plugin,
  inline = false,
}: {
  href: string;
  plugin: string;
  inline?: boolean;
}) {
  return (
    <a className={inline ? 'plugins-from inline' : 'plugins-from'} href={href}>
      <span className="connections-sr">{inline ? 'the plugin ' : 'From the plugin '}</span>
      {oneLine(plugin, 60)}
    </a>
  );
}

/** A plugin's MCP server: how it is reached, what it needs, and why it cannot be connected. */
export function ServerText({
  server,
  state,
}: {
  server: McpPart;
  /** Beside its name: where it stands, or the link to it on the MCPs page. */
  state?: ReactNode;
}) {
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

/**
 * The skills and MCP servers a plugin brings, in a section for each it brings any of, as its page and
 * the preview before an install both show it. A skill opens on its text.
 */
export function PartSections({
  held,
  level,
  notes,
  startIn,
  withheld,
  plain,
  beside,
}: {
  held: PluginPartsHeld;
  /** The sections' heading level: 2 on a page, 3 in a dialog, which has its own title. */
  level: 2 | 3;
  /** A line under a section's heading, such as where its servers are connected. */
  notes?: Partial<Record<PluginPart, ReactNode>>;
  /** The view a text opens in, for a preview: Source. */
  startIn?: MarkdownView;
  /** Agents are given nothing of the plugin, so none of its skills says they are. */
  withheld?: boolean;
  /** The plugin is not installed, so a skill says only that it is a person's alone. */
  plain?: boolean;
  /** What stands beside an MCP server's name, such as the link that opens it on the MCPs page. */
  beside?: (server: McpPart) => ReactNode;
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
      <ul className="plugins-rows">
        <PartRows
          held={held}
          part={part}
          startIn={startIn}
          withheld={withheld}
          plain={plain}
          beside={beside}
        />
      </ul>
    </section>
  ));
}

function PartRows({
  held,
  part,
  startIn,
  withheld,
  plain,
  beside,
}: {
  held: PluginPartsHeld;
  part: PluginPart;
  startIn?: MarkdownView;
  withheld?: boolean;
  plain?: boolean;
  beside?: (server: McpPart) => ReactNode;
}) {
  switch (part) {
    case 'skills':
      return <SkillRows held={held} startIn={startIn} withheld={withheld} plain={plain} />;
    case 'mcpServers':
      return held.mcpServers.map((server, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two servers may share a name; the list is read once.
        <li key={at} className="plugins-row flat">
          <ServerText server={server} state={beside?.(server)} />
        </li>
      ));
  }
}

function SkillRows({
  held,
  startIn,
  withheld,
  plain = false,
}: {
  held: PluginPartsHeld;
  startIn?: MarkdownView;
  withheld?: boolean;
  plain?: boolean;
}) {
  return held.skills.map((skill, at) => (
    <TextRow
      // biome-ignore lint/suspicious/noArrayIndexKey: two skills may share a name; the list is read once.
      key={at}
      name={skill.name}
      description={skill.description}
      marks={
        plain && !skill.personOnly ? null : (
          <SkillMark personOnly={skill.personOnly} withheld={withheld} />
        )
      }
    >
      {() => <FileText path={textPath(skill)} text={skill.text} startIn={startIn} />}
    </TextRow>
  ));
}
