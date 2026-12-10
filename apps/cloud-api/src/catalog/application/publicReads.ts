import { isoOf, resetOf } from '../../shared/pluginSync.js';
import type { ReadStop } from '../../shared/pluginSync.js';
import { PUBLIC_READS } from '../domain/catalog.js';
import type { PublicReads } from '../domain/catalog.js';
import type {
  Clock,
  FoldersAnswer,
  PublicRepositoryReader,
  ReadAsAnyone,
  ReadFoldersOptions,
  Resolved,
  ResolvedPublic,
  WantedFolder,
} from './ports.js';

/*
 * The one way an answer of GitHub becomes one the catalog keeps. The catalog's archive reads take no
 * credential, and each answer of its reads of folders (or public resolve confirming an unchanged
 * commit) is copied here and recorded with the repository and commit it is of, so the store can ask
 * whether what it is handed is one: a value any other code made, an answer read with a workspace's
 * token above all, never is, whatever its type says.
 */

type ReadOf = { repository: string; commit: string };

const answeredForAnyone = new WeakMap<object, ReadOf>();

/** What a value is a read with no credential of, or null when it is none. */
export function readAsAnyoneOf(value: unknown): ReadOf | null {
  return typeof value === 'object' && value !== null
    ? (answeredForAnyone.get(value) ?? null)
    : null;
}

/** Whether a value is the answer of a read with no credential of this repository and commit. */
export function isReadAsAnyone(value: unknown, of: ReadOf): boolean {
  const read = readAsAnyoneOf(value);
  return (
    read?.commit === of.commit && read.repository.toLowerCase() === of.repository.toLowerCase()
  );
}

/** An answer of this module's own, that nothing can change after. */
function recorded(answer: FoldersAnswer, of: ReadOf): ReadAsAnyone<FoldersAnswer> {
  const copy: FoldersAnswer =
    answer.kind === 'read'
      ? {
          kind: 'read',
          folders: Object.freeze(answer.folders.map((each) => Object.freeze({ ...each }))),
        }
      : { ...answer };
  answeredForAnyone.set(Object.freeze(copy), of);
  return copy as ReadAsAnyone<FoldersAnswer>;
}

/** A public resolve of this module's own, proving an unchanged commit is still public. */
function recordedResolved(answer: ResolvedPublic, of: ReadOf): ReadAsAnyone<ResolvedPublic> {
  const copy: ResolvedPublic = {
    kind: 'resolved',
    resolved: Object.freeze({ ...answer.resolved }),
    ...(answer.notModifiedCalls === undefined ? {} : { notModifiedCalls: answer.notModifiedCalls }),
  };
  answeredForAnyone.set(Object.freeze(copy), of);
  return copy as ReadAsAnyone<ResolvedPublic>;
}

/**
 * Picks a subset of folders from an already-recorded `ReadAsAnyone<FoldersAnswer>`, preserving its
 * provenance so a single tarball download can be flushed to storage in smaller batches.
 */
export function pickReadAsAnyone(
  read: ReadAsAnyone<FoldersAnswer>,
  indices: readonly number[],
): ReadAsAnyone<FoldersAnswer> {
  const of = readAsAnyoneOf(read);
  if (!of) throw new Error('Public folder content was not read with no credential.');
  if (read.kind !== 'read') return read;
  const picked: FoldersAnswer = {
    kind: 'read',
    folders: Object.freeze(
      indices.map((index) => {
        const folder = read.folders[index];
        if (!folder) throw new Error('Public folder index out of range.');
        return folder;
      }),
    ),
  };
  answeredForAnyone.set(Object.freeze(picked), of);
  return picked as ReadAsAnyone<FoldersAnswer>;
}

/** `failed`: lookups of links that led to no list. */
type Spent = { calls: number; downloads: number; failed: number };
const nothingSpent = (): Spent => ({ calls: 0, downloads: 0, failed: 0 });
/** What is asked for, or given back: what is not named is none. */
type Reads = Partial<Spent>;

const add = (spent: Spent, reads: Reads, times: 1 | -1) => {
  spent.calls += times * (reads.calls ?? 0);
  spent.downloads += times * (reads.downloads ?? 0);
  spent.failed += times * (reads.failed ?? 0);
};

/**
 * Who a read is counted for: the person who asks, in a workspace, each by its id and nothing more. A
 * person may make any number of workspaces, so each counts on its own. `person` is null for what
 * nobody asked for, such as a sync a push began: it takes nothing of people's part.
 */
export type Asker = { workspace: string; person: string | null };
/** Who asks: an asker, or the daily round, of the lists Consola keeps or of links. */
export type AskerOrRound = Asker | 'lists' | 'links';

/** A limit that stops reads for now: GitHub's, or a share of it that is spent. */
type RateStop = Exclude<ReadStop, { kind: 'unavailable' }>;
/** Reads taken, some of which may be given back: GitHub was not asked for them after all. */
type Taken = { stop: null; giveBack(reads: Reads): void };

/**
 * The reads this process may make for the public catalog, shared out (`PUBLIC_READS` or
 * `AUTHENTICATED_PUBLIC_READS`): one GitHub limit serves every workspace, so what one person, and
 * one workspace, asks for gets a part of it, and once GitHub says its limit is reached nothing is
 * asked again until it resets. Kept in memory, an hour at a time.
 */
export function createPublicQuota(clock: Clock, limits: PublicReads = PUBLIC_READS) {
  let windowAt = Number.NEGATIVE_INFINITY;
  let round = nothingSpent();
  let links = nothingSpent();
  let automatic = nothingSpent();
  let askers = nothingSpent();
  let byWorkspace = new Map<string, Spent>();
  let byPerson = new Map<string, Spent>();
  /** Until when GitHub's own limits stop its calls, and its downloads, which it counts apart. */
  const limitedUntil = { calls: 0, downloads: 0 };

  function windowNow(): number {
    const now = clock.nowSeconds();
    if (now - windowAt >= limits.seconds) {
      windowAt = now;
      round = nothingSpent();
      links = nothingSpent();
      automatic = nothingSpent();
      askers = nothingSpent();
      byWorkspace = new Map();
      byPerson = new Map();
    }
    return now;
  }

  const ofKey = (shares: Map<string, Spent>, key: string): Spent => {
    const spent = shares.get(key) ?? nothingSpent();
    shares.set(key, spent);
    return spent;
  };

  /** What each read of an asker's is counted in, and the most that may be spent there. */
  function sharesOf(asker: AskerOrRound): Array<{ spent: Spent; most: Reads }> {
    const ofRound = { spent: round, most: limits.round };
    if (asker === 'lists') return [ofRound];
    if (asker === 'links') return [ofRound, { spent: links, most: limits.links }];
    const { workspace, person } = asker;
    if (person === null) {
      const own = ofKey(byWorkspace, `automatic ${workspace}`);
      return [
        { spent: automatic, most: limits.automatic },
        { spent: own, most: limits.automaticOfWorkspace },
      ];
    }
    return [
      { spent: askers, most: limits.askers },
      {
        spent: ofKey(byWorkspace, workspace),
        most: { ...limits.asker, failed: limits.failed.workspace },
      },
      {
        spent: ofKey(byPerson, person),
        most: { ...limits.asker, failed: limits.failed.person },
      },
    ];
  }

  /** What stops this many reads now, or null when nothing does. */
  function stopOf(asker: AskerOrRound, reads: Reads): RateStop | null {
    const now = windowNow();
    const wanted = { ...nothingSpent(), ...reads };
    const until = Math.max(
      wanted.calls > 0 ? limitedUntil.calls : 0,
      wanted.downloads > 0 ? limitedUntil.downloads : 0,
    );
    if (now < until) return { kind: 'rate-limited', resetsAt: isoOf(until) };
    const fits = (spent: Spent, most: Reads) =>
      spent.calls + wanted.calls <= (most.calls ?? 0) &&
      spent.downloads + wanted.downloads <= (most.downloads ?? 0) &&
      (most.failed === undefined || spent.failed + wanted.failed <= most.failed);
    const allowed = sharesOf(asker).every(({ spent, most }) => fits(spent, most));
    return allowed ? null : { kind: 'spent', until: windowAt + limits.seconds };
  }

  return {
    stopOf,
    /** Takes this many reads for the asker, or says what stops it and takes none. */
    take(asker: AskerOrRound, reads: Reads): { stop: RateStop } | Taken {
      const stop = stopOf(asker, reads);
      if (stop) return { stop };
      const spent = sharesOf(asker).map((each) => each.spent);
      for (const each of spent) add(each, reads, 1);
      // Of the hour they were taken in: in the next one, nothing is there to give back to.
      return {
        stop: null,
        giveBack(unused) {
          for (const each of spent) add(each, unused, -1);
        },
      };
    },
    /** GitHub said its limit for public reads is reached. */
    limited(what: 'calls' | 'downloads', resetsAt: string | null) {
      limitedUntil[what] = Math.max(limitedUntil[what], resetOf(resetsAt, clock.nowSeconds()));
    },
  };
}

export type PublicQuota = ReturnType<typeof createPublicQuota>;

/** GitHub's calls for one resolve: the repository, then the commit its ref names. */
export const CALLS_PER_RESOLVE = 2;

type Stopped = Extract<ReadStop, { kind: 'spent' }>;
export type AnyoneResolved =
  | ReadAsAnyone<ResolvedPublic>
  | Exclude<Resolved, { kind: 'resolved' }>
  | Stopped;

/** The reader for one asker's one sync or add. */
export type AnyoneReader = {
  /** A repository is asked for a ref once, whatever asks again. A private one is not there. */
  resolve(repository: string, ref: string | null): Promise<AnyoneResolved>;
  /** Whether anyone can see a repository now, unless an answer here already said. */
  isPublic(
    repository: string,
  ): Promise<Awaited<ReturnType<PublicRepositoryReader['isPublic']>> | Stopped>;
  /** With each answer recorded as read with no credential, and of what. */
  readFolders(
    repository: string,
    commit: string,
    folders: readonly WantedFolder[],
    options?: ReadFoldersOptions,
  ): Promise<ReadAsAnyone<FoldersAnswer> | Stopped>;
};

export function readsAsAnyone(
  ports: { reader: PublicRepositoryReader; clock: Clock },
  quota: PublicQuota,
  asker: AskerOrRound,
  limits: PublicReads = PUBLIC_READS,
): AnyoneReader {
  const { reader, clock } = ports;
  const asked = new Map<string, Promise<AnyoneResolved>>();
  const own = nothingSpent();

  function take(reads: Reads): { stop: RateStop } | Taken {
    if (typeof asker === 'string') {
      const most = limits.roundSync;
      const over =
        own.calls + (reads.calls ?? 0) > most.calls ||
        own.downloads + (reads.downloads ?? 0) > most.downloads;
      if (over) {
        return { stop: { kind: 'spent', until: clock.nowSeconds() + limits.seconds } };
      }
    }
    const taken = quota.take(asker, reads);
    if (taken.stop) return taken;
    add(own, reads, 1);
    return {
      stop: null,
      giveBack(unused) {
        taken.giveBack(unused);
        add(own, unused, -1);
      },
    };
  }

  async function resolved(repository: string, ref: string | null): Promise<AnyoneResolved> {
    const taken = take({ calls: CALLS_PER_RESOLVE });
    if (taken.stop) return taken.stop;
    const found = await reader.resolve(repository, ref);
    if (found.kind === 'rate-limited') quota.limited('calls', found.resetsAt);
    let refund = 0;
    // No such repository: which commit its ref names was not asked.
    if (found.kind === 'not-found') refund += CALLS_PER_RESOLVE - 1;
    // HTTP 304 Not Modified responses do not consume GitHub API rate-limit quota.
    if (found.kind !== 'rate-limited' && found.notModifiedCalls) {
      refund += found.notModifiedCalls;
    }
    if (refund > 0) taken.giveBack({ calls: Math.min(refund, CALLS_PER_RESOLVE) });
    // Nobody without a credential sees a private one. Were one ever answered, it is not there.
    if (found.kind === 'resolved' && found.resolved.private) return { kind: 'not-found' };
    if (found.kind === 'resolved') {
      return recordedResolved(found, {
        repository: found.resolved.repository,
        commit: found.resolved.sha,
      });
    }
    return found;
  }

  return {
    resolve(repository, ref) {
      const key = `${repository.toLowerCase()} ${ref ?? ''}`;
      const known = asked.get(key);
      if (known) return known;
      const asking = resolved(repository, ref);
      asked.set(key, asking);
      return asking;
    },
    async isPublic(repository) {
      const taken = take({ calls: 1 });
      if (taken.stop) return taken.stop;
      const found = await reader.isPublic(repository);
      if (found.kind === 'rate-limited') quota.limited('calls', found.resetsAt);
      if ((found.kind === 'public' || found.kind === 'not-found') && found.notModified) {
        taken.giveBack({ calls: 1 });
      }
      return found;
    },
    async readFolders(repository, commit, folders, options) {
      const { stop } = take({ downloads: 1 });
      if (stop?.kind === 'spent') return stop;
      const answer: FoldersAnswer =
        stop?.kind === 'rate-limited'
          ? stop
          : await reader.readFolders(repository, commit, folders, options);
      if (answer.kind === 'rate-limited' && !stop) quota.limited('downloads', answer.resetsAt);
      return recorded(answer, { repository, commit });
    },
  };
}
