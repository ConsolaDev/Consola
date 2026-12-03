import { RotateCw, TriangleAlert } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  hasUnread,
  heldWords,
  lastSyncTitle,
  partWords,
  SYNC_NOW,
  syncFailed,
  syncAllNowWords,
  syncedAllWords,
  SYNCING,
  syncNowWords,
  syncOutcome,
  syncWords,
  UNTIL_LIMIT_RESETS,
  UP_TO_DATE,
} from '../domain/pluginMessages';
import type { SyncedOne } from '../domain/pluginMessages';
import type { GitHubStanding, PluginFailure, PluginSource } from '../domain/plugins';
import { sourceName } from '../domain/pluginsBrowse';
import { pluginsService } from '../services/plugins';
import { FailureWords, useLimited } from './PluginParts';
import { useNow } from './usePoll';
import './SourceSync.css';

/*
 * A source's sync with GitHub: when it last was, and Sync now, under its chip and on its row in
 * Plugins, and in the drawer of a plugin added by link; and Sync now of all of them, under All.
 * Owners and admins sync; a member sees the time.
 */

/** How long "Up to date" stays before the time takes its place. */
const CURRENT_MS = 2000;

/** How long All's Sync now waits to look again at a sync that goes on. */
const GOES_ON_MS = 4000;

/** Every source's press, where each one's is by its id. */
const ALL = '';

export type SourceSync = {
  /** A press, or the server, is syncing it. */
  running: boolean;
  /** It just came up to date. */
  current: boolean;
  /** The last press read it, but not some of its plugins. */
  part: boolean;
  /** A limit for reading GitHub holds Sync now. */
  limited: boolean;
  /** What the last press came to, when there is something to say. */
  said: string | null;
  failure: PluginFailure | null;
  sync: () => Promise<void>;
};

/** What a press of Sync now is doing, or came to. */
type Press = {
  asking: boolean;
  current: boolean;
  /** It read the source, but not some of its plugins: when those are tried again. */
  part: string | null;
  said: string | null;
  failure: PluginFailure | null;
};

const NO_PRESS: Press = { asking: false, current: false, part: null, said: null, failure: null };
/** What a press starts with. */
const PRESSED = { asking: true, part: null, said: null, failure: null } as const;

/** Whether what a press found still stands: nothing synced the source since. */
export const isPart = ({ part }: Press, source: PluginSource): boolean =>
  part !== null && part === source.nextSyncAt && syncFailed(source);

/** The presses of Sync now on a page, by source. */
export type SyncPresses = {
  of: (sourceId: string) => Press;
  change: (sourceId: string, change: Partial<Press>) => void;
  /** Whether the page that holds them is still there. */
  isShown: () => boolean;
};

/**
 * A page's presses, held once, so a source shown twice on it says the same in both places, and so
 * that a chip chosen meanwhile loses none.
 */
export function useSyncPresses(): SyncPresses {
  const [presses, setPresses] = useState<ReadonlyMap<string, Press>>(new Map());
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const change = (sourceId: string, to: Partial<Press>) => {
    setPresses((before) => {
      const press = { ...(before.get(sourceId) ?? NO_PRESS), ...to };
      return new Map(before).set(sourceId, press);
    });
    // Said for a moment, wherever the person looks meanwhile.
    if (to.current) setTimeout(() => change(sourceId, { current: false }), CURRENT_MS);
  };
  return {
    of: (sourceId) => presses.get(sourceId) ?? NO_PRESS,
    change,
    isShown: () => shown.current,
  };
}

/** One source's sync: what it is doing, and what a press of Sync now came to. */
export function useSourceSync({
  workspace,
  source,
  presses,
  onSynced,
}: {
  workspace: { id: string };
  source: PluginSource;
  presses: SyncPresses;
  /** It was read again, whatever came of it: what the page shows of it is replaced. */
  onSynced: () => void;
}): SourceSync {
  const { sourceId, syncState } = source;
  const isUnread = hasUnread(source);
  const press = presses.of(sourceId);
  const { asking, current, said, failure } = press;
  const part = isPart(press, source);
  const limited = useLimited(failure);
  const change = useEffectEvent((to: Partial<Press>) => presses.change(sourceId, to));

  // A sync the page watched to its end is up to date too.
  const was = useRef(syncState);
  useEffect(() => {
    if (was.current === 'syncing' && syncState === 'ok' && !isUnread) change({ current: true });
    was.current = syncState;
  }, [syncState, isUnread]);

  async function sync() {
    if (asking || limited || syncState === 'syncing') return;
    const now = (to: Partial<Press>) => presses.change(sourceId, to);
    now(PRESSED);
    // As it is now: a page open for long may show what a sync since has changed, which would read as
    // what this press did.
    const read = await pluginsService.load(workspace);
    if (read.kind !== 'loaded') {
      now({ asking: false, failure: read });
      return;
    }
    const before = read.plugins.sources.find((each) => each.sourceId === sourceId) ?? source;
    const answer = await pluginsService.sync(workspace, sourceId);
    if (answer.kind === 'synced') {
      onSynced();
      const outcome = syncOutcome(before, answer.source);
      if (outcome === 'current') now({ current: true });
      if (outcome === 'part' && syncFailed(answer.source)) {
        now({ part: answer.source.nextSyncAt });
      } else if (outcome === 'part') {
        now({ said: partWords(answer.source, new Date()) });
      }
      if (outcome === 'held') now({ said: heldWords(answer.source, new Date()) });
    } else if (answer.kind === 'github-rate-limited' || answer.kind === 'repository-unavailable') {
      onSynced();
      // One that was stopped part-way goes on by itself, and says when. One that never began does not:
      // the refusal says when to press again.
      const again = await pluginsService.load(workspace);
      const after =
        again.kind === 'loaded'
          ? again.plugins.sources.find((each) => each.sourceId === sourceId)
          : undefined;
      if (after !== undefined && goesOn(after)) {
        now({ said: heldWords(after, new Date(), true) });
      } else {
        now({ failure: answer });
      }
    } else {
      now({ failure: answer });
    }
    now({ asking: false });
  }

  const running = asking || syncState === 'syncing';
  return { running, current, part, limited, said, failure, sync };
}

/** Whether a source that could not be synced now is tried again by itself. */
const goesOn = ({ syncState, nextSyncAt }: PluginSource) =>
  syncState === 'failed' && nextSyncAt !== null;

/** Whether All's Sync now syncs it: a link's plugins are not among those it stands over. */
export const isSynced = ({ kind }: Pick<PluginSource, 'kind'>): boolean => kind !== 'link';

/**
 * Sync now for every list and private source, one after another, as the server reads them. It ends
 * once none of them goes on, and says what all of it came to, once. Each source says meanwhile that
 * it is synced, and after it how it stands.
 */
export function useSyncAll({
  workspace,
  sources,
  presses,
  onSynced,
}: {
  workspace: { id: string };
  sources: readonly PluginSource[];
  presses: SyncPresses;
  /** They were read again: what the page shows of them is replaced. */
  onSynced: () => Promise<void>;
}): SourceSync {
  const { asking, current, said, failure } = presses.of(ALL);
  const limited = useLimited(failure);
  const running = asking || sources.every(({ syncState }) => syncState === 'syncing');

  /** What each came to, or the failure that stopped it: the same would meet the rest. */
  async function syncEach(): Promise<SyncedOne[] | PluginFailure> {
    const refused = new Map<string, PluginFailure>();
    const asked = new Map<string, PluginSource>();
    // As they are now, as one's press reads it first.
    const first = await pluginsService.load(workspace);
    if (first.kind !== 'loaded') return first;
    for (const before of first.plugins.sources.filter(isSynced)) {
      const { sourceId, syncState } = before;
      asked.set(sourceId, before);
      // One that syncs is not asked again: it is waited for.
      if (syncState === 'syncing') continue;
      presses.change(sourceId, PRESSED);
      const answer = await pluginsService.sync(workspace, sourceId);
      presses.change(sourceId, { asking: false });
      switch (answer.kind) {
        case 'github-rate-limited':
        case 'repository-unavailable':
          refused.set(sourceId, answer);
          break;
        // It is read again below: why it could not be synced is kept on it, and one that someone
        // removed meanwhile is not there.
        case 'synced':
        case 'repository-not-found':
        case 'invalid-source':
        case 'source-not-found':
          break;
        default:
          return answer;
      }
    }
    for (let isFirst = true; ; isFirst = false) {
      const read = await pluginsService.load(workspace);
      if (read.kind !== 'loaded') return read;
      const now = read.plugins.sources.filter(({ sourceId }) => asked.has(sourceId));
      const isSyncing = now.some(({ syncState }) => syncState === 'syncing');
      if (!isSyncing || !presses.isShown()) {
        // None could even begin, for a limit that says when it ends: that holds the next press.
        const [why] = refused.values();
        const isHeld = now.every((after) => refused.has(after.sourceId) && !goesOn(after));
        if (why?.kind === 'github-rate-limited' && isHeld) return why;
        return now.map((after): SyncedOne => {
          const { sourceId, nextSyncAt, syncedAt } = after;
          const one = { name: sourceName(after, 40), nextSyncAt, syncedAt };
          const outcome = syncOutcome(asked.get(sourceId) ?? after, after);
          const refusal = outcome === 'current' ? undefined : refused.get(sourceId);
          if (refusal !== undefined) {
            if (goesOn(after)) return { ...one, outcome: 'refused' };
            const againAt = refusal.kind === 'github-rate-limited' ? refusal.resetsAt : null;
            return { ...one, outcome: 'refused', againAt };
          }
          if (outcome === 'part') presses.change(sourceId, { part: nextSyncAt });
          return { ...one, outcome };
        });
      }
      // What was read already shows while the rest goes on, which the page then looks at by itself.
      if (isFirst) await onSynced();
      await new Promise((resolve) => setTimeout(resolve, GOES_ON_MS));
    }
  }

  async function sync() {
    if (running || limited) return;
    presses.change(ALL, PRESSED);
    const came = await syncEach();
    await onSynced();
    if (!Array.isArray(came)) {
      presses.change(ALL, { asking: false, failure: came });
      return;
    }
    const words = syncedAllWords(came, new Date());
    presses.change(ALL, { asking: false, current: words === null, said: words });
  }

  return { running, current, part: false, limited, said, failure, sync };
}

/**
 * Where a source's sync stands, in a few words that keep up with the clock: amber only when
 * something went wrong. The exact time is its title.
 */
export function SyncWords({
  source,
  sync,
}: {
  source: PluginSource;
  sync: Pick<SourceSync, 'running' | 'current' | 'part'>;
}) {
  const now = new Date(useNow(60_000));
  // Only what a press found out is calm: a source at rest does not say that its list was read.
  const part = sync.part && !sync.running;
  const failed = syncFailed(source) && !part && !sync.running;
  return (
    <span
      className="sync-words"
      data-failed={failed || undefined}
      title={sync.running ? undefined : lastSyncTitle(source, now)}
    >
      {failed && <TriangleAlert size={13} aria-hidden="true" />}
      <span>
        {sync.current
          ? UP_TO_DATE
          : sync.running && source.syncState !== 'syncing'
            ? SYNCING
            : part
              ? partWords(source, now)
              : syncWords(source, now)}
      </span>
    </span>
  );
}

/** What Sync now syncs, for a screen reader: a list by its title, else the repository. */
function syncNowName(source: PluginSource | readonly PluginSource[]): string {
  if ('sourceId' in source) {
    const { kind, title, repository } = source;
    return syncNowWords(kind === 'list' ? title : repository);
  }
  return syncAllNowWords(source);
}

/** Sync now: its arrow turns while it does, and is a check for a moment once it is up to date. */
export function SyncButton({
  source,
  sync,
  silent = false,
}: {
  /** What it syncs: a source, or all of these. */
  source: PluginSource | readonly PluginSource[];
  sync: SourceSync;
  /** Another of its buttons on the page tells a screen reader how it goes. */
  silent?: boolean;
}) {
  return (
    <>
      <button
        type="button"
        className="item-button bare sync-button"
        aria-disabled={sync.running || sync.limited}
        aria-label={syncNowName(source)}
        title={sync.limited ? UNTIL_LIMIT_RESETS : undefined}
        onClick={() => void sync.sync()}
      >
        {sync.current ? (
          <DrawnCheck />
        ) : (
          <RotateCw
            className={sync.running ? 'sync-turning' : undefined}
            size={14}
            aria-hidden="true"
          />
        )}
        <span className="sync-button-words">{SYNC_NOW}</span>
      </button>
      {!silent && (
        <span className="sr-only" role="status">
          {sync.running ? SYNCING : sync.current ? UP_TO_DATE : null}
        </span>
      )}
    </>
  );
}

/** What the last press of Sync now came to, when its words do not say it already. */
export function SyncSaid({
  sync,
  gitHub,
  silent = false,
}: {
  sync: Pick<SourceSync, 'said' | 'failure'>;
  gitHub: GitHubStanding;
  /** It is said elsewhere on the page too, which is where a screen reader hears it. */
  silent?: boolean;
}) {
  if (sync.failure !== null) {
    // A limit is nothing that went wrong: it only says when to press again.
    const isLimit = sync.failure.kind === 'github-rate-limited';
    const role = isLimit ? 'status' : 'alert';
    return (
      <p
        className="sync-said"
        data-failed={isLimit ? undefined : ''}
        role={silent ? undefined : role}
      >
        <FailureWords failure={sync.failure} gitHub={gitHub} />
      </p>
    );
  }
  if (sync.said === null) return null;
  return (
    <p className="sync-said" role={silent ? undefined : 'status'}>
      {sync.said}
    </p>
  );
}

/** A check that draws itself once. */
export function DrawnCheck({ size = 14 }: { size?: number }) {
  return (
    <svg
      className="drawn-check"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3.2 8.6 6.4 11.8 12.8 4.8" pathLength={1} />
    </svg>
  );
}
