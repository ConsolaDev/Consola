import { read, refused } from './read.js';
import type { ReadResult } from './read.js';

/**
 * The template a session's sandbox starts from: the host's `packages/host/sandbox-template/`,
 * built on the sandbox provider under this name. The runner starts every session from it, and the
 * host's `template:build` builds it, so both read the name here.
 */
export const SESSION_TEMPLATE = 'consola-session';

/**
 * The variable naming another template to build and start sessions from, in place of
 * `SESSION_TEMPLATE`: a branch can build its own (`consola-session-<branch>`, say) while another
 * runner keeps using the real one. It is not a secret.
 */
export const SESSION_TEMPLATE_VARIABLE = 'CONSOLA_SESSION_TEMPLATE';

/** Lower-case letters, digits and `-`, 63 at most, starting with a letter or a digit. */
const TEMPLATE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * The template `SESSION_TEMPLATE_VARIABLE`'s value names: `SESSION_TEMPLATE` when it is unset or
 * empty, else the value, when it is a template's name.
 */
export function readSessionTemplate(value: string | undefined): ReadResult<string> {
  if (value === undefined || value === '') return read(SESSION_TEMPLATE);
  return TEMPLATE_NAME.test(value)
    ? read(value)
    : refused(
        `\`${SESSION_TEMPLATE_VARIABLE}\` is not a template's name (lower-case letters, digits and -, 63 at most)`,
      );
}
