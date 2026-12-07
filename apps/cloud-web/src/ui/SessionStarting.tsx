/**
 * A session while its sandbox starts (`sessionScreen`'s `starting`): a sandbox, drawn as it comes
 * up, beside the words that say where the start stands. The box draws itself in; then, while the
 * sandbox is made, a light runs round its edge and the console's cursor, the C's own
 * (`BrandMark`), blinks inside it. While the start waits in the pool's line (`inLine`), nothing is
 * being made yet: the box is dashed and only breathes, its cursor grey and still. Once a runner
 * takes it, the box draws itself whole and the light starts. With less motion, each is drawn as it
 * stands, still (`SessionConversation.css`).
 *
 * The words are what it says, a status; the drawing is decoration, hidden from a screen reader.
 */
export function SessionStarting({ words, inLine }: { words: string; inLine: boolean }) {
  return (
    <div className="session-starting" data-in-line={inLine ? '' : undefined} role="status">
      <svg className="session-starting-box" viewBox="0 0 24 24" aria-hidden="true">
        <rect
          className="session-starting-frame"
          x="1.5"
          y="1.5"
          width="21"
          height="21"
          rx="6"
          pathLength={100}
        />
        <rect
          className="session-starting-light"
          x="1.5"
          y="1.5"
          width="21"
          height="21"
          rx="6"
          pathLength={100}
        />
        <rect className="session-starting-cursor" x="10" y="7.5" width="4" height="9" rx="1" />
      </svg>
      <p className="session-starting-words">{words}</p>
    </div>
  );
}
