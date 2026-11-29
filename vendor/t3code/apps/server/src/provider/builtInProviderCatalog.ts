import type { ServerProvider } from "@consola/harness-core";
import type { ProviderDriverKind, ProviderInstanceId } from "@consola/conversation";
import type * as Stream from "effect/Stream";
import type { ManagedServerProvider } from "@consola/harness-core/server/snapshot";

export type ProviderSnapshotSource = {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly getSnapshot: ManagedServerProvider["getSnapshot"];
  readonly refresh: ManagedServerProvider["refresh"];
  readonly streamChanges: Stream.Stream<ServerProvider>;
};
