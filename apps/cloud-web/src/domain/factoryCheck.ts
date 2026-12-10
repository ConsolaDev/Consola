import { checkAgentTeamFiles } from '@consola/factory-spec';
import { problemOf } from './factoryProblems';
import type { FactoryProblem } from './factoryProblems';

/**
 * A factory's files checked as the person edits them, as an agent team's, with the very function
 * the API's `checkFactoryFiles` (`apps/cloud-api/src/company/domain/factory.ts`) checks a save
 * with: factory-spec's `checkAgentTeamFiles`. So what the page says before a save is what the API
 * would say, but for the limits only the API keeps (how many files and bytes a factory may hold),
 * which its answer to the save says.
 *
 * It reads `factory.yml` (its version, the factory's name and alias, its repositories and
 * defaults; a set with none, or a version 1 file, is a problem), every agent, automation and skill and the
 * references across them, and says of any other path what it is: a file in the old steps format
 * (`automations/<name>.yaml`, `agents/<name>.md`) says where the team keeps the same thing.
 *
 * This module carries the parsers (YAML, the schema) and is the one the page loads late, with
 * `import()`, once a factory's definition opens.
 */
export function checkFactory(
  files: ReadonlyArray<{ path: string; content: string }>,
): FactoryProblem[] {
  return checkAgentTeamFiles(files).map(problemOf);
}
