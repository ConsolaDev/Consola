import { msg } from "../i18n.ts";
import { translatableDetail } from "../errors/translatable.ts";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@consola/conversation";

import { ConnectionBlockedError } from "./model.ts";
import type { HostEnvironmentDescriptor } from "../rpc/hostWire.ts";

/**
 * Why the host's orchestration protocol keeps this client from connecting, or null when it does
 * not. `host` is the name the app gave the host (its target's label): the descriptor's own label
 * is the host's to choose, so it never reaches Consola's sentences.
 */
export function orchestrationProtocolCompatibilityError(
  descriptor: HostEnvironmentDescriptor,
  host: string,
): ConnectionBlockedError | null {
  // Servers shipped before negotiation use the original wire protocol.
  const serverProtocolVersion = descriptor.orchestrationProtocolVersion ?? 1;
  if (serverProtocolVersion === ORCHESTRATION_PROTOCOL_VERSION) {
    return null;
  }
  return serverProtocolVersion > ORCHESTRATION_PROTOCOL_VERSION
    ? new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(
          msg(
            "This client is not supported by this host. Update the app to connect to {host}.",
            { host },
          ),
        ),
      })
    : new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(
          msg("This client requires a newer host. Update {host} to connect.", { host }),
        ),
      });
}

/** The socket URL with the orchestration protocol this client speaks, which the host checks. */
export function appendOrchestrationProtocol(socketUrl: string): string {
  const url = new URL(socketUrl);
  url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));
  return url.toString();
}
