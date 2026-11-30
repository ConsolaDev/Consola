import type { OrchestrationV2AppThread } from './orchestrationV2.ts';
import type { ThreadPullRequestLink } from './threadPullRequest.ts';

/**
 * A pull request link's identity: its host, repository and number, as t3 keys one
 * (`source-control-core`'s `threadPullRequestKeyOf`), lower-cased. t3 also folds a host's other
 * names into one (a forge's aliases, read from its source-control registry); this client keeps
 * no registry, so a link the host re-sends under another name for the same forge is a new link.
 */
const linkKey = (link: Pick<ThreadPullRequestLink, 'host' | 'repository' | 'number'>): string =>
  `${link.host.trim().toLowerCase()}/${link.repository.trim().toLowerCase()}#${link.number}`;

/**
 * The thread with `updated` in place of the link it updates (`thread.pull-request.link-updated`),
 * as t3's projection applies it (`applyThreadPullRequestLinkUpdate`). A thread with no
 * `pullRequests` list keeps none: t3 reads an older thread's single linked pull request into one,
 * and the host's threads all carry the list.
 */
export function applyThreadPullRequestLinkUpdate(
  thread: OrchestrationV2AppThread,
  updated: ThreadPullRequestLink,
): OrchestrationV2AppThread {
  if (thread.pullRequests === undefined) return thread;
  const key = linkKey(updated);
  return {
    ...thread,
    pullRequests: thread.pullRequests.map((link) => (linkKey(link) === key ? updated : link)),
  };
}
