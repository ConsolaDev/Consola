/**
 * Consola's harness records, as desktop main hands them to the machine host, and the harness
 * instance each one becomes. A record is a launch description (`apps/desktop/docs/harnesses.md`,
 * "Harnesses Are Launch Descriptions"): which CLI, which binary, which config folder, which extra arguments.
 * The machine host writes each as a provider instance into the orchestration's settings
 * (`providerInstances`), where t3's hydration makes it a harness instance; so a harness that pins
 * its own `CLAUDE_CONFIG_DIR` keeps its own login and history, and one that pins nothing resolves
 * as the ambient environment does (an empty `homePath` inherits `CLAUDE_CONFIG_DIR` or
 * `CODEX_HOME` from the machine host's environment, an empty `binaryPath` finds the CLI on the
 * `PATH`).
 */
import { ProviderDriverKind, ProviderInstanceId } from '@consola/conversation';
import type { ModelSelection } from '@consola/conversation';
import { DEFAULT_MODEL_BY_PROVIDER } from '@consola/harness-core';
import type { ProviderInstanceConfig } from '@consola/harness-core';
import * as Schema from 'effect/Schema';
import type { SessionSpec } from '../../core/sessionSpec.ts';
import type { FolderGate, FolderSettings } from './folderTrust.ts';

/** A harness record: the fields of the desktop's `Harness` that say how it launches. */
export type HarnessRecord = {
  /** The record's id, which the person chose (`HARNESS_ID_PATTERN`). */
  readonly id: string;
  /** Which CLI: the desktop's `HarnessDriverId`. */
  readonly driverId: string;
  /** Absent: the CLI is found on the `PATH`. */
  readonly binaryPath?: string;
  /** Absent: the ambient config folder. */
  readonly configDir?: string;
  readonly extraArgs: readonly string[];
};

/** A CLI the machine host runs: its harness, its t3 driver, and how it keeps a folder out. */
type MachineHarness = {
  readonly harness: SessionSpec['harness'];
  readonly driver: string;
  /** How a folder's own settings are kept out where the folder-trust rule says (`FolderGate`). */
  readonly folderGate: FolderGate;
  /** Extra driver settings always applied to every instance of this harness on the machine host. */
  readonly extraConfig?: { readonly useCliProfile?: boolean };
  /** With `folderGate: 'host'`: what an instance that loads nothing from its folder adds. */
  readonly withoutFolder?: Readonly<Record<string, unknown>>;
  /**
   * With `folderGate: 'cli'`: the first CLI version whose own gate was seen to keep an untrusted
   * folder out. An older one opens only in a folder its record trusts (`decideCliGate`).
   */
  readonly cliGateSince?: string;
};

/** The desktop's drivers the machine host runs. */
export const MACHINE_HARNESSES: Readonly<Record<string, MachineHarness>> = {
  // The Agent SDK loads the folder's sources whatever Claude's record says; the user's alone
  // load nothing from it (seen with Claude Code 2.1.332, CON-234).
  claude: {
    harness: 'claude',
    driver: 'claudeAgent',
    folderGate: 'host',
    withoutFolder: { settingSources: ['user'] },
  },
  // `codex app-server` keeps an untrusted folder's `.codex` layer out itself (seen with codex-cli
  // 0.172.0, CON-234); an older Codex may not, so it opens only where its record trusts the folder.
  codex: { harness: 'codex', driver: 'codex', folderGate: 'cli', cliGateSince: '0.172.0' },
  // `agy acp` loads workspace hooks, plugins, rules and skills without a folder-trust prompt and
  // has no flag to keep them out (seen with agy 1.5.27). Ask the person before opening; on yes
  // it runs against their installed CLI profile, and on no the open is refused rather than
  // loading untrusted workspace hooks.
  antigravity: {
    harness: 'antigravity',
    driver: 'antigravity',
    folderGate: 'host',
    extraConfig: { useCliProfile: true },
  },
};

/**
 * The instance ids a record's sessions run on, by what they take of their folders. The prefixes
 * differ from their first letter, so no record's instance of one kind is another's of the other.
 */
const INSTANCE_PREFIXES: Readonly<Record<FolderSettings, string>> = {
  cli: 'harness-',
  none: 'nofolder-',
};

/** The desktop's harness ids (`HARNESS_ID_PATTERN`). */
const HARNESS_ID = /^[A-Za-z0-9_-]+$/;

/** What a record becomes on the machine host: its harness and its instance. */
export type HarnessInstance = {
  readonly harness: SessionSpec['harness'];
  readonly instanceId: ProviderInstanceId;
  readonly config: ProviderInstanceConfig;
  /** What its sessions take of their folders. */
  readonly folderSettings: FolderSettings;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const optionalPath = (value: unknown, field: string): string | undefined | { problem: string } => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !value.startsWith('/')) {
    return { problem: `A harness's ${field} must be an absolute path.` };
  }
  return value;
};

/** Reads a harness record from JSON, or says what is wrong with it. */
export function readHarnessRecord(value: unknown): HarnessRecord | { readonly problem: string } {
  if (!isRecord(value)) return { problem: 'A harness must be an object.' };
  const { id, driverId, extraArgs = [] } = value;
  if (typeof id !== 'string' || !HARNESS_ID.test(id)) {
    return { problem: 'A harness needs an id of letters, digits, "-" and "_".' };
  }
  if (typeof driverId !== 'string' || driverId === '') {
    return { problem: `Harness ${id} needs a driverId.` };
  }
  if (!Array.isArray(extraArgs) || !extraArgs.every((arg) => typeof arg === 'string')) {
    return { problem: `Harness ${id}'s extraArgs must be a list of strings.` };
  }
  const binaryPath = optionalPath(value.binaryPath, 'binaryPath');
  if (typeof binaryPath === 'object') return binaryPath;
  const configDir = optionalPath(value.configDir, 'configDir');
  if (typeof configDir === 'object') return configDir;
  return {
    id,
    driverId,
    extraArgs,
    ...(binaryPath === undefined ? {} : { binaryPath }),
    ...(configDir === undefined ? {} : { configDir }),
  };
}

/**
 * The extra arguments as t3's `launchArgs` text, which t3 splits as a shell would
 * (`tokenizeCliArgs`): an argument with a space, a quote or a backslash in it is double-quoted,
 * its `"` and `\` escaped, so each reads back as the one argument it was.
 */
export function launchArgsOf(args: readonly string[]): string {
  return args
    .map((arg) =>
      /^[^\s'"\\]+$/.test(arg) ? arg : `"${arg.replaceAll(/["\\]/g, String.raw`\$&`)}"`,
    )
    .join(' ');
}

const listWords = (items: readonly string[]): string =>
  items.length <= 2 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** The CLI a record runs, or why the machine host does not run it, in words. */
export function machineHarnessOf(
  record: HarnessRecord,
): MachineHarness | { readonly refused: string } {
  const known = MACHINE_HARNESSES[record.driverId];
  if (known !== undefined) return known;
  return {
    refused: `Harness ${record.id} runs ${record.driverId}, which the machine host does not run (it runs ${listWords(Object.keys(MACHINE_HARNESSES))}).`,
  };
}

/**
 * The instance a record becomes for sessions that take `folderSettings` of their folders: what
 * the CLI loads of them, on `harness-<id>` (an instance id never one of t3's default ones, which
 * are driver kinds), or nothing, on `nofolder-<id>`, with its harness's `withoutFolder` added;
 * either on the record's CLI, with its binary, config folder and arguments. A record of a CLI
 * the machine host does not run, or one asked to load nothing from the folder that it cannot run
 * so, is refused, in words.
 */
export function harnessInstanceOf(
  record: HarnessRecord,
  folderSettings: FolderSettings = 'cli',
): HarnessInstance | { readonly refused: string } {
  const known = machineHarnessOf(record);
  if ('refused' in known) return known;
  if (folderSettings === 'none' && known.withoutFolder === undefined) {
    return { refused: `Harness ${record.id}'s CLI cannot run without its folder's own settings.` };
  }
  const instanceId = `${INSTANCE_PREFIXES[folderSettings]}${record.id}`;
  if (!Schema.is(ProviderInstanceId)(instanceId)) {
    return { refused: `Harness ${record.id}'s id is too long for an instance id.` };
  }
  const instanceConfig: {
    binaryPath: string;
    homePath: string;
    launchArgs: string;
    useCliProfile?: boolean;
    [key: string]: unknown;
  } = {
    binaryPath: record.binaryPath ?? '',
    homePath: record.configDir ?? '',
    launchArgs: launchArgsOf(record.extraArgs),
  };
  if (known.extraConfig !== undefined) Object.assign(instanceConfig, known.extraConfig);
  if (folderSettings === 'none' && known.withoutFolder !== undefined) {
    Object.assign(instanceConfig, known.withoutFolder);
  }
  return {
    harness: known.harness,
    instanceId: ProviderInstanceId.make(instanceId),
    folderSettings,
    config: {
      driver: ProviderDriverKind.make(known.driver),
      displayName: record.id,
      enabled: true,
      config: instanceConfig,
    },
  };
}

/** What a record's sessions on `instanceId` take of their folders, or null for another's. */
export function folderSettingsOfInstance(
  record: HarnessRecord,
  instanceId: string,
): FolderSettings | null {
  if (instanceId === `${INSTANCE_PREFIXES.cli}${record.id}`) return 'cli';
  if (instanceId === `${INSTANCE_PREFIXES.none}${record.id}`) return 'none';
  return null;
}

/** The session's model on its instance: the one asked for, else the driver's default. */
export function modelSelectionOn(instance: HarnessInstance, model?: string): ModelSelection {
  return {
    instanceId: instance.instanceId,
    model: model ?? DEFAULT_MODEL_BY_PROVIDER[instance.config.driver] ?? 'default',
  };
}
