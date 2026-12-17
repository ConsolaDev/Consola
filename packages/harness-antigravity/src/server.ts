// What a host registers Antigravity with: its driver, its folder-file reader, and the two services
// the driver and its usage reader read, which a host provides
// (`AntigravityInstallation.AntigravityInstallation.layerLazy`, `AntigravityUsage.layer`).
export { AntigravityDriver, type AntigravityDriverEnv } from './server/AntigravityDriver.ts';
export {
  ANTIGRAVITY_FOLDER_FILES,
  readAntigravityFolderFiles,
} from './server/AntigravityFolderFiles.ts';
export * as AntigravityAdapterV2 from './server/AntigravityAdapterV2.ts';
export * as AntigravityInstallation from './server/AntigravityInstallation.ts';
export * as AntigravityUsage from './server/AntigravityUsage.ts';
