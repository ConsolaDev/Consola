/**
 * The bar in the composer's place while a subagent is shown: what it runs on, how it stands, and
 * the way back. Nothing is written to a subagent, so there is nothing to type in.
 */
import type { ProviderDriverKind } from '@consola/conversation';
import { cleanLabel } from '@consola/harness-core/shared/hiddenCharacters';
import { Button } from '@radix-ui/themes';

import { useNow } from './clock.ts';
import { onlyOwnPress } from './heldKeys.ts';
import { ArrowUpLeftIcon } from './icons.tsx';
import {
  isSubagentActive,
  subagentElapsedMs,
  subagentState,
  subagentStatusWord,
  workedWords,
} from './status.ts';
import type { SubagentTiming } from './status.ts';
import { SubagentAvatar } from './SubagentAvatar.tsx';

/** What the bar says of a subagent, that a person cannot send it anything. */
export const RUNS_ON_ITS_OWN = 'Runs on its own';
export const OPEN_PARENT = 'Open parent';
/** What the bar says until the subagent has started. */
export const STARTING = 'Starting';
/** What the strip over the bar says while the conversation waits on the person. */
export const CONVERSATION_WAITS = 'The conversation waits for your answer';
export const ANSWER_IT = 'Open';

export interface SubagentBarProps {
  /** The harness it runs on. */
  readonly driver: ProviderDriverKind;
  /** The harness's name. */
  readonly providerName?: string | undefined;
  /** The model it runs on ("Opus 5.5"), where it is known. */
  readonly modelLabel?: string | null | undefined;
  /** Its thinking level ("High"), where it is known. */
  readonly effortLabel?: string | null | undefined;
  /** How it stands and since when (`subagentTimingOf`); null until it has started. */
  readonly agent: SubagentTiming | null;
  /** A host runs it, so its time counts while it works. */
  readonly live?: boolean | undefined;
  readonly onOpenParent: () => void;
  /**
   * The conversation waits for the person's answer (an approval, a question), which nothing here
   * can give: opens it. Left out while it waits for nothing.
   */
  readonly onAnswer?: (() => void) | undefined;
}

/** The strip over the bar: the conversation waits on the person, who is in here. */
function WaitingStrip({ onAnswer }: { readonly onAnswer: () => void }) {
  return (
    <div className="cui-agent-waits">
      <span aria-hidden="true" className="cui-agent-waits-dot" />
      <span aria-hidden="true" className="cui-agent-waits-words">
        {CONVERSATION_WAITS}
      </span>
      <Button
        aria-label={`${ANSWER_IT} the conversation`}
        className="cui-agent-waits-button"
        color="gray"
        onClick={onAnswer}
        onKeyDown={onlyOwnPress}
        size="1"
        type="button"
        variant="ghost"
      >
        {ANSWER_IT}
      </Button>
    </div>
  );
}

/** "Working 1m 5s", "Done in 2m 10s", or the status word alone. */
function StatusLine({
  agent,
  live,
}: {
  readonly agent: SubagentTiming | null;
  readonly live: boolean;
}) {
  const now = useNow(live && agent !== null && isSubagentActive(agent.status));
  if (agent === null) return live ? STARTING : null;
  const word = subagentStatusWord(agent.status, live);
  const elapsed = subagentElapsedMs(agent, now, live);
  const state = subagentState(agent.status, live);
  if (elapsed === null || state === 'queued') return word;
  return state === 'done'
    ? `${word} in ${workedWords(elapsed)}`
    : `${word} ${workedWords(elapsed)}`;
}

export function SubagentBar({
  driver,
  providerName,
  modelLabel,
  effortLabel,
  agent,
  live = true,
  onOpenParent,
  onAnswer,
}: SubagentBarProps) {
  // A model's name and level can be what its harness was told, so they are labels like any other.
  const runsOn = cleanLabel(modelLabel ?? providerName ?? '') || 'Subagent';
  const said =
    agent !== null ? subagentStatusWord(agent.status, live) : live ? STARTING : 'Not available';
  return (
    <div className="consola-conversation cui-composer" data-composer="subagent">
      <div className="cui-agent-foot">
        {/* Always there, so what comes into it is said. */}
        <div className="cui-visually-hidden" role="status">
          {onAnswer === undefined ? null : `${CONVERSATION_WAITS}.`}
        </div>
        {onAnswer === undefined ? null : <WaitingStrip onAnswer={onAnswer} />}
        <section aria-label="Subagent" className="cui-composer-card cui-agent-bar">
          <SubagentAvatar
            driver={driver}
            live={live}
            name={providerName}
            status={agent?.status ?? 'pending'}
          />
          <div className="cui-agent-bar-words">
            <span className="cui-agent-bar-who">
              <span className="cui-agent-bar-model">{runsOn}</span>
              {effortLabel == null ? null : (
                <span className="cui-agent-bar-effort">{cleanLabel(effortLabel)}</span>
              )}
            </span>
            {/* Said to a screen reader once per change, below, without the time that counts. */}
            <span aria-hidden="true" className="cui-agent-bar-status">
              <StatusLine agent={agent} live={live} />
            </span>
            <span className="cui-visually-hidden" role="status">
              Subagent: {said}
            </span>
          </div>
          <span className="cui-agent-bar-note">{RUNS_ON_ITS_OWN}</span>
          <Button
            className="cui-agent-bar-button"
            color="gray"
            onClick={onOpenParent}
            onKeyDown={onlyOwnPress}
            size="2"
            type="button"
            variant="ghost"
          >
            <ArrowUpLeftIcon />
            {OPEN_PARENT}
          </Button>
        </section>
      </div>
    </div>
  );
}
