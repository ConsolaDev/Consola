import { describe, expect, it } from 'vite-plus/test';
import {
  CELL_RETRY_FIRST_MS,
  CELL_RETRY_MAX_MS,
  LeaseBook,
  renewAfterMs,
  retryDelayMs,
} from './leases.ts';

const RUNNER_ID = 'runner-sprocket';
/** A moment in whole seconds since the epoch, and the same in milliseconds. */
const NOW_SECONDS = 1_800_000_000;
const NOW_MS = NOW_SECONDS * 1000;

describe('renewAfterMs', () => {
  it('renews once a third of what is left has passed: 30 s of 90', () => {
    expect(renewAfterMs(NOW_SECONDS + 90, NOW_MS)).toBe(30_000);
  });

  it('is 2 s when 6 s are left', () => {
    expect(renewAfterMs(NOW_SECONDS + 6, NOW_MS)).toBe(2000);
  });

  it('counts from the millisecond, not the second', () => {
    expect(renewAfterMs(NOW_SECONDS + 3, NOW_MS + 1500)).toBe(500);
  });

  it('is never below 0: a lease at its expiry, or past it, is renewed at once', () => {
    expect(renewAfterMs(NOW_SECONDS, NOW_MS)).toBe(0);
    expect(renewAfterMs(NOW_SECONDS - 60, NOW_MS)).toBe(0);
  });

  it('is a whole number of milliseconds', () => {
    expect(Number.isInteger(renewAfterMs(NOW_SECONDS + 1, NOW_MS + 1))).toBe(true);
  });
});

describe('retryDelayMs', () => {
  it('waits a second after the first failure, doubling after each, up to 30 s', () => {
    const steps = [1, 2, 3, 4, 5, 6, 7, 20].map((failures) => retryDelayMs(failures, 1));
    expect(steps).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
    expect(CELL_RETRY_FIRST_MS).toBe(1000);
    expect(CELL_RETRY_MAX_MS).toBe(30_000);
  });

  it('is jittered between half the step and the whole of it', () => {
    expect(retryDelayMs(1, 0)).toBe(500);
    expect(retryDelayMs(1, 0.5)).toBe(750);
    expect(retryDelayMs(6, 0)).toBe(15_000);
  });

  it('takes its first wait and its cap from the caller', () => {
    expect([1, 2, 3, 4].map((failures) => retryDelayMs(failures, 1, 20, 50))).toEqual([
      20, 40, 50, 50,
    ]);
  });

  it('treats no failure as the first, and never overflows', () => {
    expect(retryDelayMs(0, 1)).toBe(1000);
    expect(retryDelayMs(10_000, 1)).toBe(30_000);
  });
});

describe('LeaseBook', () => {
  const lease = (number: number, repository = true) => ({
    lease: number,
    leaseExpiresAt: NOW_SECONDS + 90,
    repository,
  });

  it('answers a held lease with the runner and its number, and null for any other session', () => {
    const book = new LeaseBook(RUNNER_ID);
    book.hold('s1', lease(4));
    expect(book.runnerId).toBe(RUNNER_ID);
    expect(book.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
    expect(book.leaseOf('s2')).toBeNull();
    expect(book.endStateOf('s1')).toBe('none');
    expect(book.endStateOf('s2')).toBeNull();
  });

  it('lists what it holds as rows', () => {
    const book = new LeaseBook(RUNNER_ID);
    book.hold('s1', lease(4));
    book.hold('s2', lease(7, false));
    expect(book.held()).toEqual([
      { sessionId: 's1', lease: 4, leaseExpiresAt: NOW_SECONDS + 90, repository: true },
      { sessionId: 's2', lease: 7, leaseExpiresAt: NOW_SECONDS + 90, repository: false },
    ]);
    expect(book.size()).toBe(2);
  });

  it('moves a renewed lease to its new expiry', () => {
    const book = new LeaseBook(RUNNER_ID);
    book.hold('s1', lease(4));
    book.renewed('s1', NOW_SECONDS + 120);
    expect(book.expiryOf('s1')).toBe(NOW_SECONDS + 120);
    expect(book.held()[0]?.leaseExpiresAt).toBe(NOW_SECONDS + 120);
    book.renewed('s9', NOW_SECONDS + 120);
    expect(book.expiryOf('s9')).toBeNull();
  });

  it('follows an end from said to applied, and counts a slot only until then', () => {
    const book = new LeaseBook(RUNNER_ID);
    book.hold('s1', lease(4));
    book.hold('s2', lease(5));
    expect(book.busy()).toBe(2);
    book.endSaid('s1');
    expect(book.endStateOf('s1')).toBe('said');
    expect(book.busy()).toBe(2);
    book.endApplied('s1');
    expect(book.endStateOf('s1')).toBe('applied');
    expect(book.busy()).toBe(1);
    // Still held, and still called with its lease, while its record is copied out.
    expect(book.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
    expect(book.size()).toBe(2);
    // An end said again once applied does not move it back.
    book.endSaid('s1');
    expect(book.endStateOf('s1')).toBe('applied');
  });

  it('holds a lost lease for nobody: no lease to call with, no row, no slot', () => {
    const book = new LeaseBook(RUNNER_ID);
    book.hold('s1', lease(4));
    book.lose('s1', 4);
    expect(book.endStateOf('s1')).toBe('lost');
    expect(book.leaseOf('s1')).toBeNull();
    expect(book.held()).toEqual([]);
    expect(book.busy()).toBe(0);
    // Kept until its keeper abandons it.
    expect(book.size()).toBe(1);
    // Nothing brings a lost lease back.
    book.endSaid('s1');
    book.endApplied('s1');
    book.renewed('s1', NOW_SECONDS + 300);
    expect(book.endStateOf('s1')).toBe('lost');
    expect(book.leaseOf('s1')).toBeNull();
  });

  it('forgets a session it drops', () => {
    const book = new LeaseBook(RUNNER_ID);
    book.hold('s1', lease(4));
    book.drop('s1');
    expect(book.endStateOf('s1')).toBeNull();
    expect(book.size()).toBe(0);
    book.lose('s1', 4);
    expect(book.size()).toBe(0);
  });

  it('loses a lease by its number: a late lost for one it held before leaves the one it holds now', () => {
    const book = new LeaseBook(RUNNER_ID);
    // Held at 4, lost, let go, then claimed again at 7 (taken over from the runner that held it).
    book.hold('s1', lease(4));
    book.lose('s1', 4);
    book.drop('s1');
    book.hold('s1', lease(7));
    // A call made with lease 4 is answered lost only now.
    book.lose('s1', 4);
    expect(book.endStateOf('s1')).toBe('none');
    expect(book.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 7 });
    book.lose('s1', 7);
    expect(book.endStateOf('s1')).toBe('lost');
  });
});
