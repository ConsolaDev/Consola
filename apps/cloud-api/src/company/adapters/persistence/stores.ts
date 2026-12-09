import type {
  CloudSessionStore,
  ConversationRecordStore,
  FactoryStarStore,
  FactoryStore,
  HealthProbe,
  ModelKeyStore,
  RunnerLeaseStore,
  RunStore,
  SandboxLinkStore,
  TeamStore,
} from '../../application/ports.js';
import { createCloudSessionStore } from './cloudSessions.js';
import { createConversationRecordStore } from './conversationRecords.js';
import type { Database } from './database.js';
import { createFactoryStore } from './factories.js';
import { createFactoryStarStore } from './factoryStars.js';
import { createHealthProbe } from './healthProbe.js';
import { createModelKeyStore } from './modelKeys.js';
import { createRunnerLeaseStore } from './runnerLeases.js';
import { createRunStore } from './runs.js';
import { createSandboxLinkStore } from './sandboxLinks.js';
import { createTeamStore } from './teams.js';

/** Every port the use cases need, on one Drizzle database. */
export function createDrizzleStores(db: Database): {
  health: HealthProbe;
  teams: TeamStore;
  factories: FactoryStore;
  factoryStars: FactoryStarStore;
  runs: RunStore;
  cloudSessions: CloudSessionStore;
  conversationRecords: ConversationRecordStore;
  sandboxLinks: SandboxLinkStore;
  runnerLeases: RunnerLeaseStore;
  modelKeys: ModelKeyStore;
} {
  return {
    health: createHealthProbe(db),
    teams: createTeamStore(db),
    factories: createFactoryStore(db),
    factoryStars: createFactoryStarStore(db),
    runs: createRunStore(db),
    cloudSessions: createCloudSessionStore(db),
    conversationRecords: createConversationRecordStore(db),
    sandboxLinks: createSandboxLinkStore(db),
    runnerLeases: createRunnerLeaseStore(db),
    modelKeys: createModelKeyStore(db),
  };
}
