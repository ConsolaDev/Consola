import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { messageForCodeRefusal, messageForSendCodeRefusal } from '../domain/messages';
import {
  CODE_LENGTH,
  CODE_MINUTES,
  emailProblem,
  isWholeCode,
  lastUsedOf,
  nameProblem,
  normalEmail,
  PROVIDER_NAMES,
  providersOf,
  RESEND_WAIT_SECONDS,
  waitWords,
} from '../domain/signIn';
import type { Provider, SignInMode } from '../domain/signIn';
import {
  enterAfterSignIn,
  sendSignInCode,
  signInWith,
  signInWithCode,
} from '../services/authClient';
import { CodeField } from './CodeField';
import type { CodeState } from './CodeField';
import { ServiceMark } from './serviceMarks';
import './SignIn.css';
import { useNow } from './usePoll';
import { useSignInMethods } from './useSignInMethods';

/** How long "You're in" shows before the page opens as the person signed in. */
const ENTER_AFTER_MS = 650;

/** The "Last used" mark on the way this browser last signed in. */
function LastUsed() {
  return (
    <span className="last-used">
      <span className="sr-only">, </span>Last used
    </span>
  );
}

/** What is wrong with the email form's fields, each under its own. */
type FormProblems = { email?: string; name?: string };

/** Where the emailed code stands, once one was asked for. */
type CodeStep = { email: string; name: string; sentAt: number };

/**
 * Every way to sign in that the API offers (`useSignInMethods`): a button for each provider, then,
 * past "or", an address to email a code to, which then asks for the code. The way this browser
 * last signed in wears "Last used". A provider's button sends the person there and back to
 * `returnTo`; a code signs them in on the page, which then opens again as them. In `sign-up` mode
 * the email form also asks for a name, for the account the code makes. `onCodeStep` hears the
 * address a code went to, and null when the person goes back, so a screen can say so in its title.
 */
export function SignInMethods({
  returnTo = '/',
  mode = 'sign-in',
  onCodeStep,
}: {
  returnTo?: string;
  mode?: SignInMode;
  onCodeStep?: (email: string | null) => void;
}) {
  const { methods, remembered } = useSignInMethods();
  const [pending, setPending] = useState<Provider | 'email' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [problems, setProblems] = useState<FormProblems>({});
  const [step, setStep] = useState<CodeStep | null>(null);

  const ids = useId();
  const emailInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const lastUsed = methods ? lastUsedOf(remembered, methods) : null;

  // A browser that last signed in with a code starts in the address field, ready for it again.
  useEffect(() => {
    if (lastUsed === 'email' && step === null) emailInput.current?.focus();
  }, [lastUsed, step]);

  if (methods === null) return <div className="sign-in-methods" aria-busy="true" />;

  async function start(provider: Provider) {
    setPending(provider);
    setFailure(null);
    const result = await signInWith(provider, returnTo);
    // On success the browser is on its way to the provider, so the buttons stay disabled.
    if (result !== null) {
      setFailure(result);
      setPending(null);
    }
  }

  async function askForCode(event: FormEvent) {
    event.preventDefault();
    const found: FormProblems = {};
    const missingName = mode === 'sign-up' ? nameProblem(name) : null;
    if (missingName) found.name = missingName;
    const badEmail = emailProblem(email);
    if (badEmail) found.email = badEmail;
    setProblems(found);
    setFailure(null);
    if (found.name || found.email) {
      (found.name ? nameInput.current : emailInput.current)?.focus();
      return;
    }
    setPending('email');
    const answer = await sendSignInCode(email);
    setPending(null);
    if (answer.kind === 'refused') {
      if (answer.reason === 'invalid-email' || answer.reason === 'early-access-only') {
        setProblems({ email: messageForSendCodeRefusal(answer.reason) });
      } else {
        setFailure(messageForSendCodeRefusal(answer.reason));
      }
      return;
    }
    const address = normalEmail(email);
    setStep({ email: address, name: mode === 'sign-up' ? name : '', sentAt: Date.now() });
    onCodeStep?.(address);
  }

  if (step !== null) {
    return (
      <CodeEntry
        step={step}
        onResent={(sentAt) => setStep({ ...step, sentAt })}
        onBack={() => {
          setStep(null);
          onCodeStep?.(null);
        }}
      />
    );
  }

  const providers = providersOf(methods);
  const offersEmail = methods.includes('email');

  return (
    <div className="sign-in-methods">
      {providers.map((provider) => (
        <button
          key={provider}
          type="button"
          className="button sign-in-provider"
          data-last-used={lastUsed === provider || undefined}
          disabled={pending !== null}
          onClick={() => void start(provider)}
        >
          <ServiceMark service={provider} size={16} />
          <span>
            {pending === provider
              ? `Opening ${PROVIDER_NAMES[provider]}…`
              : `Continue with ${PROVIDER_NAMES[provider]}`}
          </span>
          {lastUsed === provider && <LastUsed />}
        </button>
      ))}
      {offersEmail && (
        <>
          <p className="sign-in-or">or</p>
          <form className="sign-in-email" noValidate onSubmit={(event) => void askForCode(event)}>
            {mode === 'sign-up' && (
              <div className="field">
                <label className="label" htmlFor={`${ids}-name`}>
                  Your name
                </label>
                <input
                  ref={nameInput}
                  id={`${ids}-name`}
                  className="input"
                  autoComplete="name"
                  value={name}
                  aria-invalid={problems.name ? true : undefined}
                  aria-describedby={problems.name ? `${ids}-name-problem` : undefined}
                  onChange={(event) => setName(event.target.value)}
                />
                {problems.name && (
                  <p className="error" id={`${ids}-name-problem`}>
                    {problems.name}
                  </p>
                )}
              </div>
            )}
            <div className="field">
              <label className="label" htmlFor={`${ids}-email`}>
                Email
              </label>
              <input
                ref={emailInput}
                id={`${ids}-email`}
                className="input"
                type="email"
                inputMode="email"
                autoComplete="email"
                spellCheck={false}
                placeholder="name@company.com"
                value={email}
                aria-invalid={problems.email ? true : undefined}
                aria-describedby={problems.email ? `${ids}-email-problem` : undefined}
                onChange={(event) => setEmail(event.target.value)}
              />
              {problems.email && (
                <p className="error" id={`${ids}-email-problem`}>
                  {problems.email}
                </p>
              )}
            </div>
            <button
              type="submit"
              className="button primary sign-in-submit"
              data-last-used={lastUsed === 'email' || undefined}
              disabled={pending !== null}
            >
              <span>{pending === 'email' ? 'Sending a code…' : 'Email me a code'}</span>
              {lastUsed === 'email' && <LastUsed />}
            </button>
          </form>
        </>
      )}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}

/**
 * The second step of an emailed code: the six boxes, which sign in as soon as they are full, the
 * wait before another code may be sent, and the way back to another address. A wrong code shakes
 * the boxes once and selects what was typed, so the next digits replace it. A code taken fills
 * the boxes with green, one after the other, says "You're in", and the page opens as the person.
 */
function CodeEntry({
  step,
  onResent,
  onBack,
}: {
  step: CodeStep;
  onResent: (sentAt: number) => void;
  onBack: () => void;
}) {
  const [code, setCode] = useState('');
  const [state, setState] = useState<CodeState>('typing');
  const [checking, setChecking] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resending, setResending] = useState(false);
  // Each refusal is a new shake, even when the same words come back.
  const [shake, setShake] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const ids = useId();
  const now = useNow(1000);
  const wait = RESEND_WAIT_SECONDS - (now - step.sentAt) / 1000;

  useEffect(() => {
    field.current?.focus();
  }, []);

  useEffect(() => {
    if (state !== 'accepted') return;
    const timer = setTimeout(enterAfterSignIn, ENTER_AFTER_MS);
    return () => clearTimeout(timer);
  }, [state]);

  async function check(whole: string) {
    if (checking || state === 'accepted' || !isWholeCode(whole)) return;
    setChecking(true);
    setRefusal(null);
    setNotice(null);
    const answer = await signInWithCode(step.email, whole, step.name);
    setChecking(false);
    if (answer.kind === 'signed-in') {
      setState('accepted');
      return;
    }
    setState('wrong');
    setShake((count) => count + 1);
    setRefusal(messageForCodeRefusal(answer.reason));
    // Typing again replaces the code, and a refused one is never sent twice as it stands.
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.select();
    });
  }

  async function resend() {
    setResending(true);
    setRefusal(null);
    setNotice(null);
    const answer = await sendSignInCode(step.email);
    setResending(false);
    if (answer.kind === 'refused') {
      setRefusal(messageForSendCodeRefusal(answer.reason));
      return;
    }
    setCode('');
    setState('typing');
    setNotice('A new code is on its way. The last one no longer works.');
    onResent(Date.now());
    field.current?.focus();
  }

  const accepted = state === 'accepted';

  return (
    <form
      className="sign-in-code"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void check(code);
      }}
    >
      <p className="sign-in-sent" id={`${ids}-sent`}>
        We sent a {CODE_LENGTH}-digit code to <span className="sign-in-address">{step.email}</span>.
        It works for {CODE_MINUTES} minutes.
      </p>
      <CodeField
        ref={field}
        id={`${ids}-code`}
        value={code}
        state={state}
        shake={shake}
        disabled={accepted}
        describedBy={refusal ? `${ids}-sent ${ids}-refusal` : `${ids}-sent`}
        onChange={(digits) => {
          setCode(digits);
          if (state === 'wrong') {
            setState('typing');
            setRefusal(null);
          }
        }}
        onComplete={(whole) => void check(whole)}
      />
      {refusal && (
        <p className="error" id={`${ids}-refusal`} role="alert">
          {refusal}
        </p>
      )}
      {accepted ? (
        <p className="sign-in-in" role="status">
          You’re in. Opening Consola Cloud…
        </p>
      ) : (
        <button
          type="submit"
          className="button primary sign-in-submit"
          disabled={checking || !isWholeCode(code)}
        >
          {checking ? 'Checking the code…' : 'Sign in'}
        </button>
      )}
      {notice && !accepted && (
        <p className="sign-in-notice" role="status">
          {notice}
        </p>
      )}
      {!accepted && (
        <div className="sign-in-again">
          <p>
            Didn’t get it?{' '}
            {wait > 0 ? (
              <span className="sign-in-wait">Send a new code in {waitWords(wait)}</span>
            ) : (
              <button
                type="button"
                className="link-button sign-in-link"
                disabled={resending}
                onClick={() => void resend()}
              >
                {resending ? 'Sending…' : 'Send a new code'}
              </button>
            )}
          </p>
          <button type="button" className="link-button sign-in-link" onClick={onBack}>
            Use another email
          </button>
        </div>
      )}
    </form>
  );
}
