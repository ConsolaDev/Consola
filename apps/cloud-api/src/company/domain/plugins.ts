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
 */

/** The newest commit a marketplace's last read found for an installed plugin. */
export type LatestOfPlugin = {
  commit: string;
  /** What its folder held there, or null when it was not read. */
  digest: string | null;
  /** The commit the install was at when this was read: it says nothing of an install since. */
  of: string;
  /** Where its entry led when this was read: a repository as GitHub writes it, and a folder of it. */
  repository: string;
  path: string;
};

/** What one read of a marketplace's repository found. */
export type MarketplaceReadNow = {
  /** As GitHub writes it now: a repository can be renamed. */
  repository: string;
  /** Its id on GitHub, which a rename keeps and another repository of its name never has. */
  repositoryId: number;
  private: boolean;
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  problems: PluginProblem[];
  /** The plugins of it that are installed, by name. */
  latest: Record<string, LatestOfPlugin>;
};

/** A marketplace a workspace added, as it was last read. */
export type StoredMarketplace = MarketplaceReadNow & {
  workspaceId: string;
  marketplaceId: string;
  /** The branch, tag or commit it is read at, or null for the repository's default branch. */
  ref: string | null;
  /** The person who added it, by id. */
  addedBy: string;
  addedAt: string;
};

/** A plugin installed for a workspace, pinned to the commit its kept files are of. */
export type PluginInstall = {
  workspaceId: string;
  installId: string;
  marketplaceId: string;
  /** The name its marketplace lists it under. */
  name: string;
  /** Where its files came from: a repository, a commit of it and a folder (`` for the root). */
  repository: string;
  commit: string;
  path: string;
  /** What its folder held, as the reader digests one. */
  digest: string;
  plugin: Plugin;
  /** The person who installed it, or last updated it, by id, and when. */
  installedBy: string;
  installedAt: string;
};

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
 * The commit an update would move the install to, as its marketplace's last read found it: null
 * when the marketplace no longer lists it, the read was of the install at another commit (one
 * installed or updated since), its commit is the install's, or its folder holds the same files
 * there. No clock is read: a read and an install in the same second are told apart.
 */
export function updateOf(
  install: PluginInstall,
  marketplace: StoredMarketplace | undefined,
): string | null {
  if (!marketplace || !entryOf(marketplace.marketplace, install.name)) return null;
  if (!Object.hasOwn(marketplace.latest, install.name)) return null;
  const latest = marketplace.latest[install.name];
  if (!latest || latest.of !== install.commit) return null;
  if (latest.commit === install.commit || latest.digest === install.digest) return null;
  return latest.commit;
}

/**
 * The commit the marketplace's last read found a ref leads to for this entry, so a preview need
 * not ask GitHub which: only for an entry that pins none, still read where it was then.
 */
export function storedCommitOf(
  marketplace: StoredMarketplace,
  name: string,
  place: Extract<PluginPlace, { kind: 'own' | 'elsewhere' }>,
): string | null {
  if (place.sha !== null || !Object.hasOwn(marketplace.latest, name)) return null;
  const latest = marketplace.latest[name];
  const repository = place.kind === 'own' ? marketplace.repository : place.repository;
  const where =
    latest !== undefined &&
    typeof latest.repository === 'string' &&
    sameRepository(latest.repository, repository) &&
    latest.path === place.path;
  return where ? latest.commit : null;
}

/** When a limit for reading GitHub resets, in words: the time, in UTC. */
function resetIn(resetsAt: string | null): string {
  const at = resetsAt === null ? Number.NaN : Date.parse(resetsAt);
  if (!Number.isFinite(at)) return 'GitHub did not say when it resets; try again in a few minutes.';
  return `It resets at ${new Date(at).toISOString().slice(11, 16)} UTC.`;
}

/** What a reached limit for reading public repositories is answered with, in words. */
export function rateLimitWords(limit: { by: 'github' | 'workspace'; resetsAt: string | null }) {
  const whose =
    limit.by === 'github'
      ? 'GitHub’s limit for reading public repositories was reached.'
      : 'This workspace’s limit for reading public repositories from GitHub was reached.';
  return `${whose} ${resetIn(limit.resetsAt)}`;
}

/** What a plugin needs, and whether the workspace has it. */
export type DependencyState =
  | { status: 'installed'; installId: string }
  | { status: 'available' }
  | { status: 'missing'; message: string };

/**
 * Whether a plugin of `marketplace` has what it needs. With no marketplace named it is looked for
 * in its own; with one, in those of that name the workspace added. Only one its own marketplace
 * lists can be installed with it.
 */
export function dependencyState(
  needed: PluginDependency,
  marketplace: StoredMarketplace,
  all: { marketplaces: readonly StoredMarketplace[]; installs: readonly PluginInstall[] },
): DependencyState {
  const isOwn =
    needed.marketplace === undefined || needed.marketplace === marketplace.marketplace.name;
  const from = new Set(
    isOwn
      ? [marketplace.marketplaceId]
      : all.marketplaces
          .filter((each) => each.marketplace.name === needed.marketplace)
          .map((each) => each.marketplaceId),
  );
  const install = all.installs.find(
    (each) => each.name === needed.name && from.has(each.marketplaceId),
  );
  if (install) return { status: 'installed', installId: install.installId };
  if (!isOwn) {
    return { status: 'missing', message: 'It is in another marketplace: install it from there.' };
  }
  const entry = entryOf(marketplace.marketplace, needed.name);
  if (!entry) return { status: 'missing', message: 'The marketplace does not list it.' };
  if (entry.source.kind === 'unsupported') {
    return { status: 'missing', message: entry.source.message };
  }
  return { status: 'available' };
}

/** The installed plugins that need this one, itself aside. */
export function neededBy(
  install: PluginInstall,
  all: { marketplaces: readonly StoredMarketplace[]; installs: readonly PluginInstall[] },
): PluginInstall[] {
  return all.installs.filter((other) => {
    if (other.installId === install.installId) return false;
    const marketplace = all.marketplaces.find((each) => each.marketplaceId === other.marketplaceId);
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
