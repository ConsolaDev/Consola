import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * What main hands the cleanup, read from its one construction: a guard the
 * service's own tests cannot reach, since they build it with fakes. A run
 * parked at a gate holds its checkout with no process there and its sessions
 * settled, so the cleanup must ask the runner (3-A code review S1).
 */

const ipc = fs.readFileSync(path.resolve(__dirname, '../ipc-handlers.ts'), 'utf8');

/** The object literal `new WorktreeCleanupService({ … })` is given, to its closing `});`. */
function cleanupDeps(): string {
  const from = ipc.indexOf('new WorktreeCleanupService({');
  const to = ipc.indexOf('\n  });', from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return ipc.slice(from, to);
}

describe("main's worktree cleanup", () => {
  it('is built once', () => {
    expect(ipc.match(/new WorktreeCleanupService\(/g)).toHaveLength(1);
  });

  it("asks the runner which checkouts its runs hold, through the tree's own resolution", () => {
    expect(cleanupDeps()).toMatch(
      /\n {4}runHolds: \(tree\) => treeHeldByRun\(tree, automations\.heldCheckouts\(\), worktrees\),\n/,
    );
  });

  it("records a run's own checkout's removal on its run, and recognises one by its run record (slice 3-B Task 19)", () => {
    expect(cleanupDeps()).toMatch(
      /\n {4}recordRunCheckoutRemoved: \(runId, removed\) => automations\.recordCheckoutRemoved\(runId, removed\),\n/,
    );
    expect(cleanupDeps()).toMatch(
      /\n {6}runOwnedOf: \(tree\) => \{\n {8}const found = runOwnedRecordAt\(tree\);/,
    );
  });

  it('judges what no session names on the machine host’s answer, and tries again what a delete wanted gone', () => {
    expect(cleanupDeps()).toMatch(
      /\n {4}hostWorktrees: async \(\) => \(await conversations\?\.service\.hostWorktrees\(\)\) \?\? null,\n/,
    );
    expect(cleanupDeps()).toMatch(/\n {4}removalsWanted,\n/);
    expect(cleanupDeps()).toMatch(
      /\n {4}onRemovalWanted: \(\) => worktreeSweeper\?\.kick\(REMOVAL_RETRY_MS\),\n/,
    );
    // Kept on disk across launches.
    expect(ipc).toMatch(/'worktree-removals-wanted\.json'/);
  });

  it('leaves an open conversation’s worktree to the sweep until a restart, and closes it on a delete', () => {
    expect(cleanupDeps()).toMatch(
      /\n {4}isOpenOnHost: \(session\) => conversations\?\.service\.isOpenOnHost\(session\.id\) \?\? false,\n/,
    );
    expect(cleanupDeps()).toMatch(/\n {4}hostPid: \(\) => conversations\?\.host\.pid,\n/);
    expect(cleanupDeps()).toMatch(
      /\n {4}conversationClosed: \(sessionId\) =>\n {6}conversations\?\.service\.whenClosed\(sessionId\) \?\? Promise\.resolve\(\),\n/,
    );
    const from = ipc.indexOf('new SessionRemover({');
    const remover = ipc.slice(from, ipc.indexOf('\n  });', from));
    expect(remover).toMatch(
      /\n {4}closeConversation: async \(sessionId\) => \{\n {6}await conversations\?\.service\.close\(sessionId\);\n/,
    );
  });

  it("rebuilds a run's own checkout from its run's record, keeping the lock, for the run's Retry too", () => {
    const from = ipc.indexOf('new WorktreeRebuilder({');
    const rebuilder = ipc.slice(from, ipc.indexOf('\n  });', from));
    expect(rebuilder).toMatch(
      /\n {4}runRecordAt: \(dir\) => \{\n {6}const found = runOwnedRecordAt\(dir\);/,
    );
    expect(rebuilder).toMatch(
      /\n {4}clearRunRecord: \(runId\) => automations\.recordCheckoutRemoved\(runId, null\),\n/,
    );
    expect(ipc).toMatch(/\n {4}restoreAt: \(dir\) => rebuilder\.restoreAt\(dir\),\n/);
    expect(ipc).toMatch(
      /runNames: \(worktreePath\) =>\n {8}automations\.runOwningCheckout\(worktreePath, \(a, b\) => lockKey\(a\) === lockKey\(b\)\) !== null,/,
    );
  });
});
