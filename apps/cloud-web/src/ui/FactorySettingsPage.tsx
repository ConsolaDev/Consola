import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  checkFactoryAlias,
  checkFactoryName,
  FACTORY_ALIAS_MAX,
  FACTORY_NAME_MAX,
  isMove,
  owningTeam,
} from '../domain/factories';
import type { Factory, FactoryChange } from '../domain/factories';
import {
  ALIAS_HINT,
  MOVE_HINT,
  messagesForFactoryChange,
  messagesForFactoryProblems,
  moveQuestion,
  NO_OTHER_TEAM,
  OPEN_DEFINITION,
  RENAME_OVER_EDITS,
  teamLabel,
} from '../domain/factoryMessages';
import type { FactoryFormMessages } from '../domain/factoryMessages';
import { hashOfFactoryPage } from '../domain/factoryNav';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { factoriesService } from '../services/factories';
import { useHasUnsavedEdits } from './factoryDrafts';
import { FactoryMcpSection } from './FactoryMcpSection';
import { FactorySlackSection } from './FactorySlackSection';
import { SourceChoice } from './SourceChoice';

/**
 * A factory's Settings (`#/factories/<id>/settings`): Name and Alias, each renamed in place;
 * Team, given to another of the teams the API lists for the person by Move, which asks first,
 * since it changes who sees the factory; and Files, where they come from, shown and not
 * changeable yet. Whoever sees a factory may rename and move it, so there is no `canManage` to
 * read.
 *
 * A name and an alias are what the factory's `factory.yml` says, so a rename is saved as the
 * factory's next version, `factory.yml` renamed, by the person: refused while the latest files
 * have problems, which the definition shows. Every change reads the list again (`onChanged`), so
 * the panel and this page show what the API holds. Under it, the factory's Slack app
 * (`FactorySlackSection`), which only owners and admins set up, and its MCP servers
 * (`FactoryMcpSection`), with what its agents' files ask of them.
 */
export function FactorySettingsPage({
  factory,
  teams,
  workspace,
  onChanged,
}: {
  factory: Factory;
  teams: Team[];
  workspace: MyWorkspace;
  onChanged: () => Promise<void>;
}) {
  return (
    <>
      <section className="group" aria-labelledby="factory-settings-label">
        <h2 id="factory-settings-label" className="group-label">
          Settings
        </h2>
        <div className="group-box factory-settings">
          <IdentitySetting
            key={`name:${factory.name}`}
            field="name"
            factory={factory}
            workspace={workspace}
            onChanged={onChanged}
          />
          <IdentitySetting
            key={`alias:${factory.alias}`}
            field="alias"
            factory={factory}
            workspace={workspace}
            onChanged={onChanged}
          />
          <TeamSetting
            key={factory.teamId}
            factory={factory}
            teams={teams}
            workspace={workspace}
            onChanged={onChanged}
          />
          <div className="factory-setting">
            <SourceChoice chosen={factory.source.kind} readOnly />
          </div>
        </div>
      </section>
      <FactorySlackSection key={factory.id} factory={factory} workspace={workspace} />
      <FactoryMcpSection key={`mcp-${factory.id}`} factory={factory} workspace={workspace} />
    </>
  );
}

/** What a refused rename says, and whether it waits on the definition (`invalid-files`). */
type Refused = { messages: FactoryFormMessages; definition: boolean };

/**
 * The factory's name or its alias, renamed in place: sent alone (`PATCH`), which the API saves
 * as the next version with `factory.yml` renamed. While the definition has unsaved changes in this
 * tab, a changed field says they stay, to be brought in over the rename before they are saved.
 */
function IdentitySetting({
  field,
  factory,
  workspace,
  onChanged,
}: {
  field: 'name' | 'alias';
  factory: Factory;
  workspace: MyWorkspace;
  onChanged: () => Promise<void>;
}) {
  const id = useId();
  const saved = factory[field];
  const [value, setValue] = useState(saved);
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const hasEdits = useHasUnsavedEdits(workspace.id, factory.id);
  const unchanged = value.trim() === saved;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = field === 'name' ? checkFactoryName(value) : checkFactoryAlias(value);
    if (!checked.ok) {
      setRefused({ messages: messagesForFactoryProblems(checked.problems), definition: false });
      return;
    }
    const next = 'name' in checked ? checked.name : checked.alias;
    if (next === saved) return;
    setPending(true);
    setRefused(null);
    const answer: FactoryChange = await factoriesService.renameFactory(
      workspace,
      factory.id,
      field === 'name' ? { name: next } : { alias: next },
    );
    if (answer.kind === 'changed') {
      // The list read again names the factory anew, which starts this field again.
      await onChanged();
      setPending(false);
      return;
    }
    setPending(false);
    setRefused({
      messages: messagesForFactoryChange(answer, field),
      definition: answer.kind === 'invalid-files',
    });
    // Gone, or saved meanwhile: the list read again says so, and holds its latest version.
    if (answer.kind === 'factory-not-found' || answer.kind === 'version-moved') await onChanged();
  }

  const said = refused?.messages;
  const message = said && (said[field] ?? said.form ?? said.name ?? said.alias ?? said.team);
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const noteId = `${id}-note`;
  const noted = hasEdits && !unchanged;
  const describedBy =
    [field === 'alias' && hintId, noted && noteId, message && errorId].filter(Boolean).join(' ') ||
    undefined;

  return (
    <form className="factory-setting" noValidate onSubmit={(event) => void submit(event)}>
      <label className="label" htmlFor={`${id}-${field}`}>
        {field === 'name' ? 'Name' : 'Alias'}
      </label>
      <div className="factory-setting-row">
        <input
          id={`${id}-${field}`}
          className={`input factory-setting-input${field === 'alias' ? ' factory-setting-alias' : ''}`}
          value={value}
          maxLength={(field === 'name' ? FACTORY_NAME_MAX : FACTORY_ALIAS_MAX) * 2}
          autoComplete="off"
          autoCapitalize={field === 'alias' ? 'none' : undefined}
          spellCheck={field === 'alias' ? false : undefined}
          aria-invalid={message ? true : undefined}
          aria-describedby={describedBy}
          disabled={pending}
          onChange={(event) => {
            const typed = event.target.value;
            setValue(field === 'alias' ? typed.toLowerCase() : typed);
            setRefused(null);
          }}
        />
        <button type="submit" className="button" disabled={pending || unchanged}>
          {pending ? 'Saving…' : 'Save'}
        </button>
      </div>
      {field === 'alias' && (
        <p id={hintId} className="hint">
          {ALIAS_HINT}
        </p>
      )}
      {noted && (
        <p id={noteId} className="hint">
          {RENAME_OVER_EDITS}
        </p>
      )}
      {message && (
        <p id={errorId} className="error" role="alert">
          {message}
          {refused?.definition && (
            <>
              {' '}
              <a
                className="factory-setting-link"
                href={hashOfFactoryPage(factory.id, 'definition')}
              >
                {OPEN_DEFINITION}
              </a>
            </>
          )}
        </p>
      )}
    </form>
  );
}

/**
 * The team that owns the factory, given to another of the person's teams by Move, which asks
 * first, in place: the move changes who sees the factory.
 */
function TeamSetting({
  factory,
  teams,
  workspace,
  onChanged,
}: {
  factory: Factory;
  teams: Team[];
  workspace: MyWorkspace;
  onChanged: () => Promise<void>;
}) {
  const id = useId();
  const [wanted, setWanted] = useState(factory.teamId);
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const [messages, setMessages] = useState<FactoryFormMessages>({});
  const owner = owningTeam(factory, teams);
  const others = teams.filter((team) => team.id !== factory.teamId);
  // A team the API no longer lists for the person (the list was read again) is no move.
  const teamId = isMove(factory, wanted, teams) ? wanted : factory.teamId;
  const target = others.find((team) => team.id === teamId);
  const keepButton = useRef<HTMLButtonElement>(null);
  const moveButton = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  // Asking puts the keyboard on Keep; answering Keep puts it back on Move.
  useEffect(() => {
    if (asking) keepButton.current?.focus();
    else if (wasAsking.current) moveButton.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  async function move() {
    if (!target) return;
    setPending(true);
    setMessages({});
    const answer = await factoriesService.moveFactory(workspace, factory.id, target.id);
    if (answer.kind === 'changed') {
      // The list read again names the factory's new team, which starts this field again.
      await onChanged();
      setPending(false);
      setAsking(false);
      return;
    }
    setPending(false);
    setAsking(false);
    setMessages(messagesForFactoryChange(answer));
    if (answer.kind === 'team-not-found' || answer.kind === 'factory-not-found') {
      await onChanged();
    }
  }

  const message = messages.team ?? messages.name ?? messages.form;

  return (
    <form
      className="factory-setting"
      noValidate
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (target) setAsking(true);
      }}
    >
      <label className="label" htmlFor={`${id}-team`}>
        Team
      </label>
      <div className="factory-setting-row">
        <select
          id={`${id}-team`}
          className="input select factory-setting-input"
          value={teamId}
          aria-invalid={message ? true : undefined}
          aria-describedby={[`${id}-team-hint`, message && `${id}-team-error`]
            .filter(Boolean)
            .join(' ')}
          disabled={pending || asking || others.length === 0}
          onChange={(event) => {
            setWanted(event.target.value);
            setMessages({});
          }}
        >
          {/* The team that owns it, even one the person's list does not hold yet. */}
          <option value={factory.teamId}>{teamLabel(owner)}</option>
          {others.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name}
            </option>
          ))}
        </select>
        <button
          ref={moveButton}
          type="submit"
          className="button"
          disabled={pending || asking || !target}
        >
          Move
        </button>
      </div>
      <p id={`${id}-team-hint`} className="hint">
        {others.length === 0 ? NO_OTHER_TEAM : MOVE_HINT}
      </p>
      {asking && target && (
        <fieldset
          className="factory-confirm"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            if (!pending) setAsking(false);
          }}
        >
          <legend className="sr-only">Move {factory.name}?</legend>
          <p>{moveQuestion(factory.name, teamLabel(owner), target.name)}</p>
          <div className="actions">
            <button
              ref={keepButton}
              type="button"
              className="button"
              disabled={pending}
              onClick={() => setAsking(false)}
            >
              Keep
            </button>
            <button
              type="button"
              className="button primary"
              disabled={pending}
              onClick={() => void move()}
            >
              {pending ? 'Moving…' : `Move to ${target.name}`}
            </button>
          </div>
        </fieldset>
      )}
      {message && (
        <p id={`${id}-team-error`} className="error" role="alert">
          {message}
        </p>
      )}
    </form>
  );
}
