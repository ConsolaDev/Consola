import { createContext, useContext } from 'react';
import type { GitHubReturn } from '../domain/connections';

/**
 * A same-tab GitHub OAuth callback result intercepted by `App` and handed to the non-Settings
 * Dashboard surface that initiated Connect GitHub (Overview Setup Hub or Factory New Session).
 */
export type SheetGitHubReturn =
  | { kind: 'overview-hub'; workspaceId: string; returned: GitHubReturn }
  | { kind: 'factory-session'; workspaceId: string; factoryId: string; returned: GitHubReturn };

export type GitHubReturnContextValue = {
  pending: SheetGitHubReturn | null;
  clear: () => void;
};

export const GitHubReturnContext = createContext<GitHubReturnContextValue>({
  pending: null,
  clear: () => {},
});

/** Reads a pending same-tab GitHub OAuth return for Overview Setup Hub or Factory Session. */
export function useDashboardGitHubReturn(): GitHubReturnContextValue {
  return useContext(GitHubReturnContext);
}
