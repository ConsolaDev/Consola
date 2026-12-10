import { CODE_REVIEW_TEAM_FILES, suggestFactoryAlias } from '@consola/factory-spec';
import { newFactoryFiles } from './factory.js';
import type { FactoryFile } from './factory.js';

/**
 * What making a factory named `name` hands the factory store, as `createFactory` does: the alias
 * the web app would suggest for the name, and a first version holding the `factory.yml` that
 * names it.
 */
export function factoryMaking(name: string, teamId: string, personId: string) {
  const identity = { name, alias: suggestFactoryAlias(name) };
  return { ...identity, teamId, personId, files: newFactoryFiles(identity) };
}

/**
 * factory-spec's code review team, its own `factory.yml` listing `repos` instead of none: the
 * template as a factory that works in those repositories holds it.
 */
export function codeReviewTeamIn(repos: readonly string[]): FactoryFile[] {
  return CODE_REVIEW_TEAM_FILES.map((file) => {
    if (file.path !== 'factory.yml') return file;
    if (!file.content.includes('\nrepos: []\n')) throw new Error('the template lists repos');
    return {
      ...file,
      content: file.content.replace('\nrepos: []\n', `\nrepos: [${repos.join(', ')}]\n`),
    };
  });
}
