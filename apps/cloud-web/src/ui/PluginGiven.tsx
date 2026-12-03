import { ChevronRight, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  changedLines,
  charactersOf,
  FILES_LISTED_OPEN,
  fileChanges,
  givenFiles,
  givenGroups,
  openAtFirst,
} from '../domain/pluginGiven';
import type { FileChanges } from '../domain/pluginGiven';
import {
  AFTER,
  ALL_AS_NEW,
  BEFORE,
  CHANGE_WORDS,
  changedLinesWords,
  changedPart,
  factChanges,
  FILES_CHANGE_WORDS,
  filesWords,
  GIVEN_TITLE,
  givenWords,
  movesWords,
  NEW_FILE,
  NO_CHANGES,
  otherChangesWords,
  PARTS_CHANGE_TITLE,
  SHARED_HINT,
  SHARED_TITLE,
  skillChange,
  skillNotes,
  textWords,
} from '../domain/pluginMessages';
import type { BeforeAfter } from '../domain/pluginMessages';
import { describe, isUsedPart, oneLine } from '../domain/plugins';
import type {
  CarriedFile,
  CarriedSkill,
  PluginUpdatePreview,
  PreviewedPlugin,
} from '../domain/plugins';
import type { UpdateStanding } from '../domain/pluginUpdate';
import { Words } from './McpConnections';
import { FileText } from './PluginParts';

/*
 * Everything agents would get of a plugin, before anyone approves it (CON-268), and what an update
 * changes of it: every file the API lists, each readable here, and nothing the API does not list.
 */

/** The longest path a plugin's file has, which a row shows whole: a cut path could hide its end. */
const PATH_SHOWN_MAX = 400;

/**
 * How the files start: each group open on its list when there are few (`listed`), all folded, as
 * where what changed is listed first, or every file open, as one nothing is known to compare with.
 */
export type GivenOpen = 'listed' | 'folded' | 'new';

/** What agents get of a plugin: how much, then each skill's files and the shared ones. */
export function Given({
  plugin,
  level,
  startsOpen,
}: {
  plugin: Pick<PreviewedPlugin, 'carried' | 'mcpServers' | 'counts' | 'unused'>;
  level: 3 | 4;
  startsOpen: GivenOpen;
}) {
  const Heading = level === 3 ? 'h3' : 'h4';
  const id = useId();
  const { carried } = plugin;
  const refused = carried.refused !== null;
  const asNew = startsOpen === 'new';
  const open =
    asNew || (startsOpen === 'listed' && givenFiles(carried).length <= FILES_LISTED_OPEN);
  return (
    <section className="connections-group" aria-labelledby={id}>
      <div className="connections-group-head stacked">
        <Heading id={id} className="connections-group-label">
          {GIVEN_TITLE}
        </Heading>
        <p className={refused ? 'plugins-unseen' : 'connections-group-purpose'}>
          {refused && <TriangleAlert size={14} aria-hidden="true" />}
          <span>{givenWords(plugin)}</span>
        </p>
      </div>
      {givenGroups(carried).map((group, at) => (
        <Group
          // biome-ignore lint/suspicious/noArrayIndexKey: two skills may share a name; the list is read once.
          key={at}
          skill={group.skill}
          files={group.files}
          characters={group.characters}
          startsOpen={open}
          asNew={asNew}
        />
      ))}
    </section>
  );
}

/** A skill's files, or the shared ones, under what agents read of the skill. */
function Group({
  skill,
  files,
  characters,
  startsOpen,
  asNew,
}: {
  skill: CarriedSkill | null;
  files: readonly CarriedFile[];
  characters: number;
  startsOpen: boolean;
  /** Each file is marked new, and open. */
  asNew: boolean;
}) {
  const said = skill === null ? SHARED_HINT : describe(skill.description);
  return (
    <details className="plugins-group" open={startsOpen}>
      <summary>
        <ChevronRight className="plugins-row-chevron" size={14} aria-hidden="true" />
        <span className="plugins-row-text">
          <span className="plugins-row-name">
            {skill === null ? (
              <span className="plugins-group-title">{SHARED_TITLE}</span>
            ) : (
              <code className="plugins-name">{oneLine(skill.name)}</code>
            )}
            <span className="plugins-model">{filesWords(files.length, characters)}</span>
          </span>
          {said !== '' && <span className="plugins-row-description">{said}</span>}
          {skill !== null &&
            skillNotes(skill).map((note) => (
              <span key={note} className="plugins-row-description">
                {note}
              </span>
            ))}
        </span>
      </summary>
      <ul className="plugins-files">
        {files.map((file) => (
          <FileRow
            key={file.path}
            path={file.path}
            characters={file.characters}
            startsOpen={asNew}
            mark={asNew ? <span className="settings-chip plugins-given">{NEW_FILE}</span> : null}
          >
            {() => (
              <WhenNear>
                {() => <FileText path={file.path} text={file.text} startIn="source" />}
              </WhenNear>
            )}
          </FileRow>
        ))}
      </ul>
    </details>
  );
}

/** A file by its whole path and how much it holds, which opens on what `children` draws. */
function FileRow({
  path,
  characters,
  startsOpen = false,
  mark = null,
  children,
}: {
  path: string;
  characters: number;
  startsOpen?: boolean;
  /** A small word beside its path. */
  mark?: ReactNode;
  children: () => ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(startsOpen);
  return (
    <li className="plugins-row" data-open={open || undefined}>
      <div className="plugins-row-line">
        <button
          type="button"
          className="plugins-row-open plugins-file"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <ChevronRight className="plugins-row-chevron" size={14} aria-hidden="true" />
          <code className="plugins-file-path">{oneLine(path, PATH_SHOWN_MAX)}</code>
          {mark}
          <span className="plugins-model">{textWords(characters)}</span>
        </button>
      </div>
      <div id={id} className="plugins-row-body" hidden={!open}>
        {open && children()}
      </div>
    </li>
  );
}

/**
 * Draws a text once it comes near what is on screen, keeping room for it until then: a plugin of
 * hundreds of files, all open, loads no more of them at once than a person can read.
 */
function WhenNear({ children }: { children: () => ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !box.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [near]);
  return near ? children() : <div ref={box} className="plugins-later" />;
}

// What an update changes.

/**
 * What an update changes, first and open: what names and describes the plugin, its skills, and
 * every file agents get that is changed, added or removed, with the old text beside the new. Then
 * the skills and MCP servers it holds, and in one line that its other parts change. How it stands against what was approved (`standing`) is decided for the
 * whole dialog: one that cannot be compared says why, and its files are listed below as new.
 */
export function Changes({
  preview,
  standing,
  gives,
}: {
  preview: PluginUpdatePreview;
  standing: UpdateStanding;
  /** Whether agents get something of it, or did: only then is what can't be compared a warning. */
  gives: boolean;
}) {
  const [plugin] = preview.plugins;
  const { carried } = preview.changes;
  const id = useId();
  if (plugin === undefined) return null;
  const files = fileChanges(carried.files, plugin.carried);
  return (
    <section className="plugins-changes" aria-labelledby={id}>
      <h3 id={id} className="plugins-subhead">
        {movesWords(preview.from, preview.to)}
      </h3>
      {standing.kind === 'new' &&
        standing.reasons.map((reason) => (
          <p key={reason} className={gives ? 'plugins-unseen' : 'plugins-quiet'}>
            {gives && <TriangleAlert size={14} aria-hidden="true" />}
            <span>{reason}</span>
          </p>
        ))}
      {standing.kind === 'new' && givenFiles(plugin.carried).length > 0 && (
        <p className="plugins-quiet">{ALL_AS_NEW}</p>
      )}
      {standing.kind === 'same' && <p className="plugins-quiet">{NO_CHANGES}</p>}
      <BeforeAfterList changes={factChanges(carried.facts)} />
      {carried.skills.map((each) => {
        const change = skillChange(each);
        return (
          change !== null && (
            <div key={each.path} className="plugins-skill-change">
              <p className="plugins-skill-change-name">
                Skill <code className="plugins-name">{change.name}</code>
                <span className="plugins-model">{change.what}</span>
              </p>
              <BeforeAfterList changes={change.changes} />
            </div>
          )
        );
      })}
      {files !== null && (
        <ChangedFiles
          files={
            // As new, no file is told apart as changed or added: only those that go are listed.
            standing.kind === 'new' ? { changed: [], added: [], removed: files.removed } : files
          }
        />
      )}
      <ChangedParts preview={preview} />
    </section>
  );
}

/** Each thing before and after, both written out: a colour is never all that tells them apart. */
function BeforeAfterList({ changes }: { changes: readonly BeforeAfter[] }) {
  if (changes.length === 0) return null;
  return (
    <dl className="plugins-facts-changed">
      {changes.map(({ label, before, after }) => (
        <div key={label}>
          <dt>{label}</dt>
          {before !== null && (
            <dd data-side="before">
              <span className="plugins-side">{BEFORE}</span>
              <span>{before}</span>
            </dd>
          )}
          {after !== null && (
            <dd data-side="after">
              <span className="plugins-side">{AFTER}</span>
              <span>{after}</span>
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

function ChangedFiles({ files }: { files: FileChanges<CarriedFile> }) {
  const rows: Array<{ kind: keyof FileChanges<CarriedFile>; rows: FileChangeRow[] }> = [
    {
      kind: 'changed',
      rows: files.changed.map(({ path, before, after }) => ({
        path,
        characters: after.characters,
        drawn: before.characters + after.characters,
        body: () => <Compare path={path} before={before.text} after={after.text} />,
      })),
    },
    { kind: 'added', rows: files.added.map((file) => whole(file, AFTER)) },
    { kind: 'removed', rows: files.removed.map((file) => whole(file, BEFORE)) },
  ];
  // The first few start open, whichever list they are in, and the rest are a press away.
  let left = openAtFirst(rows.flatMap((list) => list.rows.map((row) => row.drawn)));
  return rows
    .filter((list) => list.rows.length > 0)
    .map(({ kind, rows: listed }) => {
      const open = Math.min(left, listed.length);
      left -= open;
      return (
        <div key={kind} className="plugins-change-files" data-kind={kind}>
          <h4 className="plugins-change-kind">
            {FILES_CHANGE_WORDS[kind](listed.length)}
            <span className="plugins-model">{textWords(charactersOf(listed))}</span>
          </h4>
          <ul className="plugins-files">
            {listed.map((row, at) => (
              <FileRow
                key={row.path}
                path={row.path}
                characters={row.characters}
                startsOpen={at < open}
              >
                {row.body}
              </FileRow>
            ))}
          </ul>
        </div>
      );
    });
}

type FileChangeRow = {
  path: string;
  characters: number;
  /** How much text it draws, open. */
  drawn: number;
  body: () => ReactNode;
};

function whole(file: CarriedFile, side: string): FileChangeRow {
  return {
    path: file.path,
    characters: file.characters,
    drawn: file.characters,
    body: () => <FileText path={file.path} text={file.text} startIn="source" side={side} />,
  };
}

/** A file's old text beside its new one (above it in a narrow window), the lines that differ marked. */
function Compare({ path, before, after }: { path: string; before: string; after: string }) {
  const spans = changedLines(before, after);
  return (
    <div className="plugins-compare">
      <p className="plugins-quiet">{changedLinesWords(before, after)}</p>
      <div className="plugins-compare-before">
        <FileText path={path} text={before} startIn="source" side={BEFORE} changed={spans.before} />
      </div>
      <div className="plugins-compare-after">
        <FileText path={path} text={after} startIn="source" side={AFTER} changed={spans.after} />
      </div>
    </div>
  );
}

/**
 * The skills and MCP servers an update adds, removes and changes in the plugin, agents' or not, then
 * which of its other parts change.
 */
function ChangedParts({ preview }: { preview: PluginUpdatePreview }) {
  const { changes } = preview;
  const kinds = (['added', 'removed', 'changed'] as const).flatMap((kind) => {
    const parts = changes[kind].filter(isUsedPart);
    return parts.length > 0 ? [{ kind, parts }] : [];
  });
  const others = otherChangesWords(changes);
  return (
    <>
      {kinds.length > 0 && (
        <div className="plugins-change-parts">
          <h4 className="plugins-subhead">{PARTS_CHANGE_TITLE}</h4>
          {kinds.map(({ kind, parts }) => (
            <div key={kind} className="plugins-change" data-kind={kind}>
              <span className="plugins-change-kind">{CHANGE_WORDS[kind]}</span>
              <ul>
                {parts.map((part, at) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: two skills may share a name; the list is read once.
                  <li key={at}>
                    <Words text={changedPart(part)} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {others !== null && <p className="plugins-quiet">{others}</p>}
    </>
  );
}
