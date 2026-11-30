import type { EnvironmentId } from '@consola/conversation';

import { msg } from '../i18n.ts';
import type { RemoteEnvironmentAuthError } from '../authorization/remote.ts';
import type { HostAddressRefusal } from './address.ts';
import { detailFromError, translatableDetail } from '../errors/translatable.ts';
import { ConnectionBlockedError, ConnectionTransientError } from './model.ts';
import type { ConnectionAttemptError } from './model.ts';

/** The host itself answered and refused the pass, which a new pass fixes. */
export function isHostCredentialRefusal(error: ConnectionAttemptError): boolean {
  return (
    error._tag === 'ConnectionBlockedError' &&
    error.hop === 'server' &&
    (error.reason === 'authentication' || error.reason === 'permission')
  );
}

/**
 * The host at the address, or behind the port, serves another session than the one asked for.
 * The sentence names only the session asked for: the id the host answered with is the host's to
 * choose. Over a port (`overPort`) there is no address to name, so the port gets its own sentence.
 */
export function environmentMismatchError(input: {
  readonly expected: EnvironmentId;
  readonly overPort?: boolean;
}): ConnectionBlockedError {
  return new ConnectionBlockedError({
    reason: 'configuration',
    ...translatableDetail(
      input.overPort === true
        ? msg('This port reaches a host that does not serve {expected}.', {
            expected: input.expected,
          })
        : msg('This address now serves another session, not {expected}.', {
            expected: input.expected,
          }),
    ),
  });
}

/** Why the address is refused, in a sentence that names the host by its label, never the address. */
const ADDRESS_REFUSALS = {
  'not-a-url': 'The address of {host} is not a URL.',
  'not-http': 'The address of {host} is not an http or https address.',
  'plain-http-off-loopback':
    'The address of {host} is plain http off this machine, which would send its pass in clear.',
  'not-an-origin':
    'The address of {host} carries more than an origin (a path, a query, a fragment or user info).',
  'not-the-session-gateway-address':
    "The address of {host} is not the session gateway's address for its session.",
} as const satisfies Record<HostAddressRefusal, string>;

/**
 * A host address the client will not send a pass to (`./address.ts`): a blocked connection,
 * since no retry changes the address.
 */
export function hostAddressRefusedError(
  host: string,
  refusal: HostAddressRefusal,
): ConnectionBlockedError {
  return new ConnectionBlockedError({
    reason: 'configuration',
    ...translatableDetail(msg(ADDRESS_REFUSALS[refusal], { host })),
  });
}

/** What a failed request before the socket means for the connection (t3's `mapRemoteEnvironmentError`). */
export function mapRemoteEnvironmentError(
  error: RemoteEnvironmentAuthError,
): ConnectionAttemptError {
  switch (error._tag) {
    case 'EnvironmentAuthInvalidError':
      return new ConnectionBlockedError({
        reason: 'authentication',
        ...translatableDetail(msg('The environment credential is invalid.')),
        hop: 'server',
        httpStatus: 401,
      });
    case 'RemoteEnvironmentAuthTimeoutError':
      return new ConnectionTransientError({
        reason: 'timeout',
        ...detailFromError(error),
        hop: 'server',
      });
    case 'RemoteEnvironmentAuthFetchError':
      return new ConnectionTransientError({
        reason: 'network',
        ...detailFromError(error),
        hop: 'server',
      });
    case 'RemoteEnvironmentAuthUndeclaredStatusError':
      return new ConnectionTransientError({
        reason: 'remote-unavailable',
        ...detailFromError(error),
        hop: 'server',
        httpStatus: error.status,
      });
    case 'RemoteEnvironmentAuthInvalidJsonError':
      return new ConnectionTransientError({
        reason: 'remote-unavailable',
        ...detailFromError(error),
        hop: 'server',
      });
  }
}
