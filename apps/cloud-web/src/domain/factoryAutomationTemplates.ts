import { EMPTY_FILTER, uniqueAutomationName } from './factoryAutomations';
import type {
  AutomationEditorDraft,
  GitHubPrEventId,
  TriggerFilterDraft,
} from './factoryAutomations';

/*
 * Ready-to-add automation templates for the Factory Automations view.
 *
 * Every template produces a valid `automations/<name>/automation.md` using GitHub pull request
 * triggers that fire automatically in Consola Cloud. Templates added directly start disabled
 * (`enabled: false`) so nothing runs before the team reviews filters and enables it.
 */

export type ReadyTemplateCategory =
  | 'Code review'
  | 'Triage'
  | 'Security'
  | 'Release'
  | 'Documentation'
  | 'Reliability';

export const TEMPLATE_CATEGORIES: readonly ReadyTemplateCategory[] = [
  'Code review',
  'Triage',
  'Security',
  'Release',
  'Documentation',
  'Reliability',
];

export type ReadyAutomationTemplate = {
  readonly id: string;
  /** Default slug used for `automations/<slug>/automation.md`. */
  readonly slug: string;
  readonly title: string;
  readonly category: ReadyTemplateCategory;
  readonly summary: string;
  readonly events: readonly GitHubPrEventId[];
  readonly filter?: Partial<TriggerFilterDraft>;
  /** Short hints on what the automation reads or posts, shown in preview. */
  readonly touches: readonly string[];
  readonly prompt: string;
};

export const READY_AUTOMATION_TEMPLATES: readonly ReadyAutomationTemplate[] = [
  {
    id: 'pr-code-review',
    slug: 'review-pull-requests',
    title: 'PR code review',
    category: 'Code review',
    summary:
      'Reviews every non-draft pull request against repository conventions, edge cases, and test coverage, then posts a concise comment review.',
    events: ['pull_request_opened', 'pull_request_ready', 'pull_request_reopened'],
    touches: ['GitHub PR diff', 'Repository conventions', 'PR comment review'],
    prompt: [
      'A pull request needs a review.',
      '',
      'If the pull request is a draft, stop silently without posting.',
      '',
      'Otherwise read the repository conventions (`AGENTS.md`, `CLAUDE.md`, or local style guides if present) and inspect the full diff. Focus on correctness bugs, regressions, unhandled edge cases, missing tests, and boundary violations. Ignore purely stylistic nitpicks already enforced by linters.',
      '',
      'Post one concise GitHub comment review (never an approval or request for changes) grouping findings by severity with exact file paths and line references. If there are no substantive findings, post a short comment saying the diff looks clean. End with a one-paragraph summary and the pull request link.',
    ].join('\n'),
  },
  {
    id: 'pr-triage-conventions',
    slug: 'triage-pull-requests',
    title: 'PR triage & conventions check',
    category: 'Triage',
    summary:
      'Checks new pull requests for clear scope, linked issues, repo guidelines, and test plan, then suggests labels or missing context.',
    events: ['pull_request_opened'],
    touches: ['GitHub PR metadata', 'CLAUDE.md / AGENTS.md', 'PR triage comment'],
    prompt: [
      'A new pull request was opened. Perform a fast triage and conventions check:',
      '',
      '1. Verify the PR title and description explain what changed and why, and note whether an issue or ticket is linked.',
      '2. Check repository conventions (`AGENTS.md`, `CLAUDE.md`, PR templates, and package boundaries) against the touched files.',
      '3. Identify which subsystem or team owns the touched areas and suggest appropriate labels or reviewers.',
      '4. Flag if behavior changed without matching unit or integration tests.',
      '',
      'Post a brief, scannable checklist comment on the PR only if something is missing or notable; otherwise summarize your check cleanly in your final message.',
    ].join('\n'),
  },
  {
    id: 'security-secrets-guard',
    slug: 'security-pr-guard',
    title: 'Security & secrets guard',
    category: 'Security',
    summary:
      'Audits pull requests for auth bypasses, injection risks, exposed credentials, and risky dependency changes on open and every push.',
    events: ['pull_request_opened', 'pull_request_synchronized'],
    touches: ['GitHub PR diff', 'Auth & input boundaries', 'Dependency manifests'],
    prompt: [
      'Run a focused security review on this pull request diff.',
      '',
      'Inspect changed files for:',
      '- Hardcoded credentials, API keys, tokens, or secrets logged to stdout/errors.',
      '- Missing authentication, authorization, or tenant/workspace scoping checks.',
      '- Injection vectors (SQL, shell, SSRF, XSS, unsafe redirects, path traversal).',
      '- New or upgraded dependencies with risky permissions or postinstall scripts.',
      '',
      'If you find a concrete vulnerability or credential leak, post a clear comment on the pull request explaining the exact risk, affected file and lines, and a recommended fix. If no security issues are found, do not post noisy comments — simply report a clean check in your final summary.',
    ].join('\n'),
  },
  {
    id: 're-review-on-push',
    slug: 're-review-on-push',
    title: 'Follow-up re-review on push',
    category: 'Code review',
    summary:
      'Checks newly pushed commits against earlier review comments and summarizes what was resolved and what still needs attention.',
    events: ['pull_request_synchronized'],
    touches: ['Incremental commits', 'Existing PR threads', 'Follow-up summary'],
    prompt: [
      'New commits were pushed to an open pull request.',
      '',
      'If the pull request is a draft, stop silently without posting.',
      '',
      'Read existing review comments on the pull request and inspect the commits pushed since the last review. Verify whether prior findings were addressed without introducing regressions, and check newly added code for bugs or missing tests.',
      '',
      'Post a short follow-up comment summarizing which prior items are resolved and calling out any remaining or newly introduced issues.',
    ].join('\n'),
  },
  {
    id: 'breaking-change-watch',
    slug: 'breaking-change-watch',
    title: 'Schema & breaking-change watch',
    category: 'Reliability',
    summary:
      'Flags database migrations, OpenAPI/schema edits, and public contract changes for backwards-compatibility risks before merge.',
    events: ['pull_request_opened', 'pull_request_ready'],
    filter: {
      baseBranchesIn: ['main'],
    },
    touches: ['Migrations & schemas', 'API contracts', 'Rollout safety note'],
    prompt: [
      'Inspect this pull request targeting `main` for breaking changes and rollout hazards.',
      '',
      'Check for:',
      '- Destructive database migrations (dropped columns, non-null additions without defaults, lock-heavy index builds).',
      '- Breaking changes to HTTP contracts, OpenAPI specs, event payloads, or shared package exports.',
      '- Environment variable or configuration changes that require coordinated deployment.',
      '',
      'If none of these areas are touched, finish quietly without commenting on the PR. Otherwise post a concise rollout checklist on the pull request detailing compatibility impact and safe deployment steps.',
    ].join('\n'),
  },
  {
    id: 'release-notes-on-merge',
    slug: 'release-notes-on-merge',
    title: 'Release notes on merge',
    category: 'Release',
    summary:
      'Summarizes user-facing changes, changelog entries, and migration notes whenever a pull request merges into main.',
    events: ['pull_request_merged'],
    filter: {
      baseBranchesIn: ['main'],
    },
    touches: ['Merged PR diff', 'Release note draft', 'Migration callouts'],
    prompt: [
      'A pull request just merged into `main`.',
      '',
      'Read the merged diff and PR description, then produce a crisp release-note entry suitable for a changelog or team digest:',
      '- **Category**: Feature, Fix, Performance, or Internal.',
      '- **What changed**: 1–2 plain-English sentences for readers who did not write the code.',
      '- **Operator or migration impact**: note any env vars, migrations, or follow-up steps (or "None").',
      '',
      'Keep the summary concise and accurate to the code that actually merged.',
    ].join('\n'),
  },
  {
    id: 'docs-sync-on-merge',
    slug: 'sync-docs-on-merge',
    title: 'Docs sync on merge',
    category: 'Documentation',
    summary:
      'Detects merged code changes that make READMEs, AGENTS guides, or API docs stale and proposes exact doc updates.',
    events: ['pull_request_merged'],
    filter: {
      baseBranchesIn: ['main'],
    },
    touches: ['Merged diff', 'README / docs / AGENTS.md', 'Follow-up PR'],
    prompt: [
      'A pull request just merged into `main`. Check whether it made any repository documentation (`README.md`, `AGENTS.md`, `docs/`, or API guides) outdated.',
      '',
      'If routes, CLI flags, environment variables, setup steps, or architectural rules changed and the matching documentation still describes the old behavior, prepare a minimal, accurate documentation update on a new branch and open a follow-up pull request referencing the merged PR.',
      '',
      'If existing documentation is already accurate or the change is purely internal, do not open a pull request — state in your final message that no doc update is needed.',
    ].join('\n'),
  },
];

/** Builds a clean, editable draft from a ready template, picking an unused slug. */
export function draftFromReadyTemplate(
  template: ReadyAutomationTemplate,
  existingNames: ReadonlySet<string>,
  { enabled = false }: { enabled?: boolean } = {},
): AutomationEditorDraft {
  return {
    name: uniqueAutomationName(template.slug, existingNames),
    enabled,
    agent: null,
    rules: [
      {
        id: 'rule-1',
        events: [...template.events],
        filter: { ...EMPTY_FILTER, ...template.filter },
      },
    ],
    customTriggers: [],
    prompt: template.prompt,
  };
}

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** Filters ready templates by optional category and free-text query. */
export function matchingReadyTemplates(
  category: ReadyTemplateCategory | 'all',
  query: string,
): ReadyAutomationTemplate[] {
  const q = normalizeQuery(query);
  return READY_AUTOMATION_TEMPLATES.filter((template) => {
    if (category !== 'all' && template.category !== category) return false;
    if (q === '') return true;
    const haystack = [
      template.title,
      template.slug,
      template.category,
      template.summary,
      template.prompt,
      ...template.touches,
      ...template.events,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}
