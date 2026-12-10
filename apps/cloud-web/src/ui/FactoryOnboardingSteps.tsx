import { Check, Search } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  ALIAS_HINT,
  messagesForFactoryProblems,
  NO_TEAMS_TO_OWN,
  TEAM_HINT,
} from '../domain/factoryMessages';
import type { FactoryFormMessages } from '../domain/factoryMessages';
import type { Origin } from '../domain/factoryOnboarding';
import {
  ALIAS_LABEL,
  ALIAS_PLACEHOLDER,
  CHOOSE_TEAM,
  COMING_SOON,
  DESCRIBED_WORDS,
  DETAILS_LEDE,
  DETAILS_TITLE,
  GOAL_FIRST_LEDE,
  GOAL_FIRST_TITLE,
  GOAL_LEDE,
  GOAL_LIST_LABEL,
  GOAL_SEARCH_LABEL,
  GOAL_SEARCH_PLACEHOLDER,
  GOAL_TITLE,
  HOW_FACTORIES_WORK,
  INLINE_FACTORY_NAME_LABEL,
  inlineTeamNote,
  INTRO_SLIDES,
  NAME_LABEL,
  NAME_PLACEHOLDER,
  noGoalMatches,
  ownedByWords,
  PRIMER_POINTS,
  TEAM_LABEL,
  TEMPLATES_LOADING_WORDS,
  templatesUnreadWords,
} from '../domain/factoryOnboardingMessages';
import {
  goalIdOf,
  goalOptions,
  isListKey,
  movedTo,
  shownGoal,
} from '../domain/factoryOnboardingView';
import type { GoalOption } from '../domain/factoryOnboardingView';
import type { NewFactoryProblem, TemplatesAnswer } from '../domain/factories';
import type { Team } from '../domain/teams';
import { StepHeading, TemplateTile } from './FactoryOnboardingParts';
import { TryAgain } from './ConnectionParts';

/*
 * New factory's steps before anything is made: the intro on a first factory, what it should do,
 * and its name and team. They hold no state of the factory's own: the dialog keeps the draft and
 * hands each step what it shows and what to do with a change.
 */

/** One of the intro's slides, its words; the preview beside it draws it. */
export function IntroStep({ headingId, slide }: { headingId: string; slide: number }) {
  const words = INTRO_SLIDES[slide] ?? INTRO_SLIDES[0];
  return (
    <div key={words.id} className="fo-slide">
      <StepHeading id={headingId} title={words.title}>
        {words.lede}
      </StepHeading>
      <div className="fo-dots" aria-hidden="true">
        {INTRO_SLIDES.map((each, index) => (
          <span key={each.id} data-on={index === slide ? '' : undefined} />
        ))}
      </div>
    </div>
  );
}

type OriginOption = Extract<GoalOption, { kind: 'origin' }>;

/**
 * What the factory should do: a search over a listbox of origins, Start from scratch first, then
 * the API's templates, then the origin that comes later. The keyboard stays in the search: the
 * arrows, Home and End move the choice, and Enter goes on with it. A search that hides the choice
 * moves it to the first row it shows (`shownGoal`), so the picture always shows what Enter takes.
 */
export type InlineGoalDetails = {
  name: string;
  teamName: string | null;
  problems: readonly NewFactoryProblem[] | null;
  apiWords: FactoryFormMessages | null;
  onName: (name: string) => void;
};

export function GoalStep({
  headingId,
  templates,
  chosen,
  query,
  words,
  firstWorkspace = false,
  inlineDetails = null,
  showPrimer = false,
  onChoose,
  onQuery,
  onRetry,
}: {
  headingId: string;
  templates: TemplatesAnswer | null;
  chosen: Origin | null;
  /** The search, which the dialog keeps: with no row shown, nothing goes on. */
  query: string;
  /** Why the step cannot be left yet, once the person tried. */
  words: string | null;
  /** True during first-run full-canvas workspace onboarding. */
  firstWorkspace?: boolean;
  /** When present, renders the factory name input inline under the templates list. */
  inlineDetails?: InlineGoalDetails | null;
  /** Shows the concise 3-point primer under the templates list. */
  showPrimer?: boolean;
  onChoose: (origin: Origin) => void;
  onQuery: (query: string) => void;
  onRetry: () => Promise<void>;
}) {
  const listId = useId();
  const inlineNameId = useId();
  const search = useRef<HTMLInputElement>(null);
  const inlineNameInput = useRef<HTMLInputElement>(null);
  const [retrying, setRetrying] = useState(false);
  const listed = templates?.kind === 'listed' ? templates.templates : [];
  const options = goalOptions(listed, query, DESCRIBED_WORDS);
  const chosenId = goalIdOf(chosen);
  const shown = shownGoal(options, chosenId);
  const shownId = shown?.id ?? null;
  const optionId = (id: string) => `${listId}-${id}`;

  const inlineMessages: FactoryFormMessages =
    inlineDetails == null
      ? {}
      : inlineDetails.problems
        ? { ...messagesForFactoryProblems(inlineDetails.problems), ...inlineDetails.apiWords }
        : { ...inlineDetails.apiWords };
  const inlineNameError =
    inlineMessages.name ??
    inlineMessages.alias ??
    inlineMessages.team ??
    inlineMessages.form ??
    null;

  useEffect(() => search.current?.focus(), []);

  useEffect(() => {
    if (inlineNameError) inlineNameInput.current?.focus();
  }, [inlineNameError]);

  // The choice follows the row shown, as the search or the templates' arrival hides it.
  const shownOrigin = shown?.origin ?? null;
  useEffect(() => {
    if (shownOrigin !== null && shownId !== chosenId) onChoose(shownOrigin);
  }, [shownOrigin, shownId, chosenId, onChoose]);

  useEffect(() => {
    if (shownId) {
      document.getElementById(`${listId}-${shownId}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [listId, shownId]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!isListKey(event.key)) return;
    event.preventDefault();
    const to = movedTo(options, shownId, event.key);
    if (to) onChoose(to.origin);
  }

  const row = (option: OriginOption) => {
    const selected = option.id === shownId;
    const props = {
      id: optionId(option.id),
      role: 'option',
      'aria-selected': selected,
      'data-selected': selected || undefined,
      // The search keeps the keyboard through a click.
      onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
      onClick: () => onChoose(option.origin),
    } as const;
    return (
      <div key={option.id} {...props} className="fo-goal">
        <TemplateTile id={option.id} size={28} />
        <span className="fo-goal-text">
          <span className="fo-goal-name">{option.template.name}</span>
          <span className="fo-goal-summary">{option.template.summary}</span>
        </span>
        {selected && <Check className="fo-goal-check" size={14} aria-hidden="true" />}
      </div>
    );
  };

  return (
    <>
      <StepHeading id={headingId} title={firstWorkspace ? GOAL_FIRST_TITLE : GOAL_TITLE}>
        {firstWorkspace ? GOAL_FIRST_LEDE : GOAL_LEDE}
      </StepHeading>
      <div className="fo-search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={search}
          className="fo-search-input"
          type="text"
          role="combobox"
          aria-label={GOAL_SEARCH_LABEL}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shownId ? optionId(shownId) : undefined}
          aria-invalid={words ? true : undefined}
          placeholder={GOAL_SEARCH_PLACEHOLDER}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      <div id={listId} role="listbox" aria-label={GOAL_LIST_LABEL} className="fo-goals">
        {options.map((option) =>
          option.kind === 'origin' ? (
            row(option)
          ) : (
            // biome-ignore lint/a11y/useFocusableInteractive: a combobox's options are reached through the search's aria-activedescendant, never focused.
            <div
              key={option.id}
              id={optionId(option.id)}
              role="option"
              aria-selected={false}
              aria-disabled="true"
              className="fo-goal"
              data-disabled=""
            >
              <TemplateTile id={option.id} size={28} />
              <span className="fo-goal-text">
                <span className="fo-goal-name">{DESCRIBED_WORDS.name}</span>
                <span className="fo-goal-summary">{DESCRIBED_WORDS.summary}</span>
              </span>
              <span className="fo-badge">{COMING_SOON}</span>
            </div>
          ),
        )}
        {templates === null && query.trim() === '' && (
          <div className="fo-goal-bones" aria-hidden="true">
            <span className="fo-bone" />
            <span className="fo-bone" />
          </div>
        )}
      </div>
      {templates === null && (
        <span className="sr-only" role="status">
          {TEMPLATES_LOADING_WORDS}
        </span>
      )}
      {templates !== null && templates.kind !== 'listed' && (
        <div className="fo-note" role="status">
          <span>{templatesUnreadWords(templates)}</span>
          {templates.kind === 'unavailable' && (
            <TryAgain
              pending={retrying}
              onPress={() => {
                setRetrying(true);
                void onRetry().then(() => setRetrying(false));
              }}
            />
          )}
        </div>
      )}
      {options.length === 0 && (
        <p className="fo-quiet" role="status">
          {noGoalMatches(query.trim())}
        </p>
      )}
      {inlineDetails && (
        <div className="fo-inline-name field">
          <label className="label" htmlFor={inlineNameId}>
            {INLINE_FACTORY_NAME_LABEL}
            {inlineDetails.teamName && (
              <span className="fo-inline-team"> {inlineTeamNote(inlineDetails.teamName)}</span>
            )}
          </label>
          <input
            ref={inlineNameInput}
            id={inlineNameId}
            className="fo-input fo-input-compact"
            type="text"
            value={inlineDetails.name}
            placeholder={NAME_PLACEHOLDER}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={inlineNameError ? true : undefined}
            aria-describedby={inlineNameError ? `${inlineNameId}-error` : undefined}
            onChange={(event) => inlineDetails.onName(event.target.value)}
          />
          {inlineNameError && (
            <p id={`${inlineNameId}-error`} className="fo-error" role="alert">
              {inlineNameError}
            </p>
          )}
        </div>
      )}
      {showPrimer && (
        <section className="fo-primer" aria-label={HOW_FACTORIES_WORK}>
          <strong className="fo-primer-title">{HOW_FACTORIES_WORK}</strong>
          {PRIMER_POINTS.map((point) => (
            <span key={point}>{point}</span>
          ))}
        </section>
      )}
      {words && !inlineNameError && (
        <p className="fo-error" role="alert">
          {words}
        </p>
      )}
    </>
  );
}

/**
 * The factory's name, filled from the template until the person types one; its alias, which
 * follows the name until the person types their own, in the code face with its rule under it;
 * and its team: a choice only when they are in more than one; otherwise the step says which team
 * owns it. Problems show only once they tried to go on (`problems`), and then follow their typing.
 */
export function DetailsStep({
  headingId,
  name,
  alias,
  teamId,
  teams,
  problems,
  apiWords,
  onName,
  onAlias,
  onTeam,
}: {
  headingId: string;
  name: string;
  alias: string;
  teamId: string | null;
  teams: readonly Team[];
  problems: readonly NewFactoryProblem[] | null;
  /** What the API said of the name, the alias or the team when it refused to make the factory. */
  apiWords: FactoryFormMessages | null;
  onName: (name: string) => void;
  onAlias: (alias: string) => void;
  onTeam: (teamId: string) => void;
}) {
  const id = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  const aliasInput = useRef<HTMLInputElement>(null);
  const teamSelect = useRef<HTMLSelectElement>(null);
  const messages: FactoryFormMessages = {
    ...(problems ? messagesForFactoryProblems(problems) : {}),
    ...apiWords,
  };
  const teamWords = teams.length === 0 && messages.team ? NO_TEAMS_TO_OWN : messages.team;
  const [only, ...others] = teams;
  const chosenTeam = teams.some((team) => team.id === teamId) ? teamId : null;

  useEffect(() => {
    const field = nameInput.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  // A refusal takes the keyboard to the first field it is about.
  const nameProblem = messages.name;
  const aliasProblem = messages.alias;
  const teamProblem = teamWords;
  useEffect(() => {
    if (nameProblem) nameInput.current?.focus();
    else if (aliasProblem) aliasInput.current?.focus();
    else if (teamProblem) teamSelect.current?.focus();
  }, [nameProblem, aliasProblem, teamProblem]);

  return (
    <>
      <StepHeading id={headingId} title={DETAILS_TITLE}>
        {DETAILS_LEDE}
      </StepHeading>
      <div className="fo-fields">
        <div className="field">
          <label className="label" htmlFor={`${id}-name`}>
            {NAME_LABEL}
          </label>
          <input
            ref={nameInput}
            id={`${id}-name`}
            className="fo-input"
            value={name}
            placeholder={NAME_PLACEHOLDER}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={messages.name ? true : undefined}
            aria-describedby={messages.name ? `${id}-name-error` : undefined}
            onChange={(event) => onName(event.target.value)}
          />
          {messages.name && (
            <p id={`${id}-name-error`} className="fo-error">
              {messages.name}
            </p>
          )}
        </div>

        <div className="field">
          <label className="label" htmlFor={`${id}-alias`}>
            {ALIAS_LABEL}
          </label>
          <input
            ref={aliasInput}
            id={`${id}-alias`}
            className="fo-input fo-alias-input"
            value={alias}
            placeholder={ALIAS_PLACEHOLDER}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={messages.alias ? true : undefined}
            aria-describedby={`${id}-alias-hint${messages.alias ? ` ${id}-alias-error` : ''}`}
            onChange={(event) => onAlias(event.target.value)}
          />
          <p id={`${id}-alias-hint`} className="hint">
            {ALIAS_HINT}
          </p>
          {messages.alias && (
            <p id={`${id}-alias-error`} className="fo-error">
              {messages.alias}
            </p>
          )}
        </div>

        {teams.length > 1 ? (
          <div className="field">
            <label className="label" htmlFor={`${id}-team`}>
              {TEAM_LABEL}
            </label>
            <select
              ref={teamSelect}
              id={`${id}-team`}
              className="fo-input fo-select"
              value={chosenTeam ?? ''}
              aria-invalid={teamWords ? true : undefined}
              aria-describedby={`${id}-team-hint${teamWords ? ` ${id}-team-error` : ''}`}
              onChange={(event) => onTeam(event.target.value)}
            >
              {chosenTeam === null && (
                <option value="" disabled>
                  {CHOOSE_TEAM}
                </option>
              )}
              {teams.map((team) => (
                <option key={team.id} value={team.id}>
                  {team.name}
                </option>
              ))}
            </select>
            <p id={`${id}-team-hint`} className="hint">
              {TEAM_HINT}
            </p>
            {teamWords && (
              <p id={`${id}-team-error`} className="fo-error">
                {teamWords}
              </p>
            )}
          </div>
        ) : only !== undefined && others.length === 0 ? (
          <div className="field">
            <p className="fo-quiet">{ownedByWords(only.name)}</p>
            {teamWords && (
              <p className="fo-error" role="alert">
                {teamWords}
              </p>
            )}
          </div>
        ) : (
          <p className="fo-note" role={teamWords ? 'alert' : undefined}>
            {NO_TEAMS_TO_OWN}
          </p>
        )}
        {messages.form && (
          <p className="fo-error" role="alert">
            {messages.form}
          </p>
        )}
      </div>
    </>
  );
}
