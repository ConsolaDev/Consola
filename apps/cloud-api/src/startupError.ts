import { secretsOf } from './config.js';
import type { CloudConfig } from './config.js';

const HIDDEN = '<hidden>';

/** The most specific message an error carries: a failed query's database answer, say. */
function innermostMessage(error: unknown): string | undefined {
  let message: string | undefined;
  const seen = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (current.message.trim() !== '') {
      message = current.message;
    } else if (current instanceof AggregateError) {
      // A host with several addresses that all refuse rejects with one of these, unworded.
      const errors: unknown[] = current.errors;
      const first = errors.find(
        (each): each is Error => each instanceof Error && each.message !== '',
      );
      if (first) message = first.message;
    }
    current = current.cause;
  }
  return message;
}

/**
 * One plain line for a failure while the API starts: the error's own words, never the database
 * address or its password, `BETTER_AUTH_SECRET`, the Google or GitHub client secrets (the GitHub
 * App's and the sign-in app's), the webhook secret, the runner's secret, the pass key, the
 * connection and session secrets keys, the gateway's secret, the relay's, or an MCP sign-in client's
 * secret (`MCP_OAUTH_CLIENTS`).
 */
export function describeStartupFailure(error: unknown, config: CloudConfig): string {
  const message =
    error instanceof Error ? innermostMessage(error) : String(error).trim() || undefined;
  const firstLine = message?.split('\n')[0]?.trim();
  if (!firstLine) return 'An unexpected error occurred.';
  return secretsOf(config).reduce((line, secret) => line.split(secret).join(HIDDEN), firstLine);
}
