import { makeThreadPullRequests } from './core/threadPullRequests.ts';

import { sourceControlDefinitions } from './sourceControlDefinitions.ts';

export { visibleThreadPullRequests } from '../shared/threadPullRequests.ts';

export const {
  normalizeThreadPullRequestKey,
  legacyThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestKeyOf,
  resolveThreadPullRequestChains,
  threadPullRequestsOf,
  applyThreadPullRequestLinkUpdate,
} = makeThreadPullRequests(sourceControlDefinitions);
