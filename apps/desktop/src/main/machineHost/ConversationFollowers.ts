import type {
  ConversationFacts,
  ConversationFollower,
  FollowConversationOptions,
} from './followerContract';
import type { Relay, RelayPort } from './relay';

/**
 * Main follows every conversation it has open on the machine host (42.38, CON-206), with or
 * without a window on it: a turn runs on in the host after its pane closes, and its attention,
 * snoozes, usage limits and name are main's to keep.
 *
 * What is open is `ConversationService`'s to say (`openSessions`, and each change of it): a
 * session a window opened, until its record goes, a folder's no closes it, or the host ends. Each
 * one gets a follower (`follow`, the bundled `@consola/conversation-client`) on ports of main's
 * own, each one end of a channel whose other end main relays to the session's socket, as a
 * window's are. No window, folder answer or command goes through here: a follower only reads.
 *
 * Its facts go to `onFacts` by the session's id, with when main began following it, and `null`
 * once the session is no longer open (its follower closed): what it last said no longer holds.
 */

export interface ConversationFollowersDeps {
  /** The sessions main has open on the host, by host id (`ConversationService.openSessions`). */
  opened(): ReadonlyMap<string, { readonly sessionId: string }>;
  onOpenedChange(listener: () => void): () => void;
  /** The host's socket, once it is ready. */
  host: { ready(): Promise<string> };
  /** A new channel: the end main relays, and the end the follower reads. */
  channel(): { local: RelayPort; remote: unknown };
  relay(options: { socketPath: string; sessionId: string; port: RelayPort }): Promise<Relay>;
  /** Starts a follower (the bundle's `followConversation`). */
  follow(options: FollowConversationOptions): ConversationFollower;
  log?: (line: string) => void;
  now?: () => number;
}

interface Following {
  readonly sessionId: string;
  readonly follower: ConversationFollower;
  readonly relays: Set<Relay>;
  /** When main began following it (epoch ms): what the thread recorded before is history. */
  readonly since: number;
  facts: ConversationFacts | null;
}

export type FactsListener = (
  sessionId: string,
  facts: ConversationFacts | null,
  since: number,
) => void;

export class ConversationFollowers {
  private readonly following = new Map<string, Following>();
  private readonly listeners = new Set<FactsListener>();
  private stopListening: (() => void) | null = null;

  constructor(private readonly deps: ConversationFollowersDeps) {}

  /** Follows what is open now, and from then on. */
  public start(): void {
    if (this.stopListening) return;
    this.stopListening = this.deps.onOpenedChange(() => this.sync());
    this.sync();
  }

  /** Hears each session's facts, and `null` when its follower stops. Answers the way to stop. */
  public onFacts(listener: FactsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** What the session's follower last read, or null when nothing follows it. */
  public facts(sessionId: string): ConversationFacts | null {
    for (const following of this.following.values()) {
      if (following.sessionId === sessionId) return following.facts;
    }
    return null;
  }

  /**
   * Sends a session's conversation a message (a conductor's prompt, `ConversationFollower.send`):
   * false at once when nothing follows it (it is not open on the host), true once the host has
   * taken it, queued behind whatever runs. A message the host refused, or did not take in time,
   * rejects, in words, so the conductor's tool says it was not delivered.
   */
  public async send(sessionId: string, text: string): Promise<boolean> {
    for (const following of this.following.values()) {
      if (following.sessionId !== sessionId) continue;
      try {
        await following.follower.send(text);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.log(`A prompt to a conversation was not delivered: ${reason}`);
        throw new Error(`The conversation did not take the prompt: ${reason}`);
      }
      return true;
    }
    return false;
  }

  /**
   * Carries on a session's run that stopped on a usage limit, as the person asked once the limit
   * reset (`ConversationFollower.resumeAfterLimit`): false at once when nothing follows it (it is
   * not open on the host), true once the host has taken it. One the host refused, or did not take
   * in time, rejects, in words.
   */
  public async resumeAfterLimit(sessionId: string, runId: string): Promise<boolean> {
    for (const following of this.following.values()) {
      if (following.sessionId !== sessionId) continue;
      try {
        await following.follower.resumeAfterLimit(runId);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.log(`A resume at a usage limit's reset was not taken: ${reason}`);
        throw new Error(`The conversation did not take the resume: ${reason}`);
      }
      return true;
    }
    return false;
  }

  /** Stops every follower; the conversations run on. */
  public dispose(): void {
    this.stopListening?.();
    this.stopListening = null;
    for (const hostSessionId of [...this.following.keys()]) this.stop(hostSessionId);
  }

  private sync(): void {
    const opened = this.deps.opened();
    for (const [hostSessionId, following] of [...this.following]) {
      if (opened.get(hostSessionId)?.sessionId !== following.sessionId) this.stop(hostSessionId);
    }
    for (const [hostSessionId, { sessionId }] of opened) {
      if (!this.following.has(hostSessionId)) this.begin(hostSessionId, sessionId);
    }
  }

  private begin(hostSessionId: string, sessionId: string): void {
    const relays = new Set<Relay>();
    const since = (this.deps.now ?? Date.now)();
    let entry: Following | undefined;
    const follower = this.deps.follow({
      hostSessionId,
      openPort: (signal) => this.openPort(hostSessionId, sessionId, relays, signal),
      onFacts: (facts) => {
        if (!entry || this.following.get(hostSessionId) !== entry) return;
        entry.facts = facts;
        this.tell(sessionId, facts, since);
      },
      log: (line) => this.log(line),
    });
    entry = { sessionId, follower, relays, since, facts: null };
    this.following.set(hostSessionId, entry);
  }

  private stop(hostSessionId: string): void {
    const following = this.following.get(hostSessionId);
    if (!following) return;
    this.following.delete(hostSessionId);
    following.follower.close();
    for (const relay of following.relays) relay.close();
    following.relays.clear();
    if (following.facts !== null) this.tell(following.sessionId, null, following.since);
  }

  /** One port per attempt, while the session is still open on the host. */
  private async openPort(
    hostSessionId: string,
    sessionId: string,
    relays: Set<Relay>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const stillOpen = () =>
      !signal.aborted && this.deps.opened().get(hostSessionId)?.sessionId === sessionId;
    const socketPath = await this.deps.host.ready();
    if (!stillOpen()) throw new Error('The conversation is not open on the machine host.');
    const { local, remote } = this.deps.channel();
    const relay = await this.deps.relay({ socketPath, sessionId: hostSessionId, port: local });
    if (!stillOpen() || this.following.get(hostSessionId)?.relays !== relays) {
      relay.close();
      throw new Error('The conversation is not open on the machine host.');
    }
    relays.add(relay);
    void relay.closed.then(() => relays.delete(relay));
    return remote;
  }

  private tell(sessionId: string, facts: ConversationFacts | null, since: number): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(sessionId, facts, since);
      } catch (error) {
        this.log(
          `A listener of a conversation's facts failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  private log(line: string): void {
    (this.deps.log ?? ((text: string) => console.warn(`[conversations] ${text}`)))(line);
  }
}
