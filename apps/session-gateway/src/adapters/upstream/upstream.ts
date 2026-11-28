import type { Upstream } from '../../application/ports.js';

/**
 * How long a session's host has to start answering, in milliseconds. Once it has, its body is
 * relayed for as long as it takes: a whole thread's snapshot can be large.
 */
export const HOST_ANSWER_TIMEOUT_MS = 30_000;

/**
 * Requests to sessions' hosts over `fetch`, as the gateway built them (a redirect is the
 * request's own `manual`, so an answer, never followed). A host that has not started answering
 * within `timeoutMs` is given up on. Nothing is logged here.
 */
export function fetchUpstream(timeoutMs = HOST_ANSWER_TIMEOUT_MS): Upstream {
  return {
    async send(request) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await fetch(request, { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
