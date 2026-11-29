import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, MouseEvent as ReactMouseEvent } from 'react';
import type {
  ConversationFolderAnswer,
  ConversationFolderQuestion,
} from '../../../shared/machineConversation';
import { useHarnessStore } from '../../stores/harnessStore';
import { oneLine } from './oneLine';

/**
 * How long the answers stay unarmed once the question is drawn: a press or a key meant for what
 * was there a moment before (the sidebar's row, a menu) never answers it.
 */
export const FOLDER_ANSWER_ARMING_MS = 700;

/**
 * The host's question before a session opens in a folder its harness's CLI does not trust
 * (CON-203, CON-234): may the conversation load the folder's own settings, hooks and MCP
 * servers? It is the person's alone to answer:
 *
 * - nothing answers it for them: no default, no timer, and neither answer takes the keyboard as
 *   the question is drawn, so a key meant for something else never lands on it;
 * - an answer counts only from the person's own press or key (`isTrusted`), not before
 *   `FOLDER_ANSWER_ARMING_MS`, and a press only when it began on the button (a press timed to
 *   land as the card appears does not);
 * - what it names is the host's, drawn as text, each on one line (`oneLine`).
 *
 * The answer goes to main, which keeps it by the folder for every session there; the window never
 * names the folder.
 */
export function FolderQuestion({
  question,
  answering,
  words,
  onAnswer,
}: {
  question: ConversationFolderQuestion;
  answering: boolean;
  words: string | null;
  onAnswer: (answer: ConversationFolderAnswer) => void;
}) {
  const harnessName = useHarnessStore(
    (state) => state.harnesses.find((harness) => harness.id === question.harnessId)?.name,
  );
  const [armed, setArmed] = useState(false);
  const pressedOn = useRef<ConversationFolderAnswer | null>(null);

  // Drawn unarmed, and armed once, a while after (a new question draws a new card: its key).
  useEffect(() => {
    const timer = window.setTimeout(() => setArmed(true), FOLDER_ANSWER_ARMING_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const onPointerDown = (answer: ConversationFolderAnswer) => (event: ReactPointerEvent) => {
    pressedOn.current = armed && event.isTrusted ? answer : null;
  };
  const onClick = (answer: ConversationFolderAnswer) => (event: ReactMouseEvent) => {
    const began = pressedOn.current;
    pressedOn.current = null;
    if (!armed || answering || !event.isTrusted) return;
    // A press counts only where it began; a key (Enter or Space on the focused button) has no
    // press, and its click comes with no pointer (`detail` 0).
    if (event.detail !== 0 && began !== answer) return;
    onAnswer(answer);
  };
  const unavailable = !armed || answering;

  return (
    <section className="conversation-folder-question" aria-labelledby="conversation-folder-title">
      <h2 id="conversation-folder-title">Load this folder&rsquo;s own settings?</h2>
      <p>
        {harnessName ?? 'This harness'} does not trust this folder yet. Say yes and its
        conversations here load what the folder holds for its agent: its settings, hooks and MCP
        servers, which can run commands as you. Say no and they load nothing from it. Your answer
        counts for every session in this folder.
      </p>
      <dl className="conversation-folder-facts">
        <dt>Folder</dt>
        <dd>
          <code>{oneLine(question.cwd)}</code>
        </dd>
        <dt>What it would load</dt>
        <dd>
          {question.loads.length === 0 ? (
            <span>Nothing yet. Your answer also counts for whatever the folder holds later.</span>
          ) : (
            <ul>
              {question.loads.map((load, index) => (
                // The host's list, in its order: a name may repeat, so its place keys it.
                // biome-ignore lint/suspicious/noArrayIndexKey: a list that never reorders
                <li key={index}>
                  <code>{oneLine(load)}</code>
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>
      {words !== null && (
        <p className="conversation-folder-error" role="alert">
          {words}
        </p>
      )}
      <div className="conversation-folder-answers">
        <button
          type="button"
          className="conversation-button"
          aria-disabled={unavailable}
          data-disabled={unavailable || undefined}
          onPointerDown={onPointerDown('no')}
          onClick={onClick('no')}
        >
          Don&rsquo;t load them
        </button>
        <button
          type="button"
          className="conversation-button conversation-button-primary"
          aria-disabled={unavailable}
          data-disabled={unavailable || undefined}
          onPointerDown={onPointerDown('yes')}
          onClick={onClick('yes')}
        >
          Load the folder&rsquo;s settings
        </button>
      </div>
    </section>
  );
}
