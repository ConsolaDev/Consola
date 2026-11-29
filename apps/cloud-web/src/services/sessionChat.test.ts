import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { describe, expect, it } from 'vitest';
import type { CloudSessionPass, PassAnswer } from '../domain/cloudSession';
import { messageForPassAnswer } from '../domain/cloudSessionMessages';
import { messageForRefusal } from '../domain/refusal';
import type { ChatConnection } from '../domain/sessionChat';
import {
  CHAT_HOST_LABEL,
  connectionOf,
  modelsOf,
  openSessionChat,
  passProviderOf,
  recordSourceOf,
} from './sessionChat';
import type { SessionChat, SessionChatView } from './sessionChat';

/*
 * The chat's service: where its passes come from, where its record is read, how its connection
 * is said, the models it offers, and a chat opened for real, in Node (its `WebSocket`, `fetch`
 * and `crypto`), against addresses the client refuses or cannot reach, so no host is needed.
 */

const ACME = { id: 'ws-acme' };
const SESSION_ID = '0b9d4c4e-6f1a-4c9e-9d1e-3a2b1c0d9e8f';

const issued = (pass: string): PassAnswer => ({
  kind: 'issued',
  pass: { pass, hostUrl: 'https://sessions.sprocket.test', via: 'host', expiresAt: 1_795_000_300 },
});

/** What a provider's next answer came to: a pass, or the failure's tag, reason and words. */
const nextOf = async (
  provider: Effect.Effect<string, { _tag: string; reason: string; detail: string }>,
) => {
  const exit = await Effect.runPromiseExit(provider);
  if (Exit.isSuccess(exit)) return { pass: exit.value };
  const failure = exit.cause.reasons.find((reason) => reason._tag === 'Fail');
  if (failure?._tag !== 'Fail') throw new Error('The provider died.');
  const { _tag, reason, detail } = failure.error;
  return { failed: _tag, reason, detail };
};

describe('the pass provider', () => {
  it('hands over the pass the page holds once, then asks the API for each next one', async () => {
    const asked: string[] = [];
    const provider = passProviderOf(
      'pass-first',
      async () => {
        asked.push('ask');
        return issued(`pass-${asked.length + 1}`);
      },
      { mayRenew: () => true, onNoPass: () => {} },
    );
    expect(await nextOf(provider)).toEqual({ pass: 'pass-first' });
    expect(asked).toEqual([]);
    expect(await nextOf(provider)).toEqual({ pass: 'pass-2' });
    expect(await nextOf(provider)).toEqual({ pass: 'pass-3' });
    expect(asked).toEqual(['ask', 'ask']);
  });

  it('asks for none once the session no longer runs, and has the page read it', async () => {
    let asked = 0;
    let readNow = 0;
    const provider = passProviderOf(
      'pass-first',
      async () => {
        asked += 1;
        return issued('pass-2');
      },
      { mayRenew: () => false, onNoPass: () => (readNow += 1) },
    );
    await nextOf(provider);
    expect(await nextOf(provider)).toEqual({
      failed: 'ConnectionTransientError',
      reason: 'session-pending',
      detail: messageForPassAnswer({ kind: 'not-found' }),
    });
    expect(asked).toBe(0);
    expect(readNow).toBe(1);
  });

  it.each([
    [{ kind: 'not-found' }, 'ConnectionTransientError', 'session-pending', 1],
    [{ kind: 'no-runner' }, 'ConnectionTransientError', 'remote-unavailable', 0],
    [{ kind: 'unavailable' }, 'ConnectionTransientError', 'remote-unavailable', 0],
    [{ kind: 'signed-out' }, 'ConnectionBlockedError', 'authentication', 0],
    [{ kind: 'switched' }, 'ConnectionBlockedError', 'permission', 0],
  ] as const)(
    'an answer of %o fails the attempt as %s (%s)',
    async (answer, tag, reason, reads) => {
      let readNow = 0;
      const provider = passProviderOf('pass-first', async () => answer, {
        mayRenew: () => true,
        onNoPass: () => (readNow += 1),
      });
      await nextOf(provider);
      expect(await nextOf(provider)).toEqual({
        failed: tag,
        reason,
        detail: messageForPassAnswer(answer),
      });
      expect(readNow).toBe(reads);
    },
  );

  it('fails an ask that throws as the API out, to be tried again', async () => {
    const provider = passProviderOf('pass-first', () => Promise.reject(new Error('network down')), {
      mayRenew: () => true,
      onNoPass: () => {},
    });
    await nextOf(provider);
    expect(await nextOf(provider)).toMatchObject({
      failed: 'ConnectionTransientError',
      reason: 'remote-unavailable',
    });
  });
});

type Seen = { method: string; url: string; workspace: string | null };

/** The record route's source, over a stand-in `fetch` that answers `answer` and records each call. */
function recordSource(answer: () => Response) {
  const seen: Seen[] = [];
  const source = recordSourceOf(ACME, SESSION_ID, {
    baseUrl: 'http://web.test',
    fetch: async (request) => {
      seen.push({
        method: request.method,
        url: request.url,
        workspace: request.headers.get('x-consola-workspace'),
      });
      return answer();
    },
  });
  return { source, seen };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('the record source', () => {
  it('reads the record route in the workspace the page shows, and hands the answer in as it is', async () => {
    const sealed = {
      state: 'sealed',
      sealedBy: 'runner',
      refusal: null,
      record: { format: 'consola.conversation-record' },
      droppedAppDocuments: [],
    };
    const { source, seen } = recordSource(() => json(200, sealed));
    expect(await Effect.runPromise(source.read)).toEqual(sealed);
    expect(seen).toEqual([
      {
        method: 'GET',
        url: `http://web.test/api/cloud-sessions/${SESSION_ID}/record`,
        workspace: 'ws-acme',
      },
    ]);
  });

  it.each([
    [
      'signed out',
      () => json(401, { error: 'signed_out' }),
      messageForRefusal({ kind: 'signed-out' }),
    ],
    [
      'another workspace',
      () => json(409, { error: 'workspace_switched' }),
      messageForRefusal({ kind: 'switched' }),
    ],
    [
      'the API out',
      () => json(502, { error: 'bad_gateway' }),
      messageForRefusal({ kind: 'unavailable' }),
    ],
    [
      'no answer',
      () => {
        throw new TypeError('fetch failed');
      },
      messageForRefusal({ kind: 'unavailable' }),
    ],
  ])('fails a read that got no record (%s) in the page’s words', async (_name, answer, words) => {
    const { source } = recordSource(answer);
    const exit = await Effect.runPromiseExit(source.read);
    expect(Exit.isFailure(exit)).toBe(true);
    const failure = Exit.isFailure(exit)
      ? exit.cause.reasons.find((reason) => reason._tag === 'Fail')
      : undefined;
    expect(failure?._tag === 'Fail' && failure.error).toMatchObject({
      _tag: 'ConversationRecordReadError',
      message: words,
    });
  });
});

describe('the connection, as the page says it', () => {
  const state = (phase: string, lastFailure: unknown = null) =>
    ({
      desired: true,
      network: 'unknown',
      phase,
      stage: null,
      attempt: 1,
      generation: 1,
      lastFailure,
      retryAt: null,
    }) as unknown as Parameters<typeof connectionOf>[0];
  const failure = { message: 'This session did not respond during connection setup.' };

  it.each([
    ['connecting', null, { kind: 'connecting' }],
    ['connected', failure, { kind: 'connected' }],
    ['backoff', failure, { kind: 'retrying', words: failure.message }],
    ['connecting', failure, { kind: 'retrying', words: failure.message }],
    ['blocked', failure, { kind: 'blocked', words: failure.message }],
    ['blocked', {}, { kind: 'blocked', words: 'The session couldn’t be reached.' }],
  ] as const)('%s, after %o, is %o', (phase, lastFailure, expected) => {
    expect(connectionOf(state(phase, lastFailure))).toEqual(expected);
  });
});

describe('the models on offer', () => {
  const model = (slug: string, name: string) => ({
    slug,
    name,
    isCustom: false,
    capabilities: null,
  });
  const providers = [
    {
      instanceId: 'claude',
      models: [model('claude-opus', 'Claude Opus'), model('claude-haiku', 'Claude Haiku')],
    },
    { instanceId: 'codex', models: [model('gpt-codex', 'GPT Codex')] },
  ] as unknown as Parameters<typeof modelsOf>[0];

  it('are the thread’s own harness’s, since a session keeps its harness', () => {
    expect(modelsOf(providers, 'claude')).toEqual([
      { slug: 'claude-opus', name: 'Claude Opus' },
      { slug: 'claude-haiku', name: 'Claude Haiku' },
    ]);
  });

  it('are none before the thread is loaded, or for a harness the host does not offer', () => {
    expect(modelsOf(providers, undefined)).toEqual([]);
    expect(modelsOf(providers, 'cursor')).toEqual([]);
  });
});

/** The chat's view once `holds` says so, waited for up to a few seconds. */
function viewWhere(chat: SessionChat, holds: (view: SessionChatView) => boolean) {
  return new Promise<SessionChatView>((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`The chat's view never came: ${JSON.stringify(chat.view().connection)}`));
    }, 8000);
    const check = () => {
      if (!holds(chat.view())) return;
      clearTimeout(timer);
      stop();
      resolve(chat.view());
    };
    const stop = chat.subscribe(check);
    check();
  });
}

/**
 * A chat opened at `hostUrl`, which its first pass says leads `via` the gateway or to the host's
 * own, whose API answers every pass `answer` and counts the asks.
 */
function chatAt(
  hostUrl: string,
  via: CloudSessionPass['via'],
  answer: () => Response = () => json(404, { error: 'not_found' }),
) {
  const asked: string[] = [];
  const first: CloudSessionPass = { pass: 'pass-first', hostUrl, via, expiresAt: 1_795_000_300 };
  const chat = openSessionChat(ACME, SESSION_ID, {
    first,
    mayRenew: () => true,
    onNoPass: () => {},
    api: {
      baseUrl: 'http://web.test',
      fetch: async (request) => {
        asked.push(new URL(request.url).pathname);
        return answer();
      },
    },
  });
  return { chat, asked };
}

const blocked = (view: SessionChatView) => view.connection.kind === 'blocked';

describe('a chat opened for real', () => {
  it('refuses an address that would carry the pass in clear, asking the API for none', async () => {
    const { chat, asked } = chatAt('http://sessions.sprocket.test', 'host');
    try {
      const view = await viewWhere(chat, blocked);
      const { connection } = view as { connection: Extract<ChatConnection, { kind: 'blocked' }> };
      expect(connection.words).toContain(CHAT_HOST_LABEL);
      expect(connection.words).not.toContain('sprocket.test');
      expect(view.conversation).toMatchObject({ phase: 'live' });
      expect(asked).toEqual([]);
    } finally {
      chat.close();
    }
  });

  it("refuses the session gateway's address for another session before any pass is sent", async () => {
    const other = '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
    const { chat, asked } = chatAt(
      `https://${other}-0123456789abcdef0123.sessions.sprocket.test`,
      'gateway',
    );
    try {
      await viewWhere(chat, blocked);
      expect(asked).toEqual([]);
    } finally {
      chat.close();
    }
  });

  // The page never reads the gateway from the address: an answer that says `gateway` for an
  // address that does not name this session is refused, whatever the address looks like.
  it.each([
    ['a sandbox’s own', 'https://49999-i2k4m6p8r0t2v4x6z8b0.e2b.test'],
    [
      'this session’s, with a tag of another length',
      `https://${SESSION_ID}-0123.sessions.sprocket.test`,
    ],
    ['this session’s id with no tag', `https://${SESSION_ID}.sessions.sprocket.test`],
  ])(
    'refuses an address the pass says is the gateway’s that is %s, before any pass is sent',
    async (_, hostUrl) => {
      const { chat, asked } = chatAt(hostUrl, 'gateway');
      try {
        const view = await viewWhere(chat, blocked);
        const { connection } = view as { connection: Extract<ChatConnection, { kind: 'blocked' }> };
        expect(connection.words).not.toContain('sprocket.test');
        expect(connection.words).not.toContain('e2b.test');
        expect(asked).toEqual([]);
      } finally {
        chat.close();
      }
    },
  );

  it('says a host it cannot reach, and tries again by itself', async () => {
    const { chat } = chatAt('http://127.0.0.1:9', 'host');
    try {
      const view = await viewWhere(chat, (next) => next.connection.kind === 'retrying');
      expect(view.connection).toMatchObject({ kind: 'retrying' });
    } finally {
      chat.close();
    }
  });

  it('refuses a command it cannot send, and is quiet once closed', async () => {
    const { chat } = chatAt('http://sessions.sprocket.test', 'host');
    await viewWhere(chat, blocked);
    let changes = 0;
    chat.subscribe(() => (changes += 1));
    chat.close();
    chat.retry();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(changes).toBe(0);
    await expect(
      chat.runCommand({ type: 'interrupt' } as unknown as Parameters<SessionChat['runCommand']>[0]),
    ).rejects.toBeDefined();
    // Nor does an MCP app's command go anywhere once the chat is closed.
    await expect(
      chat.runAppCommand({
        type: 'tool-info',
        input: { name: 'show_dashboard' },
      } as unknown as Parameters<SessionChat['runAppCommand']>[0]),
    ).rejects.toThrow('The chat was closed.');
  });
});
