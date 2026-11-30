import type { PullRequestChangeBreakdown } from '../contracts/index.ts';
import { summarizeChangedFiles } from '../shared/changedFileKind.ts';
import type { ProviderFileStats } from '../sourceControl/core/PullRequestProvider.ts';

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
