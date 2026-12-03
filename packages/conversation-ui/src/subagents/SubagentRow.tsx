/**
 * A subagent's row: its avatar, its title over what it does now (or answered), how long it has run
 * and an arrow. With a thread to open, and an app that opens one, the whole row is a button that
 * does. Otherwise it opens its task and answer in place, as a step does.
 */
import { HoverCard } from '@radix-ui/themes';
import { memo, useId, useState } from 'react';
import type { ReactElement } from 'react';

import { useConversationView } from '../context.ts';
import { useDisclosure } from '../log/context.ts';
import { ChevronIcon } from '../log/icons.tsx';
import { stepOpens } from '../log/present.ts';
import { StepBody } from '../log/StepBody.tsx';
import { subagentFacts, subagentLine } from './agents.ts';
import type { SubagentFacts, SubagentStep } from './agents.ts';
import { useSubagents } from './context.ts';
import { onlyOwnPress } from './heldKeys.ts';
import { NowLine } from './NowLine.tsx';
import { useReturned } from './returning.ts';
import { SubagentAvatar } from './SubagentAvatar.tsx';
import { SubagentCard } from './SubagentCard.tsx';
import { SubagentElapsed } from './SubagentElapsed.tsx';

/** How long the pointer rests on a row before its card opens, and stays off it before it closes. */
const CARD_OPENS_MS = 450;
const CARD_CLOSES_MS = 120;

/** What a row draws, button or not. */
function RowContent({
  agent,
  opens = false,
  shown = false,
}: {
  readonly agent: SubagentFacts;
  readonly opens?: boolean;
  /** What it does or answered is shown below. */
  readonly shown?: boolean;
}) {
  const { workspaceRoot } = useConversationView();
  const { live, providers } = useSubagents();
  const { driver, providerInstanceId } = agent.step.item;
  const name = providers.find((each) => each.instanceId === providerInstanceId)?.displayName;
  const line = subagentLine(shown ? { ...agent, preview: null } : agent, workspaceRoot);
  return (
    <>
      <SubagentAvatar driver={driver} live={live} name={name} status={agent.status} />
      <span className="cui-agent-words">
        <span className="cui-agent-title">{agent.title}</span>
        <NowLine state={line.state} text={line.text} />
      </span>
      <span className="cui-agent-end">
        <SubagentElapsed agent={agent} live={live} />
        {opens ? <ChevronIcon /> : <span className="cui-agent-no-arrow" />}
      </span>
    </>
  );
}

/** The card beside a row, opened by the pointer resting on it or the keyboard reaching it. */
function WithCard({
  agent,
  closed,
  children,
}: {
  readonly agent: SubagentFacts;
  /** The row shows more than its card already. */
  readonly closed: boolean;
  readonly children: ReactElement;
}) {
  const [shown, setShown] = useState(false);
  return (
    <HoverCard.Root
      closeDelay={CARD_CLOSES_MS}
      onOpenChange={setShown}
      open={shown && !closed}
      openDelay={CARD_OPENS_MS}
    >
      <HoverCard.Trigger>{children}</HoverCard.Trigger>
      <HoverCard.Content
        align="start"
        className="consola-conversation cui-agent-card"
        side="top"
        sideOffset={6}
        size="1"
      >
        <SubagentCard agent={agent} />
      </HoverCard.Content>
    </HoverCard.Root>
  );
}

function SubagentRowView({ step }: { readonly step: SubagentStep }) {
  const { workspaceRoot } = useConversationView();
  const { records, live, openThread } = useSubagents();
  const agent = subagentFacts(step, records.get(step.item.subagentId), live);
  const { threadId, title, word, state } = agent;
  const [opened, toggle] = useDisclosure(step.key);
  const { ref, onFocus, onAnimationEnd } = useReturned<HTMLButtonElement>(threadId);
  const id = useId();
  const openIt =
    openThread === undefined || threadId === null ? undefined : () => openThread(threadId);
  const unfolds = openIt === undefined && stepOpens(step);
  const shown = unfolds && opened;
  const { text } = subagentLine(agent, workspaceRoot);
  // Said after the row's name, without the time that counts.
  const description = text === '' ? word : `${word}. ${text}`;
  return (
    <div className="cui-agent-item" data-state={state} data-step-kind="subagent">
      <WithCard agent={agent} closed={shown}>
        {openIt !== undefined ? (
          <button
            aria-description={description}
            aria-label={`Open ${title}`}
            className="cui-agent-row"
            onAnimationEnd={onAnimationEnd}
            onClick={openIt}
            onFocus={onFocus}
            onKeyDown={onlyOwnPress}
            ref={ref}
            type="button"
          >
            <RowContent agent={agent} opens />
          </button>
        ) : unfolds ? (
          <button
            aria-controls={shown ? id : undefined}
            aria-description={description}
            aria-expanded={shown}
            aria-label={title}
            className="cui-agent-row"
            onAnimationEnd={onAnimationEnd}
            onClick={toggle}
            onFocus={onFocus}
            onKeyDown={onlyOwnPress}
            ref={ref}
            type="button"
          >
            <RowContent agent={agent} opens shown={shown} />
          </button>
        ) : (
          <div className="cui-agent-row">
            <RowContent agent={agent} />
            <span className="cui-visually-hidden">{word}</span>
          </div>
        )}
      </WithCard>
      {shown ? (
        <div className="cui-log-body" id={id}>
          <StepBody step={step} />
        </div>
      ) : null}
    </div>
  );
}

/** Drawn again only when its step, or what the thread says of its subagents, changes. */
export const SubagentRow = memo(SubagentRowView);
