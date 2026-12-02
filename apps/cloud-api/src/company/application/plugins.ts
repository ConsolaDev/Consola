import type { Plugins } from './pluginViews.js';
import { mayManageConnections } from '../domain/connections.js';

/** The plugins' use cases, answering for a workspace with none until their stores land. */
export function createPlugins(): Plugins {
  return {
    list: async (caller) => ({
      canManage: mayManageConnections(caller.role),
      gitHub: 'not_connected',
      marketplaces: [],
      suggested: [],
      plugins: [],
      components: { skills: [], mcpServers: [], agents: [], commands: [], hooks: [] },
    }),
    addMarketplace: async (caller) =>
      mayManageConnections(caller.role)
        ? { kind: 'repository-unavailable' }
        : { kind: 'not-allowed' },
    marketplace: async () => ({ kind: 'marketplace-not-found' }),
    refreshMarketplace: async () => ({ kind: 'marketplace-not-found' }),
    removeMarketplace: async () => ({ kind: 'marketplace-not-found' }),
    preview: async () => ({ kind: 'marketplace-not-found' }),
    install: async () => ({ kind: 'marketplace-not-found' }),
    plugin: async () => ({ kind: 'plugin-not-found' }),
    update: async () => ({ kind: 'plugin-not-found' }),
    remove: async () => ({ kind: 'plugin-not-found' }),
  };
}
