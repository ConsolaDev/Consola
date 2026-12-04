import { describe, expect, it } from 'vitest';
import { ConversationFollowers } from './ConversationFollowers';
import type { ConversationFacts, FollowConversationOptions } from './followerContract';
import type { Relay, RelayPort } from './relay';

const FACTS: ConversationFacts = {
  status: 'working',
  askedAt: null,
  limitStop: null,
  failure: null,
  firstMessage: 'hi',
  generatedTitle: null,
  lastPersonActAt: 1000,
  hasRuns: true,
  worktreePath: null,
  branch: null,
};

/** A relay that records its socket's session, and closes when told. */
function fakeRelay(sessionId: string, made: Array<{ sessionId: string; closed: boolean }>): Relay {
  const entry = { sessionId, closed: false };
  made.push(entry);
  let done: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    done = resolve;
  });
  return {
    close: () => {
      entry.closed = true;
      done();
    },
    closed,
  };
}

function setup() {
  const opened = new Map<string, { sessionId: string }>();
  const openedListeners = new Set<() => void>();
  const relays: Array<{ sessionId: string; closed: boolean }> = [];
  const started: FollowConversationOptions[] = [];
  const closed: string[] = [];
  const sent: string[] = [];
  const logged: string[] = [];
  const told: Array<[string, ConversationFacts | null, number]> = [];
  let hostReady: () => Promise<string> = () => Promise.resolve('/tmp/consola-sprocket/host.sock');
  const followers = new ConversationFollowers({
    opened: () => opened,
    onOpenedChange: (listener) => {
      openedListeners.add(listener);
      return () => openedListeners.delete(listener);
    },
    host: { ready: () => hostReady() },
    channel: () => ({ local: {} as RelayPort, remote: { port: true } }),
    relay: async ({ sessionId }) => fakeRelay(sessionId, relays),
    follow: (options) => {
      started.push(options);
      return {
        send: async (text) => {
          sent.push(`${options.hostSessionId}: ${text}`);
          if (text === 'refused') throw new Error('The conversation did not take the message.');
        },
        resumeAfterLimit: async (runId) => {
          sent.push(`${options.hostSessionId}: resume ${runId}`);
          if (runId === 'run-moved-on') {
            throw new Error('This thread can no longer be resumed from that run.');
          }
        },
        close: () => closed.push(options.hostSessionId),
      };
    },
    log: (line) => logged.push(line),
    now: () => 42,
  });
  followers.onFacts((sessionId, facts, since) => told.push([sessionId, facts, since]));
  const change = () => {
    for (const listener of openedListeners) listener();
  };
  return {
    opened,
    change,
    followers,
    relays,
    started,
    closed,
    sent,
    logged,
    told,
    setHostReady: (ready: () => Promise<string>) => {
      hostReady = ready;
    },
  };
}

describe('ConversationFollowers', () => {
  it('follows every session open on the host, and stops with it', async () => {
    const t = setup();
    t.opened.set('host-a', { sessionId: 'a' });
    t.followers.start();
    expect(t.started.map((options) => options.hostSessionId)).toEqual(['host-a']);

    t.started[0]?.onFacts(FACTS);
    expect(t.followers.facts('a')).toEqual(FACTS);
    expect(t.told).toEqual([['a', FACTS, 42]]);

    // A port per attempt, relayed to the session's own socket.
    const port = await t.started[0]?.openPort(new AbortController().signal);
    expect(port).toEqual({ port: true });
    expect(t.relays).toEqual([{ sessionId: 'host-a', closed: false }]);

    t.opened.set('host-b', { sessionId: 'b' });
    t.change();
    expect(t.started.map((options) => options.hostSessionId)).toEqual(['host-a', 'host-b']);

    // The host ended (or the session closed): the follower and its relays stop, and what it
    // last said no longer holds.
    t.opened.delete('host-a');
    t.change();
    expect(t.closed).toEqual(['host-a']);
    expect(t.relays[0]?.closed).toBe(true);
    expect(t.told.at(-1)).toEqual(['a', null, 42]);
    expect(t.followers.facts('a')).toBeNull();

    // A follower that never read anything stops without a word.
    t.opened.clear();
    t.change();
    expect(t.closed).toEqual(['host-a', 'host-b']);
    expect(t.told.filter(([sessionId]) => sessionId === 'b')).toEqual([]);
  });

  it('follows a conversation the record replaced afresh', () => {
    const t = setup();
    t.opened.set('host-a', { sessionId: 'a' });
    t.followers.start();
    t.opened.set('host-a', { sessionId: 'other' });
    t.change();
    expect(t.closed).toEqual(['host-a']);
    expect(t.started.map((options) => options.hostSessionId)).toEqual(['host-a', 'host-a']);
  });

  it('opens no port for a session that is no longer open', async () => {
    const t = setup();
    t.opened.set('host-a', { sessionId: 'a' });
    t.followers.start();
    let ready: (socket: string) => void = () => {};
    t.setHostReady(
      () =>
        new Promise<string>((resolve) => {
          ready = resolve;
        }),
    );
    const asking = t.started[0]?.openPort(new AbortController().signal);
    t.opened.delete('host-a');
    t.change();
    ready('/tmp/consola-sprocket/host.sock');
    await expect(asking).rejects.toThrow('not open');
    expect(t.relays).toEqual([]);
  });

  it('opens nothing for an ask given up before the host answered', async () => {
    const t = setup();
    t.opened.set('host-a', { sessionId: 'a' });
    t.followers.start();
    const asking = new AbortController();
    const port = t.started[0]?.openPort(asking.signal);
    asking.abort();
    await expect(port).rejects.toThrow('not open');
    expect(t.relays).toEqual([]);
  });

  it('sends a conductor’s prompt through the session’s follower, and refuses one nothing follows', async () => {
    const t = setup();
    t.opened.set('host-a', { sessionId: 'a' });
    t.followers.start();
    await expect(t.followers.send('a', 'Run the catalog tests')).resolves.toBe(true);
    expect(t.sent).toEqual(['host-a: Run the catalog tests']);
    await expect(t.followers.send('b', 'Anyone there?')).resolves.toBe(false);
    // One the host did not take is no delivery: the conductor's tool hears why, and it is logged.
    await expect(t.followers.send('a', 'refused')).rejects.toThrow(
      'The conversation did not take the prompt: The conversation did not take the message.',
    );
    expect(t.logged).toEqual([
      'A prompt to a conversation was not delivered: The conversation did not take the message.',
    ]);
  });

  it('resumes a run a usage limit stopped through the session’s follower, and none nothing follows', async () => {
    const t = setup();
    t.opened.set('host-a', { sessionId: 'a' });
    t.followers.start();
    await expect(t.followers.resumeAfterLimit('a', 'run-limited')).resolves.toBe(true);
    expect(t.sent).toEqual(['host-a: resume run-limited']);
    await expect(t.followers.resumeAfterLimit('b', 'run-limited')).resolves.toBe(false);
    // One the host refused (something ran since) is said, and logged.
    await expect(t.followers.resumeAfterLimit('a', 'run-moved-on')).rejects.toThrow(
      'The conversation did not take the resume: This thread can no longer be resumed from that run.',
    );
    expect(t.logged).toEqual([
      "A resume at a usage limit's reset was not taken: This thread can no longer be resumed from that run.",
    ]);
  });

  it('stops every follower when disposed, and hears no more changes', () => {
    const t = setup();
    t.opened.set('host-a', { sessionId: 'a' });
    t.followers.start();
    t.followers.dispose();
    expect(t.closed).toEqual(['host-a']);
    t.opened.set('host-b', { sessionId: 'b' });
    t.change();
    expect(t.started).toHaveLength(1);
  });
});
