import { keptListOf } from '../../shared/pluginLists.js';
import { sameRepository } from '../../shared/pluginPlace.js';
import { SYNC_CUT_OFF_SECONDS } from '../../shared/pluginSync.js';
import type { FolderHome, SyncFacts } from '../../shared/pluginSync.js';
import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import { mayManageConnections } from './connections.js';
import {
  entryDigest,
  forRunDigest,
  forRunShown,
  PLUGIN_BYTES_MAX,
  pluginForRun,
} from '@consola/factory-spec';
import { AGENT_RUN_FACTORY_DIR } from '@consola/runner-protocol';
import type {
  CarriedFile,
  Marketplace,
  MarketplaceEntry,
  Plugin,
  PluginCarried,
  PluginDependency,
  PluginFiles,
  PluginForRun,
  PluginMcpServer,
  PluginProblem,
} from '@consola/factory-spec';

/*
 * A workspace's agent plugins (CON-268): the sources it sees plugins of, the plugins installed from
 * them, and the rules that hold over both. The format is Claude Code's, which factory-spec reads.
 * Every text of a source or plugin is untrusted: it was written in someone else's repository.
 *
 * What was read of GitHub is stored where it belongs: a public list and every public plugin's files
 * once, for every workspace (what anyone could read is no workspace's own), and a private source's,
 * read with the workspace's own credential, in that workspace's tables. A workspace keeps its private
 * sources, the links plugins are installed from, and its installs, each with the commit and the entry
 * it was approved with.
 */

/** Where a public plugin's stored files are: by its repository, a commit and the plugin's folder. */
export type ContentKey = { repository: string; commit: string; path: string };

/** A private plugin's, which are its marketplace's own: by a commit of its repository and a folder. */
export type OwnContentKey = { commit: string; path: string };

/** A ready entry: where it led, what its folder held there, and what was read of it. */
export type ReadyEntry = ContentKey & {
  home: FolderHome;
  digest: string;
  bytes: number;
  summary: Plugin;
};

/** Where an entry of a source led when it was last read, and what was found there. */
export type EntryState =
  | {
      state: 'ready';
      /** Where its files are stored, and which. */
      home: FolderHome;
      repository: string;
      commit: string;
      path: string;
      /** What its folder held, as the reader digests one. */
      digest: string;
      /**
       * Whether its files may be shown and installed now: a private source's own always, a public
       * repository's while it was found public lately.
       */
      isOffered: boolean;
    }
  /** It cannot be installed, in words; at a commit when one was read. */
  | { state: 'refused'; problem: string; commit: string | null };

/**
 * A source's list as it was last read: shared for a public one, the workspace's for a private one. Of
 * a public one only a part may be read, the plugins of it that are asked about: then `marketplace`
 * and `entries` hold those alone. `marketplace` holds every entry's own fields as their author wrote them: internal, never answered
 * or logged.
 */
export type Listing = {
  /** The commit its list was last read at (empty before the first), and when. */
  commit: string;
  readAt: string;
  marketplace: Marketplace;
  /** How many plugins the whole list has, whatever part of it was read. */
  pluginCount: number;
  problems: PluginProblem[];
  /** Each entry that was read, by the entry's name. */
  entries: Record<string, EntryState>;
  sync: SyncFacts;
  /** Of a private one alone. */
  access?: RepositoryAccess;
};

/** A source as a workspace sees it, with its listing, wherever that is stored. */
export type StoredSource = {
  workspaceId: string;
  sourceId: string;
  /** As GitHub writes it, as of the last sync. */
  repository: string;
  /** Its id on GitHub, which a rename keeps and another repository of its name never has. */
  repositoryId: number;
  /** The branch, tag or commit it is read at, or null for the repository's default branch. */
  ref: string | null;
  /** The folder a link names, `` for the whole repository. */
  path: string;
  /** Read with the workspace's own credential, and stored in its own tables. */
  private: boolean;
  /** The person who added it, by id: empty for a kept list no plugin is installed from. */
  addedBy: string;
  addedAt: string;
  /** Of a link: when a lookup by this workspace last found the stored list to be GitHub's, if ever. */
  checkedAt: string | null;
  listing: Listing;
  /** A private one the workspace can no longer read: nothing new is installed or updated from it. */
  isLost: boolean;
};

/**
 * Where plugins come from: a public list Consola keeps for every workspace, a public repository (or
 * a folder of one) that someone linked, or a private repository of the workspace.
 */
export type SourceKind = 'list' | 'link' | 'private';

/** A source's kind, worked out of where it is: nothing else says it. */
export function sourceKindOf(
  source: Pick<StoredSource, 'private' | 'repositoryId' | 'ref' | 'path'>,
): SourceKind {
  if (source.private) return 'private';
  return keptListOf(source) === null ? 'link' : 'list';
}

/** What a page calls a source: a kept list by its own title, whatever its file says. */
export const sourceTitleOf = (source: StoredSource): string =>
  (source.private ? null : keptListOf(source)?.title) ?? source.listing.marketplace.name;

/** How many of each a plugin brings. */
export type PluginCounts = {
  skills: number;
  mcpServers: number;
  agents: number;
  commands: number;
  hooks: number;
};

/** What a list shows of an installed plugin, and what it needs. */
export type InstallFacts = {
  displayName?: string;
  description: string;
  version?: string;
  counts: PluginCounts;
  /** How many parts of it could not be read. */
  problems: number;
  dependencies: PluginDependency[];
};

/** A plugin installed for a workspace, pinned to the stored files of one commit. */
export type PluginInstall = {
  workspaceId: string;
  installId: string;
  sourceId: string;
  /** The name its marketplace lists it under. */
  name: string;
  /** Where its files are stored, and which. */
  home: FolderHome;
  repository: string;
  commit: string;
  path: string;
  /** What its folder held, as the reader digests one, and the bytes of its texts. */
  digest: string;
  bytes: number;
  /** The marketplace's repository, as it was named when it was approved. */
  marketplaceRepository: string;
  /** Of everything a run is given of it, as it was approved: a run given anything else is given none. */
  forRunDigest: string;
  /** What its files for agents hold together, in characters: a run reads none of a plugin with none. */
  carried: number;
  /** Of its marketplace's entry as it was approved: one that differs now may change what it is. */
  entryDigest: string;
  facts: InstallFacts;
  /** The person who installed it, or last updated it, by id, and when. */
  installedBy: string;
  installedAt: string;
};

/** An install, with all that was approved of it: read for one install, or for what all brought. */
export type ApprovedInstall = PluginInstall & {
  /**
   * The marketplace's entry as it was approved, the author's own fields included: internal, never
   * answered or logged. What it carries into a run is read with it, whatever a later sync finds.
   */
  entry: MarketplaceEntry;
  /** What was read of it, with that entry, as it was approved. */
  plugin: Plugin;
};

export const countsOf = (plugin: Plugin): PluginCounts => ({
  skills: plugin.skills.length,
  mcpServers: plugin.mcpServers.length,
  agents: plugin.agents.length,
  commands: plugin.commands.length,
  hooks: plugin.hooks.length,
});

/** What a list shows of a plugin, and what it needs: kept apart, so no list reads the whole of it. */
export const installFactsOf = (plugin: Plugin): InstallFacts => ({
  ...(plugin.displayName === undefined ? {} : { displayName: plugin.displayName }),
  description: plugin.description,
  ...(plugin.version === undefined ? {} : { version: plugin.version }),
  counts: countsOf(plugin),
  problems: plugin.problems.length,
  dependencies: plugin.dependencies,
});

export const SYNC_CUT_OFF = 'Its last sync did not finish. It syncs again on its own.';

/** How a source's sync is shown: one started long ago that never finished was cut off. */
export function shownSync(sync: SyncFacts, now: number): SyncFacts {
  if (sync.state !== 'syncing' || sync.startedAt === null) return sync;
  if (now - Date.parse(sync.startedAt) / 1000 < SYNC_CUT_OFF_SECONDS) return sync;
  return { ...sync, state: 'failed', problem: SYNC_CUT_OFF };
}

/** What a private source the workspace can no longer read refuses an install or update with. */
export const ACCESS_LOST =
  'Consola can no longer read this repository. Reconnect GitHub to install or update from it.';

/** The same, as what such a source says of itself. */
export const NOT_COVERED = `${ACCESS_LOST} What is installed keeps working.`;

/** How a private source's repository was last read. */
export type RepositoryAccess = {
  /** The GitHub installation whose token read it. */
  installationId: number;
  /** The last sync that could tell found that it can no longer be read. */
  lost: boolean;
};

/**
 * Whether a private source's repository can no longer be read, as far as what is stored says:
 * its last sync found so, or the workspace no longer holds the installation that read it. Nothing
 * is asked of GitHub. The next sync that reads it ends this.
 */
export const isAccessLost = (
  access: RepositoryAccess,
  heldInstallations: readonly number[],
): boolean => access.lost || !heldInstallations.includes(access.installationId);

/**
 * The most private sources a workspace connects and plugins it installs. Each source is read every
 * day and kept, so one workspace never takes more than its part of that work.
 */
export const PRIVATE_SOURCES_MAX = 30;
/** The most links: those something is installed from, and those looked up a short while ago. */
export const LINKS_MAX = 30;
export const PLUGINS_INSTALLED_MAX = 200;

/**
 * The most a workspace's installs hold together, besides how many there are, so that no number of
 * plugins within their own caps is more than one answer or one run can read.
 */
export const INSTALLED_MAX: InstalledMax = {
  installs: PLUGINS_INSTALLED_MAX,
  carried: 16 * 1024 * 1024,
  read: 8 * 1024 * 1024,
};
export type InstalledMax = {
  installs: number;
  /** Their files for agents, in characters. */
  carried: number;
  /** What was read of them and of their entries, as kept. */
  read: number;
};

/**
 * The most bytes of texts one review shows, so that its answer is bounded and a person reads all of
 * what they approve: what does not fit is not installed with the rest. Any one plugin fits.
 */
export const REVIEW_BYTES_MAX = 2 * PLUGIN_BYTES_MAX;

/** The most plugins one install brings with it, so no chain of needs goes on for good. */
export const DEPENDENCIES_INSTALLED_MAX = 20;

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const ADDRESS = /^https:\/\/(?:www\.)?github\.com\//i;
const SHA = /^[0-9a-f]{40}$/;

/** Where a link leads: a repository, a ref of it (null: the default branch) and a folder. */
export type ReadLink =
  | { ok: true; repository: string; ref: string | null; path: string }
  | { ok: false; message: string };

const NO_LINK =
  'Enter a GitHub repository, like `sprocket/agent-plugins`, or the address of a plugin’s folder in one.';
const FILE_LINK = 'Link to the plugin’s folder, not to a file in it.';
const BAD_FOLDER = 'That is not a folder of a repository.';
const FOLDER_MAX = 400;
/** A character nobody sees: a control character, or one that only formats text. */
const UNSEEN = /\p{C}/u;

/** A step of an address as it was before it was escaped, or null when it does not read. */
function unescaped(step: string): string | null {
  try {
    return decodeURIComponent(step);
  } catch {
    return null;
  }
}

/**
 * What a person types or pastes as a link: `owner/name`, or its GitHub address, each with an
 * optional `/tree/<ref>` and a folder. A ref is one step: a branch whose name holds a `/` is none.
 */
export function readLink(text: string): ReadLink {
  const refused = (message: string): ReadLink => ({ ok: false, message });
  const bare = text.trim().replace(/[?#].*$/s, '');
  const isAddress = ADDRESS.test(bare);
  const [owner = '', written = '', ...rest] = bare
    .replace(ADDRESS, '')
    .replace(/\/$/, '')
    .split('/');
  const name = written.endsWith('.git') ? written.slice(0, -'.git'.length) : written;
  if (!OWNER.test(owner) || !NAME.test(name)) return refused(NO_LINK);
  if (rest[0] === 'blob') return refused(FILE_LINK);
  const isTree = rest[0] === 'tree';
  if (isTree && rest.length < 2) return refused(NO_LINK);
  const read = rest.map((step) => (isAddress ? unescaped(step) : step));
  // An address that names no ref, or one that does not read, is never the default branch's.
  const ref = isTree ? readRef(read[1] ?? '%') : readRef(undefined);
  if (!ref.ok) return refused(ref.message);
  if (isTree && ref.ref === null) return refused(NO_LINK);
  const steps = read.slice(isTree ? 2 : 0);
  const isFolder = steps.every(
    (step) => step !== null && step !== '' && step !== '.' && step !== '..' && !/[/\\]/.test(step),
  );
  const path = steps.join('/');
  if (!isFolder || UNSEEN.test(path) || path.length > FOLDER_MAX) return refused(BAD_FOLDER);
  return { ok: true, repository: `${owner}/${name}`, ref: ref.ref, path };
}

/**
 * A ref as a person gives it, unescaped once: null for the default branch, or why it is none. It is
 * one name with no `/`, so never a ref GitHub keeps for a pull request (`refs/pull/1/head`), whose
 * commits anyone can write, and never one that is still escaped.
 */
export function readRef(
  text: string | undefined,
): { ok: true; ref: string | null } | { ok: false; message: string } {
  const ref = text?.trim() ?? '';
  if (ref === '') return { ok: true, ref: null };
  const isRef =
    /^[^\s~^:?*[\\/%]{1,250}$/.test(ref) && !UNSEEN.test(ref) && !/^[-.]|\.\.|@\{|\.$/.test(ref);
  return isRef
    ? { ok: true, ref }
    : { ok: false, message: 'Link to a branch, a tag or a commit whose name has no slash in it.' };
}

export const isSha = (text: string): boolean => SHA.test(text);

/**
 * Whether the person may open a source's plugins: anyone a public one's, only who may manage it a
 * private one's, which were read with the workspace's own credential.
 */
export function mayReadSource(role: WorkspaceRole, source: { private: boolean }): boolean {
  return !source.private || mayManageConnections(role);
}

export const entryOf = (marketplace: Marketplace, name: string): MarketplaceEntry | null =>
  marketplace.plugins.find((entry) => entry.name === name) ?? null;

/**
 * Where an entry of a source stands: as it was last read, refused while the source's repository can
 * no longer be read or when the list itself says it is somewhere Consola never reads, or undefined
 * when nothing was read of it.
 */
export function entryStateOf(
  source: Pick<StoredSource, 'listing' | 'isLost'>,
  name: string,
): EntryState | undefined {
  const { entries, marketplace } = source.listing;
  const state = Object.hasOwn(entries, name) ? entries[name] : undefined;
  if (state && source.isLost) {
    return { state: 'refused', problem: ACCESS_LOST, commit: state.commit };
  }
  if (state) return state;
  const place = entryOf(marketplace, name)?.source;
  return place?.kind === 'unsupported'
    ? { state: 'refused', problem: place.message, commit: null }
    : undefined;
}

/** The same, as people may see it: undefined too when its files are not offered now. */
export function offeredStateOf(
  source: Pick<StoredSource, 'listing' | 'isLost'>,
  name: string,
): EntryState | undefined {
  const state = entryStateOf(source, name);
  return state?.state === 'ready' && !state.isOffered ? undefined : state;
}

/**
 * The commit an update would move the install to, as its entry was last read: null when its source
 * no longer lists it, its entry cannot be installed now, or its folder holds the same files there and
 * its entry says the same. Only a commit's id, so it is said whether or not its files are offered
 * now: a preview of the update has them read again first.
 */
export function updateOf(install: PluginInstall, source: StoredSource | undefined): string | null {
  if (!source) return null;
  const now = entryStateOf(source, install.name);
  if (now?.state !== 'ready') return null;
  const isSameFolder =
    now.digest === install.digest || (now.commit === install.commit && now.path === install.path);
  const entry = entryOf(source.listing.marketplace, install.name);
  const isSameEntry = entry === null || entryDigest(entry) === install.entryDigest;
  return isSameFolder && isSameEntry ? null : now.commit;
}

/** What a plugin needs, and whether the workspace has it. */
export type DependencyState =
  | { status: 'installed'; installId: string }
  | { status: 'available' }
  | { status: 'missing'; message: string };

/**
 * Whether a plugin of `source` has what it needs. With no marketplace named it is looked for in its
 * own source; with one, in those whose list has that name. Only one its own source lists can be
 * installed with it, once it is read (`available`).
 */
export function dependencyState(
  needed: PluginDependency,
  source: StoredSource,
  all: { sources: readonly StoredSource[]; installs: readonly PluginInstall[] },
): DependencyState {
  const { name, marketplace } = needed;
  const isOwn = marketplace === undefined || marketplace === source.listing.marketplace.name;
  const from = new Set(
    isOwn
      ? [source.sourceId]
      : all.sources
          .filter((each) => each.listing.marketplace.name === marketplace)
          .map((each) => each.sourceId),
  );
  const install = all.installs.find((each) => each.name === name && from.has(each.sourceId));
  if (install) return { status: 'installed', installId: install.installId };
  if (!isOwn) {
    return { status: 'missing', message: 'It is in another list: install it from there.' };
  }
  if (!entryOf(source.listing.marketplace, name)) {
    return { status: 'missing', message: 'The list that has this plugin does not have it.' };
  }
  const state = entryStateOf(source, name);
  return state?.state === 'refused'
    ? { status: 'missing', message: state.problem }
    : { status: 'available' };
}

/** The installed plugins that need this one, itself aside. */
export function neededBy(
  install: PluginInstall,
  all: { sources: readonly StoredSource[]; installs: readonly PluginInstall[] },
): PluginInstall[] {
  return all.installs.filter((other) => {
    if (other.installId === install.installId) return false;
    const source = all.sources.find((each) => each.sourceId === other.sourceId);
    if (!source) return false;
    return other.facts.dependencies.some((needed) => {
      const state = dependencyState(needed, source, all);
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

/** A whole host name, with no placeholder left to fill in. */
const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * The hosts of a plugin's remote MCP servers, in lowercase, each once. A page decides by them which
 * vendor's logo to show, so only an https address whose host is certain counts: a placeholder in the
 * host (`${TENANT}.sprocket.example`), or before an `@`, could be filled in to lead anywhere.
 */
export function serverHostsOf(plugin: Pick<Plugin, 'mcpServers'>): string[] {
  const hosts = plugin.mcpServers.flatMap(({ transport, url }) => {
    const isRemote = transport === 'http' || transport === 'sse';
    if (!isRemote || url === undefined || !URL.canParse(url)) return [];
    const { protocol, hostname, username, password } = new URL(url);
    const isWhole = username === '' && password === '' && HOST_NAME.test(hostname);
    return protocol === 'https:' && isWhole ? [hostname] : [];
  });
  return [...new Set(hosts)];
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

/** A plugin as it is installed, or would be, with what decides everything a run gets of it. */
export type ApprovedPlugin = Read & {
  /** The name its marketplace lists it under. */
  name: string;
  /** Where its files are from, and the marketplace that lists it, each as `owner/name`. */
  repository: string;
  marketplaceRepository: string;
  path: string;
  entry: MarketplaceEntry;
};

/**
 * The one object of a plugin: all a run gets of it. A preview shows it, an approval names its
 * digest, an update is compared by it, and a run's start makes it again. Nothing else says what
 * agents are given.
 */
export const forRunOf = (of: Omit<ApprovedPlugin, 'path'>): PluginForRun =>
  pluginForRun(
    of.plugin,
    of.files,
    {
      root: AGENT_RUN_FACTORY_DIR,
      name: of.name,
      repository: of.repository,
      marketplace: of.marketplaceRepository,
    },
    of.entry,
  );

/**
 * What a person is told of a plugin whose commit Consola has not checked: GitHub serves a fork's
 * commits, and every pull request's, under the repository's name. They are told unless the commit
 * can only be the repository's own: its source is read at the repository's default branch, as GitHub
 * says which that is, and its files are a folder of that very repository, with no ref and no commit
 * that whoever writes the list, or shares the link, chose.
 */
export function uncheckedCommitOf(
  of: {
    repository: string;
    marketplaceRepository: string;
    entry: Pick<MarketplaceEntry, 'source'>;
  },
  source: Pick<StoredSource, 'ref'>,
): string | null {
  const place = of.entry.source;
  const isChosen = place.kind === 'github' && (place.ref !== undefined || place.sha !== undefined);
  const isOwn = sameRepository(of.repository, of.marketplaceRepository);
  return isOwn && source.ref === null && !isChosen
    ? null
    : `Consola has not checked that this commit is on a branch of ${of.repository}.`;
}

/** A skill as its plugin writes it, and as agents are given it, when they are. */
export type SkillWritten = {
  name: string;
  description: string;
  personOnly: boolean;
  given: { name: string; description: string; binaries: number; withheld: number } | null;
};

/** What of a plugin itself an update changes, besides its files and skills. */
export const PLUGIN_FACTS = [
  'name',
  'title',
  'description',
  'version',
  'repository',
  'folder',
  'marketplace',
] as const;
export type PluginFact = (typeof PLUGIN_FACTS)[number];

/**
 * What agents would be given anew, no longer, or written again, after an update. Whatever an
 * approval's digest covers is in one of its lists, so nothing it covers changes unseen.
 */
export type CarriedChanges = {
  /** What was approved is what is stored, and what would be given is the very same. */
  unchanged: boolean;
  /** Why what agents are given now cannot be shown beside it, in words, or null. */
  beforeUnknown: string | null;
  facts: Array<{ what: PluginFact; from: string; to: string }>;
  skills: Array<{ path: string; from: SkillWritten | null; to: SkillWritten | null }>;
  files: {
    /** Paths of what the plugin would carry, which holds their texts. */
    added: string[];
    removed: CarriedFile[];
    changed: Array<{ path: string; was: CarriedFile }>;
  };
};

/** What an install's page says when runs are given none of it. */
export const FILES_MISSING =
  'Its files are missing in Consola, so agents are given none of it. Install it again.';
export const NOT_WHAT_WAS_APPROVED =
  'What agents would be given is not what was approved, so they are given none of it. Update it to approve it again.';

/**
 * An install with its stored files while they still give what an admin approved, or null: a file is
 * missing, something stored is not what it was, or it was approved as an earlier version of what a
 * digest is of. Then runs are given none of it, and nothing is compared with it.
 */
export function asApproved(
  install: ApprovedInstall,
  files: PluginFiles | null,
): (ApprovedPlugin & { given: PluginForRun }) | null {
  if (files === null) return null;
  const given = forRunOf({ ...install, files });
  return forRunDigest(given) === install.forRunDigest ? { ...install, files, given } : null;
}

/**
 * Whether runs are given an install: `given`; `nothing`, when it has no skill for agents; `refused`,
 * when it has, and Consola gives none of it, as was approved; `not_approved` or `missing`, when what
 * is stored is not what was approved, or is not there, and an admin has to approve it again.
 */
export const GIVEN_STATES = ['given', 'nothing', 'refused', 'not_approved', 'missing'] as const;
export type GivenState = (typeof GIVEN_STATES)[number];

/** Whether runs are given an install, the rule a run's start holds it to, and why not, in words. */
export function givenOf(
  install: ApprovedInstall,
  files: PluginFiles | null,
): { state: GivenState; notGiven: string | null } {
  if (files === null) return { state: 'missing', notGiven: FILES_MISSING };
  const approved = asApproved(install, files);
  if (approved === null) return { state: 'not_approved', notGiven: NOT_WHAT_WAS_APPROVED };
  const { refused, skills } = approved.given;
  if (refused !== null) return { state: 'refused', notGiven: refused };
  return { state: skills.length > 0 ? 'given' : 'nothing', notGiven: null };
}

/** What an update says when what it moves from is not what was approved. */
export const BEFORE_UNKNOWN =
  'What was approved is not what is stored, so every file is shown as new.';

/** A plugin with the one object of it. */
export type GivenPlugin = Omit<ApprovedPlugin, 'files' | 'entry'> & { given: PluginForRun };

const factsOf = (of: GivenPlugin | null): Record<PluginFact, string> => ({
  name: of?.given.plugin ?? '',
  title: of === null ? '' : titleOf({ name: of.name, displayName: of.plugin.displayName }),
  description: of?.plugin.description ?? '',
  version: of?.plugin.version ?? '',
  repository: of?.given.repository ?? '',
  folder: of?.path ?? '',
  marketplace: of?.given.marketplace ?? '',
});

/** Every skill of a plugin by its folder, as it is written and as agents are given it. */
function skillsWritten(of: GivenPlugin | null, shown: PluginCarried | null) {
  const skills = new Map<string, SkillWritten>();
  for (const { path, name, description, personOnly } of of?.plugin.skills ?? []) {
    skills.set(path, { name, description, personOnly, given: null });
  }
  for (const { path, name, description, binaries, withheld } of shown?.skills ?? []) {
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const written = skills.get(folder) ?? { name, description, personOnly: false };
    skills.set(folder, { ...written, given: { name, description, binaries, withheld } });
  }
  return skills;
}

/**
 * What an update changes of everything a run gets, and of what names and describes it. With no
 * `before` (`asApproved`), all of it is new: it is never said to be the same.
 */
export function carriedChanges(before: GivenPlugin | null, after: GivenPlugin): CarriedChanges {
  const shownBefore = before && forRunShown(before.given);
  const shownAfter = forRunShown(after.given);
  const filesOf = (shown: PluginCarried | null) =>
    new Map(
      [...(shown?.shared ?? []), ...(shown?.skills.flatMap((skill) => skill.files) ?? [])].map(
        (file) => [file.path, file],
      ),
    );
  const was = filesOf(shownBefore);
  const is = filesOf(shownAfter);
  const added: string[] = [];
  const changed: Array<{ path: string; was: CarriedFile }> = [];
  for (const [path, file] of is) {
    const earlier = was.get(path);
    if (!earlier) added.push(path);
    else if (earlier.text !== file.text) changed.push({ path, was: earlier });
  }
  const removed = [...was].filter(([path]) => !is.has(path)).map(([, file]) => file);

  const skillsWere = skillsWritten(before, shownBefore);
  const skillsAre = skillsWritten(after, shownAfter);
  const skills = [...new Set([...skillsAre.keys(), ...skillsWere.keys()])].flatMap((path) => {
    const from = skillsWere.get(path) ?? null;
    const to = skillsAre.get(path) ?? null;
    return JSON.stringify(from) === JSON.stringify(to) ? [] : [{ path, from, to }];
  });

  const factsWere = factsOf(before);
  const factsAre = factsOf(after);
  const facts = PLUGIN_FACTS.flatMap((what) =>
    factsWere[what] === factsAre[what] ? [] : [{ what, from: factsWere[what], to: factsAre[what] }],
  );
  return {
    unchanged: shownBefore !== null && shownBefore.digest === shownAfter.digest,
    beforeUnknown: before === null ? BEFORE_UNKNOWN : null,
    facts,
    skills,
    files: { added, removed, changed },
  };
}

/** Every part of a plugin, with all that is written of it, so two can be compared. */
function partsWritten(read: Read | null): Map<string, { part: PartOfPlugin; as: string }> {
  const parts = new Map<string, { part: PartOfPlugin; as: string }>();
  if (read === null) return parts;
  const { plugin, files } = read;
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

/**
 * What a plugin gained, lost and has written again between two readings of it: all of it, with no
 * earlier one.
 */
export function changesBetween(
  before: Read | null,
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
