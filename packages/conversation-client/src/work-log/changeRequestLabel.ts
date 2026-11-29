/**
 * What a pull request tool's row calls the change request it names. t3 asks its source-control
 * registry (`client-runtime`'s `sourceControlClients`, built from `source-control-definitions`),
 * which knows every forge's URLs and words; this client has no registry, so it reads the two URL
 * shapes the forges Consola connects use (GitHub's `/pull/<n>`, GitLab's `/-/merge_requests/<n>`)
 * and says "PR" otherwise, as t3 does for a host it does not know.
 */
export interface ChangeRequestUrlTarget {
  readonly number: number;
  readonly shortLabel: string;
}

const GITHUB_PULL = /^\/[^/]+\/[^/]+\/pull\/(\d+)(?:\/|$)/;
const GITLAB_MERGE_REQUEST = /\/-\/merge_requests\/(\d+)(?:\/|$)/;

/** The default label, for a tool that names its change request by number alone. */
export const DEFAULT_CHANGE_REQUEST_LABEL = "PR";

export function changeRequestUrlTarget(url: string): ChangeRequestUrlTarget | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const github = GITHUB_PULL.exec(parsed.pathname);
  if (github?.[1] !== undefined) return { number: Number(github[1]), shortLabel: "PR" };
  const gitlab = GITLAB_MERGE_REQUEST.exec(parsed.pathname);
  if (gitlab?.[1] !== undefined) return { number: Number(gitlab[1]), shortLabel: "MR" };
  return null;
}
