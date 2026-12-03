import { ThreadId } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { makeConversationSubagents, SUBAGENTS_KEPT_FOLLOWED } from './conversationSubagents';
import type { FollowedThread } from './conversationSubagents';

type Subagents = OrchestrationV2ThreadProjection['subagents'];

const threadId = (name: string) => ThreadId.make(`thread-${name}`);

/** A thread's record of a subagent. */
const record = (name: string, fields: Record<string, unknown> = {}) =>
  ({
    id: `node-${name}`,
    runId: null,
    parentNodeId: 'node-root',
    childThreadId: threadId(name),
    driver: 'claudeAgent',
    providerInstanceId: 'claude',
    prompt: `Do ${name}.`,
    title: name,
    status: 'running',
    result: null,
    startedAt: null,
    completedAt: null,
    updatedAt: { epochMilliseconds: 1 },
    ...fields,
  }) as unknown as Subagents[number];

const projectionOf = (...subagents: Array<Subagents[number]>) =>
  ({ runs: [], subagents }) as unknown as OrchestrationV2ThreadProjection;

type Followed = FollowedThread & {
  readonly stop: Mock<() => void>;
  readonly say: (projection: OrchestrationV2ThreadProjection | null, status?: string) => void;
};

/** A conversation whose thread a test changes, and whose followed threads a test speaks for. */
function setup(main: OrchestrationV2ThreadProjection | null = projectionOf()) {
  let projection = main;
  const followed = new Map<ThreadId, Followed>();
  const subagents = makeConversationSubagents({
    projection: () => projection,
    follow: (id) => {
      let state: ReturnType<FollowedThread['view']> = null;
      const heard = new Set<() => void>();
      const follow: Followed = {
        view: () => state,
        subscribe: (onChange) => {
          heard.add(onChange);
          return () => heard.delete(onChange);
        },
        stop: vi.fn<() => void>(),
        say(next, status = 'live') {
          state = { status, stream: { projection: next } } as unknown as typeof state;
          for (const listener of heard) listener();
        },
      };
      followed.set(id, follow);
      return follow;
    },
  });
  subagents.changed(true);
  return {
    subagents,
    followed: (name: string) => {
      const found = followed.get(threadId(name));
      if (found === undefined) throw new Error(`Nothing follows ${name}.`);
      return found;
    },
    follows: () => followed.size,
    main(next: OrchestrationV2ThreadProjection) {
      projection = next;
      subagents.changed();
    },
    path: () => subagents.view().path.map((each) => each.title),
    list: () => subagents.view().list.map((each) => each.title),
  };
}

describe("a conversation's subagents", () => {
  it('are not offered until the host says so, and it may say no', () => {
    const subagents = makeConversationSubagents({
      projection: () => null,
      follow: () => {
        throw new Error('Nothing is opened.');
      },
    });
    expect(subagents.view()).toMatchObject({ offered: null, path: [], list: [], running: 0 });
    subagents.changed();
    expect(subagents.view().offered).toBeNull();
    subagents.changed(false);
    expect(subagents.view().offered).toBe(false);
  });

  it('lists them, how many run, and says nothing while nothing of them changes', () => {
    const { subagents, main, list } = setup();
    const heard = vi.fn();
    subagents.subscribe(heard);
    const one = record('one');
    main(projectionOf(one, record('two', { status: 'completed' })));
    expect(list()).toEqual(['one', 'two']);
    expect(subagents.view().running).toBe(1);
    expect(heard).toHaveBeenCalledOnce();

    // A word streamed elsewhere, and the same records read anew.
    const before = subagents.view();
    subagents.changed();
    main(projectionOf(record('one'), record('two', { status: 'completed' })));
    expect(subagents.view()).toBe(before);

    main(
      projectionOf(record('one', { status: 'completed' }), record('two', { status: 'completed' })),
    );
    expect(subagents.view().running).toBe(0);
    // The row that did not change is the same object.
    expect(subagents.view().list[1]).toBe(before.list[1]);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('say how the conversation itself stands, as its turns do', () => {
    const { subagents, main } = setup();
    const turns = (...statuses: string[]) =>
      main({
        runs: statuses.map((status, index) => ({ id: `run-${index}`, status })),
        subagents: [],
      } as unknown as OrchestrationV2ThreadProjection);
    expect(subagents.view().conversation).toBe('idle');
    turns('completed', 'running');
    expect(subagents.view().conversation).toBe('working');
    turns('completed', 'waiting');
    expect(subagents.view().conversation).toBe('waiting');
    turns('completed', 'queued');
    expect(subagents.view().conversation).toBe('idle');
  });

  it('open into a path, and each level is gone back to with the row to find', () => {
    const { subagents, main, followed, path, list } = setup(projectionOf(record('outer')));
    main(projectionOf(record('outer')));
    subagents.open(threadId('outer'));
    expect(path()).toEqual(['outer']);
    expect(subagents.view()).toMatchObject({ takesKeyboard: true, returnTo: null });
    expect(subagents.view().path[0]?.record?.prompt).toBe('Do outer.');
    subagents.shown();
    expect(subagents.view().takesKeyboard).toBe(false);

    // Its own thread's subagents are what the list shows in it.
    expect(list()).toEqual([]);
    followed('outer').say(projectionOf(record('inner')));
    expect(list()).toEqual(['inner']);
    subagents.open(threadId('inner'));
    expect(path()).toEqual(['outer', 'inner']);
    expect(list()).toEqual([]);

    subagents.back();
    expect(path()).toEqual(['outer']);
    expect(subagents.view()).toMatchObject({
      returnTo: threadId('inner'),
      takesKeyboard: false,
    });
    subagents.returned();
    expect(subagents.view().returnTo).toBeNull();

    subagents.open(threadId('inner'));
    subagents.goTo(0);
    expect(path()).toEqual([]);
    expect(subagents.view().returnTo).toBe(threadId('outer'));
    // Already there.
    subagents.goTo(3);
    subagents.back();
    expect(subagents.view().returnTo).toBe(threadId('outer'));
  });

  it('opens one that is on the path by going back to it', () => {
    const { subagents, followed, path } = setup(projectionOf(record('outer')));
    subagents.open(threadId('outer'));
    followed('outer').say(projectionOf(record('inner')));
    subagents.open(threadId('inner'));
    subagents.open(threadId('outer'));
    expect(path()).toEqual(['outer']);
    expect(subagents.view().returnTo).toBe(threadId('inner'));
  });

  it("lists a Claude subagent's own on the session's thread, named by their parent", () => {
    const outer = record('outer');
    const { subagents, list, path } = setup(
      projectionOf(outer, record('inner', { parentNodeId: outer.id }), record('other')),
    );
    subagents.changed();
    expect(list()).toEqual(['inner', 'other', 'outer']);
    subagents.open(threadId('outer'));
    expect(list()).toEqual(['inner']);
    subagents.open(threadId('inner'));
    expect(path()).toEqual(['outer', 'inner']);
  });

  it('keeps what a subagent was called once its record is gone', () => {
    const { subagents, main, path } = setup(projectionOf(record('outer')));
    subagents.open(threadId('outer'));
    main(projectionOf());
    expect(path()).toEqual(['outer']);
    expect(subagents.view().path[0]?.record?.prompt).toBe('Do outer.');
  });

  it('follows what is open, the last few left, and no more', () => {
    const names = Array.from({ length: SUBAGENTS_KEPT_FOLLOWED + 2 }, (_, index) => `s${index}`);
    const { subagents, followed, follows } = setup(
      projectionOf(...names.map((name) => record(name))),
    );
    for (const name of names) {
      subagents.open(threadId(name));
      subagents.back();
    }
    expect(names.map((name) => followed(name).stop.mock.calls.length)).toEqual([1, 1, 0, 0, 0]);
    // One still followed is shown at once; one let go is followed anew.
    const last = names.at(-1) ?? '';
    subagents.open(threadId(last));
    expect(follows()).toBe(names.length);
    subagents.back();
    const before = followed('s0');
    subagents.open(threadId('s0'));
    expect(followed('s0')).not.toBe(before);
    expect(followed('s0').stop).not.toHaveBeenCalled();
  });

  it('never lets go of one above the one shown', () => {
    const { subagents, followed } = setup(projectionOf(record('outer')));
    subagents.open(threadId('outer'));
    followed('outer').say(projectionOf(...['a', 'b', 'c', 'd', 'e'].map((name) => record(name))));
    for (const name of ['a', 'b', 'c', 'd', 'e']) {
      subagents.open(threadId(name));
      subagents.back();
    }
    expect(followed('outer').stop).not.toHaveBeenCalled();
    expect(followed('a').stop).toHaveBeenCalledOnce();
  });

  it('asks again for one its host refused', () => {
    const { subagents, followed } = setup(projectionOf(record('outer')));
    subagents.open(threadId('outer'));
    followed('outer').say(null, 'failed');
    const refused = followed('outer');
    subagents.back();
    expect(refused.stop).not.toHaveBeenCalled();
    subagents.open(threadId('outer'));
    expect(refused.stop).toHaveBeenCalledOnce();
    expect(followed('outer')).not.toBe(refused);
  });

  it('leaves for the conversation with no row to come back to', () => {
    const { subagents, followed, path } = setup(projectionOf(record('outer')));
    subagents.open(threadId('outer'));
    followed('outer').say(projectionOf(record('inner')));
    subagents.open(threadId('inner'));
    subagents.leave({ takeKeyboard: true });
    expect(path()).toEqual([]);
    expect(subagents.view()).toMatchObject({ returnTo: null, takesKeyboard: true });
    subagents.shown();
    // With none open it changes nothing, the keyboard included.
    const before = subagents.view();
    subagents.leave({ takeKeyboard: true });
    expect(subagents.view()).toBe(before);
  });

  it('lets every follow go with the conversation, and opens nothing after', () => {
    const { subagents, followed, follows, path } = setup(projectionOf(record('outer')));
    const heard = vi.fn();
    subagents.open(threadId('outer'));
    subagents.subscribe(heard);
    subagents.close();
    expect(followed('outer').stop).toHaveBeenCalledOnce();
    subagents.open(threadId('other'));
    subagents.back();
    expect(path()).toEqual(['outer']);
    expect(follows()).toBe(1);
    expect(heard).not.toHaveBeenCalled();
  });
});
