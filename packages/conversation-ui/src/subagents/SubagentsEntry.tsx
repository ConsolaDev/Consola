/**
 * Subagents started together, as the timeline draws them: one is a row, several are one row with
 * their avatars side by side, which opens to a row each in one box.
 */
import { Fragment, useId, useMemo } from 'react';

import { ItemRow } from '../items/parts.tsx';
import { useDisclosure } from '../log/context.ts';
import { ChevronIcon } from '../log/icons.tsx';
import type { WorkEntry } from '../timeline/entries.ts';
import { isSubagentStep, nestedSubagents, subagentFacts } from './agents.ts';
import type { SubagentFacts } from './agents.ts';
import { useSubagents } from './context.ts';
import { onlyOwnPress } from './heldKeys.ts';
import { useReturned } from './returning.ts';
import { groupTiming, subagentCounts } from './status.ts';
import { SubagentAvatar } from './SubagentAvatar.tsx';
import { SubagentElapsed } from './SubagentElapsed.tsx';
import { SubagentRow } from './SubagentRow.tsx';

/** How many avatars a group's row draws; the rest are counted. */
const AVATARS = 3;

function Avatars({ agents }: { readonly agents: readonly SubagentFacts[] }) {
  const { live } = useSubagents();
  const more = agents.length - AVATARS;
  return (
    <span aria-hidden="true" className="cui-agent-stack">
      {agents.slice(0, AVATARS).map(({ step, status }) => (
        <SubagentAvatar
          badge={false}
          driver={step.item.driver}
          key={step.key}
          live={live}
          status={status}
        />
      ))}
      {more > 0 ? <span className="cui-agent-more">+{more}</span> : null}
    </span>
  );
}

function SubagentGroup({ entry }: { readonly entry: WorkEntry }) {
  const { records, live } = useSubagents();
  const [opened, toggle] = useDisclosure(entry.key);
  const id = useId();
  const agents = useMemo(
    () =>
      entry.steps
        .filter(isSubagentStep)
        .map((step) => subagentFacts(step, records.get(step.item.subagentId), live)),
    [entry.steps, records, live],
  );
  // Coming back to one of a closed group's subagents is coming back to the group's own row.
  const { ref, onFocus, onAnimationEnd } = useReturned<HTMLButtonElement>(
    ...(opened ? [] : agents.map((agent) => agent.threadId)),
  );
  const counts = subagentCounts(agents.map((agent) => agent.state));
  const label = `${agents.length} subagents`;
  return (
    <div className="cui-agent-group">
      <button
        aria-controls={opened ? id : undefined}
        aria-description={counts.map((each) => each.words).join(', ')}
        aria-expanded={opened}
        aria-label={label}
        className="cui-agent-row"
        onAnimationEnd={onAnimationEnd}
        onClick={toggle}
        onFocus={onFocus}
        onKeyDown={onlyOwnPress}
        ref={ref}
        type="button"
      >
        <Avatars agents={agents} />
        <span className="cui-agent-words">
          <span className="cui-agent-title">{label}</span>
          <span className="cui-agent-now">
            <span className="cui-agent-counts">
              {counts.map((each, index) => (
                <Fragment key={each.words}>
                  {index === 0 ? null : <span className="cui-agent-dot"> · </span>}
                  <span className="cui-agent-count" data-failed={each.failed || undefined}>
                    {each.words}
                  </span>
                </Fragment>
              ))}
            </span>
          </span>
        </span>
        <span className="cui-agent-end">
          <SubagentElapsed agent={groupTiming(agents)} live={live} />
          <ChevronIcon />
        </span>
      </button>
      {opened ? (
        <ul aria-label={label} className="cui-agent-box" id={id}>
          {nestedSubagents(agents).map(({ agent: { step }, nested }) => (
            <li data-nested={nested || undefined} key={step.key}>
              <SubagentRow step={step} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function SubagentsEntryView({ entry }: { readonly entry: WorkEntry }) {
  const [only] = entry.steps;
  const lone = entry.steps.length === 1 && only !== undefined && isSubagentStep(only) ? only : null;
  return (
    <ItemRow kind={lone === null ? 'work' : 'subagent'}>
      {lone === null ? <SubagentGroup entry={entry} /> : <SubagentRow step={lone} />}
    </ItemRow>
  );
}
