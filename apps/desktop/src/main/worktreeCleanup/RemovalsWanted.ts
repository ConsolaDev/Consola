import type { Blocker, BlockerKind } from '../../shared/worktreeCleanup';
import { canonicalPath } from './orphans';

/**
 * The worktrees a delete wanted gone that a passing guard kept: the person ticked "Also remove its
 * worktree", or "You delete the session" decided with no box, and the tree stayed only because
 * something held it for a while (its session busy, a process still in it, the host not done
 * closing its conversation). The sweep tries each again with every guard, and forgets it once it
 * is gone, once a session names the folder again, or once what keeps it is the folder's own (work
 * in it), which leaves it to the person. An unticked box records nothing, so its folder stays.
 *
 * Kept by main in `worktree-removals-wanted.json`, by each folder's real path.
 */

export interface WantedRemoval {
  /** The worktree's folder, as the disk names it. */
  path: string;
  /** The deleted session's name, for the preview and the history. */
  sessionName: string;
  /** When the delete asked (epoch ms). */
  wantedAt: number;
}

export interface RemovalsWantedStateFile {
  version: 1;
  removals: WantedRemoval[];
}

/** What keeps a tree only for a while: the sweep tries again once it has passed. */
const PASSING: ReadonlySet<BlockerKind> = new Set<BlockerKind>([
  'busy',
  'held',
  'process',
  'recently-prepared',
  'unknown',
  'open-on-host',
]);

/** Whether a blocker keeps a tree only for a while (a busy session, a process), not for good. */
export function passes(blocker: Blocker | undefined): boolean {
  return blocker !== undefined && PASSING.has(blocker.kind);
}

export class RemovalsWanted {
  private readonly entries = new Map<string, WantedRemoval>();

  constructor(
    private readonly file?: {
      read(): RemovalsWantedStateFile | null;
      write(value: RemovalsWantedStateFile): void;
    },
  ) {}

  /** Reads the file, skipping anything malformed. Never fatal: a lost entry leaves its folder. */
  public load(): void {
    let stored: RemovalsWantedStateFile | null | undefined;
    try {
      stored = this.file?.read();
    } catch {
      return;
    }
    // The file is what any build wrote, whatever its type says: each entry is checked as it is read.
    const removals = stored?.removals;
    if (!Array.isArray(removals)) return;
    for (const entry of removals) {
      if (typeof entry !== 'object' || entry === null) continue;
      const { path, sessionName, wantedAt } = entry;
      if (typeof path !== 'string' || !path.startsWith('/')) continue;
      if (typeof sessionName !== 'string' || typeof wantedAt !== 'number') continue;
      this.entries.set(path, { path, sessionName, wantedAt });
    }
  }

  public list(): WantedRemoval[] {
    return [...this.entries.values()];
  }

  public get size(): number {
    return this.entries.size;
  }

  public has(folder: string): boolean {
    return this.entries.has(canonicalPath(folder));
  }

  /** Records that a delete wanted `folder` gone, and writes it now. */
  public add(folder: string, sessionName: string, wantedAt: number): void {
    const path = canonicalPath(folder);
    this.entries.set(path, { path, sessionName, wantedAt });
    this.save();
  }

  /** Forgets `folder`, writing only when it was there. */
  public drop(folder: string): void {
    if (this.entries.delete(canonicalPath(folder))) this.save();
  }

  private save(): void {
    try {
      this.file?.write({ version: 1, removals: this.list() });
    } catch (error) {
      console.error('Could not write the worktrees a delete wanted gone:', error);
    }
  }
}
