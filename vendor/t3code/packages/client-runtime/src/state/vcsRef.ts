import type { VcsRef as ContractVcsRef } from "@t3tools/contracts";
import type { EnvironmentId } from "@consola/conversation";

export interface VcsRefTarget {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly query?: string | null;
}

export type VcsRef = ContractVcsRef;
