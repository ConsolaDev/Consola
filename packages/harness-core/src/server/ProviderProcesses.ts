import * as Context from "effect/Context";

/**
 * The agent CLIs this host owns, recorded so a host that restarts on the same state stops what a
 * previous one left running. A harness that spawns a CLI calls `register` with its pid before
 * letting it run, and calls what that returns once the CLI has exited; `hasOtherLiveOwner` says
 * another live host shares the state, so the harness leaves shared process groups alone.
 *
 * The host provides it (t3's server records them on Linux, `process/providerProcesses.ts`); the
 * default records nothing.
 */
export const ProviderProcesses = Context.Reference<{
  readonly register?: (pid: number) => () => void;
  readonly hasOtherLiveOwner: boolean;
}>("@consola/harness-core/server/ProviderProcesses", {
  defaultValue: () => ({ hasOtherLiveOwner: false }),
});
