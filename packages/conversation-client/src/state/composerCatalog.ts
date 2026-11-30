/**
 * What the composer's menus read of the session's host (CON-262): the session folder's slash
 * commands and skills, kept fresh as t3's composer kept them, and the folder's files.
 *
 * - **The folder's commands and skills** (`makeComposerCatalog`): t3's per-folder snapshot
 *   refresh (`client-runtime`'s `createProviderWorkspaceSnapshotRefreshAtomFamily`), as an
 *   effect. While the composer is open it looks at the thread's provider: a folder with no
 *   current snapshot is scanned (`server.refreshProviders` for the thread's own instance and the
 *   session's folder), a scan is not repeated inside the snapshot's TTL, a failed one cools down
 *   for 10 s and is tried at most three times (`providerSkills.ts`' plan), and while a scan is
 *   under way for a folder with no complete snapshot the catalog says it is `scanning`. The app
 *   hands it the thread's provider as its config stream lists it (`provider`), and the composer
 *   asks it to look again as the person types (`check`) and to scan again after `/reload-skills`
 *   (`reload`), as t3's did.
 * - **The folder's files** (`searchComposerPaths`): t3's `useComposerPathSearch`, as an effect:
 *   it waits 120 ms (a new query interrupts it), then asks `projects.searchEntries` for at most 80
 *   entries of the session's folder, the query trimmed and cut to 256 characters (no lone high
 *   surrogate at its end). An empty query is asked too: a bare `@` lists some.
 *
 * The folder is the session's (the host's config names it, `HostConfig.cwd`); the host refuses
 * any other, and any instance but the thread's.
 */
import type {
  ServerProvider,
  ServerProviderSkill,
  ServerProviderSlashCommand,
  ServerProviderWorkspaceSnapshot,
} from '@consola/harness-core';
import * as Clock from 'effect/Clock';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Ref from 'effect/Ref';
import type * as Scope from 'effect/Scope';
import type * as EnvironmentSupervisor from '../connection/supervisor.ts';
import * as SubscriptionRef from 'effect/SubscriptionRef';

import {
  failProviderWorkspaceSnapshotRefresh,
  hasCompleteProviderWorkspaceSnapshot,
  hasCurrentProviderWorkspaceSnapshot,
  initialProviderWorkspaceSnapshotRefreshState,
  isProviderWorkspaceSnapshotScanning,
  planProviderWorkspaceSnapshotRefresh,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
  resolveProviderWorkspaceSnapshot,
} from '../providerSkills.ts';
import type { ProviderWorkspaceSnapshotRefreshState } from '../providerSkills.ts';
import { getInitialServerConfig, request } from '../rpc/client.ts';
import { HOST_WS_METHODS, PROJECT_SEARCH_ENTRIES_QUERY_MAX_LENGTH } from '../rpc/hostWire.ts';
import type { HostProjectEntry } from '../rpc/hostWire.ts';

/** What the `/` and `$` menus list for the session's folder, and whether more may still come. */
export interface ComposerCatalog {
  readonly slashCommands: readonly ServerProviderSlashCommand[];
  readonly skills: readonly ServerProviderSkill[];
  /** A scan of the folder is under way, and its commands and skills may still arrive. */
  readonly scanning: boolean;
}

/** Nothing to list, and nothing coming: before the thread's provider is known. */
export const EMPTY_COMPOSER_CATALOG: ComposerCatalog = {
  slashCommands: [],
  skills: [],
  scanning: false,
};

/** t3's `PROJECT_PATH_SEARCH_DEBOUNCE_MS` and `COMPOSER_PATH_SEARCH_LIMIT`. */
export const COMPOSER_PATH_SEARCH_DEBOUNCE = Duration.millis(120);
export const COMPOSER_PATH_SEARCH_LIMIT = 80;

/** The query t3's path search sends: trimmed, cut to the wire's bound, no lone high surrogate. */
export function composerPathQuery(query: string): string {
  return query
    .trim()
    .slice(0, PROJECT_SEARCH_ENTRIES_QUERY_MAX_LENGTH)
    .replace(/[\uD800-\uDBFF]$/, '');
}

/** The session's folder, as the host's config names it. */
const sessionFolder = Effect.map(getInitialServerConfig(), (config) => config.cwd);

/**
 * The files and folders of the session's folder whose paths match `query` (t3's
 * `useComposerPathSearch`): after 120 ms, so the app interrupts it when the next query comes.
 */
export const searchComposerPaths = Effect.fn('ComposerCatalog.searchPaths')(function* (
  query: string,
) {
  yield* Effect.sleep(COMPOSER_PATH_SEARCH_DEBOUNCE);
  const cwd = yield* sessionFolder;
  const answer = yield* request(HOST_WS_METHODS.projectsSearchEntries, {
    cwd,
    query: composerPathQuery(query),
    limit: COMPOSER_PATH_SEARCH_LIMIT,
  });
  const entries: readonly HostProjectEntry[] = answer.entries;
  return { entries, truncated: answer.truncated };
});

/** What a catalog asks of the host: the session's folder, and a scan of it on one instance. */
export interface ComposerCatalogHost<E, R> {
  readonly folder: Effect.Effect<string, E, R>;
  readonly scan: (input: {
    readonly instanceId: ServerProvider['instanceId'];
    readonly cwd: string;
    readonly fresh: boolean;
  }) => Effect.Effect<readonly ServerProvider[], E, R>;
}

/** The session's host, over the supervisor's current session. */
export const sessionCatalogHost = {
  folder: sessionFolder,
  scan: (input: {
    readonly instanceId: ServerProvider['instanceId'];
    readonly cwd: string;
    readonly fresh: boolean;
  }) =>
    request(HOST_WS_METHODS.serverRefreshProviders, {
      instanceId: input.instanceId,
      cwd: input.cwd,
      ...(input.fresh ? { fresh: true } : {}),
      workspaceSnapshotsOnDemand: true,
    }).pipe(Effect.map((answer): readonly ServerProvider[] => answer.providers)),
};

/** The session folder's catalog, kept fresh while the composer is open (`makeComposerCatalog`). */
export interface ComposerCatalogKeeper {
  /** The catalog now, and its changes. */
  readonly catalog: SubscriptionRef.SubscriptionRef<ComposerCatalog>;
  /** The thread's provider as the app's config stream lists it now, then a look. */
  readonly provider: (provider: ServerProvider | null) => Effect.Effect<void>;
  /** A look: the folder is scanned when its snapshot is missing or stale (t3: as the person types). */
  readonly check: Effect.Effect<void>;
  /** A scan of the folder now, `fresh` (after `/reload-skills` or `/reload-plugins`). */
  readonly reload: Effect.Effect<void>;
}

interface Held {
  readonly provider: ServerProvider | null;
  /** The folder's snapshot from the host's last answer, which the config stream may lag. */
  readonly answered: ServerProviderWorkspaceSnapshot | undefined;
  readonly state: ProviderWorkspaceSnapshotRefreshState;
}

/** The newer of two snapshots of one folder, by when each was checked. */
function newerSnapshot(
  left: ServerProviderWorkspaceSnapshot | undefined,
  right: ServerProviderWorkspaceSnapshot | undefined,
): ServerProviderWorkspaceSnapshot | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return right.checkedAt > left.checkedAt ? right : left;
}

/** The provider as the menus read it: its folder's snapshot the newest the client has seen. */
function providerWithAnswer(held: Held, cwd: string): ServerProvider | null {
  const { provider, answered } = held;
  if (provider === null) return null;
  const listed = resolveProviderWorkspaceSnapshot(provider, cwd);
  const snapshot = newerSnapshot(listed, answered?.cwd === cwd ? answered : undefined);
  if (snapshot === listed) return provider;
  return {
    ...provider,
    workspaceSnapshots: [
      ...(provider.workspaceSnapshots ?? []).filter((each) => each.cwd !== cwd),
      ...(snapshot === undefined ? [] : [snapshot]),
    ],
  };
}

function catalogOf(held: Held, cwd: string): ComposerCatalog {
  const provider = providerWithAnswer(held, cwd);
  if (provider === null) return EMPTY_COMPOSER_CATALOG;
  return {
    slashCommands: resolveProviderSlashCommandsForCwd(provider, cwd),
    skills: resolveProviderSkillsForCwd(provider, cwd),
    scanning: isProviderWorkspaceSnapshotScanning(held.state),
  };
}

/**
 * Keeps the session folder's catalog (t3's refresh atom family, as an effect, for one target: the
 * thread's own instance and the session's folder). Its scans and its one timer run in the scope
 * it is made in, so they end with it.
 */
export const makeComposerCatalog = <E, R>(
  host: ComposerCatalogHost<E, R>,
): Effect.Effect<ComposerCatalogKeeper, never, Scope.Scope | R> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const context = yield* Effect.context<R>();
    const folder = host.folder.pipe(
      Effect.provideContext(context),
      Effect.orElseSucceed((): string | null => null),
    );
    const catalog = yield* SubscriptionRef.make(EMPTY_COMPOSER_CATALOG);
    const held = yield* Ref.make<Held>({
      provider: null,
      answered: undefined,
      state: initialProviderWorkspaceSnapshotRefreshState,
    });
    // Each look's number: a timer set by an earlier look wakes to nothing once a later one ran.
    const looks = yield* Ref.make(0);

    const publish = (cwd: string) =>
      Effect.flatMap(Ref.get(held), (now) => SubscriptionRef.set(catalog, catalogOf(now, cwd)));

    const scanFolder = (provider: ServerProvider, cwd: string, fresh: boolean) =>
      host.scan({ instanceId: provider.instanceId, cwd, fresh }).pipe(
        Effect.provideContext(context),
        Effect.map((providers): readonly ServerProvider[] | null => providers),
        Effect.orElseSucceed(() => null),
      );

    /** Keeps the snapshot an answer carries for the folder. */
    const keepAnswer = (providers: readonly ServerProvider[], instanceId: string, cwd: string) =>
      Ref.update(held, (now) => {
        const answered = providers.find((provider) => provider.instanceId === instanceId);
        const snapshot = answered && resolveProviderWorkspaceSnapshot(answered, cwd);
        return { ...now, answered: newerSnapshot(now.answered, snapshot) };
      });

    /** A scan the plan asked for; one that brings no fresh snapshot cools down (t3's retry). */
    const scan = Effect.fn('ComposerCatalog.scan')(function* (
      provider: ServerProvider,
      cwd: string,
      requestedAt: number,
    ) {
      const checkedBefore = resolveProviderWorkspaceSnapshot(provider, cwd)?.checkedAt;
      const answer = yield* scanFolder(provider, cwd, false);
      const completedAt = yield* Clock.currentTimeMillis;
      if (answer !== null) yield* keepAnswer(answer, provider.instanceId, cwd);
      const refreshedProvider = answer?.find(
        (candidate) => candidate.instanceId === provider.instanceId,
      );
      const snapshot =
        refreshedProvider && resolveProviderWorkspaceSnapshot(refreshedProvider, cwd);
      // A new server timestamp proves progress even when the client clock is ahead.
      const refreshed =
        hasCompleteProviderWorkspaceSnapshot(refreshedProvider, cwd) &&
        (hasCurrentProviderWorkspaceSnapshot(refreshedProvider, cwd, completedAt) ||
          snapshot?.checkedAt !== checkedBefore);
      if (!refreshed) {
        yield* Ref.update(held, (current) => ({
          ...current,
          state: failProviderWorkspaceSnapshotRefresh(current.state, requestedAt, completedAt),
        }));
      }
    });

    // The plan's one look: t3's atom read, which decides whether to scan and when to look again.
    const look: Effect.Effect<void> = Effect.gen(function* () {
      const cwd = yield* folder;
      if (cwd === null) return;
      const now = yield* Clock.currentTimeMillis;
      const decided = yield* Ref.modify(held, (before) => {
        const provider = providerWithAnswer(before, cwd);
        if (provider === null) return [null, before] as const;
        const plan = planProviderWorkspaceSnapshotRefresh(before.state, provider, cwd, now);
        return [
          { plan, provider },
          { ...before, state: plan.state },
        ] as const;
      });
      if (decided === null) return;
      const { plan, provider } = decided;
      yield* publish(cwd);
      const thisLook = yield* Ref.updateAndGet(looks, (count) => count + 1);
      if (plan.recheckAt !== null) {
        yield* Effect.sleep(Duration.millis(Math.max(0, plan.recheckAt - now))).pipe(
          Effect.andThen(Ref.get(looks)),
          Effect.flatMap((latest) => (latest === thisLook ? look : Effect.void)),
          Effect.forkIn(scope),
        );
      }
      if (!plan.refresh) return;
      yield* scan(provider, cwd, now).pipe(
        Effect.andThen(Effect.suspend(() => look)),
        Effect.forkIn(scope),
      );
    });

    const keeper: ComposerCatalogKeeper = {
      catalog,
      provider: (provider) =>
        Ref.update(held, (current) => ({ ...current, provider })).pipe(Effect.andThen(look)),
      check: look,
      reload: Effect.gen(function* () {
        const cwd = yield* folder;
        const provider = (yield* Ref.get(held)).provider;
        if (cwd === null || provider === null) return;
        const answer = yield* scanFolder(provider, cwd, true);
        if (answer !== null) yield* keepAnswer(answer, provider.instanceId, cwd);
        yield* publish(cwd);
      }),
    };
    return keeper;
  });

/** The session folder's catalog, over the supervisor's current session. */
export const makeSessionComposerCatalog = () =>
  makeComposerCatalog<unknown, EnvironmentSupervisor.EnvironmentSupervisor>(sessionCatalogHost);
