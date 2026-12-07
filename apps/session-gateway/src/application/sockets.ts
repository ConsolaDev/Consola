import { REVOKED_FOR_MS, SOCKET_CHECK_BATCH } from '../domain/limits.js';
import type { Clock, Log, SessionApi, SocketCheck, SocketVerdict } from './ports.js';

/** The close code and reason of a socket the API no longer lets stay open. */
export const REVOKED_CLOSE = { code: 4403, reason: 'This session is no longer open to you.' };

/** A socket the gateway relays: the session it reaches, its person, and how to close it. */
export type HeldSocket = SocketCheck & { close(code: number, reason: string): void };

const keyOf = (pair: SocketCheck): string => JSON.stringify([pair.sessionId, pair.personId]);

/**
 * The pairs (a session and a person) the API refused, each refused here too for `forMs`: the
 * longest a pass the person holds may still live. At most `max` are held, the oldest dropped.
 */
export function revocations(clock: Clock, limits: { forMs?: number; max?: number } = {}) {
  const forMs = limits.forMs ?? REVOKED_FOR_MS;
  const max = limits.max ?? 10_000;
  const until = new Map<string, number>();
  return {
    revoke(pair: SocketCheck): void {
      const key = keyOf(pair);
      until.delete(key);
      until.set(key, clock.nowMs() + forMs);
      while (until.size > max) {
        const oldest = until.keys().next();
        if (oldest.done) break;
        until.delete(oldest.value);
      }
    },
    isRevoked(pair: SocketCheck): boolean {
      const key = keyOf(pair);
      const end = until.get(key);
      if (end === undefined) return false;
      if (end > clock.nowMs()) return true;
      until.delete(key);
      return false;
    },
  };
}

export type Revocations = ReturnType<typeof revocations>;

/**
 * The sockets the gateway holds, and the check that closes those the API no longer lets stay
 * open: every few seconds (`check`, which the composition runs on a timer), one call per
 * `SOCKET_CHECK_BATCH` distinct pairs. A pair the API answers `keep: false` (its session ended, or
 * its person was removed or no longer sees it) is revoked, its session's route forgotten, and
 * every socket of it closed (`REVOKED_CLOSE`). While the API does not answer, every socket stays,
 * and the gateway says so once, not at every check. A pair the API's answer leaves out stays.
 */
export function socketWatch(
  ports: { api: SessionApi; clock: Clock; log: Log },
  refused: { revoke(pair: SocketCheck): void; forget(sessionId: string): void },
  batch = SOCKET_CHECK_BATCH,
) {
  const open = new Set<HeldSocket>();
  let failing = false;
  let checking: Promise<void> | null = null;

  async function checkNow(): Promise<void> {
    const pairs = new Map<string, SocketCheck>();
    for (const socket of open) {
      pairs.set(keyOf(socket), { sessionId: socket.sessionId, personId: socket.personId });
    }
    const all = [...pairs.values()];
    for (let from = 0; from < all.length; from += batch) {
      const asked = all.slice(from, from + batch);
      let verdicts: readonly SocketVerdict[];
      try {
        verdicts = await ports.api.checkSockets(asked);
      } catch (error) {
        if (!failing) {
          ports.log.warn('the API did not answer the sockets check; every socket is kept', {
            err: error,
          });
        }
        failing = true;
        return;
      }
      if (failing) ports.log.info('the API answers the sockets check again');
      failing = false;
      const askedKeys = new Set(asked.map(keyOf));
      for (const verdict of verdicts) {
        const key = keyOf(verdict);
        if (verdict.keep || !askedKeys.has(key)) continue;
        refused.revoke(verdict);
        refused.forget(verdict.sessionId);
        let closed = 0;
        for (const socket of open) {
          if (keyOf(socket) !== key) continue;
          open.delete(socket);
          socket.close(REVOKED_CLOSE.code, REVOKED_CLOSE.reason);
          closed += 1;
        }
        if (closed > 0) {
          ports.log.info(
            `session ${verdict.sessionId}: closed ${closed} socket(s) the API no longer lets stay open`,
            { sessionId: verdict.sessionId, closed },
          );
        }
      }
    }
  }

  return {
    /** Holds `socket` until the release it answers is called (as the socket closes). */
    hold(socket: HeldSocket): () => void {
      open.add(socket);
      return () => {
        open.delete(socket);
      };
    },
    /** How many sockets are held. */
    count(): number {
      return open.size;
    },
    /** Asks the API about every socket held, once at a time: a check already under way is joined. */
    check(): Promise<void> {
      checking ??= checkNow().finally(() => {
        checking = null;
      });
      return checking;
    },
    /** Closes every socket held, for a gateway that is stopping. */
    closeAll(code: number, reason: string): void {
      for (const socket of [...open]) {
        open.delete(socket);
        socket.close(code, reason);
      }
    },
  };
}

export type SocketWatch = ReturnType<typeof socketWatch>;
