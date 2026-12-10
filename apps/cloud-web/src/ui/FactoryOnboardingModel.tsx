import { Clock } from 'lucide-react';
import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import type { RefObject } from 'react';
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
  MODEL_SKIP_CALLOUT_TITLE,
  MODEL_TITLE,
  modelSkipCalloutBody,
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
import { ServiceMark } from './serviceMarks';

/** The model keys as the dialog read them, or why they could not be. */
export type KeysRead = { kind: 'loaded'; keys: ModelKeys } | ModelKeyFailure;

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
/** Handle allowing the outer flow to save an unsaved key typed into ModelStep before Create. */
export type PendingKeyHandle = {
  hasValue: () => boolean;
  /** Saves the typed key. Resolves true if saved (or nothing typed), false if saving failed. */
  save: () => Promise<boolean>;
};

export function ModelStep({
  headingId,
  factoryName,
  harness,
  keys,
  workspace,
  createWords,
  pendingKeyRef,
  onHarness,
  onKeysChanged,
}: {
  headingId: string;
  factoryName: string;
  harness: Harness;
  keys: KeysRead | null;
  workspace: { id: string };
  /** Why the last Create made no factory, when the person can try again from here. */
  createWords: string | null;
  /** Lets Create save a typed-but-unsaved key first without losing it. */
  pendingKeyRef?: RefObject<PendingKeyHandle | null>;
  onHarness: (harness: Harness) => void;
  onKeysChanged: () => Promise<void>;
}) {
  const group = useId();
  const chosen = useRef<HTMLInputElement>(null);
  const loaded = keys?.kind === 'loaded' ? keys.keys : null;
  const help = keyHelpOf(loaded, harness);
  // The harness whose key was just saved here, so its check draws itself once.
  const [savedFor, setSavedFor] = useState<Harness | null>(null);
  const showField = help === 'enter' || (help === 'ready' && savedFor === harness);

  useEffect(() => chosen.current?.focus(), []);

  useEffect(() => {
    if (!showField && pendingKeyRef) {
      pendingKeyRef.current = null;
    }
  }, [showField, pendingKeyRef]);

  return (
    <>
      <StepHeading id={headingId} title={MODEL_TITLE}>
        {MODEL_LEDE}
      </StepHeading>
      <div className="fo-choices" role="radiogroup" aria-label={HARNESS_LABEL}>
        {MODEL_KEY_HARNESSES.map((each) => {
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
              icon={
                <span className="fo-brand-mark">
                  <ServiceMark service={each} size={20} />
                </span>
              }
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
        {showField && (
          <KeyField
            harness={harness}
            workspace={workspace}
            handleRef={pendingKeyRef}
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
        {(help === 'enter' || help === 'ask') && (
          <div className="fo-optional-callout">
            <span className="fo-optional-callout-icon" aria-hidden="true">
              <Clock size={15} />
            </span>
            <div className="fo-optional-callout-body">
              <div>
                <strong>{MODEL_SKIP_CALLOUT_TITLE}</strong>{' '}
                {modelSkipCalloutBody(factoryName, harness)}
              </div>
            </div>
          </div>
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
  handleRef,
  onSaved,
}: {
  harness: Harness;
  workspace: { id: string };
  handleRef?: RefObject<PendingKeyHandle | null>;
  onSaved: () => Promise<void>;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = useCallback(async (): Promise<boolean> => {
    if (pending) return false;
    if (key.trim() === '') return true;
    setPending(true);
    setProblem(null);
    // The key leaves the field as the request does, whatever the answer.
    const sent = key;
    setKey('');
    const answer = await modelKeysService.set(workspace, harness, sent);
    let ok = false;
    if (answer.kind === 'saved') {
      ok = true;
      await onSaved();
    } else if (answer.kind === 'invalid') {
      setProblem(MODEL_KEY_PROBLEM_WORDS[answer.problem]);
    } else {
      setProblem(keyFailureWords(answer));
    }
    setPending(false);
    field.current?.focus();
    return ok;
  }, [pending, key, workspace, harness, onSaved]);

  useImperativeHandle(
    handleRef,
    () => ({
      hasValue: () => key.trim() !== '',
      save,
    }),
    [key, save],
  );

  const hasText = key.trim() !== '';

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
          placeholder={harness === 'claude' ? 'sk-ant-…' : 'sk-…'}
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
          className={hasText ? 'button primary' : 'button'}
          aria-disabled={pending || !hasText}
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
