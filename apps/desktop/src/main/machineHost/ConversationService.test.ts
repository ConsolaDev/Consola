import * as os from 'node:os';
import * as path from 'node:path';
import type { RuntimeMode } from '@consola/conversation';
import { openingRuntimeMode } from '@consola/host/src/machine/core/openingMode.ts';
import { readOpenRequest } from '@consola/host/src/machine/core/requests.ts';
import { describe, expect, it, vi } from 'vitest';
import type { Harness } from '../../shared/harness';
import type { ConversationFolderAnswer } from '../../shared/machineConversation';
import type { Session, Workspace } from '../../shared/workspace';
import {
  CONVERSATION_CHANGED,
  ConversationService,
  conversationRefusal,
  hostSessionIdOf,
  machineHarnessRecord,
  startsAsConversation,
} from './ConversationService';
import type { ConversationServiceDeps, ConversationWindow } from './ConversationService';
import type { MachineHostState } from './MachineHostProcess';
import type {
  MachineAppDocument,
  MachineOpenAnswer,
  MachineOpenRequest,
  MachineWorktrees,
} from './machineHostClient';
import { MachineHostAnswerTooLarge } from './machineHostClient';
import type { Relay } from './relay';

const SOCKET = '/tmp/consola-test/host.sock';
const FOLDER = '/Users/sprocket/catalog-portal';
const REAL = '/Volumes/work/catalog-portal';

const harness = (overrides: Partial<Harness> = {}): Harness => ({
  id: 'personal',
  driverId: 'claude',
  name: 'Personal',
  accentColor: '#000',
  enabled: true,
  archived: false,
  isBuiltIn: false,
  binaryPath: '/opt/sprocket/bin/claude',
  configDir: '/Users/sprocket/.claude-personal',
  extraArgs: ['--verbose'],
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const session = (overrides: Partial<Session> = {}): Session => ({
  id: 'session-1',
  name: 'New Session',
  workspaceId: 'ws-sprocket',
  instanceId: 'workspace-ws-sprocket-session-1',
  claudeSessionId: '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a',
  hasStarted: false,
  onMachineHost: true,
  harnessId: 'personal',
  model: 'claude-opus-5-5',
  scopeId: 'scope-1',
  kind: 'interactive',
  createdAt: 1,
  lastActiveAt: 1,
  ...overrides,
});

const workspace = (sessions: Session[], id = 'ws-sprocket'): Workspace => ({
  id,
  name: 'sprocket',
  defaultHarnessId: 'personal',
  scopes: [{ id: 'scope-1', name: 'catalog-portal', path: FOLDER, isGitRepo: true, createdAt: 1 }],
  groups: [],
  labels: [],
  actions: [],
  sectionDefaults: {},
  sessions,
  createdAt: 1,
  updatedAt: 1,
});

/** A relay that closes when told, and settles `closed`. */
const fakeRelay = (): Relay & { isClosed: () => boolean } => {
  let closed = false;
  let settle: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return {
    close: () => {
      closed = true;
      settle();
    },
    closed: done,
    isClosed: () => closed,
  };
};

type Setup = {
  workspaces?: Workspace[];
  harnesses?: Harness[];
  opens?: Array<(open: MachineOpenRequest) => MachineOpenAnswer>;
  ready?: () => Promise<string>;
  hostStatus?: MachineHostState;
  realpath?: (folder: string) => Promise<string>;
  prepareFolder?: ConversationServiceDeps['prepareFolder'];
  terminalRunning?: ConversationServiceDeps['terminalRunning'];
  runtimeMode?: () => RuntimeMode;
  worktrees?: () => Promise<MachineWorktrees>;
};

function setUp(setup: Setup = {}) {
  let workspaces = setup.workspaces ?? [workspace([session()])];
  const harnesses = setup.harnesses ?? [harness()];
  const opens = [...(setup.opens ?? [])];
  const asked: MachineOpenRequest[] = [];
  const closed: string[] = [];
  const answers = new Map<string, ConversationFolderAnswer>();
  const relays: Array<ReturnType<typeof fakeRelay>> = [];
  const deps: ConversationServiceDeps = {
    host: {
      ready: setup.ready ?? (async () => SOCKET),
      ...(setup.hostStatus ? { status: setup.hostStatus } : {}),
    },
    calls: {
      open: vi.fn(async (_socket: string, open: MachineOpenRequest): Promise<MachineOpenAnswer> => {
        asked.push(open);
        const next = opens.shift();
        return next
          ? next(open)
          : {
              status: 'opened',
              session: {
                sessionId: open.sessionId,
                harnessId: open.harness.id,
                instanceId: `harness-${open.harness.id}`,
                cwd: open.cwd,
              },
            };
      }),
      list: vi.fn(async () => []),
      close: vi.fn(async (_socket, id: string) => {
        closed.push(id);
        return true;
      }),
      appDocument: vi.fn(
        async (
          _socket: string,
          _hostSessionId: string,
          _attachmentId: string,
        ): Promise<MachineAppDocument> => ({
          status: 'document',
          body: Buffer.from('<p>Sprocket</p>'),
          policy: "sandbox allow-scripts allow-forms; default-src 'none'",
        }),
      ),
      worktrees: vi.fn(setup.worktrees ?? (async () => ({ worktrees: [], preparing: [] }))),
    },
    locate: (sessionId) => {
      for (const candidate of workspaces) {
        const found = candidate.sessions.find((one) => one.id === sessionId);
        if (found) return { workspace: candidate, session: found };
      }
      return undefined;
    },
    harness: (id) => harnesses.find((one) => one.id === id),
    answers: {
      get: (folder) => answers.get(folder),
      set: (folder, answer) => answers.set(folder, answer),
    },
    realpath: setup.realpath ?? (async () => REAL),
    prepareFolder: setup.prepareFolder ?? (async () => undefined),
    ...(setup.terminalRunning ? { terminalRunning: setup.terminalRunning } : {}),
    ...(setup.runtimeMode ? { runtimeMode: setup.runtimeMode } : {}),
    channel: () => ({ local: {} as never, remote: { far: relays.length } }),
    relay: vi.fn(async () => {
      const relay = fakeRelay();
      relays.push(relay);
      return relay;
    }),
    log: () => undefined,
  };
  const service = new ConversationService(deps);
  const delivered: Array<{ requestId: string; port: unknown }> = [];
  const window = (id = 7, held: string | null = 'ws-sprocket'): ConversationWindow => ({
    id,
    workspaceId: () => held,
    deliver: (requestId, port) => delivered.push({ requestId, port }),
  });
  return {
    service,
    deps,
    asked,
    closed,
    answers,
    relays,
    delivered,
    window,
    setWorkspaces: (next: Workspace[]) => {
      workspaces = next;
    },
  };
}

const QUESTION = {
  type: 'folder-settings' as const,
  cwd: REAL,
  harnessId: 'personal',
  loads: ['.mcp.json'],
};

/** An open of `record` as the host reads it: the record, or the host's own words for it. */
const hostReads = (record: ReturnType<typeof machineHarnessRecord>) => {
  const read = readOpenRequest(
    JSON.parse(JSON.stringify({ sessionId: 'session-1', cwd: FOLDER, harness: record })),
  );
  return 'problem' in read ? read : read.harness;
};

describe('machineHarnessRecord', () => {
  // Harness paths are typed by hand (`~/.claude-work`), and the host reads only absolute ones:
  // the record carries the paths a terminal launch of the same harness uses (`toHarnessConfig`).
  it('expands a leading ~/ in the binary and the config folder to the home folder, as a terminal launch does', () => {
    const record = machineHarnessRecord(harness({ binaryPath: '~/bin/claude', configDir: '~/.x' }));
    expect(record).toEqual({
      id: 'personal',
      driverId: 'claude',
      binaryPath: path.join(os.homedir(), 'bin', 'claude'),
      configDir: path.join(os.homedir(), '.x'),
      extraArgs: ['--verbose'],
    });
    expect(path.isAbsolute(record.binaryPath ?? '')).toBe(true);
    expect(path.isAbsolute(record.configDir ?? '')).toBe(true);
    expect(hostReads(record)).toEqual(record);
  });

  it('takes ~ alone for the home folder, and a path of only spaces for none', () => {
    expect(machineHarnessRecord(harness({ binaryPath: '  ', configDir: '~' }))).toEqual({
      id: 'personal',
      driverId: 'claude',
      configDir: os.homedir(),
      extraArgs: ['--verbose'],
    });
  });

  it("keeps ~someone/ as written, another user's home, which the host refuses in its own words", () => {
    const config = machineHarnessRecord(harness({ configDir: '~other/x' }));
    expect(config.configDir).toBe('~other/x');
    expect(hostReads(config)).toEqual({
      problem: "A harness's configDir must be an absolute path.",
    });
    const binary = machineHarnessRecord(harness({ binaryPath: '~other/bin/claude' }));
    expect(binary.binaryPath).toBe('~other/bin/claude');
    expect(hostReads(binary)).toEqual({
      problem: "A harness's binaryPath must be an absolute path.",
    });
  });
});

describe('ConversationService', () => {
  it("builds the open from main's records alone, and hands the window a port to that session", async () => {
    const { service, window, asked, delivered, deps } = setUp();
    await expect(service.openPort(window(), 'session-1', 'ask-1')).resolves.toEqual({
      status: 'port',
    });
    expect(asked).toEqual([
      {
        sessionId: '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a',
        cwd: FOLDER,
        harness: {
          id: 'personal',
          driverId: 'claude',
          binaryPath: '/opt/sprocket/bin/claude',
          configDir: '/Users/sprocket/.claude-personal',
          extraArgs: ['--verbose'],
        },
        model: 'claude-opus-5-5',
      },
    ]);
    // The host reads it as main built it.
    expect(readOpenRequest(JSON.parse(JSON.stringify(asked[0])))).toEqual(asked[0]);
    expect(deps.relay).toHaveBeenCalledWith({
      socketPath: SOCKET,
      sessionId: hostSessionIdOf(session()),
      port: {},
    });
    expect(delivered).toEqual([{ requestId: 'ask-1', port: { far: 0 } }]);
  });

  it("sends the person's last access mode with every open, as the host reads it", async () => {
    let chosen: RuntimeMode = 'approval-required';
    const { service, window, asked } = setUp({ runtimeMode: () => chosen });
    await service.openPort(window(), 'session-1', 'ask-1');
    expect(asked[0]?.runtimeMode).toBe('approval-required');
    // The person picked another in a conversation's switcher: the next open carries it.
    chosen = 'full-access';
    await service.openPort(window(), 'session-1', 'ask-2');
    expect(asked[1]?.runtimeMode).toBe('full-access');
    const read = readOpenRequest(JSON.parse(JSON.stringify(asked[1])));
    expect(read).toMatchObject({ runtimeMode: 'full-access' });
    // The host opens a new thread in it where the harness offers it (Claude's and Codex's list
    // none, so offer every mode), else in the nearest below it the harness does offer.
    const asks = 'runtimeMode' in read ? read.runtimeMode : undefined;
    expect(openingRuntimeMode(asks, undefined)).toBe('full-access');
    expect(
      openingRuntimeMode('auto', ['approval-required', 'auto-accept-edits', 'full-access']),
    ).toBe('auto-accept-edits');
    expect(openingRuntimeMode('auto-accept-edits', ['full-access'])).toBe('approval-required');
  });

  it('sends no access mode where main keeps none, so the host opens the thread supervised', async () => {
    const { service, window, asked } = setUp();
    await service.openPort(window(), 'session-1', 'ask-1');
    expect(asked[0]).not.toHaveProperty('runtimeMode');
    expect(openingRuntimeMode(undefined, undefined)).toBe('approval-required');
  });

  it('opens a session whose harness names its folders from home (~/), with the paths a terminal would use', async () => {
    const { service, window, asked } = setUp({
      harnesses: [harness({ binaryPath: undefined, configDir: '~/.claude-work' })],
    });
    await expect(service.openPort(window(), 'session-1', 'ask-1')).resolves.toEqual({
      status: 'port',
    });
    expect(asked[0]?.harness).toEqual({
      id: 'personal',
      driverId: 'claude',
      configDir: path.join(os.homedir(), '.claude-work'),
      extraArgs: ['--verbose'],
    });
    expect(readOpenRequest(JSON.parse(JSON.stringify(asked[0])))).toEqual(asked[0]);
  });

  it("refuses a window that does not hold the session's workspace, and a session there is not", async () => {
    const { service, window, deps, delivered } = setUp();
    await expect(service.openPort(window(7, 'ws-other'), 'session-1', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: "That session is not in this window's workspace.",
    });
    await expect(service.openPort(window(7, null), 'session-1', 'ask')).resolves.toMatchObject({
      status: 'refused',
    });
    await expect(service.openPort(window(), 'session-nobody', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: 'There is no such session.',
    });
    expect(deps.calls.open).not.toHaveBeenCalled();
    expect(delivered).toEqual([]);
  });

  it('refuses, without asking the host, a session with a tool policy, a conductor, and a harness it does not run', async () => {
    expect(conversationRefusal(session({ toolPolicy: 'read-only' }), harness())).toMatch(
      /tool policy/,
    );
    expect(conversationRefusal(session({ kind: 'conductor' }), harness())).toMatch(/conductor/);
    expect(conversationRefusal(session(), harness({ driverId: 'antigravity' }))).toMatch(
      /antigravity/,
    );
    expect(conversationRefusal(session(), undefined)).toMatch(/harness is gone/);
    expect(conversationRefusal(session(), harness({ driverId: 'codex' }))).toBeNull();
    const { service, window, deps } = setUp({
      workspaces: [workspace([session({ toolPolicy: 'edit' })])],
    });
    await expect(service.openPort(window(), 'session-1', 'ask')).resolves.toMatchObject({
      status: 'refused',
    });
    expect(deps.calls.open).not.toHaveBeenCalled();
  });

  it('makes a new session a conversation only on a harness the host runs, with no policy, while there is a host (42.39)', () => {
    const fields = { kind: 'interactive' as const };
    expect(startsAsConversation(fields, harness(), true)).toBe(true);
    expect(startsAsConversation({}, harness({ driverId: 'codex' }), true)).toBe(true);
    // No host to run it on (a test run that names none, a dev checkout not staged): a terminal.
    expect(startsAsConversation(fields, harness(), false)).toBe(false);
    expect(startsAsConversation(fields, undefined, true)).toBe(false);
    expect(startsAsConversation(fields, harness({ archived: true }), true)).toBe(false);
    expect(startsAsConversation(fields, harness({ driverId: 'antigravity' }), true)).toBe(false);
    expect(startsAsConversation({ kind: 'conductor' }, harness(), true)).toBe(false);
    expect(startsAsConversation({ toolPolicy: 'read-only' }, harness(), true)).toBe(false);
  });

  it('leaves a terminal session a terminal (CON-204): one that has run in one, or has one running now', async () => {
    const terminal = 'This session runs in a terminal, and stays one until it is closed.';
    expect(conversationRefusal(session({ hasStarted: true }), harness())).toBe(terminal);
    expect(conversationRefusal(session(), harness(), true)).toBe(terminal);
    expect(conversationRefusal(session(), harness(), false)).toBeNull();
    // A session main never made a conversation is a terminal, started or not.
    expect(conversationRefusal(session({ onMachineHost: undefined }), harness())).toBe(terminal);
    const unmarked = setUp({ workspaces: [workspace([session({ onMachineHost: undefined })])] });
    await expect(unmarked.service.openPort(unmarked.window(), 'session-1', 'ask')).resolves.toEqual(
      { status: 'refused', reason: terminal },
    );
    expect(unmarked.deps.calls.open).not.toHaveBeenCalled();

    const started = setUp({ workspaces: [workspace([session({ hasStarted: true })])] });
    await expect(started.service.openPort(started.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: terminal,
    });
    expect(started.deps.calls.open).not.toHaveBeenCalled();

    const running = setUp({
      terminalRunning: (instanceId) => instanceId === 'workspace-ws-sprocket-session-1',
    });
    await expect(running.service.openPort(running.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: terminal,
    });
    expect(running.deps.calls.open).not.toHaveBeenCalled();
    expect(running.delivered).toEqual([]);
  });

  it("puts the host's question to the person, keeps the answer by the folder's real path, and sends it with every open there", async () => {
    const { service, window, asked, answers, delivered } = setUp({
      opens: [() => ({ status: 'question', reason: 'Asks first.', question: QUESTION })],
    });
    await expect(service.openPort(window(), 'session-1', 'ask-1')).resolves.toEqual({
      status: 'question',
      question: { cwd: REAL, harnessId: 'personal', loads: ['.mcp.json'] },
    });
    expect(delivered).toEqual([]);
    // Another workspace's window cannot answer it.
    await expect(
      service.answerFolder(window(8, 'ws-other'), 'session-1', 'yes'),
    ).resolves.toMatchObject({
      status: 'refused',
    });
    await expect(service.answerFolder(window(), 'session-1', 'yes')).resolves.toEqual({
      status: 'answered',
    });
    expect(Object.fromEntries(answers)).toEqual({ [REAL]: 'yes' });
    // Answered once: no question waits now.
    await expect(service.answerFolder(window(), 'session-1', 'no')).resolves.toEqual({
      status: 'refused',
      reason: 'No folder question is waiting for this session.',
    });
    await expect(service.openPort(window(), 'session-1', 'ask-2')).resolves.toEqual({
      status: 'port',
    });
    expect(asked.map((open) => open.folderAnswer)).toEqual([undefined, 'yes']);
    expect(delivered.map(({ requestId }) => requestId)).toEqual(['ask-2']);
  });

  it('closes, on a no, every session open in that folder that loads its settings, and its ports', async () => {
    const loading = session({ id: 'loading', claudeSessionId: 'host-loading' });
    const kept = session({ id: 'kept', claudeSessionId: 'host-kept' });
    const elsewhere = session({
      id: 'elsewhere',
      claudeSessionId: 'host-elsewhere',
      cwd: '/Users/sprocket/other',
    });
    const asking = session({ id: 'asking', claudeSessionId: 'host-asking', harnessId: 'work' });
    const { service, window, closed, relays } = setUp({
      workspaces: [workspace([loading, kept, elsewhere, asking])],
      harnesses: [harness(), harness({ id: 'work', configDir: '/Users/sprocket/.claude-work' })],
      realpath: async (folder) => (folder === FOLDER ? REAL : folder),
      opens: [
        (open) => ({
          status: 'opened',
          session: {
            sessionId: open.sessionId,
            harnessId: 'personal',
            instanceId: 'harness-personal',
            cwd: open.cwd,
          },
        }),
        (open) => ({
          status: 'opened',
          session: {
            sessionId: open.sessionId,
            harnessId: 'personal',
            instanceId: 'nofolder-personal',
            cwd: open.cwd,
          },
        }),
        (open) => ({
          status: 'opened',
          session: {
            sessionId: open.sessionId,
            harnessId: 'personal',
            instanceId: 'harness-personal',
            cwd: open.cwd,
          },
        }),
        () => ({
          status: 'question',
          reason: 'Asks first.',
          question: { ...QUESTION, harnessId: 'work' },
        }),
      ],
    });
    for (const id of ['loading', 'kept', 'elsewhere']) {
      await expect(service.openPort(window(), id, `ask-${id}`)).resolves.toEqual({
        status: 'port',
      });
    }
    await expect(service.openPort(window(), 'asking', 'ask-asking')).resolves.toMatchObject({
      status: 'question',
    });
    await service.answerFolder(window(), 'asking', 'no');
    expect(closed).toEqual(['host-loading']);
    expect(relays.map((relay) => relay.isClosed())).toEqual([true, false, false]);
  });

  it('says a refusal without a question is final, and a host that is not there is "not yet"', async () => {
    const refused = setUp({
      opens: [() => ({ status: 'refused', reason: 'Its folder is answered no now.' })],
    });
    await expect(refused.service.openPort(refused.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: 'Its folder is answered no now.',
    });
    const down = setUp({
      ready: () => Promise.reject(new Error('The machine host is starting again.')),
    });
    await expect(down.service.openPort(down.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'unavailable',
      reason: 'The machine host is starting again.',
    });
    const gaveUp = 'The machine host stopped before it was ready 5 times in a row.';
    const failed = setUp({ ready: () => Promise.reject(new Error(gaveUp)), hostStatus: 'failed' });
    // Main gave up on it until Consola starts again: "not yet" would try again for good.
    await expect(failed.service.openPort(failed.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: gaveUp,
    });
    const failing = setUp();
    vi.mocked(failing.deps.calls.open).mockRejectedValueOnce(new Error('socket hang up'));
    await expect(failing.service.openPort(failing.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'unavailable',
      reason: 'The machine host could not open the conversation: socket hang up',
    });
  });

  it('rebuilds a removed worktree before it opens, and says why in its words when it cannot', async () => {
    const removed = session({
      cwd: '/Users/sprocket/.consola/worktrees/catalog-portal-pr-4',
      removedWorktree: { commit: 'abc' } as Session['removedWorktree'],
    });
    const prepareFolder = vi.fn(async () => undefined);
    const rebuilt = setUp({ workspaces: [workspace([removed])], prepareFolder });
    await expect(rebuilt.service.openPort(rebuilt.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'port',
    });
    expect(prepareFolder).toHaveBeenCalledTimes(1);
    const broken = setUp({
      workspaces: [workspace([removed])],
      prepareFolder: async () => {
        throw new Error('The worktree could not be rebuilt: the commit is gone.');
      },
    });
    await expect(broken.service.openPort(broken.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: 'The worktree could not be rebuilt: the commit is gone.',
    });
    expect(broken.deps.calls.open).not.toHaveBeenCalled();
  });

  it('hands no port for a session deleted while its open was under way', async () => {
    const setup = setUp();
    vi.mocked(setup.deps.calls.open).mockImplementationOnce(async (_socket, open) => {
      setup.setWorkspaces([workspace([])]);
      return {
        status: 'opened',
        session: {
          sessionId: open.sessionId,
          harnessId: 'personal',
          instanceId: 'harness-personal',
          cwd: open.cwd,
        },
      };
    });
    await expect(setup.service.openPort(setup.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: 'There is no such session.',
    });
    expect(setup.delivered).toEqual([]);
  });

  it('checks again after every await: a terminal that started meanwhile opens nothing, or closes what opened', async () => {
    const host = '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a';
    let terminal = false;
    // While the host starts: nothing is asked of it.
    const starting = setUp({
      terminalRunning: () => terminal,
      ready: async () => {
        terminal = true;
        return SOCKET;
      },
    });
    await expect(starting.service.openPort(starting.window(), 'session-1', 'ask')).resolves.toEqual(
      {
        status: 'refused',
        reason: 'This session runs in a terminal, and stays one until it is closed.',
      },
    );
    expect(starting.deps.calls.open).not.toHaveBeenCalled();

    // While the host opens it: the thread it opened closes there, and no port is handed.
    terminal = false;
    const opening = setUp({
      terminalRunning: () => terminal,
      opens: [
        (open) => {
          terminal = true;
          return {
            status: 'opened',
            session: {
              sessionId: open.sessionId,
              harnessId: 'personal',
              instanceId: 'harness-personal',
              cwd: open.cwd,
            },
          };
        },
      ],
    });
    await expect(opening.service.openPort(opening.window(), 'session-1', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: 'This session runs in a terminal, and stays one until it is closed.',
    });
    expect(opening.closed).toEqual([host]);
    expect(opening.service.openSessions().size).toBe(0);
    expect(opening.delivered).toEqual([]);

    // While the relay opens: the relay closes too.
    terminal = false;
    const relaying = setUp({ terminalRunning: () => terminal });
    vi.mocked(relaying.deps.relay).mockImplementationOnce(async () => {
      terminal = true;
      const relay = fakeRelay();
      relaying.relays.push(relay);
      return relay;
    });
    await expect(
      relaying.service.openPort(relaying.window(), 'session-1', 'ask'),
    ).resolves.toMatchObject({
      status: 'refused',
    });
    expect(relaying.relays[0]?.isClosed()).toBe(true);
    expect(relaying.closed).toEqual([host]);
    expect(relaying.service.openSessions().size).toBe(0);
    expect(relaying.delivered).toEqual([]);
  });

  it('opens no stale conversation: one a fresh start or a harness switch replaced while it opened closes, and the window asks again', async () => {
    const host = '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a';
    for (const replaced of [
      { claudeSessionId: 'conversation-fresh' },
      { harnessId: 'other', claudeSessionId: 'conversation-switched' },
    ]) {
      const setup = setUp({ harnesses: [harness(), harness({ id: 'other' })] });
      vi.mocked(setup.deps.calls.open).mockImplementationOnce(async (_socket, open) => {
        setup.setWorkspaces([workspace([session(replaced)])]);
        return {
          status: 'opened',
          session: {
            sessionId: open.sessionId,
            harnessId: 'personal',
            instanceId: 'harness-personal',
            cwd: open.cwd,
          },
        };
      });
      await expect(setup.service.openPort(setup.window(), 'session-1', 'ask')).resolves.toEqual({
        status: 'unavailable',
        reason: CONVERSATION_CHANGED,
      });
      const opens = () => vi.mocked(setup.deps.calls.open).mock.calls.map(([, open]) => open);
      expect(opens().map((open) => open.sessionId)).toEqual([host]);
      expect(setup.closed).toEqual([host]);
      expect(setup.delivered).toEqual([]);

      // Asked again, it opens the conversation the record names now, on its harness.
      await expect(setup.service.openPort(setup.window(), 'session-1', 'again')).resolves.toEqual({
        status: 'port',
      });
      expect(opens()[1]).toMatchObject({
        sessionId: replaced.claudeSessionId,
        harness: { id: replaced.harnessId ?? 'personal' },
      });
    }
  });

  it('keeps on the host a session whose window went elsewhere while it opened, and hands that window nothing', async () => {
    let held: string | null = 'ws-sprocket';
    const setup = setUp();
    const moving: ConversationWindow = {
      id: 9,
      workspaceId: () => held,
      deliver: () => {
        throw new Error('No port goes to a window that left the workspace.');
      },
    };
    vi.mocked(setup.deps.calls.open).mockImplementationOnce(async (_socket, open) => {
      held = 'ws-other';
      return {
        status: 'opened',
        session: {
          sessionId: open.sessionId,
          harnessId: 'personal',
          instanceId: 'harness-personal',
          cwd: open.cwd,
        },
      };
    });
    await expect(setup.service.openPort(moving, 'session-1', 'ask')).resolves.toEqual({
      status: 'refused',
      reason: "That session is not in this window's workspace.",
    });
    expect(setup.closed).toEqual([]);
    expect([...setup.service.openSessions().keys()]).toEqual([
      '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a',
    ]);
  });

  it("closes a deleted session on the host, and a replaced conversation's; a window's ports close with it", async () => {
    const one = session({ id: 'one', claudeSessionId: 'host-one' });
    const two = session({ id: 'two', claudeSessionId: 'host-two' });
    const setup = setUp({ workspaces: [workspace([one, two])] });
    await setup.service.openPort(setup.window(7), 'one', 'a');
    await setup.service.openPort(setup.window(8), 'two', 'b');
    await setup.service.openPort(setup.window(8), 'two', 'c');
    setup.service.detachWindow(7);
    expect(setup.relays.map((relay) => relay.isClosed())).toEqual([true, false, false]);
    // `two`'s conversation was replaced (a fresh one): its old one closes on the host.
    await setup.service.prune(
      new Map([
        ['one', 'host-one'],
        ['two', 'host-two-fresh'],
      ]),
    );
    expect(setup.closed).toEqual(['host-two']);
    expect(setup.relays.map((relay) => relay.isClosed())).toEqual([true, true, true]);
    // `one` deleted.
    await setup.service.prune(new Map([['two', 'host-two-fresh']]));
    expect(setup.closed).toEqual(['host-two', 'host-one']);
    // After the host ended, nothing is open: nothing more to close.
    setup.service.hostEnded();
    await setup.service.prune(new Map());
    expect(setup.closed).toEqual(['host-two', 'host-one']);
  });

  it('closes a session’s conversation on the host and in every window when asked, and forgets it', async () => {
    const one = session({ id: 'one', claudeSessionId: 'host-one' });
    const two = session({ id: 'two', claudeSessionId: 'host-two' });
    const setup = setUp({ workspaces: [workspace([one, two])] });
    await setup.service.openPort(setup.window(7), 'one', 'a');
    await setup.service.openPort(setup.window(7), 'two', 'b');
    const seen: string[][] = [];
    setup.service.onOpenedChange(() => seen.push([...setup.service.openSessions().keys()]));

    await setup.service.close('one');
    expect(setup.closed).toEqual(['host-one']);
    expect(setup.relays.map((relay) => relay.isClosed())).toEqual([true, false]);
    expect(seen).toEqual([['host-two']]);
    // One not open on the host is nothing to close.
    await setup.service.close('one');
    await setup.service.close('nobody');
    expect(setup.closed).toEqual(['host-one']);
  });

  it('says when a closing conversation is closed on the host, whichever way it was asked', async () => {
    const one = session({ id: 'one', claudeSessionId: 'host-one' });
    const two = session({ id: 'two', claudeSessionId: 'host-two' });
    const setup = setUp({ workspaces: [workspace([one, two])] });
    await setup.service.openPort(setup.window(7), 'one', 'a');
    await setup.service.openPort(setup.window(7), 'two', 'b');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(setup.deps.calls.close).mockImplementation(async (_socket, id: string) => {
      await held;
      setup.closed.push(id);
      return true;
    });
    let closedOne = false;
    void setup.service.close('one');
    void setup.service.whenClosed('one').then(() => {
      closedOne = true;
    });
    // A deleted record's prune closes `two`, and is waited for the same way.
    void setup.service.prune(new Map([['one', 'host-one']]));
    let closedTwo = false;
    void setup.service.whenClosed('two').then(() => {
      closedTwo = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect([closedOne, closedTwo]).toEqual([false, false]);
    release();
    await setup.service.whenClosed('one');
    await setup.service.whenClosed('two');
    expect(setup.closed).toEqual(expect.arrayContaining(['host-one', 'host-two']));
    // Nothing closing: settled at once.
    await expect(setup.service.whenClosed('nobody')).resolves.toBeUndefined();
  });

  it('still counts a conversation open across a host restart, until it is opened again, closed or gone', async () => {
    const one = session({ id: 'one', claudeSessionId: 'host-one' });
    const two = session({ id: 'two', claudeSessionId: 'host-two' });
    const three = session({ id: 'three', claudeSessionId: 'host-three' });
    const setup = setUp({ workspaces: [workspace([one, two, three])] });
    for (const id of ['one', 'two', 'three']) await setup.service.openPort(setup.window(7), id, id);
    setup.service.hostEnded();
    // Nothing is open on the new host, yet each window holds its client and will open it again:
    // the sweep must not take its worktree in between.
    expect(setup.service.openSessions().size).toBe(0);
    expect(['one', 'two', 'three'].map((id) => setup.service.isOpenOnHost(id))).toEqual([
      true,
      true,
      true,
    ]);
    // Opened again: open as before. Closed (deleted): not. Its record gone, or replaced: not.
    await setup.service.openPort(setup.window(7), 'one', 'again');
    await setup.service.close('two');
    await setup.service.prune(
      new Map([
        ['one', 'host-one'],
        ['two', 'host-two'],
        ['three', 'host-three-fresh'],
      ]),
    );
    expect(['one', 'two', 'three'].map((id) => setup.service.isOpenOnHost(id))).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('tells its listeners each time what it has open changes, for main’s followers (42.38)', async () => {
    const one = session({ id: 'one', claudeSessionId: 'host-one' });
    const setup = setUp({ workspaces: [workspace([one])] });
    const seen: string[][] = [];
    const stop = setup.service.onOpenedChange(() =>
      seen.push([...setup.service.openSessions().keys()]),
    );
    await setup.service.openPort(setup.window(7), 'one', 'a');
    // A second port to the same session opens nothing new.
    await setup.service.openPort(setup.window(7), 'one', 'b');
    setup.service.hostEnded();
    setup.service.hostEnded();
    expect(seen).toEqual([['host-one'], []]);
    await setup.service.openPort(setup.window(7), 'one', 'c');
    await setup.service.prune(new Map());
    expect(seen).toEqual([['host-one'], [], ['host-one'], []]);
    stop();
    await setup.service.openPort(setup.window(7), 'one', 'd');
    expect(seen).toHaveLength(4);
  });

  describe("the host's worktrees", () => {
    const listing: MachineWorktrees = {
      worktrees: [
        {
          threadId: 'host-one',
          parentThreadId: null,
          worktreePath: '/Users/sprocket/.consola/worktrees/catalog-portal-1a2b3c4d',
        },
      ],
      preparing: ['/Users/sprocket/.consola/worktrees/catalog-portal-9f8e7d6c'],
    };

    it("are the host's answer, asked on its socket", async () => {
      const { service, deps } = setUp({ worktrees: async () => listing });
      await expect(service.hostWorktrees()).resolves.toEqual(listing);
      expect(deps.calls.worktrees).toHaveBeenCalledWith(SOCKET);
    });

    it('are null past what main reads, said once in the log', async () => {
      const lines: string[] = [];
      const { service, deps } = setUp({
        worktrees: async () => {
          throw new MachineHostAnswerTooLarge('The machine host answered more than main reads.');
        },
      });
      deps.log = (line) => lines.push(line);
      await expect(service.hostWorktrees()).resolves.toBeNull();
      await expect(service.hostWorktrees()).resolves.toBeNull();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/worktrees no session names are kept/);
    });

    it('are null, never a guess, while the host is not there or its answer is unreadable', async () => {
      const away = setUp({
        ready: async () => {
          throw new Error('The machine host is starting.');
        },
      });
      await expect(away.service.hostWorktrees()).resolves.toBeNull();
      const garbled = setUp({
        worktrees: async () => {
          throw new Error('The machine host did not list its worktrees (404).');
        },
      });
      await expect(garbled.service.hostWorktrees()).resolves.toBeNull();
    });
  });

  describe('a window with the session open (42.43, CON-211)', () => {
    it('is one that holds its workspace and a port main relays to it', async () => {
      const { service, window, relays } = setUp();
      expect(service.isOpenIn(window(), 'session-1')).toBe(false);
      await service.openPort(window(), 'session-1', 'ask-1');
      expect(service.isOpenIn(window(), 'session-1')).toBe(true);
      // Another window, one that moved to another workspace, another session: none has it open.
      expect(service.isOpenIn(window(8), 'session-1')).toBe(false);
      expect(service.isOpenIn(window(7, 'ws-other'), 'session-1')).toBe(false);
      expect(service.isOpenIn(window(), 'session-nobody')).toBe(false);
      // Its port closing closes it.
      relays[0]?.close();
      await relays[0]?.closed;
      await Promise.resolve();
      expect(service.isOpenIn(window(), 'session-1')).toBe(false);
    });

    it('is no longer one once it left its workspace, or the session was deleted', async () => {
      const { service, window, setWorkspaces } = setUp();
      await service.openPort(window(), 'session-1', 'ask-1');
      service.detachWindow(7);
      await Promise.resolve();
      expect(service.isOpenIn(window(), 'session-1')).toBe(false);
      await service.openPort(window(), 'session-1', 'ask-2');
      expect(service.isOpenIn(window(), 'session-1')).toBe(true);
      setWorkspaces([workspace([])]);
      expect(service.isOpenIn(window(), 'session-1')).toBe(false);
    });

    it("reads a saved document of the session's thread on the host, by its id there", async () => {
      const { service, deps } = setUp();
      await expect(service.appDocument('session-1', 'thread-html-1')).resolves.toMatchObject({
        status: 'document',
      });
      expect(deps.calls.appDocument).toHaveBeenCalledWith(
        SOCKET,
        hostSessionIdOf(session()),
        'thread-html-1',
      );
      await expect(service.appDocument('session-nobody', 'thread-html-1')).resolves.toEqual({
        status: 'none',
        reason: 'There is no such session.',
      });
      expect(deps.calls.appDocument).toHaveBeenCalledTimes(1);
    });
  });
});
