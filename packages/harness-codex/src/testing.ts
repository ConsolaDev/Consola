// Codex's replay test kit, for tests only: its adapter over a replayed app-server
// (`replayAdapter`), the transcript's decoder and the provider host it runs on, and the
// transcripts the adapter's tests build (a session's preamble, its turns, the background command
// fixtures), which the orchestration's Codex replays build on too. Like
// `@consola/harness-testing`, which it builds on, it is test code: only tests and test kits
// import it.
export * from './server/CodexAdapterV2.testkit.ts';
export * from './server/CodexReplayTranscripts.testkit.ts';
// What the orchestration's tests name of Codex: its driver kind and the capabilities its adapter
// reports, so they take them from the test kit rather than the Node entry.
export {
  CODEX_DRIVER_KIND,
  CodexProviderCapabilitiesV2,
  normalizeCodexThreadLoadModelSelection,
} from './server/CodexAdapterV2.ts';
