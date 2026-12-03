/**
 * A subagent's avatar: its harness's mark in a circle, and a ring around it that is its status. A
 * faint ring waits, a short arc travels while it works, and the arc closes into a full ring once,
 * as it is seen to finish. One drawn already done plays nothing: what moves is a change of the
 * same element, so a row that scrolls out of sight and back is still.
 *
 * It says nothing itself: its place says the status in words.
 */
import type { ProviderDriverKind } from '@consola/conversation';
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';

import { ProviderMark } from '../modelPicker/marks.tsx';
import { subagentState } from './status.ts';
import type { SubagentState, SubagentStatus } from './status.ts';

/** How long a ring that closes takes, its check included, before it rests. */
export const RING_CLOSING_MS = 900;

export interface SubagentAvatarProps {
  /** The harness it runs on, whose mark is drawn. */
  readonly driver: ProviderDriverKind;
  /** The harness's name, for one with no mark; its driver by default. */
  readonly name?: string | undefined;
  readonly status: SubagentStatus;
  /** A host runs it. Without one, nothing of it is under way. */
  readonly live?: boolean | undefined;
  /** The small check or cross on one that ended. */
  readonly badge?: boolean | undefined;
  /** How wide it is, in pixels: 24 by default. */
  readonly size?: number | undefined;
}

const WORKS: ReadonlySet<SubagentState> = new Set<SubagentState>(['queued', 'working', 'waiting']);

const RING = { cx: 12, cy: 12, fill: 'none', r: 11.25 } as const;

/** Whether the ring is closing: true for a moment once `state` is seen to become done. */
function useClosing(state: SubagentState): boolean {
  const [seen, setSeen] = useState(state);
  const [closing, setClosing] = useState(false);
  if (seen !== state) {
    setSeen(state);
    setClosing(state === 'done' && WORKS.has(seen));
  }
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setClosing(false), RING_CLOSING_MS);
    return () => clearTimeout(timer);
  }, [closing]);
  return closing;
}

const BADGES: Partial<Record<SubagentState, string>> = {
  done: 'M3.1 6.2l2 2 3.9-4.5',
  failed: 'M3.9 3.9l4.2 4.2M8.1 3.9l-4.2 4.2',
};

/** A size of its own, which the stylesheet reads. */
const sized = (size: number): CSSProperties & { readonly '--cui-agent-size'?: string } =>
  size === 24 ? {} : { '--cui-agent-size': `${size}px` };

export function SubagentAvatar({
  driver,
  name,
  status,
  live = true,
  badge = true,
  size = 24,
}: SubagentAvatarProps) {
  const state = subagentState(status, live);
  const closing = useClosing(state);
  const mark = badge ? BADGES[state] : undefined;
  return (
    <span
      aria-hidden="true"
      className="consola-conversation cui-agent-avatar"
      data-badge={mark === undefined ? undefined : ''}
      data-closing={closing ? '' : undefined}
      data-state={state}
      style={sized(size)}
    >
      <span className="cui-agent-body">
        <span className="cui-agent-face">
          <ProviderMark driver={driver} name={name ?? String(driver)} />
        </span>
        <svg aria-hidden="true" className="cui-agent-ring" focusable="false" viewBox="0 0 24 24">
          <circle {...RING} className="cui-agent-track" />
        </svg>
        {/* The whole picture turns, so the turning costs the page nothing. */}
        <svg
          aria-hidden="true"
          className="cui-agent-ring cui-agent-turn"
          focusable="false"
          viewBox="0 0 24 24"
        >
          <circle
            {...RING}
            className="cui-agent-arc"
            pathLength={100}
            transform="rotate(-90 12 12)"
          />
        </svg>
      </span>
      {mark === undefined ? null : (
        <svg aria-hidden="true" className="cui-agent-badge" focusable="false" viewBox="0 0 12 12">
          <circle cx="6" cy="6" r="6" />
          <path d={mark} pathLength={100} />
        </svg>
      )}
    </span>
  );
}
