import { describe, expect, it } from 'vitest';
import {
  messageForActionFailure,
  messageForCodeRefusal,
  messageForSendCodeRefusal,
  messageForSignInError,
  messageForSwitchFailure,
  messagesForCreateRefusal,
  messagesForWorkspaceProblems,
  SLUG_HINT,
  WORKSPACES_UNAVAILABLE,
} from './messages';

const notAnswering = 'Consola Cloud’s service isn’t answering. Try again in a moment.';

describe('messageForActionFailure', () => {
  it('asks to wait after a 429', () => {
    expect(messageForActionFailure({ status: 429 })).toBe(
      'Too many sign-in attempts. Wait a minute and try again.',
    );
  });

  it('says the service is not answering for any other status', () => {
    expect(messageForActionFailure({ status: 500 })).toBe(notAnswering);
    expect(messageForActionFailure({})).toBe(notAnswering);
  });

  it('says the service is not answering for a thrown error', () => {
    expect(messageForActionFailure(new TypeError('Failed to fetch'))).toBe(notAnswering);
    expect(messageForActionFailure(undefined)).toBe(notAnswering);
  });
});

describe('messageForSignInError', () => {
  it('says nothing when there is no error', () => {
    expect(messageForSignInError(null)).toBeNull();
  });

  it('says the sign-in was cancelled, whichever provider it was', () => {
    expect(messageForSignInError('access_denied')).toBe(
      'Sign-in was cancelled. Pick a way to sign in when you’re ready.',
    );
  });

  it('asks for an account with a verified address', () => {
    const sentence =
      'Consola Cloud needs an account with a verified email address. Verify it there, or use another way to sign in.';
    expect(messageForSignInError('unable_to_create_user')).toBe(sentence);
    expect(messageForSignInError('email_not_verified')).toBe(sentence);
    expect(messageForSignInError('email_not_found')).toBe(sentence);
  });

  it('says sign-in is open to a few companies during early access', () => {
    expect(messageForSignInError('early_access_only')).toBe(
      'Consola Cloud is in early access, open to a few companies for now. If yours is one of them, sign in with your work account.',
    );
  });

  it('says to sign in as before when the address has an account it could not join', () => {
    expect(messageForSignInError('account_not_linked')).toBe(
      'That address already has a Consola Cloud account. Sign in the way you did before, then try again.',
    );
  });

  it('asks to try again for a stale state and for any unknown code', () => {
    const sentence = 'Sign-in didn’t finish. Try again.';
    expect(messageForSignInError('state_mismatch')).toBe(sentence);
    expect(messageForSignInError('something_new')).toBe(sentence);
  });
});

describe('messageForSendCodeRefusal', () => {
  it('has a sentence for each refusal', () => {
    expect(messageForSendCodeRefusal('invalid-email')).toBe(
      'Enter an email address like name@company.com.',
    );
    expect(messageForSendCodeRefusal('early-access-only')).toBe(
      'Consola Cloud is in early access, open to a few companies for now. If yours is one of them, sign in with your work account.',
    );
    expect(messageForSendCodeRefusal('too-many-requests')).toBe(
      'Too many codes asked for. Wait a minute and try again.',
    );
    expect(messageForSendCodeRefusal('unavailable')).toBe(notAnswering);
  });
});

describe('messageForCodeRefusal', () => {
  it('says what went wrong with the code, and what to do next', () => {
    expect(messageForCodeRefusal('wrong')).toBe(
      'That code isn’t right. Check the email and type it again.',
    );
    expect(messageForCodeRefusal('expired')).toBe('That code has expired. Send a new one.');
    expect(messageForCodeRefusal('too-many-tries')).toBe('Too many wrong codes. Send a new one.');
    expect(messageForCodeRefusal('too-many-requests')).toBe(
      'Too many sign-in attempts. Wait a minute and try again.',
    );
    expect(messageForCodeRefusal('unavailable')).toBe(notAnswering);
  });
});

const slugRule = 'Use lowercase letters, digits and single dashes, up to 48 characters.';

describe('messagesForWorkspaceProblems', () => {
  it('puts each problem under the field it is about', () => {
    expect(messagesForWorkspaceProblems(['name_missing', 'slug_invalid'])).toEqual({
      name: 'Give the workspace a name.',
      slug: slugRule,
    });
    expect(messagesForWorkspaceProblems(['name_too_long'])).toEqual({
      name: 'Keep the name to 64 characters or fewer.',
    });
  });

  it('says nothing when there is no problem', () => {
    expect(messagesForWorkspaceProblems([])).toEqual({});
  });
});

describe('messagesForCreateRefusal', () => {
  it('shows the server’s problems under their fields', () => {
    expect(messagesForCreateRefusal({ kind: 'invalid', problems: ['slug_invalid'] })).toEqual({
      slug: slugRule,
    });
  });

  it('says the request was refused when the server named no problem the page knows', () => {
    expect(messagesForCreateRefusal({ kind: 'invalid', problems: [] })).toEqual({
      form: 'Consola Cloud didn’t accept this workspace. Check the details and try again.',
    });
  });

  it('asks for another slug when the one asked for is taken', () => {
    expect(messagesForCreateRefusal({ kind: 'slug-taken' })).toEqual({
      slug: 'Another workspace already has this slug. Pick another.',
    });
  });

  it('says the service is not answering when it is unavailable', () => {
    expect(messagesForCreateRefusal({ kind: 'unavailable' })).toEqual({ form: notAnswering });
  });
});

describe('messageForSwitchFailure', () => {
  it('says the person is no longer in a workspace the server did not find', () => {
    expect(messageForSwitchFailure({ kind: 'not-found' })).toBe(
      'You’re no longer in that workspace.',
    );
  });

  it('says the service is not answering when it is unavailable', () => {
    expect(messageForSwitchFailure({ kind: 'unavailable' })).toBe(notAnswering);
  });
});

describe('WORKSPACES_UNAVAILABLE', () => {
  it('says the list could not be loaded', () => {
    expect(WORKSPACES_UNAVAILABLE).toBe('Your workspaces couldn’t be loaded.');
  });
});

describe('the create form’s hints', () => {
  it('say what a slug may hold, and that it is unique', () => {
    expect(SLUG_HINT).toBe('Lowercase letters, digits and dashes. No two workspaces share one.');
  });
});
