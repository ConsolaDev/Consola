/**
 * Taking a run's own secrets (its agents' relay tokens) out of text before anything bounds it.
 * The runner scrubs what the host prints too, of these and its own secrets; but the host cuts a
 * summary first, and a cut token no longer matches, so the host takes them out of the whole text.
 * Pure: it is handed the secrets.
 */
import type { AgentRun } from '@consola/runner-protocol';

const REDACTED = '[redacted]';
/** What marks text that was cut, here and in a harness's failure (`makeProviderFailure`). */
const CUT = '…';
/** The fewest characters of a secret's start that are taken out: fewer tell nothing of it. */
const FRAGMENT_MIN = 4;

/** The secrets a run was handed: the relay token of each of its agents. */
export const secretsOfRun = (run: Pick<AgentRun, 'relay'>): readonly string[] =>
  (run.relay?.agents ?? []).map((each) => each.token);

/** `text` without the start of a secret it ends in. */
const withoutTrailingStart = (text: string, secrets: readonly string[]): string => {
  let longest = 0;
  for (const secret of secrets) {
    const most = Math.min(secret.length - 1, text.length);
    for (let length = most; length >= FRAGMENT_MIN && length > longest; length -= 1) {
      if (text.endsWith(secret.slice(0, length))) longest = length;
    }
  }
  return longest === 0 ? text : `${text.slice(0, text.length - longest)}${REDACTED}`;
};

/**
 * `text` with every one of `secrets` taken out, and the start of one wherever it was cut already:
 * at each `…`, and at its end.
 */
export const withoutSecrets = (text: string, secrets: readonly string[]): string => {
  let whole = text;
  for (const secret of secrets) whole = whole.split(secret).join(REDACTED);
  return whole
    .split(CUT)
    .map((part) => withoutTrailingStart(part, secrets))
    .join(CUT);
};

/** `text` on one line, its whitespace folded, with `secrets` taken out before and after. */
export const oneLineWithoutSecrets = (text: string, secrets: readonly string[]): string =>
  withoutSecrets(withoutSecrets(text, secrets).replaceAll(/\s+/g, ' ').trim(), secrets);
