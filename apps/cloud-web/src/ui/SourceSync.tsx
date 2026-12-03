import { RotateCw, TriangleAlert } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  heldWords,
  lastSyncTitle,
  SYNC_NOW,
  syncFailed,
  SYNCING,
  syncNowWords,
  syncOutcome,
  syncWords,
  UNTIL_LIMIT_RESETS,
  UP_TO_DATE,
} from '../domain/pluginMessages';
import type { GitHubStanding, PluginFailure, PluginSource } from '../domain/plugins';
import { pluginsService } from '../services/plugins';
import { FailureWords, useLimited } from './PluginParts';
import { useNow } from './usePoll';
import './SourceSync.css';

/*
 * A source's sync with GitHub: when it last was, and Sync now, under its chip and on its row in
 * Plugins, and in the drawer of a plugin added by link. Owners and admins sync it; a member sees
 * the time.
 */

/** How long "Up to date" stays before the time takes its place. */
const CURRENT_MS = 2000;

export type SourceSync = {
  /** A press, or the server, is syncing it. */
  running: boolean;
  /** It just came up to date. */
  current: boolean;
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
  said: string | null;
  failure: PluginFailure | null;
};

const NO_PRESS: Press = { asking: false, current: false, said: null, failure: null };

/** The presses of Sync now on a page, by source. */
export type SyncPresses = {
  of: (sourceId: string) => Press;
  change: (sourceId: string, change: Partial<Press>) => void;
};

/** A page's presses, held once, so a source shown twice on it says the same in both places. */
export function useSyncPresses(): SyncPresses {
  const [presses, setPresses] = useState<ReadonlyMap<string, Press>>(new Map());
  return {
    of: (sourceId) => presses.get(sourceId) ?? NO_PRESS,
    change: (sourceId, change) =>
      setPresses((before) => {
        const press = { ...(before.get(sourceId) ?? NO_PRESS), ...change };
        return new Map(before).set(sourceId, press);
      }),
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
  const { asking, current, said, failure } = presses.of(sourceId);
  const limited = useLimited(failure);
  const change = useEffectEvent((to: Partial<Press>) => presses.change(sourceId, to));

  // A sync the page watched to its end is up to date too.
  const was = useRef(syncState);
  useEffect(() => {
    if (was.current === 'syncing' && syncState === 'ok') change({ current: true });
    was.current = syncState;
  }, [syncState]);
  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => change({ current: false }), CURRENT_MS);
    return () => clearTimeout(timer);
  }, [current]);

  async function sync() {
    if (asking || limited || syncState === 'syncing') return;
    const now = (to: Partial<Press>) => presses.change(sourceId, to);
    now({ asking: true, said: null, failure: null });
    const answer = await pluginsService.sync(workspace, sourceId);
    if (answer.kind === 'synced') {
      onSynced();
      const outcome = syncOutcome(source, answer.source);
      if (outcome === 'current') now({ current: true });
      if (outcome === 'held') now({ said: heldWords(answer.source, new Date()) });
    } else if (answer.kind === 'github-rate-limited' || answer.kind === 'repository-unavailable') {
      // The refusal may say no time: the source, read again, says when it syncs next.
      const again = await pluginsService.source(workspace, sourceId);
      if (again.kind === 'loaded') {
        onSynced();
        now({ said: heldWords(again.detail.source, new Date(), true) });
      } else {
        now({ failure: answer });
      }
    } else {
      now({ failure: answer });
    }
    now({ asking: false });
  }

  return { running: asking || syncState === 'syncing', current, limited, said, failure, sync };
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
  sync: Pick<SourceSync, 'running' | 'current'>;
}) {
  const now = new Date(useNow(60_000));
  const failed = syncFailed(source) && !sync.running;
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
            : syncWords(source, now)}
      </span>
    </span>
  );
}

/** What is synced, as Sync now's name says it: a list by its title, else the repository. */
function syncedName({ kind, title, repository }: PluginSource): string {
  return kind === 'list' ? title : repository;
}

/** Sync now: its arrow turns while it does, and is a check for a moment once it is up to date. */
export function SyncButton({
  source,
  sync,
  silent = false,
}: {
  source: PluginSource;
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
        aria-label={syncNowWords(syncedName(source))}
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
    return (
      <p className="sync-said" data-failed="" role={silent ? undefined : 'alert'}>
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
