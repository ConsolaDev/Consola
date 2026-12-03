/**
 * A small icon button, as the composer's are: its name is text only a screen reader reads, and
 * the same name is its tooltip.
 */
import { IconButton, Tooltip } from '@radix-ui/themes';
import type { ReactNode } from 'react';

import { LogIcon } from '../log/icons.tsx';
import { useCopy } from './useCopy.ts';

export interface IconActionProps {
  /** What it does: its name, and its tooltip unless `tooltip` says something else for now. */
  readonly label: string;
  readonly tooltip?: string | undefined;
  readonly onPress: () => void;
  /** Whether it is on, for a button that turns something on and off. */
  readonly pressed?: boolean | undefined;
  readonly children: ReactNode;
}

export function IconAction({ label, tooltip, onPress, pressed, children }: IconActionProps) {
  return (
    <Tooltip content={tooltip ?? label}>
      <IconButton
        aria-pressed={pressed}
        className="cui-msg-action"
        color="gray"
        onClick={onPress}
        size="1"
        type="button"
        variant="ghost"
      >
        {children}
        <span className="cui-visually-hidden">{label}</span>
      </IconButton>
    </Tooltip>
  );
}

const STATE_ICONS = { idle: 'copy', copied: 'check', failed: 'cross' } as const;
const SAID = { idle: '', copied: 'Copied', failed: 'Could not copy' } as const;

/** Copies what `text` answers, saying so on the button and to a screen reader. */
export function CopyAction({
  label,
  text,
}: {
  readonly label: string;
  /** What is copied, made when the button is pressed. */
  readonly text: () => string;
}) {
  const { state, copy } = useCopy();
  return (
    <span className="cui-msg-copy">
      <IconAction
        label={label}
        onPress={() => void copy(text)}
        tooltip={state === 'idle' ? undefined : SAID[state]}
      >
        <LogIcon name={STATE_ICONS[state]} />
      </IconAction>
      <span aria-live="polite" className="cui-visually-hidden">
        {SAID[state]}
      </span>
    </span>
  );
}
