/**
 * The info panel's sections, in the one order they are drawn: Environment,
 * Branch, Pull request, Lineage (the subagents), then Background (`running`: what the agent left
 * running). A section a later design adds is appended here, and its fold state is kept under its
 * id (`settingsStore.infoSectionOpen`).
 */
export type InfoSectionId = 'environment' | 'branch' | 'pull-request' | 'subagents' | 'running';

export const INFO_SECTION_IDS: readonly InfoSectionId[] = [
  'environment',
  'branch',
  'pull-request',
  'subagents',
  'running',
];
