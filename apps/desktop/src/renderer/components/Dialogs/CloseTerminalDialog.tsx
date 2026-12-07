import { useId, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ChevronRight } from 'lucide-react';
import { keyboardToConversation } from '../SidePanel/keyboardAfterClose';
import { useTerminalCloseStore } from '../../stores/terminalCloseStore';
import type { BusyTerminal, CloseQuestion } from '../../stores/terminalCloseStore';
import './styles.css';

/** "1 process is", "2 processes are". */
function processesAre(count: number): string {
  return count === 1 ? '1 process is' : `${count} processes are`;
}

/** "Terminal", "Terminal and Terminal 3", "Terminal, Terminal 2 and Terminal 3". */
function joined(titles: readonly string[]): string {
  if (titles.length <= 1) return titles[0] ?? '';
  return `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]}`;
}

/** What the question says under its title: how much runs, and where. */
export function closeQuestionText(terminals: readonly BusyTerminal[]): string {
  if (terminals.length === 1) {
    const { processes } = terminals[0];
    if (processes === null) return 'Consola could not see what is running in this terminal.';
    return `${processesAre(processes.length)} running in this terminal.`;
  }
  return `Processes are running in ${joined(terminals.map((each) => each.title))}.`;
}

/**
 * The question a terminal's tab asks before it closes while something
 * besides its shell runs in it, one for every busy terminal a close takes
 * (`closeTabs.ts`): the app's icon, how much runs, and Close terminal, a
 * destructive action, beside Cancel. "Show running processes" opens the list
 * in place (name, pid, command). "Don't ask again" turns the setting off,
 * and counts only when the person closes.
 *
 * The keyboard starts on Cancel, so Enter never ends a shell by reflex.
 * Cancel and Escape give the keyboard back to where it was when the person
 * asked to close, the terminal itself for ⌘W from inside it; Close leaves it
 * to the close, which hands it on once the tab is gone.
 *
 * Mounted once, at the layout's root, and drawn from `terminalCloseStore`.
 */
export function CloseTerminalDialog() {
  const question = useTerminalCloseStore((state) => state.question);
  // The last question stays drawn while the dialog closes, so its words do
  // not vanish under the closing animation.
  const [shown, setShown] = useState<CloseQuestion | null>(question);
  if (question !== null && question !== shown) setShown(question);
  return (
    <Dialog.Root
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) question?.answer({ close: false, dontAskAgain: false });
      }}
    >
      {shown && <CloseTerminalContent key={keyOf(shown)} question={shown} />}
    </Dialog.Root>
  );
}

const keys = new WeakMap<CloseQuestion, string>();
let lastKey = 0;
/** A key per question, so each starts with its list folded and the box unticked. */
function keyOf(question: CloseQuestion): string {
  let key = keys.get(question);
  if (key === undefined) {
    lastKey += 1;
    key = `question-${lastKey}`;
    keys.set(question, key);
  }
  return key;
}

function CloseTerminalContent({ question }: { question: CloseQuestion }) {
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [listShown, setListShown] = useState(false);
  const closing = useRef(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { terminals } = question;
  const several = terminals.length > 1;
  const anyListed = terminals.some((each) => each.processes !== null && each.processes.length > 0);

  const close = () => {
    closing.current = true;
    question.answer({ close: true, dontAskAgain });
  };

  return (
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content
        className="dialog-content close-terminal-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelRef.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // Closing: the close hands the keyboard on once the tab is gone.
          if (closing.current) return;
          const back = question.restore;
          if (back instanceof HTMLElement && back.isConnected) back.focus();
          if (document.activeElement === document.body || document.activeElement === null) {
            keyboardToConversation();
          }
        }}
      >
        <img
          className="close-terminal-dialog-icon"
          src="./icon.svg"
          width={40}
          height={40}
          alt=""
          aria-hidden="true"
        />
        <Dialog.Title className="dialog-title close-terminal-dialog-title">
          {several ? `Close ${terminals.length} terminals?` : 'Close terminal?'}
        </Dialog.Title>
        <Dialog.Description className="dialog-description close-terminal-dialog-description">
          {closeQuestionText(terminals)}
        </Dialog.Description>
        {anyListed && (
          <button
            type="button"
            className="close-terminal-dialog-disclosure"
            aria-expanded={listShown}
            aria-controls={`${id}-processes`}
            onClick={() => setListShown((open) => !open)}
          >
            <ChevronRight
              size={14}
              aria-hidden="true"
              className="close-terminal-dialog-chevron"
              data-open={listShown || undefined}
            />
            {listShown ? 'Hide running processes' : 'Show running processes'}
          </button>
        )}
        {anyListed && listShown && (
          <div id={`${id}-processes`} className="close-terminal-dialog-processes">
            {terminals.map((terminal) => (
              <ProcessList key={terminal.tab} terminal={terminal} titled={several} />
            ))}
          </div>
        )}
        <label className="close-terminal-dialog-dont-ask" htmlFor={`${id}-dont-ask`}>
          <input
            id={`${id}-dont-ask`}
            type="checkbox"
            checked={dontAskAgain}
            onChange={(event) => setDontAskAgain(event.target.checked)}
          />
          Don’t ask again
        </label>
        <div className="dialog-actions">
          <Dialog.Close asChild>
            <button ref={cancelRef} type="button" className="dialog-button-secondary">
              Cancel
            </button>
          </Dialog.Close>
          <button type="button" className="dialog-button-danger" onClick={close}>
            {several ? 'Close terminals' : 'Close terminal'}
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  );
}

/** One terminal's processes: its title over them when the question is about several. */
function ProcessList({ terminal, titled }: { terminal: BusyTerminal; titled: boolean }) {
  const { processes } = terminal;
  return (
    <section className="close-terminal-dialog-terminal" aria-label={terminal.title}>
      {titled && (
        <h3 className="close-terminal-dialog-terminal-title">
          {terminal.title}
          <span className="close-terminal-dialog-terminal-count">
            {processes === null
              ? 'could not be read'
              : processes.length === 1
                ? '1 process'
                : `${processes.length} processes`}
          </span>
        </h3>
      )}
      {processes !== null && processes.length > 0 && (
        <ul className="close-terminal-dialog-process-list">
          {processes.map((process) => (
            <li key={process.pid} className="close-terminal-dialog-process">
              <span className="close-terminal-dialog-process-name">{process.name}</span>
              <span className="close-terminal-dialog-process-pid">{process.pid}</span>
              <span className="close-terminal-dialog-process-command" title={process.command}>
                {process.command}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
