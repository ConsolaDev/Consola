/**
 * A name in a factory: an automation's (people type it into `run_automation`
 * and see it in history), and an agent's, a skill's or an automation file's,
 * whose name is its path. Its own module so `steps.ts` and `schema.ts`, which
 * import each other's values, can both use it without a cycle.
 */
export const AUTOMATION_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * A name in an agent team: an agent's, an automation's or a skill's, its folder's, and the
 * factory's own alias in `factory.yml`.
 */
export const TEAM_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/**
 * A model's id, as an agent team names one (an agent's `model:`, `factory.yml`'s
 * `defaults.model`): the rule the runner protocol carries a run's models by, copied here, since
 * this package imports no workspace package. A model outside it would be saved, then fail every
 * run, so a save refuses it. `apps/cloud-api`'s `factoryModels.test.ts` fails when the two differ.
 */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

/** What a model id `MODEL_ID_PATTERN` refuses is told, for the key that holds it. */
export const modelIdWords = (key: string) =>
  `Expected \`${key}\` to be a model id: a letter or a digit, then letters, digits, \`.\`, \`_\`, \`:\`, \`/\` or \`-\`, at most 128 characters, e.g. \`claude-sonnet-5-5\`.`;
