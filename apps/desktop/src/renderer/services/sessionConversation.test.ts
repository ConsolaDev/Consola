import { MessageChannel } from 'node:worker_threads';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationFolderQuestion } from '../../shared/machineConversation';
import type { OpenedConversation } from './conversationBridge';
import {
  CLOSED_WORDS,
  FOLDER_QUESTION_WORDS,
  accessOf,
  conversationKey,
  openSessionConversation,
  portProviderOf,
  providerOf,
  selectionToSend,
} from './sessionConversation';
import type { SessionConversation, SessionConversationView } from './sessionConversation';

const question: ConversationFolderQuestion = {
  cwd: '/Users/sprocket/catalog-portal',
  harnessId: 'personal',
  loads: ['.claude/settings.json', '.mcp.json'],
};

const answering = (answer: OpenedConversation) => ({
  openPort: vi.fn(async () => answer),
});

const failureOf = async (provider: ReturnType<typeof portProviderOf>) => {
  const exit = await Effect.runPromiseExit(provider);
  if (Exit.isSuccess(exit)) throw new Error('The ask got a port.');
  return JSON.parse(JSON.stringify(exit.cause)) as unknown;
};

describe("a conversation's port, asked of main by the session's id", () => {
  it('names the session and nothing else, and takes the port main posted', async () => {
    const { port1, port2 } = new MessageChannel();
    const ports = answering({ status: 'port', port: port1 as unknown as MessagePort });
    const heard: unknown[] = [];
    const port = await Effect.runPromise(
      portProviderOf('session-1', ports, (answer) => heard.push(answer)),
    );
    expect(port).toBe(port1);
    expect(ports.openPort).toHaveBeenCalledWith('session-1', { signal: expect.any(AbortSignal) });
    expect(heard).toEqual([{ kind: 'none' }]);
    port1.close();
    port2.close();
  });

  it("blocks on the host's folder question until the person answers it, and says so", async () => {
    const heard: unknown[] = [];
    const cause = await failureOf(
      portProviderOf('session-1', answering({ status: 'question', question }), (answer) =>
        heard.push(answer),
      ),
    );
    expect(JSON.stringify(cause)).toContain('ConnectionBlockedError');
    expect(JSON.stringify(cause)).toContain(FOLDER_QUESTION_WORDS);
    expect(heard).toEqual([{ kind: 'question', question }]);
  });

  it("blocks on main's refusal, in its words, and tries a host that is not there yet again", async () => {
    const refused: unknown[] = [];
    const words = 'This session runs in a terminal, and stays one until it is closed.';
    const blocked = await failureOf(
      portProviderOf('session-1', answering({ status: 'refused', reason: words }), (answer) =>
        refused.push(answer),
      ),
    );
    expect(JSON.stringify(blocked)).toContain('ConnectionBlockedError');
    expect(refused).toEqual([{ kind: 'refused', words }]);

    const later = await failureOf(
      portProviderOf(
        'session-1',
        answering({ status: 'unavailable', reason: 'The machine host is starting.' }),
        () => {},
      ),
    );
    expect(JSON.stringify(later)).toContain('ConnectionTransientError');
    expect(JSON.stringify(later)).toContain('The machine host is starting.');
  });

  it('gives the ask up when the attempt is interrupted, and closes a port that comes after', async () => {
    let answer: (opened: OpenedConversation) => void = () => {};
    let signal: AbortSignal | undefined;
    const ports = {
      openPort: (_sessionId: string, options: { signal?: AbortSignal }) => {
        signal = options.signal;
        return new Promise<OpenedConversation>((resolve) => {
          answer = resolve;
        });
      },
    };
    const fiber = Effect.runFork(portProviderOf('session-1', ports, () => {}));
    await new Promise((resolve) => setTimeout(resolve, 10));
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(signal?.aborted).toBe(true);
    const late = { close: vi.fn() };
    answer({ status: 'port', port: late as unknown as MessagePort });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(late.close).toHaveBeenCalledOnce();
  });
});

describe('what the window says of the connection', () => {
  const idle = { busy: false, words: null };
  const state = (phase: string, lastFailure: unknown = null) =>
    ({ phase, lastFailure }) as unknown as Parameters<typeof accessOf>[0];

  it("puts main's question first, then its refusal, then the supervisor's phase", () => {
    expect(accessOf(state('connected'), { kind: 'question', question }, idle)).toEqual({
      kind: 'question',
      question,
      answering: false,
      words: null,
    });
    expect(
      accessOf(state('blocked'), { kind: 'question', question }, { busy: true, words: null }),
    ).toMatchObject({ kind: 'question', answering: true });
    expect(accessOf(state('blocked'), { kind: 'refused', words: 'No.' }, idle)).toEqual({
      kind: 'refused',
      words: 'No.',
    });
    expect(accessOf(null, { kind: 'none' }, idle)).toEqual({ kind: 'connecting' });
    expect(accessOf(state('connected'), { kind: 'none' }, idle)).toEqual({ kind: 'connected' });
    expect(accessOf(state('connecting'), { kind: 'none' }, idle)).toEqual({ kind: 'connecting' });
    expect(accessOf(state('backoff'), { kind: 'none' }, idle).kind).toBe('retrying');
    expect(accessOf(state('blocked'), { kind: 'none' }, idle).kind).toBe('blocked');
  });

  it('holds a conversation by its session and the conversation it names', () => {
    expect(conversationKey({ id: 's-1', claudeSessionId: 'c-1' })).not.toBe(
      conversationKey({ id: 's-1', claudeSessionId: 'c-2' }),
    );
  });
});

describe("an MCP app's document, as the window asks main for it (42.43, CON-211)", () => {
  it('names the session and the attachment its tool row names, and nothing else', async () => {
    const appDocumentAddress = vi.fn(async () => 'consola-app://0f9e8d7c/thread-html-1?grant=ab');
    const conversation = openSessionConversation(
      { id: 'session-1', claudeSessionId: '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a' },
      {
        // The host is not there: the conversation never connects, which the ask does not need.
        openPort: async () => ({ status: 'unavailable', reason: 'Not yet.' }),
        answerFolder: async () => ({ status: 'answered' }),
        appDocumentAddress,
      },
    );
    const app = {
      attachmentId: 'thread-html-1',
      server: 'sprocket',
      tool: 'show_dashboard',
      resourceUri: 'ui://sprocket/dashboard',
    };
    await expect(conversation.appDocumentUrl(app)).resolves.toBe(
      'consola-app://0f9e8d7c/thread-html-1?grant=ab',
    );
    expect(appDocumentAddress).toHaveBeenCalledWith('session-1', 'thread-html-1');
    // Once let go, it asks nothing.
    conversation.close();
    await expect(conversation.appDocumentUrl(app)).resolves.toBeUndefined();
    expect(appDocumentAddress).toHaveBeenCalledTimes(1);
    await expect(
      conversation.runAppCommand({
        type: 'tool-info',
        input: { appItemId: 'x', name: 'y' },
      } as never),
    ).rejects.toThrow(/closed/);
  });
});

describe('what an opened row reads (the real host: `machineConversation.test.ts`)', () => {
  it('waits for the conversation to open, and fails once it is let go', async () => {
    const conversation = openSessionConversation(
      { id: 'session-1', claudeSessionId: 'thread-1' },
      {
        openPort: async () => ({ status: 'unavailable', reason: 'Not yet.' }),
        answerFolder: vi.fn(),
        appDocumentAddress: vi.fn(),
      },
    );
    const { itemSource } = conversation.view();
    const ref = { threadId: 'thread-1', itemId: 'item-1' } as never;
    // Before the host's config has come, a row reads its command once it ended.
    expect(itemSource.commandOutput).toBeUndefined();
    const waiting = itemSource.item(ref);
    const image = itemSource.image(ref, { kind: 'viewed' });
    conversation.close();
    await expect(waiting).rejects.toHaveProperty('message', CLOSED_WORDS);
    await expect(image).rejects.toHaveProperty('message', CLOSED_WORDS);
    await expect(itemSource.item(ref)).rejects.toHaveProperty('message', CLOSED_WORDS);
  });
});

/** Waits until the conversation's view is what `ready` asks for. */
const until = (
  conversation: SessionConversation,
  ready: (view: SessionConversationView) => boolean,
): Promise<SessionConversationView> =>
  new Promise((resolve, reject) => {
    const settle = () => {
      if (!ready(conversation.view())) return;
      clearTimeout(timer);
      stop();
      resolve(conversation.view());
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`The view stayed ${JSON.stringify(conversation.view().access)}.`));
    }, 5000);
    const stop = conversation.subscribe(settle);
    settle();
  });

describe('a refusal, which may not last', () => {
  it("asks main again on the person's Try again", async () => {
    const words = "This session's folder is not there: /Users/sprocket/catalog-portal";
    const answers: OpenedConversation[] = [
      { status: 'refused', reason: words },
      { status: 'question', question },
    ];
    const openPort = vi.fn(
      async (): Promise<OpenedConversation> =>
        answers.shift() ?? { status: 'refused', reason: words },
    );
    const conversation = openSessionConversation(
      { id: 'session-1', claudeSessionId: 'thread-1' },
      { openPort, answerFolder: vi.fn(), appDocumentAddress: vi.fn() },
    );
    try {
      const refused = await until(conversation, (view) => view.access.kind === 'refused');
      expect(refused.access).toEqual({ kind: 'refused', words });

      conversation.retry();
      const asked = await until(conversation, (view) => view.access.kind === 'question');
      expect(asked.access).toMatchObject({ kind: 'question', question });
      expect(openPort).toHaveBeenCalledTimes(2);
    } finally {
      conversation.close();
    }
  });
});

describe('the models on offer, the thread’s own provider’s alone', () => {
  const effort = {
    optionDescriptors: [
      {
        id: 'effort',
        label: 'Effort',
        type: 'select',
        options: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High', isDefault: true },
        ],
      },
      // Claude's Fast mode and Ultracode, as its catalog lists them for Opus.
      { id: 'ultracode', label: 'Ultracode', type: 'boolean' },
      { id: 'fastMode', label: 'Fast Mode', type: 'boolean' },
    ],
  };
  const model = (slug: string, capabilities: unknown = null) => ({
    slug,
    name: slug,
    isCustom: false,
    capabilities,
  });
  const providers = [
    { instanceId: 'claude', models: [model('claude-opus', effort), model('claude-haiku')] },
    { instanceId: 'codex', models: [model('gpt-codex')] },
    { instanceId: 'pi', models: [] },
  ] as unknown as Parameters<typeof providerOf>[0];
  const claude = providerOf(providers, 'claude');
  const pick = (
    instanceId: string,
    model: string,
    options?: Array<{ id: string; value: string | boolean }>,
  ) =>
    ({ instanceId, model, ...(options ? { options } : {}) }) as unknown as Parameters<
      typeof selectionToSend
    >[1];

  it('is the instance the thread runs on, never another, and none with no models', () => {
    expect(claude?.instanceId).toBe('claude');
    expect(providerOf(providers, undefined)).toBeNull();
    expect(providerOf(providers, 'cursor')).toBeNull();
    expect(providerOf(providers, 'pi')).toBeNull();
  });

  it('sends a pick with only the thinking level its model offers', () => {
    const level = [{ id: 'effort', value: 'low' }];
    expect(selectionToSend(claude, pick('claude', 'claude-opus', level))).toEqual({
      instanceId: 'claude',
      model: 'claude-opus',
      options: level,
    });
    expect(selectionToSend(claude, pick('claude', 'claude-haiku', level))).toEqual({
      instanceId: 'claude',
      model: 'claude-haiku',
    });
    expect(
      selectionToSend(claude, pick('claude', 'claude-opus', [{ id: 'effort', value: 'max' }])),
    ).toEqual({
      instanceId: 'claude',
      model: 'claude-opus',
    });
  });

  it('sends the speed and Ultracode the person set where the model offers them, as booleans', () => {
    const modes = [
      { id: 'effort', value: 'high' },
      { id: 'fastMode', value: true },
      { id: 'ultracode', value: false },
    ];
    expect(selectionToSend(claude, pick('claude', 'claude-opus', modes))).toEqual({
      instanceId: 'claude',
      model: 'claude-opus',
      options: modes,
    });
    expect(selectionToSend(claude, pick('claude', 'claude-haiku', modes))).toEqual({
      instanceId: 'claude',
      model: 'claude-haiku',
    });
    expect(
      selectionToSend(claude, pick('claude', 'claude-opus', [{ id: 'fastMode', value: 'yes' }])),
    ).toEqual({ instanceId: 'claude', model: 'claude-opus' });
  });

  it('sends nothing for another instance’s model, one not listed, or before the provider is known', () => {
    expect(selectionToSend(claude, pick('codex', 'gpt-codex'))).toBeUndefined();
    expect(selectionToSend(claude, pick('claude', 'claude-gone'))).toBeUndefined();
    expect(selectionToSend(null, pick('claude', 'claude-opus'))).toBeUndefined();
  });
});
