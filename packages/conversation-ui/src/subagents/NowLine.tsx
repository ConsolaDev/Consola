/**
 * The one line that says what a subagent does now. New words come up from below as the old ones
 * leave, in the same place, so nothing around them moves. Words that change faster than a person
 * reads are shown at that pace instead.
 */
import { useEffect, useRef, useState } from 'react';

/** How long words stay before the next take their place. */
const READ_MS = 450;

/** A last part this long is cut like any other text. */
const MAX_TAIL = 40;

/**
 * `text` in two: what may be cut, and what stays in sight. A text that ends in a path keeps the
 * file's name.
 */
export function cutInTheMiddle(text: string): readonly [string, string] {
  const at = text.lastIndexOf('/');
  const word = text.lastIndexOf(' ') + 1;
  if (at <= word || text.length - at > MAX_TAIL) return [text, ''];
  return [text.slice(0, at), text.slice(at)];
}

/** The text as it is shown: the latest, but none for less than `READ_MS`. */
function usePaced(text: string): string {
  const [shown, setShown] = useState(text);
  const shownAt = useRef(0);
  useEffect(() => {
    if (text === shown) return;
    const wait = Math.max(0, shownAt.current + READ_MS - Date.now());
    const timer = setTimeout(() => {
      shownAt.current = Date.now();
      setShown(text);
    }, wait);
    return () => clearTimeout(timer);
  }, [text, shown]);
  return shown;
}

interface Words {
  /** The status, before the rest ("Failed"). */
  readonly state: string;
  readonly text: string;
}

const SEPARATOR = '\u0000';

function Line({ joined }: { readonly joined: string }) {
  const [state = '', text = ''] = joined.split(SEPARATOR);
  const [head, tail] = cutInTheMiddle(text);
  return (
    <>
      {state === '' ? null : (
        <>
          <span className="cui-agent-state">{state}</span>
          {text === '' ? null : <span className="cui-agent-dot"> · </span>}
        </>
      )}
      <span className="cui-agent-now-head">{head}</span>
      {tail === '' ? null : <span className="cui-agent-now-tail">{tail}</span>}
    </>
  );
}

export function NowLine({ state, text }: Words) {
  const shown = usePaced(`${state}${SEPARATOR}${text}`);
  const [line, setLine] = useState({ shown, before: null as string | null, turn: 0 });
  if (line.shown !== shown) setLine({ shown, before: line.shown, turn: line.turn + 1 });
  const { before, turn } = line;
  return (
    <span className="cui-agent-now">
      {before === null ? null : (
        <span
          aria-hidden="true"
          className="cui-agent-now-words cui-agent-now-out"
          key={`out ${turn}`}
          onAnimationEnd={() => setLine((current) => ({ ...current, before: null }))}
        >
          <Line joined={before} />
        </span>
      )}
      <span
        className={turn === 0 ? 'cui-agent-now-words' : 'cui-agent-now-words cui-agent-now-in'}
        key={`in ${turn}`}
      >
        <Line joined={shown} />
      </span>
    </span>
  );
}
