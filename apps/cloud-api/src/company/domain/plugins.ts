import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import { mayManageConnections } from './connections.js';
import type {
  Marketplace,
  MarketplaceEntry,
  Plugin,
  PluginDependency,
  PluginFiles,
  PluginMcpServer,
  PluginProblem,
} from '@consola/factory-spec';

/*
 * A workspace's agent plugins (CON-268): the marketplaces it added, the plugins installed from
 * them, and the rules that hold over both. The format is Claude Code's, which factory-spec reads.
 * Every text of a marketplace or plugin is untrusted: it was written in someone else's repository.
 *
 * Only a marketplace's sync reads GitHub. What it read is stored where it belongs: a public
 * marketplace's listing and every public plugin's files once, for every workspace (what anyone
 * could read is no workspace's own), and a private marketplace's, read with the workspace's own
 * credential, in that workspace's tables. A workspace keeps which marketplaces it added and which
 * plugins it installed, each install with the commit and the entry it was approved with.
 */

/** Where stored plugin files live: the store every workspace shares, or one workspace's own. */
export type ContentHome = 'public' | 'private';

/** A plugin's stored files: by the repository they came from, its commit and the plugin's folder. */
export type ContentKey = { repository: string; commit: string; path: string };

/** Where an entry of a marketplace led at its last sync, and what was found there. */
export type EntryState =
  | {
      state: 'ready';
      /** Where its files are stored, and which. */
      home: ContentHome;
      repository: string;
      commit: string;
      path: string;
      /** What its folder held, as the reader digests one. */
      digest: string;
    }
  /** It cannot be installed, in words; at a commit when one was read. */
  | { state: 'refused'; problem: string; commit: string | null };

export const SYNC_STATES = ['ok', 'syncing', 'failed'] as const;
export type SyncState = (typeof SYNC_STATES)[number];

/** How a marketplace's syncs stand. Times are ISO; a sync under way has no next one yet. */
export type SyncFacts = {
  state: SyncState;
  problem: string | null;
  syncedAt: string | null;
  syncedCommit: string | null;
  nextSyncAt: string | null;
  startedAt: string | null;
};

/**
 * A marketplace's listing as its syncs stored it: shared for a public one, the workspace's for a
 * private one. `marketplace` holds every entry's own fields as their author wrote them: internal,
 * never answered or logged.
 */
export type Listing = {
  /** The commit its list was last read at, and when. */
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
  /** Each entry's state at the last sync that finished, by the entry's name; none yet, pending. */
  entries: Record<string, EntryState>;
  sync: SyncFacts;
};

/** A marketplace a workspace added, with its listing, wherever that is stored. */
export type StoredMarketplace = {
  workspaceId: string;
  marketplaceId: string;
  /** As GitHub writes it, as of the last sync. */
  repository: string;
  /** Its id on GitHub, which a rename keeps and another repository of its name never has. */
  repositoryId: number;
  /** The branch, tag or commit it is read at, or null for the repository's default branch. */
  ref: string | null;
  /** Read with the workspace's own credential, and stored in its own tables. */
  private: boolean;
  /** The person who added it, by id. */
  addedBy: string;
  addedAt: string;
  listing: Listing;
};

/** A plugin installed for a workspace, pinned to the stored files of one commit. */
export type PluginInstall = {
  workspaceId: string;
  installId: string;
  marketplaceId: string;
  /** The name its marketplace lists it under. */
  name: string;
  /** Where its files are stored, and which. */
  home: ContentHome;
  repository: string;
  commit: string;
  path: string;
  /** What its folder held, as the reader digests one. */
  digest: string;
  /**
   * The marketplace's entry as it was approved, the author's own fields included: internal, never
   * answered or logged. What it carries into a run is read with it, whatever a later sync finds.
   */
  entry: MarketplaceEntry;
  /** What was read of it, with that entry, as it was approved. */
  plugin: Plugin;
  /** The person who installed it, or last updated it, by id, and when. */
  installedBy: string;
  installedAt: string;
};

/** A public marketplace is synced at most this often for every workspace's add or Refresh. */
export const PUBLIC_SYNC_THROTTLE_SECONDS = 10 * 60;
/** A marketplace synced this recently is not synced again by the daily round. */
export const DAILY_SYNC_SECONDS = 23 * 60 * 60;
/** Daily syncs are spread over this much more, by marketplace, so they do not all come at once. */
export const DAILY_SPREAD_SECONDS = 2 * 60 * 60;
/** A sync that failed for GitHub's not answering is tried again after this. */
export const FAILED_SYNC_RETRY_SECONDS = 60 * 60;
/** A sync started this long ago that never finished was cut off (the process stopped). */
export const SYNC_CUT_OFF_SECONDS = 60 * 60;

/** A spread of whole seconds below `DAILY_SPREAD_SECONDS`, the same for the same key. */
function spreadOf(key: string): number {
  // FNV-1a, 32 bits: no cryptography is asked of it, only an even spread.
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
  }
  return hash % DAILY_SPREAD_SECONDS;
}

/** When a marketplace synced at `now` (in seconds) syncs next on its own, by its key. */
export const nextDailySync = (key: string, now: number): number =>
  now + DAILY_SYNC_SECONDS + spreadOf(key);

/** Whether a public marketplace may be synced for a person's add or Refresh now. */
export function mayStartPublicSync(sync: SyncFacts, now: number): boolean {
  if (sync.startedAt === null) return true;
  return now - Date.parse(sync.startedAt) / 1000 >= PUBLIC_SYNC_THROTTLE_SECONDS;
}

export const SYNC_CUT_OFF = 'Its last sync did not finish. It syncs again on its own.';

/** How a marketplace's sync is shown: one started long ago that never finished was cut off. */
export function shownSync(sync: SyncFacts, now: number): SyncFacts {
  if (sync.state !== 'syncing' || sync.startedAt === null) return sync;
  if (now - Date.parse(sync.startedAt) / 1000 < SYNC_CUT_OFF_SECONDS) return sync;
  return { ...sync, state: 'failed', problem: SYNC_CUT_OFF };
}

/** A time in seconds, in words a page shows: its hour and minute in UTC. */
const atTime = (seconds: number) => `${new Date(seconds * 1000).toISOString().slice(11, 16)} UTC`;

/** Why a sync did not finish, in words, and when it tries again (in seconds). */
export function syncProblemOf(
  failure:
    | { kind: 'rate-limited'; resetsAt: string | null }
    | { kind: 'unavailable' }
    | { kind: 'not-found' },
  now: number,
): { problem: string; nextAt: number } {
  switch (failure.kind) {
    case 'rate-limited': {
      const resets = failure.resetsAt === null ? Number.NaN : Date.parse(failure.resetsAt) / 1000;
      const nextAt = Number.isFinite(resets) ? Math.ceil(resets) : now + FAILED_SYNC_RETRY_SECONDS;
      return {
        problem: `GitHub’s limit for reading repositories was reached. It syncs again at ${atTime(nextAt)}.`,
        nextAt,
      };
    }
    case 'unavailable': {
      const nextAt = now + FAILED_SYNC_RETRY_SECONDS;
      return { problem: `GitHub did not answer. It syncs again at ${atTime(nextAt)}.`, nextAt };
    }
    case 'not-found':
      return {
        problem:
          'Its repository cannot be read: it is gone, or private and not covered by the ' +
          'workspace’s GitHub connection. It keeps what it stored, and syncs again tomorrow.',
        nextAt: now + DAILY_SYNC_SECONDS,
      };
  }
}

/**
 * Marketplaces a workspace is offered to add, in this order, until it has: Consola's own first.
 * Each is read exactly as any other is, with no special case.
 */
export const SUGGESTED_MARKETPLACES = [
  {
    repository: 'ConsolaDev/consola-plugins-marketplace',
    title: 'Consola',
    description: 'Consola’s own plugins, which connect agents to the tools a team works in.',
  },
  {
    repository: 'anthropics/claude-plugins-official',
    title: 'Claude Code plugins',
    description: 'The plugin marketplace Anthropic keeps for Claude Code.',
  },
] as const;

/** What a plugin of another repository is refused with when anyone cannot read it. */
export const PRIVATE_ELSEWHERE =
  'This plugin is in a private repository of its own. Add that repository as a marketplace to ' +
  'install it.';

/** The most plugins one install brings with it, so no chain of needs goes on for good. */
export const DEPENDENCIES_INSTALLED_MAX = 20;

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const ADDRESS = /^https:\/\/(?:www\.)?github\.com\/([^/\s?#]+)\/([^/\s?#]+?)\/?$/i;
const SHA = /^[0-9a-f]{40}$/;

/** A GitHub repository as a person types it, as `owner/name`, or null when it is not one. */
export function readRepository(text: string): string | null {
  const trimmed = text.trim();
  const address = ADDRESS.exec(trimmed);
  const parts = address ? [address[1], address[2]] : trimmed.split('/');
  if (parts.length !== 2) return null;
  const [owner = '', written = ''] = parts;
  const name = written.endsWith('.git') ? written.slice(0, -'.git'.length) : written;
  return OWNER.test(owner) && NAME.test(name) ? `${owner}/${name}` : null;
}

/** A ref as a person types it: null for the default branch, or why it is not one. */
export function readRef(
  text: string | undefined,
): { ok: true; ref: string | null } | { ok: false; message: string } {
  const ref = text?.trim() ?? '';
  if (ref === '') return { ok: true, ref: null };
  const isRef =
    /^[^\s~^:?*[\\\u0000-\u001f\u007f]{1,250}$/.test(ref) &&
    !/^[-/.]|\.\.|@\{|\/\/|[/.]$/.test(ref);
  return isRef
    ? { ok: true, ref }
    : { ok: false, message: 'Enter a branch, a tag or a commit of the repository.' };
}

export const isSha = (text: string): boolean => SHA.test(text);

/** GitHub's names are the same in any case. */
export const sameRepository = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();

/**
 * Whether the person may have a marketplace's repository read: anyone a public one, only who may
 * manage it a private one, since that takes the workspace's own credential.
 */
export function mayReadMarketplace(
  role: WorkspaceRole,
  marketplace: { private: boolean },
): boolean {
  return !marketplace.private || mayManageConnections(role);
}

export const entryOf = (marketplace: Marketplace, name: string): MarketplaceEntry | null =>
  marketplace.plugins.find((entry) => entry.name === name) ?? null;

/**
 * Where a plugin's files are, as its marketplace was last read: a folder, at the commit its entry
 * pins (the marketplace's own for a folder of it), or else the one `ref` names now.
 */
export type PluginPlace =
  /** In the marketplace's own repository. */
  | { kind: 'own'; sha: string | null; ref: string | null; path: string }
  /** In another, which is only ever read as anyone could. */
  | { kind: 'elsewhere'; repository: string; sha: string | null; ref: string | null; path: string }
  | { kind: 'unsupported'; message: string };

export function placeOf(
  marketplace: { repository: string; commit: string; ref: string | null },
  entry: MarketplaceEntry,
): PluginPlace {
  const { source } = entry;
  switch (source.kind) {
    case 'path':
      return { kind: 'own', sha: marketplace.commit, ref: null, path: source.path };
    case 'github': {
      const at = { sha: source.sha ?? null, ref: source.ref ?? null, path: source.path ?? '' };
      if (!sameRepository(source.repository, marketplace.repository)) {
        return { kind: 'elsewhere', repository: source.repository, ...at };
      }
      // The marketplace's own ref was read at its commit: no need to ask which it names again.
      const sameRef = at.sha === null && at.ref === marketplace.ref;
      return { kind: 'own', ...at, sha: sameRef ? marketplace.commit : at.sha };
    }
    case 'unsupported':
      return source;
  }
}

/**
 * The commit an update would move the install to, as its marketplace's last sync found its entry:
 * null when the marketplace no longer lists it, its entry cannot be installed now, or its folder
 * holds the same files there.
 */
export function updateOf(
  install: PluginInstall,
  marketplace: StoredMarketplace | undefined,
): string | null {
  if (!marketplace || !Object.hasOwn(marketplace.listing.entries, install.name)) return null;
  const now = marketplace.listing.entries[install.name];
  if (now?.state !== 'ready' || now.digest === install.digest) return null;
  return now.commit === install.commit && now.path === install.path ? null : now.commit;
}

/** A plugin no sync has stored yet, in words. */
export const NOT_SYNCED_YET = 'Its marketplace has not stored it yet: it syncs on.';

/** What a plugin needs, and whether the workspace has it. */
export type DependencyState =
  | { status: 'installed'; installId: string }
  | { status: 'available' }
  | { status: 'missing'; message: string };

/**
 * Whether a plugin of `marketplace` has what it needs. With no marketplace named it is looked for
 * in its own; with one, in those of that name the workspace added. Only one its own marketplace
 * lists, and its last sync stored, can be installed with it.
 */
export function dependencyState(
  needed: PluginDependency,
  marketplace: StoredMarketplace,
  all: { marketplaces: readonly StoredMarketplace[]; installs: readonly PluginInstall[] },
): DependencyState {
  const named = marketplace.listing.marketplace.name;
  const isOwn = needed.marketplace === undefined || needed.marketplace === named;
  const from = new Set(
    isOwn
      ? [marketplace.marketplaceId]
      : all.marketplaces
          .filter((each) => each.listing.marketplace.name === needed.marketplace)
          .map((each) => each.marketplaceId),
  );
  const install = all.installs.find(
    (each) => each.name === needed.name && from.has(each.marketplaceId),
  );
  if (install) return { status: 'installed', installId: install.installId };
  if (!isOwn) {
    return { status: 'missing', message: 'It is in another marketplace: install it from there.' };
  }
  if (!entryOf(marketplace.listing.marketplace, needed.name)) {
    return { status: 'missing', message: 'The marketplace does not list it.' };
  }
  const state = Object.hasOwn(marketplace.listing.entries, needed.name)
    ? marketplace.listing.entries[needed.name]
    : undefined;
  if (state === undefined) return { status: 'missing', message: NOT_SYNCED_YET };
  if (state.state === 'refused') return { status: 'missing', message: state.problem };
  return { status: 'available' };
}

/** The installed plugins that need this one, itself aside. */
export function neededBy(
  install: PluginInstall,
  all: { marketplaces: readonly StoredMarketplace[]; installs: readonly PluginInstall[] },
): PluginInstall[] {
  return all.installs.filter((other) => {
    if (other.installId === install.installId) return false;
    const marketplace = all.marketplaces.find(
      (each) => each.marketplaceId === other.marketplaceId,
    );
    if (!marketplace) return false;
    return other.plugin.dependencies.some((needed) => {
      const state = dependencyState(needed, marketplace, all);
      return state.status === 'installed' && state.installId === install.installId;
    });
  });
}

/**
 * Whether a plugin's MCP server can be added as an MCP connection. The relay speaks HTTP (never the
 * older SSE), to an `https` address; a stdio server would need a program run.
 */
export function connectable(server: PluginMcpServer): boolean {
  return server.transport === 'http' && /^https:\/\//i.test(server.url ?? '');
}

/** An address a page may link to, or undefined: someone else wrote it. */
export function webAddress(written: string | undefined): string | undefined {
  if (written === undefined || !URL.canParse(written)) return undefined;
  const { protocol } = new URL(written);
  return protocol === 'https:' || protocol === 'http:' ? written : undefined;
}

export const titleOf = (named: { name: string; displayName?: string | undefined }): string =>
  named.displayName ?? named.name;

/** The text of the file at `path`, or empty when it is none of the texts kept. */
export function textAt(files: PluginFiles, path: string): string {
  return files.texts.find((file) => file.path === path)?.content ?? '';
}

/** A part of a plugin, named. A hook has no name, so its event, with what it matches and runs. */
export type PartOfPlugin = {
  kind: 'skill' | 'mcpServer' | 'agent' | 'command' | 'hook';
  name: string;
};

type Read = { plugin: Plugin; files: PluginFiles };

/** Every part of a plugin, with all that is written of it, so two can be compared. */
function partsWritten({ plugin, files }: Read): Map<string, { part: PartOfPlugin; as: string }> {
  const parts = new Map<string, { part: PartOfPlugin; as: string }>();
  const add = (kind: PartOfPlugin['kind'], name: string, ...as: unknown[]) =>
    parts.set(`${kind} ${name}`, { part: { kind, name }, as: JSON.stringify(as) });
  for (const skill of plugin.skills) {
    const texts = skill.files.map((path) => textAt(files, path));
    add('skill', skill.name, skill, texts);
  }
  for (const server of plugin.mcpServers) add('mcpServer', server.name, server);
  for (const agent of plugin.agents) add('agent', agent.name, agent, textAt(files, agent.path));
  for (const command of plugin.commands) {
    add('command', command.name, command, textAt(files, command.path));
  }
  for (const { event, matcher, type, command } of plugin.hooks) {
    const named = [event, matcher, command ?? type].filter((each) => each !== undefined);
    add('hook', named.join(' · '));
  }
  return parts;
}

/** What a plugin gained, lost and has written again between two readings of it. */
export function changesBetween(
  before: Read,
  after: Read,
): { added: PartOfPlugin[]; removed: PartOfPlugin[]; changed: PartOfPlugin[] } {
  const was = partsWritten(before);
  const is = partsWritten(after);
  const added: PartOfPlugin[] = [];
  const changed: PartOfPlugin[] = [];
  for (const [key, { part, as }] of is) {
    const earlier = was.get(key);
    if (!earlier) added.push(part);
    else if (earlier.as !== as) changed.push(part);
  }
  const removed = [...was].filter(([key]) => !is.has(key)).map(([, { part }]) => part);
  return { added, removed, changed };
}
