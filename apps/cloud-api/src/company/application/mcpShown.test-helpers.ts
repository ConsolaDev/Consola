import type { Caller } from '../domain/caller.js';
import type { ConnectionStore } from './connectionPorts.js';
import type { McpConnectionEdit, McpConnections, McpCredentialsInput } from './mcpConnections.js';
import type { McpSignIn, SignInShown } from './mcpSignIn.js';

/**
 * The use cases as a page calls them, for tests: a change sends the `credentialVersion` the person
 * was shown, which is the connection's as the call is made unless the test says another.
 */
type MaySay<T> = T extends unknown
  ? Omit<T, 'credentialVersion'> & { credentialVersion?: number }
  : never;

export type ShownCredentials = MaySay<McpCredentialsInput>;

type Where = { store: () => Pick<ConnectionStore, 'findMcp'> };

async function versionNow({ store }: Where, caller: Caller, connectionId: string) {
  return (await store().findMcp(caller.workspaceId, connectionId))?.credentialVersion ?? 0;
}

export function shownConnections(cases: McpConnections, where: Where) {
  return {
    ...cases,
    async edit(caller: Caller, connectionId: string, change: MaySay<McpConnectionEdit>) {
      const credentialVersion = await versionNow(where, caller, connectionId);
      return cases.edit(caller, connectionId, { credentialVersion, ...change });
    },
    async replaceCredentials(caller: Caller, connectionId: string, input: ShownCredentials) {
      const credentialVersion = await versionNow(where, caller, connectionId);
      return cases.replaceCredentials(caller, connectionId, { credentialVersion, ...input });
    },
  };
}

export function shownSignIn(cases: McpSignIn, where: Where) {
  return {
    ...cases,
    async start(caller: Caller, connectionId: string, shown: MaySay<SignInShown>) {
      const credentialVersion = await versionNow(where, caller, connectionId);
      return cases.start(caller, connectionId, { credentialVersion, ...shown });
    },
  };
}
