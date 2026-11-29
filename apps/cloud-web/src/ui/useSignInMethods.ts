import { useEffect, useState } from 'react';
import type { SignInMethod } from '../domain/signIn';
import { lastSignInMethod } from '../services/authClient';
import { loadSignInMethods } from '../services/api';

/** The API's answer, asked once per page load and shared by every screen that offers sign-in. */
let asked: Promise<SignInMethod[]> | null = null;

/**
 * The ways to sign in here, null while the API is asked, and how this browser last signed in (the
 * cookie's word, read once as the screen mounts; the domain decides whether to mark it).
 */
export function useSignInMethods() {
  const [methods, setMethods] = useState<SignInMethod[] | null>(null);
  const [remembered] = useState(() => lastSignInMethod());

  useEffect(() => {
    let current = true;
    asked ??= loadSignInMethods();
    void asked.then((answer) => {
      if (current) setMethods(answer);
    });
    return () => {
      current = false;
    };
  }, []);

  return { methods, remembered };
}
