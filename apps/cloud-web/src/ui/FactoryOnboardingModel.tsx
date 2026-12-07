import { Sparkle, SquareTerminal } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { Harness } from '../domain/factoryOnboarding';
import {
  askForKeyWords,
  CODEX_NOTE,
  HARNESS_DETAIL,
  HARNESS_LABEL,
  KEY_NOT_ALLOWED,
  KEY_SAVED,
  keyFieldLabel,
  keyHint,
  KEYS_OFF,
  KEYS_UNREAD,
  MODEL_LEDE,
  MODEL_TITLE,
  SAVE_KEY,
  SAVING_KEY,
} from '../domain/factoryOnboardingMessages';
import { keyHelpOf, keyStateOf } from '../domain/factoryOnboardingView';
import {
  enteredAt,
  MODEL_KEY_HARNESSES,
  MODEL_KEY_PROBLEM_WORDS,
  MODEL_KEY_STATE_WORDS,
  MODEL_KEY_WORDS,
} from '../domain/modelKeys';
import type { ModelKeys } from '../domain/modelKeys';
import { messageForRefusal } from '../domain/refusal';
import { modelKeysService } from '../services/modelKeys';
import type { ModelKeyFailure } from '../services/modelKeys';
import { ChoiceCard, DrawnCheck, StepHeading } from './FactoryOnboardingParts';

/** The model keys as the dialog read them, or why they could not be. */
export type KeysRead = { kind: 'loaded'; keys: ModelKeys } | ModelKeyFailure;

const HARNESS_ICONS: Record<Harness, typeof Sparkle> = { claude: Sparkle, codex: SquareTerminal };

/** What a refused save of a key says. */
function keyFailureWords(failure: ModelKeyFailure): string {
  switch (failure.kind) {
    case 'not-allowed':
      return KEY_NOT_ALLOWED;
    case 'not-configured':
      return KEYS_OFF;
    case 'switched':
    case 'signed-out':
    case 'unavailable':
      return messageForRefusal(failure);
  }
}

/**
 * Which harness its runs use, Claude Code or Codex, each with where its key stands. With no key
 * Consola can read for the one chosen, an owner or admin (the server's `canManage`) enters it here,
 * as Settings › Model keys takes it; anyone else is told who to ask, and may still create the
 * factory. Leaving the step makes the factory.
 */
export function ModelStep({
  headingId,
  harness,
  keys,
  workspace,
  createWords,
  onHarness,
  onKeysChanged,
}: {
  headingId: string;
  harness: Harness;
  keys: KeysRead | null;
  workspace: { id: string };
  /** Why the last Create made no factory, when the person can try again from here. */
  createWords: string | null;
  onHarness: (harness: Harness) => void;
  onKeysChanged: () => Promise<void>;
}) {
  const group = useId();
  const chosen = useRef<HTMLInputElement>(null);
  const loaded = keys?.kind === 'loaded' ? keys.keys : null;
  const help = keyHelpOf(loaded, harness);
  // The harness whose key was just saved here, so its check draws itself once.
  const [savedFor, setSavedFor] = useState<Harness | null>(null);

  useEffect(() => chosen.current?.focus(), []);

  return (
    <>
      <StepHeading id={headingId} title={MODEL_TITLE}>
        {MODEL_LEDE}
      </StepHeading>
      <div className="fo-choices" role="radiogroup" aria-label={HARNESS_LABEL}>
        {MODEL_KEY_HARNESSES.map((each) => {
          const Icon = HARNESS_ICONS[each];
          const label = MODEL_KEY_WORDS[each].label;
          const view = loaded?.keys.find((key) => key.harness === each);
          const eachState = keyStateOf(loaded, each);
          return (
            <ChoiceCard
              key={each}
              inputRef={each === harness ? chosen : undefined}
              name={each}
              group={group}
              checked={each === harness}
              icon={<Icon size={18} aria-hidden="true" />}
              title={label}
              detail={
                <>
                  {HARNESS_DETAIL[each]}
                  {loaded !== null && (
                    <span className="fo-key-state" data-state={eachState}>
                      {MODEL_KEY_STATE_WORDS[eachState === 'unknown' ? 'not_set' : eachState](
                        label,
                        enteredAt(view?.setAt ?? null),
                      )}
                    </span>
                  )}
                </>
              }
              onChoose={() => onHarness(each)}
            />
          );
        })}
      </div>

      <div key={harness} className="fo-who-body">
        {keys !== null && keys.kind !== 'loaded' && <p className="fo-quiet">{KEYS_UNREAD}</p>}
        {help === 'off' && <p className="fo-note">{KEYS_OFF}</p>}
        {help === 'ask' && <p className="fo-note">{askForKeyWords(harness)}</p>}
        {/* A key saved here keeps its field, as Settings › Model keys does: the keyboard stays on
            it after Save, and a second key typed there replaces the first. */}
        {(help === 'enter' || (help === 'ready' && savedFor === harness)) && (
          <KeyField
            harness={harness}
            workspace={workspace}
            onSaved={async () => {
              setSavedFor(harness);
              await onKeysChanged();
            }}
          />
        )}
        {help === 'ready' && savedFor === harness && (
          <p className="fo-saved" role="status">
            <DrawnCheck size={16} />
            {KEY_SAVED}
          </p>
        )}
        {harness === 'codex' && <p className="fo-quiet">{CODEX_NOTE}</p>}
      </div>

      {createWords && (
        <p className="fo-error" role="alert">
          {createWords}
        </p>
      )}
    </>
  );
}

/**
 * The key for the harness chosen, as Settings › Model keys takes one: a password field, cleared
 * as the request leaves whatever the answer, read-only (never disabled, which would drop the
 * keyboard) while it is on its way, and given the keyboard back once it is answered. Enter saves
 * the key, not the factory. Once saved, the step shows its check under the field.
 */
function KeyField({
  harness,
  workspace,
  onSaved,
}: {
  harness: Harness;
  workspace: { id: string };
  onSaved: () => Promise<void>;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    if (pending || key.trim() === '') return;
    setPending(true);
    setProblem(null);
    // The key leaves the field as the request does, whatever the answer.
    const sent = key;
    setKey('');
    const answer = await modelKeysService.set(workspace, harness, sent);
    if (answer.kind === 'saved') await onSaved();
    else if (answer.kind === 'invalid') setProblem(MODEL_KEY_PROBLEM_WORDS[answer.problem]);
    else setProblem(keyFailureWords(answer));
    setPending(false);
    field.current?.focus();
  }

  return (
    <div className="field fo-key">
      <label className="label" htmlFor={`${id}-key`}>
        {keyFieldLabel(harness)}
      </label>
      <div className="fo-row">
        <input
          ref={field}
          id={`${id}-key`}
          className="fo-input fo-key-input"
          type="password"
          name={`model-key-${harness}`}
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          data-bwignore
          spellCheck={false}
          value={key}
          // Read-only, never disabled: a disabled field drops the keyboard.
          readOnly={pending}
          aria-invalid={problem !== null}
          aria-describedby={problem === null ? `${id}-hint` : `${id}-hint ${id}-problem`}
          onChange={(event) => setKey(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            // Enter here saves the key; the dialog's own Enter would make the factory.
            event.preventDefault();
            void save();
          }}
        />
        <button
          type="button"
          className="button"
          aria-disabled={pending || key.trim() === ''}
          onClick={() => void save()}
        >
          {pending ? SAVING_KEY : SAVE_KEY}
        </button>
      </div>
      <p id={`${id}-hint`} className="hint">
        {keyHint(harness)}
      </p>
      {problem !== null && (
        <p id={`${id}-problem`} className="fo-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
