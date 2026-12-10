import { Box, Hash, KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { factoryHue } from '../domain/factoryNav';
import { entryPointsOf, SCRATCH, viewOf } from '../domain/factoryOnboarding';
import type {
  Creation,
  EntryPoint,
  Harness,
  OnboardingDraft,
  OnboardingTemplate,
  Origin,
  StepId,
} from '../domain/factoryOnboarding';
import {
  AGENT_TYPE_WORDS,
  ASSEMBLING_WORDS,
  DEFAULT_MODEL_WORDS,
  HOW_IT_WORKS,
  INTRO_PLACES,
  INTRO_TEAM,
  NEED_WORDS,
  NEEDS_LABEL,
  nameReaction,
  READINESS_LABELS,
  REVIEW_PREVIEW,
  SANDBOX_WORDS,
  SLACK_PREVIEW,
  sandboxLine,
} from '../domain/factoryOnboardingMessages';
import { agentModelsOf, goalIdOf, shownName } from '../domain/factoryOnboardingView';
import { workspaceInitial } from '../domain/workspaceIcons';
import { BrandMark } from './BrandMark';
import { AgentIcon, TemplateTile } from './FactoryOnboardingParts';
import { ServiceMark } from './serviceMarks';

/*
 * The right side of New factory: a picture of what the step shapes, drawn as it will look (the
 * team and how work reaches it, a review it posts, its tile, who runs on what, a Slack thread).
 * Decorative: everything it shows is said by the step beside it, so a screen reader skips it.
 */

/** How long a picture that is being replaced stays while it fades out under the new one. */
const LEAVE_MS = 240;

/** The value before the last change of `key`, for `LEAVE_MS` after it, so it can fade out. */
function useLeaving<T>(value: T, key: string): { value: T; key: string } | null {
  const [state, setState] = useState<{
    key: string;
    value: T;
    leaving: { value: T; key: string } | null;
  }>({ key, value, leaving: null });
  if (state.key !== key) {
    setState({ key, value, leaving: { key: state.key, value: state.value } });
  } else if (state.value !== value) {
    setState({ ...state, value });
  }
  useEffect(() => {
    if (state.leaving === null) return;
    const timer = setTimeout(() => setState((last) => ({ ...last, leaving: null })), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [state.leaving]);
  return state.leaving;
}

function indexed(index: number): CSSProperties {
  const style: CSSProperties & { '--i': number } = { '--i': index };
  return style;
}

/** Where a way in comes from, by its mark. */
function SourceMark({ source }: { source: string }) {
  if (source === 'consola') {
    return (
      <span className="fo-c">
        <BrandMark />
      </span>
    );
  }
  return <ServiceMark service={source} size={12} />;
}

type Agent = { name: string; description: string; agentType: string };

/** How work reaches the team: the ways in, a line down to the orchestrator, a branch to each other. */
function Diagram({
  entries,
  agents,
}: {
  entries: readonly EntryPoint[];
  agents: readonly Agent[];
}) {
  const [lead, ...others] = agents;
  return (
    <div className="fo-diagram">
      {entries.length > 0 && (
        <>
          <div className="fo-entries">
            {entries.map((entry, index) => (
              <span
                key={entry.words}
                className="fo-entry"
                style={indexed(index)}
                title={entry.words}
              >
                <SourceMark source={entry.source} />
                <span className="fo-entry-words">{entry.words}</span>
              </span>
            ))}
          </div>
          <span className="fo-line-down" />
        </>
      )}
      {lead && <Node agent={lead} lead />}
      {others.length > 0 && (
        <ul className="fo-branches">
          {others.map((agent, index) => (
            <li key={agent.name} className="fo-branch" style={indexed(index)}>
              <Node agent={agent} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Node({ agent, lead = false }: { agent: Agent; lead?: boolean }) {
  const detail = agent.description || AGENT_TYPE_WORDS[agent.agentType] || AGENT_TYPE_WORDS.CUSTOM;
  return (
    <div className="fo-node" data-lead={lead ? '' : undefined} title={`${agent.name}: ${detail}`}>
      <span className="fo-node-icon">
        <AgentIcon agentType={agent.agentType} size={13} />
      </span>
      <span className="fo-node-text">
        <span className="fo-node-name">{agent.name}</span>
        <span className="fo-node-detail">{detail}</span>
      </span>
    </div>
  );
}

/** A template as the goal's preview shows it: what it is, how it works, what it needs. */
function TemplateArt({
  template,
  origin,
  displayName,
}: {
  template: OnboardingTemplate;
  origin: Origin;
  displayName?: string;
}) {
  const needs = (['github', 'slack'] as const).filter(
    (service) => template.connections[service] !== 'unused',
  );
  return (
    <div className="fo-art-template">
      <div className="fo-art-head">
        <TemplateTile id={template.id} size={36} />
        <span className="fo-art-name">{displayName || template.name}</span>
      </div>
      <p className="fo-art-description">{template.description}</p>
      <span className="fo-art-label">{HOW_IT_WORKS}</span>
      <Diagram entries={entryPointsOf(origin, true)} agents={template.agents} />
      {needs.length > 0 && (
        <>
          <span className="fo-art-label">{NEEDS_LABEL}</span>
          <div className="fo-needs">
            {needs.map((service) => {
              const need = template.connections[service];
              return (
                <span key={service} className="fo-need" data-need={need}>
                  <ServiceMark service={service} size={12} />
                  {READINESS_LABELS[service]}
                  <span className="fo-need-word">{need === 'unused' ? '' : NEED_WORDS[need]}</span>
                </span>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/** The goal's preview: the template chosen, cross-fading into the next one chosen. */
function GoalArt({ origin, displayName }: { origin: Origin; displayName?: string }) {
  const id = goalIdOf(origin) ?? SCRATCH.id;
  const leaving = useLeaving(origin, id);
  const draw = (each: Origin, name?: string) => (
    <TemplateArt template={viewOf(each)} origin={each} displayName={name} />
  );
  return (
    <div className="fo-fade-stack">
      {leaving && (
        <div key={`leaving-${leaving.key}`} className="fo-fade" data-leaving="">
          {draw(leaving.value)}
        </div>
      )}
      <div key={id} className="fo-fade">
        {draw(origin, displayName)}
      </div>
    </div>
  );
}

/** A factory's tile, its initial swapping in with a small scale as the name changes. */
function LiveTile({ name, hueOf, size }: { name: string; hueOf: string; size: number }) {
  const initial = workspaceInitial(name);
  const style: CSSProperties & { '--factory-tile-size': string } = {
    '--factory-tile-size': `${size}px`,
  };
  return (
    <span className="factory-tile fo-live-tile" data-hue={factoryHue(hueOf)} style={style}>
      <span key={initial} className="fo-initial">
        {initial}
      </span>
    </span>
  );
}

/** The GitHub step's preview: a review the factory posts on a pull request. */
function ReviewArt({
  name,
  hueOf,
  repository,
}: {
  name: string;
  hueOf: string;
  repository: string;
}) {
  return (
    <div className="fo-card fo-review">
      <div className="fo-review-head">
        <ServiceMark service="github" size={14} />
        <span className="fo-mono">{repository}</span>
        <span className="fo-faint">{REVIEW_PREVIEW.number}</span>
      </div>
      <p className="fo-review-title">{REVIEW_PREVIEW.title}</p>
      <div className="fo-review-comment">
        <div className="fo-review-who">
          <LiveTile name={name} hueOf={hueOf} size={20} />
          <span className="fo-strong">{name}</span>
          <span className="fo-tag">{REVIEW_PREVIEW.bot}</span>
          <span className="fo-faint">{REVIEW_PREVIEW.verb}</span>
        </div>
        <span className="fo-file fo-mono">{REVIEW_PREVIEW.file}</span>
        <p className="fo-review-text">{REVIEW_PREVIEW.comment}</p>
      </div>
    </div>
  );
}

/** The details' preview: the tile, large, its name and team, and a quiet line about the name. */
function TileArt({
  draft,
  hueOf,
  teamName,
}: {
  draft: OnboardingDraft;
  hueOf: string;
  teamName: string | null;
}) {
  const name = shownName(draft);
  const templateName = draft.origin?.kind === 'template' ? draft.origin.template.name : null;
  const reaction = nameReaction(draft.name, templateName);
  return (
    <div className="fo-art-tile">
      <LiveTile name={name} hueOf={hueOf} size={88} />
      <span className="fo-art-tile-name" data-empty={draft.name.trim() === '' ? '' : undefined}>
        {name}
      </span>
      {teamName && <span className="fo-faint">{teamName}</span>}
      <span key={reaction} className="fo-reaction">
        {reaction}
      </span>
    </div>
  );
}

/** The model step's preview: each agent with the model it runs on, in its own sandbox. */
function ModelArt({ origin, harness }: { origin: Origin; harness: Harness }) {
  const agents = agentModelsOf(origin, harness);
  return (
    <div className="fo-card fo-models">
      <ul className="fo-model-list">
        {agents.map((agent, index) => (
          <li key={agent.name} className="fo-model" style={indexed(index)}>
            <span className="fo-node-icon">
              <AgentIcon agentType={agent.agentType} size={13} />
            </span>
            <span className="fo-strong">{agent.name}</span>
            <span key={`${harness}-${agent.name}`} className="fo-model-name">
              {agent.model.kind === 'named'
                ? agent.model.name
                : DEFAULT_MODEL_WORDS[agent.model.harness]}
            </span>
          </li>
        ))}
      </ul>
      <div className="fo-sandbox-line">
        <Box size={13} aria-hidden="true" />
        <span key={harness}>{sandboxLine(harness)}</span>
      </div>
    </div>
  );
}

/** While the factory is being made: its tile assembles from four pieces, then its initial lands. */
function AssemblingArt({ name, hueOf }: { name: string; hueOf: string }) {
  return (
    <div className="fo-art-tile">
      <span className="fo-assemble" data-hue={factoryHue(hueOf)}>
        <i />
        <i />
        <i />
        <i />
        <span className="fo-assemble-initial">{workspaceInitial(name)}</span>
      </span>
      <span className="fo-faint">{ASSEMBLING_WORDS}</span>
    </div>
  );
}

/** The Slack step's preview: someone mentions the factory in a thread, and it answers. */
function SlackArt({ name, handle, hueOf }: { name: string; handle: string; hueOf: string }) {
  return (
    <div className="fo-card fo-slack-art">
      <div className="fo-slack-channel">
        <Hash size={12} aria-hidden="true" />
        {SLACK_PREVIEW.channel.replace(/^#\s*/, '')}
      </div>
      <div className="fo-slack-message">
        <span className="fo-slack-avatar" aria-hidden="true">
          {workspaceInitial(SLACK_PREVIEW.person)}
        </span>
        <div className="fo-slack-body">
          <span className="fo-slack-who">
            <span className="fo-strong">{SLACK_PREVIEW.person}</span>
            <span className="fo-faint">{SLACK_PREVIEW.time}</span>
          </span>
          <p>
            <span className="fo-mention">@{handle}</span> {SLACK_PREVIEW.question}
          </p>
        </div>
      </div>
      <div className="fo-slack-message fo-slack-reply">
        <LiveTile name={name} hueOf={hueOf} size={28} />
        <div className="fo-slack-body">
          <span className="fo-slack-who">
            <span className="fo-strong">{name}</span>
            <span className="fo-tag">{SLACK_PREVIEW.app}</span>
            <span className="fo-faint">{SLACK_PREVIEW.time}</span>
          </span>
          <p>{SLACK_PREVIEW.answer}</p>
        </div>
      </div>
    </div>
  );
}

/** The intro's pictures: the team, where work comes from, and a run's sandbox. */
function IntroArt({ slide }: { slide: number }) {
  if (slide === 0) return <Diagram entries={[]} agents={INTRO_TEAM} />;
  if (slide === 1) {
    return (
      <div className="fo-places">
        {INTRO_PLACES.map((place, index) => (
          <div key={place.service} className="fo-card fo-place" style={indexed(index)}>
            <span className="fo-place-mark">
              <SourceMark source={place.service} />
            </span>
            <span className="fo-place-text">
              <span className="fo-strong">{place.title}</span>
              <span className="fo-faint">{place.detail}</span>
            </span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="fo-sandbox">
      <span className="fo-sandbox-label">
        <Box size={12} aria-hidden="true" />
        {SANDBOX_WORDS.label}
      </span>
      <span className="fo-sandbox-repo fo-mono">{SANDBOX_WORDS.checkout}</span>
      <div className="fo-sandbox-agents">
        {INTRO_TEAM.map((agent, index) => (
          <span key={agent.name} className="fo-node-icon" style={indexed(index)}>
            <AgentIcon agentType={agent.agentType} size={13} />
          </span>
        ))}
      </div>
      <span className="fo-sandbox-key">
        <KeyRound size={12} aria-hidden="true" />
        {SANDBOX_WORDS.key}
      </span>
    </div>
  );
}

/**
 * One step's picture, faded in as the step changes: pinned to the top, centred in the pane, or
 * centred and drawn larger as the step's hero (the intro's slides).
 */
function Art({
  id,
  layout,
  children,
}: {
  id: string;
  layout: 'top' | 'centre' | 'hero';
  children: ReactNode;
}) {
  return (
    <div key={id} className="fo-art" data-layout={layout}>
      {layout === 'hero' ? <div className="fo-hero">{children}</div> : children}
    </div>
  );
}

export function FactoryOnboardingPreview({
  step,
  slide,
  draft,
  creation,
  teamName,
  slackHandle,
  slackOn,
  madeId,
}: {
  step: StepId;
  slide: number;
  draft: OnboardingDraft;
  creation: Creation;
  teamName: string | null;
  slackHandle: string;
  /** Whether its Slack app is in Slack, so the Ready screen's diagram lists a mention. */
  slackOn: boolean;
  madeId: string | null;
}) {
  const name = shownName(draft);
  // Before it is made, the tile is coloured by its template; once made, by its own id.
  const hueOf = madeId ?? goalIdOf(draft.origin) ?? 'new';
  const origin = draft.origin ?? { kind: 'scratch' };
  const assembling = creation.kind === 'creating' || creation.kind === 'filling';

  let art: ReactNode;
  let id: string = step;
  let layout: 'top' | 'centre' | 'hero' = 'top';
  switch (step) {
    case 'intro':
      id = `intro-${slide}`;
      layout = 'hero';
      art = <IntroArt slide={slide} />;
      break;
    case 'goal':
      layout = 'centre';
      art = (
        <GoalArt
          origin={origin}
          displayName={draft.name.trim() !== '' ? draft.name.trim() : undefined}
        />
      );
      break;
    case 'github':
      art = (
        <ReviewArt
          name={name}
          hueOf={hueOf}
          repository={draft.repositories[0] ?? REVIEW_PREVIEW.repository}
        />
      );
      break;
    case 'details':
      art = <TileArt draft={draft} hueOf={hueOf} teamName={teamName} />;
      break;
    case 'model':
      id = assembling ? 'assembling' : 'model';
      art = assembling ? (
        <AssemblingArt name={name} hueOf={hueOf} />
      ) : (
        <ModelArt origin={origin} harness={draft.harness} />
      );
      break;
    case 'slack':
      art = <SlackArt name={name} handle={slackHandle} hueOf={hueOf} />;
      break;
    case 'ready':
      art = (
        <div className="fo-art-template">
          <span className="fo-art-label">{HOW_IT_WORKS}</span>
          <Diagram entries={entryPointsOf(origin, slackOn)} agents={viewOf(origin).agents} />
        </div>
      );
      break;
  }

  return (
    <div className="fo-preview" aria-hidden="true">
      <Art id={id} layout={layout}>
        {art}
      </Art>
    </div>
  );
}
