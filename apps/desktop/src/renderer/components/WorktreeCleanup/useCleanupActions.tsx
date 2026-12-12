import { useCallback, useState } from 'react';
import type {
  CleanupEntry,
  CleanupPreview,
  CleanupPreviewRequest,
  CleanupReport,
} from '../../../shared/worktreeCleanup';
import { worktreeCleanupBridge } from '../../services/worktreeCleanupBridge';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { ConfirmDialog } from '../Dialogs/ConfirmDialog';
import { CleanupEntries } from './CleanupEntries';
import { cleanUpNowDescription, cleanUpNowTitle, turnOnDescription } from './cleanupConfirm';

type Shown =
  | { kind: 'none' }
  | { kind: 'busy'; label: string }
  | { kind: 'preview'; preview: CleanupPreview }
  | { kind: 'report'; report: CleanupReport }
  | { kind: 'error'; message: string };

interface PendingEnable {
  apply: () => Promise<void>;
  preview: CleanupPreview;
}

/**
 * Preview, "Clean up now", and the question asked before a rule that would
 * remove worktrees right away is turned on. One workspace's worth when
 * `workspaceId` is given, everything otherwise.
 */
export function useCleanupActions(workspaceId?: string) {
  const [shown, setShown] = useState<Shown>({ kind: 'none' });
  const [pending, setPending] = useState<PendingEnable | null>(null);
  /** The worktrees no session uses that Clean up now would remove, waiting for the person's yes. */
  const [orphans, setOrphans] = useState<CleanupEntry[] | null>(null);

  // The person's own preview lists what no session uses too (`leftovers`).
  const preview = useCallback(async () => {
    setShown({ kind: 'busy', label: 'Checking worktrees…' });
    try {
      setShown({
        kind: 'preview',
        preview: await worktreeCleanupBridge.preview({ workspaceId, leftovers: true }),
      });
    } catch (error) {
      setShown({ kind: 'error', message: ipcErrorMessage(error) });
    }
  }, [workspaceId]);

  const clean = useCallback(
    async (confirmed: string[]) => {
      setShown({ kind: 'busy', label: 'Cleaning up…' });
      try {
        setShown({
          kind: 'report',
          report: await worktreeCleanupBridge.run(workspaceId, confirmed),
        });
      } catch (error) {
        setShown({ kind: 'error', message: ipcErrorMessage(error) });
      }
    },
    [workspaceId],
  );

  /**
   * Clean up now. The rules, and what a delete wanted gone, run at once; a worktree no session
   * uses goes only once the person confirms it, named by its folder, and only those they saw.
   */
  const runNow = useCallback(async () => {
    setShown({ kind: 'busy', label: 'Checking worktrees…' });
    try {
      const looked = await worktreeCleanupBridge.preview({ workspaceId, leftovers: true });
      const unused = looked.entries.filter(
        (entry) => entry.leftover === 'orphan' && entry.decision === 'remove',
      );
      if (unused.length === 0) {
        await clean([]);
        return;
      }
      setShown({ kind: 'none' });
      setOrphans(unused);
    } catch (error) {
      setShown({ kind: 'error', message: ipcErrorMessage(error) });
    }
  }, [workspaceId, clean]);

  /**
   * Apply a rule change, first asking when it would remove worktrees now.
   * `proposed` describes the rules the change would leave in force.
   */
  const changeRules = useCallback(
    async (apply: () => Promise<void>, proposed: CleanupPreviewRequest | null) => {
      if (!proposed) {
        await apply();
        return;
      }
      try {
        const asked = await worktreeCleanupBridge.preview({ ...proposed, workspaceId });
        if (asked.removable === 0) {
          await apply();
          return;
        }
        setPending({ apply, preview: asked });
      } catch (error) {
        setShown({ kind: 'error', message: ipcErrorMessage(error) });
      }
    },
    [workspaceId],
  );

  const going = pending?.preview.entries.filter((entry) => entry.decision === 'remove') ?? [];
  const confirm = (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      title={`Remove ${going.length === 1 ? '1 worktree' : `${going.length} worktrees`} now?`}
      description={turnOnDescription(going)}
      confirmLabel="Turn on"
      destructive
      onConfirm={async () => {
        await pending?.apply();
        setPending(null);
      }}
    />
  );

  const confirmOrphans = (
    <ConfirmDialog
      open={orphans !== null}
      onOpenChange={(open) => {
        if (!open) setOrphans(null);
      }}
      title={cleanUpNowTitle(orphans ?? [])}
      description={cleanUpNowDescription(orphans ?? [])}
      confirmLabel="Remove"
      destructive
      onConfirm={async () => {
        const confirmed = (orphans ?? []).map((entry) => entry.tree);
        setOrphans(null);
        await clean(confirmed);
      }}
    />
  );

  const results =
    shown.kind === 'none' ? null : (
      <div className="worktree-cleanup-results" aria-live="polite">
        {shown.kind === 'busy' && <p className="worktree-cleanup-empty">{shown.label}</p>}
        {shown.kind === 'error' && <p className="worktree-cleanup-error">{shown.message}</p>}
        {shown.kind === 'preview' && (
          <>
            <p className="worktree-cleanup-summary">{shown.preview.summary}</p>
            <CleanupEntries
              entries={shown.preview.entries}
              goingLabel="Goes"
              empty="No session runs in a worktree Consola created."
            />
          </>
        )}
        {shown.kind === 'report' && (
          <>
            <p className="worktree-cleanup-summary">{shown.report.summary}</p>
            <CleanupEntries
              entries={[
                ...shown.report.removed,
                ...shown.report.failed.map((entry) => ({
                  ...entry,
                  decision: 'keep' as const,
                  reason: `Could not be removed: ${entry.error}`,
                })),
                ...shown.report.kept,
              ]}
              goingLabel="Removed"
              empty="No worktree is due for removal."
            />
          </>
        )}
      </div>
    );

  return {
    preview,
    runNow,
    changeRules,
    busy: shown.kind === 'busy',
    confirm: (
      <>
        {confirm}
        {confirmOrphans}
      </>
    ),
    results,
  };
}
