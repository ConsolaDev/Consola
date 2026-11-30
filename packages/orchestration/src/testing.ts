// Consola's entry (vendor/t3code/UPSTREAM.md): t3's shared orchestrator replay
// testkit and its fixtures, from the lifted server files, under t3's names.
// For tests only: it builds t3's OrchestratorV2 over SQLite.
export * from './orchestration-v2/testkit/OrchestratorScenario.ts';
export * as ProviderReplayHarness from './orchestration-v2/testkit/ProviderReplayHarness.ts';
export * as ProviderReplayFixtures from './orchestration-v2/testkit/ProviderReplayFixtures.ts';
export * as ProjectionReplay from './orchestration-v2/testkit/ProjectionReplay.ts';
export * as ReplayFixtureShared from './orchestration-v2/testkit/fixtures/shared.ts';
export { ORCHESTRATOR_REPLAY_FIXTURES } from './orchestration-v2/testkit/fixtures/index.ts';
