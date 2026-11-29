import { forwardRef, useState } from 'react';
import { CODE_LENGTH, codeDigits, isWholeCode } from '../domain/signIn';

/** The boxes by their place, which is each one's key: none ever moves. */
const BOXES = Array.from({ length: CODE_LENGTH }, (_, place) => place);

/** How the code stands: being typed, refused, or taken (the person is in). */
export type CodeState = 'typing' | 'wrong' | 'accepted';

/**
 * An emailed code's six digits, drawn as six boxes in the type a person types in. One real input
 * lies over them, unseen, so typing, pasting ("482 915" too), the keyboard's suggestion from
 * Mail or Messages (`one-time-code`) and a screen reader all meet an ordinary field; the boxes
 * only show it. The box the next digit goes in holds the console's block cursor, the C's own,
 * while the field has the keyboard. A whole code is handed to `onComplete` as it is typed.
 */
export const CodeField = forwardRef<
  HTMLInputElement,
  {
    id: string;
    value: string;
    state: CodeState;
    /** Counts the refusals: each new one shakes the boxes once. */
    shake: number;
    disabled: boolean;
    describedBy?: string;
    onChange: (code: string) => void;
    onComplete: (code: string) => void;
  }
>(function CodeField(
  { id, value, state, shake, disabled, describedBy, onChange, onComplete },
  ref,
) {
  const [focused, setFocused] = useState(false);
  const next = Math.min(value.length, CODE_LENGTH - 1);

  return (
    <div className="code-field" data-state={state} data-focused={focused || undefined}>
      <input
        ref={ref}
        id={id}
        className="code-input"
        value={value}
        disabled={disabled}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        spellCheck={false}
        aria-label={`${CODE_LENGTH}-digit code`}
        aria-invalid={state === 'wrong' || undefined}
        aria-describedby={describedBy}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => {
          const digits = codeDigits(event.target.value);
          onChange(digits);
          if (isWholeCode(digits) && digits !== value) onComplete(digits);
        }}
      />
      {/* A new key for each refusal plays the shake again; the input itself stays put. */}
      <div
        key={shake}
        className="code-cells"
        data-shaking={shake > 0 || undefined}
        aria-hidden="true"
      >
        {BOXES.map((index) => {
          const digit = value[index];
          // Only an empty box waits for a digit: a whole code, taken or refused, marks none.
          const active = focused && index === next && value.length < CODE_LENGTH;
          return (
            <span
              key={index}
              className="code-cell"
              data-active={active || undefined}
              data-filled={digit !== undefined || undefined}
              // Taken, the boxes turn green one after the other, left to right.
              style={state === 'accepted' ? { transitionDelay: `${index * 45}ms` } : undefined}
            >
              {digit ?? (active && <span className="code-caret" />)}
            </span>
          );
        })}
      </div>
    </div>
  );
});
