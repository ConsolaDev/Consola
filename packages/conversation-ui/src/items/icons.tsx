/**
 * The icons of the timeline's notices and failures, drawn as the composer draws its own
 * (`composer/icons.tsx`): 16 pixels, hidden from a screen reader, in the colour of what is around
 * them.
 */
import { Icon, stroke } from '../composer/icons.tsx';

/** A failure: a circle, and a mark that stops. */
export function FailureIcon() {
  return (
    <Icon>
      <circle {...stroke} cx="8" cy="8" r="5.75" strokeWidth={1.4} />
      <path {...stroke} d="M8 5.25v3.25" strokeWidth={1.5} />
      <circle cx="8" cy="10.75" fill="currentColor" r="0.85" />
    </Icon>
  );
}

/** A warning: a triangle. */
export function WarningIcon() {
  return (
    <Icon>
      <path
        {...stroke}
        d="M7.05 3.1 2.2 11.5a1.1 1.1 0 0 0 .95 1.65h9.7a1.1 1.1 0 0 0 .95-1.65L8.95 3.1a1.1 1.1 0 0 0-1.9 0Z"
        strokeWidth={1.4}
      />
      <path {...stroke} d="M8 6.4v2.6" strokeWidth={1.5} />
      <circle cx="8" cy="11" fill="currentColor" r="0.8" />
    </Icon>
  );
}

/** Something worth knowing: a circle, and an i. */
export function InfoIcon() {
  return (
    <Icon>
      <circle {...stroke} cx="8" cy="8" r="5.75" strokeWidth={1.4} />
      <path {...stroke} d="M8 7.6v3.15" strokeWidth={1.5} />
      <circle cx="8" cy="5.4" fill="currentColor" r="0.85" />
    </Icon>
  );
}

/** A server waiting to be connected: a plug, unplugged. */
export function PlugIcon() {
  return (
    <Icon>
      <path {...stroke} d="M6 2.5v3M10 2.5v3" strokeWidth={1.4} />
      <path
        {...stroke}
        d="M4.25 5.5h7.5v1.75a3.75 3.75 0 0 1-7.5 0V5.5ZM8 11v2.75"
        strokeWidth={1.4}
      />
    </Icon>
  );
}

/**
 * A sign-in: a padlock, shut while the agent is signed out. Its shackle is a group of its own
 * (`cui-lock-shackle`), hinged on its left leg, so the row can lift it open when the person is
 * back in, and its keyhole another (`cui-lock-keyhole`), which breathes while their browser has it.
 */
export function PadlockIcon() {
  return (
    <Icon>
      <g className="cui-lock-shackle">
        <path {...stroke} d="M5.25 7.25V5.1a2.75 2.75 0 0 1 5.5 0v2.15" strokeWidth={1.4} />
      </g>
      <rect
        {...stroke}
        className="cui-lock-body"
        height="6.25"
        rx="1.6"
        strokeWidth={1.4}
        width="9.5"
        x="3.25"
        y="7.25"
      />
      <circle className="cui-lock-keyhole" cx="8" cy="10.4" fill="currentColor" r="1.05" />
    </Icon>
  );
}
