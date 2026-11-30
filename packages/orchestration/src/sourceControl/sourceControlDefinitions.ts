import type { SourceControlDriver } from './core/driver.ts';
import { makeSourceControlDefinitionRegistry } from './core/definition.ts';
import * as GitHub from './github/definition.ts';

/**
 * The forges whose clients the registry offers: none. t3's forge clients (GitHub's, GitLab's,
 * Bitbucket's, Azure DevOps', Forgejo's and the rest, the `source-control-*` packages) stayed
 * with t3 (42.54, CON-222): Consola has its own GitHub connection, and the orchestration keeps
 * only the git it runs. So no host offers a forge's pull request views or actions here.
 */
export const BUILT_IN_SOURCE_CONTROL_DRIVER_LIST: readonly SourceControlDriver[] = [];

/**
 * What a remote or a change request's URL says, for GitHub alone: t3's GitHub definition
 * (`github/definition.ts`, pure data: its URLs, repository keys and terms), so a repository's
 * identity and a pull request's link keep reading as t3 read them for github.com. Every other
 * forge's remote reads as an unknown host.
 */
export const sourceControlDefinitions = makeSourceControlDefinitionRegistry([GitHub.definition], {
  recognizeRemotesIn: [GitHub.definition.kind],
});

/** A host CLI command that merges or closes a change request, such as `gh pr merge`. */
export const isChangeRequestCloseCommand = (command: string) =>
  sourceControlDefinitions.definitions.some(
    (definition) => definition.changeRequestCloseCommand?.test(command) === true,
  );

// A quoted or bare shell word. An unclosed quote, as Codex's `/bin/zsh -lc "gh pr merge 19"`
// leaves after the match, runs to the end. A closed one right after `=` stays in that word and is
// unquoted before matching, so `--id="19"` names 19 and `--subject="20"` names none, while the
// wrapper's closing quote in `-lc "gh pr merge 19" > "log"` still ends the word `19`.
const SHELL_WORD =
  /"((?:\\[\s\S]|[^"\\])*)"?|'([^']*)'?|((?:\\[\s\S]|[^\s"'\\])+(?:(?<==)(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'))?)/gu;
// A whole word that names one, so a number inside `--subject "Release 20"` does not. Of the
// hosts' close commands only Azure's selects one with a flag, so `--subject=2026` and
// `--body=<pull request URL>` are option text.
const NAMED_CHANGE_REQUEST = /^(?:--id=)?#?(\d+)$|^(?!-)\S*\/(?:pulls?|merge_requests)\/(\d+)\/?$/u;

/**
 * The change request numbers a merge or close command names, or "any" when one names none, as a
 * bare `gh pr merge` on the checked-out branch or `gh stack merge` does.
 */
export function changeRequestsClosedBy(command: string): ReadonlySet<number> | 'any' {
  const named = new Set<number>();
  for (const { changeRequestCloseCommand: close } of sourceControlDefinitions.definitions) {
    if (close === undefined) continue;
    for (const match of command.matchAll(new RegExp(close.source, `${close.flags}g`))) {
      // From the match's start, since Azure's match runs through `--id` to `--status`.
      const args = command.slice(match.index).split(/[;&|\n]/u, 1)[0] ?? '';
      // Every host's merge and close takes one change request, so any later one is option text.
      let target: string | undefined;
      for (const [, double, single, bare] of args.matchAll(SHELL_WORD)) {
        // A comment ends the command.
        if (bare !== undefined && /^#(?!\d+$)/u.test(bare)) break;
        const word = double ?? single ?? bare?.replaceAll(/\\([\s\S])|["']/gu, '$1') ?? '';
        const [, number, url] = NAMED_CHANGE_REQUEST.exec(word) ?? [];
        target = number ?? url;
        if (target !== undefined) break;
      }
      if (target === undefined) return 'any';
      named.add(Number(target));
    }
  }
  return named.size === 0 ? 'any' : named;
}
