/**
 * The ready-made agent teams a factory can start from, each the files of its folder under
 * templates/, as `templates.generated.ts` embeds them. A template that takes another's skills
 * names them here, so a skill is written once.
 */
import { TEMPLATE_FOLDERS } from './templates.generated';
import type { TeamFile } from './types';

const byPath = (a: TeamFile, b: TeamFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The files of each named skill of `folder`, which another template takes as they are. */
function skillsOf(folder: readonly TeamFile[], names: readonly string[]): TeamFile[] {
  return names.flatMap((name) => {
    const files = folder.filter((file) => file.path.startsWith(`skills/${name}/`));
    if (files.length === 0) throw new Error(`No template folder holds the skill \`${name}\`.`);
    return files;
  });
}

/** The code review team: an orchestrator that dispatches a review agent and posts its findings. */
export const CODE_REVIEW_TEAM_FILES: readonly TeamFile[] = TEMPLATE_FOLDERS['code-review-team'];

/** Codebase Q&A: an orchestrator alone, which answers questions about the repository, read-only. */
export const CODEBASE_QA_FILES: readonly TeamFile[] = TEMPLATE_FOLDERS['codebase-qa'];

/**
 * The bug fixer: an orchestrator that finds a reported bug's cause, has an implement agent fix it
 * on a branch with a test and a review agent review it, and opens one pull request. It takes the
 * code review team's skills.
 */
export const BUG_FIXER_FILES: readonly TeamFile[] = [
  ...TEMPLATE_FOLDERS['bug-fixer'],
  ...skillsOf(CODE_REVIEW_TEAM_FILES, ['code-quality', 'code-review', 'github']),
].sort(byPath);
