import { ArrowUp, Lock } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { Factory } from '../domain/factories';
import { isBlankMessage } from '../domain/factorySession';
import {
  messagePlaceholder,
  NEW_SESSION_NOTE,
  PRIVATE_CHIP,
  PRIVATE_TITLE,
  SEND_WORDS,
  SENDING_WORDS,
} from '../domain/factorySessionMessages';
import type { MyWorkspace } from '../domain/workspace';
import { FactoryTile } from './FactoryTile';
import { useFactorySessionDraft } from './factorySessionDrafts';
import { useFactorySessionStart } from './factorySessionStarts';
import './FactorySession.css';

/** The tallest the box grows before it scrolls, in pixels. */
const BOX_MAX_HEIGHT = 320;

/**
 * A factory's New session page (`#/factories/<id>/session`): its tile and name, over the box a
 * session with it starts from. The box is a plain text area that grows with what is typed (Enter
 * sends, Shift+Enter breaks the line, and Enter while a word is being composed with an input
 * method does neither), over a row that says the session is private to the person and its own
 * run, and the send button. The box takes the keyboard as the page opens. The person's first
 * message goes to the factory's orchestrator; the start belongs to the workspace and the factory,
 * not to this page (`factorySessionStarts.ts`), so a page of the same factory shows it sending,
 * whenever it is mounted. Once the session started, the text held for the box
 * (`factorySessionDrafts.ts`) is let go, and its run opens if this page is still shown. A
 * refusal, or a session that ended at once, keeps the text and says why under the box, however
 * long after.
 */
export function FactorySessionPage({
  factory,
  workspace,
}: {
  factory: Factory;
  workspace: MyWorkspace;
}) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useFactorySessionDraft(workspace.id, factory.id);
  const { state, send: sendStart, clearProblem } = useFactorySessionStart(workspace.id, factory);
  const { sending, problem } = state;
  const blank = isBlankMessage(text);
  const placeholder = messagePlaceholder(factory.name);

  // The keyboard starts in the box, the caret after what was held: the person came here to write.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);

  // The box grows with its text, up to `BOX_MAX_HEIGHT`, then scrolls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text is what changes its height.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, BOX_MAX_HEIGHT)}px`;
  }, [text]);

  async function send() {
    // The store sends one start at a time for the factory, however many presses reach it.
    if (blank || sending) return;
    const outcome = await sendStart(text);
    // The keyboard goes back to the box, with the text kept, to fix it or send it again.
    if (outcome === 'refused') box.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    // 229 is what a browser reports while an input method composes, before `isComposing` says so.
    if (event.keyCode === 229) return;
    event.preventDefault();
    void send();
  }

  return (
    <div className="factory-session">
      <header className="factory-session-identity">
        <FactoryTile factory={factory} size={40} />
        <h1 className="factory-session-name">{factory.name}</h1>
      </header>

      <form
        className="factory-session-composer"
        noValidate
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          void send();
        }}
      >
        <div className="factory-session-box" data-sending={sending || undefined}>
          <label className="sr-only" htmlFor={`${id}-message`}>
            {placeholder}
          </label>
          <textarea
            ref={box}
            id={`${id}-message`}
            className="factory-session-input"
            rows={3}
            value={text}
            placeholder={placeholder}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-problem` : undefined}
            readOnly={sending}
            onChange={(event) => {
              setText(event.target.value);
              clearProblem();
            }}
            onKeyDown={onKeyDown}
          />
          <div className="factory-session-foot">
            <span className="factory-session-private" title={PRIVATE_TITLE}>
              <Lock size={12} aria-hidden="true" />
              {PRIVATE_CHIP}
            </span>
            <span className="factory-session-note">{NEW_SESSION_NOTE}</span>
            <button
              type="submit"
              className="factory-session-send"
              aria-label={SEND_WORDS}
              title={sending ? SENDING_WORDS : SEND_WORDS}
              disabled={blank || sending}
            >
              <ArrowUp size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
        <span className="sr-only" role="status">
          {sending ? SENDING_WORDS : ''}
        </span>
        {problem && (
          <p id={`${id}-problem`} className="error factory-session-problem" role="alert">
            {problem}
          </p>
        )}
      </form>
    </div>
  );
}
