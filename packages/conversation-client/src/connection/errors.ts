import type { EnvironmentId } from "@consola/conversation";

import { msg } from "../i18n.ts";
import type { RemoteEnvironmentAuthError } from "../authorization/remote.ts";
import { detailFromError, translatableDetail } from "../errors/translatable.ts";
import {
  type ConnectionAttemptError,
  ConnectionBlockedError,
  ConnectionTransientError,
} from "./model.ts";

/** The host itself answered and refused the pass, which a new pass fixes. */
export function isHostCredentialRefusal(error: ConnectionAttemptError): boolean {
  return (
    error._tag === "ConnectionBlockedError" &&
    error.hop === "server" &&
    (error.reason === "authentication" || error.reason === "permission")
  );
}

/**
 * The host at the address serves another session than the one asked for. The sentence names only
 * the session asked for: the id the host answered with is the host's to choose.
 */
export function environmentMismatchError(input: {
  readonly expected: EnvironmentId;
}): ConnectionBlockedError {
  return new ConnectionBlockedError({
    reason: "configuration",
    ...translatableDetail(
      msg("This address now serves another session, not {expected}.", {
        expected: input.expected,
      }),
    ),
  });
}

/** What a failed request before the socket means for the connection (t3's `mapRemoteEnvironmentError`). */
export function mapRemoteEnvironmentError(error: RemoteEnvironmentAuthError): ConnectionAttemptError {
  switch (error._tag) {
    case "EnvironmentAuthInvalidError":
      return new ConnectionBlockedError({
        reason: "authentication",
        ...translatableDetail(msg("The environment credential is invalid.")),
        hop: "server",
        httpStatus: 401,
      });
    case "RemoteEnvironmentAuthTimeoutError":
      return new ConnectionTransientError({
        reason: "timeout",
        ...detailFromError(error),
        hop: "server",
      });
    case "RemoteEnvironmentAuthFetchError":
      return new ConnectionTransientError({
        reason: "network",
        ...detailFromError(error),
        hop: "server",
      });
    case "RemoteEnvironmentAuthUndeclaredStatusError":
      return new ConnectionTransientError({
        reason: "remote-unavailable",
        ...detailFromError(error),
        hop: "server",
        httpStatus: error.status,
      });
    case "RemoteEnvironmentAuthInvalidJsonError":
      return new ConnectionTransientError({
        reason: "remote-unavailable",
        ...detailFromError(error),
        hop: "server",
      });
  }
}
