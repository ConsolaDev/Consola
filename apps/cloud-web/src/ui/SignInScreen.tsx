import { useState } from 'react';
import { MODE_WORDS } from '../domain/signIn';
import type { SignInMode } from '../domain/signIn';
import { BrandMark } from './BrandMark';
import { SignInMethods } from './SignInMethods';

/**
 * The sign-in screen, which signs up too: Consola's C, whose cursor blinks hello as the screen
 * opens, a title and a line, every way to sign in (`SignInMethods`), and the switch between
 * signing in and making an account, which changes only the words and asks for a name beside an
 * address. Once a code is sent, the title says to check the email. A page that needs a person
 * signed in first (a one-time link) gives its own title and line, and the path sign-in comes back
 * to (`returnTo`).
 */
export function SignInScreen({
  error,
  title,
  hint,
  returnTo,
}: {
  error: string | null;
  title?: string;
  hint?: string;
  returnTo?: string;
}) {
  const [mode, setMode] = useState<SignInMode>('sign-in');
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const words = MODE_WORDS[mode];
  const other: SignInMode = mode === 'sign-in' ? 'sign-up' : 'sign-in';

  return (
    <section className="sign-in" aria-labelledby="sign-in-title">
      <span className="brand sign-in-mark sign-in-greet">
        <BrandMark />
      </span>
      <header className="sign-in-head">
        <h1 id="sign-in-title" className="sign-in-title">
          {codeSentTo === null ? (title ?? words.title) : 'Check your email'}
        </h1>
        {codeSentTo === null && <p className="sign-in-hint">{hint ?? words.hint}</p>}
      </header>
      {error && codeSentTo === null && (
        <p className="error sign-in-error" role="alert">
          {error}
        </p>
      )}
      <SignInMethods mode={mode} returnTo={returnTo} onCodeStep={setCodeSentTo} />
      {codeSentTo === null && (
        <p className="sign-in-switch">
          {words.question}{' '}
          <button type="button" className="link-button sign-in-link" onClick={() => setMode(other)}>
            {words.action}
          </button>
        </p>
      )}
    </section>
  );
}
