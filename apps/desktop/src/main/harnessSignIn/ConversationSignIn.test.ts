import { describe, expect, it, vi } from 'vitest';
import type { Harness } from '../../shared/harness';
import type { HarnessSignInState } from '../../shared/harnessSignIn';
import type { Session, Workspace } from '../../shared/workspace';
import { signature } from '../HarnessCapabilitiesCache';
import type { HarnessDriver } from '../drivers/HarnessDriver';
import { TERMINAL_SESSION_WORDS } from '../machineHost/ConversationService';
import { ConversationSignIn } from './ConversationSignIn';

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
  extraArgs: [],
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
  scopes: [],
  groups: [],
  labels: [],
  actions: [],
  sectionDefaults: {},
  sessions,
  createdAt: 1,
  updatedAt: 1,
});

const CONFIG = {
  binaryPath: '/opt/sprocket/bin/claude',
  configDir: '/Users/sprocket/.claude-personal',
  extraArgs: [],
};

function setUp(
  setup: { workspaces?: Workspace[]; harnesses?: Harness[]; terminalRunning?: boolean } = {},
) {
  const workspaces = setup.workspaces ?? [workspace([session()])];
  const harnesses = setup.harnesses ?? [harness()];
  let change: (key: string, state: HarnessSignInState) => void = () => undefined;
  const signIn = {
    start: vi.fn((): string | null => null),
    cancel: vi.fn(),
    state: vi.fn((): HarnessSignInState => ({ phase: 'waiting', runIds: ['run-1'] })),
    onChange: (listener: typeof change) => {
      change = listener;
      return () => undefined;
    },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only passed through
  const driver = { id: 'claude' } as HarnessDriver;
  const conversations = new ConversationSignIn({
    signIn,
    workspaces: () => workspaces,
    harness: (id) => harnesses.find((candidate) => candidate.id === id),
    driver: () => driver,
    terminalRunning: () => setup.terminalRunning ?? false,
  });
  return {
    conversations,
    signIn,
    driver,
    changed: (key: string, state: HarnessSignInState) => change(key, state),
  };
}

const holds = (workspaceId: string | null) => ({ workspaceId: () => workspaceId });

describe('a window signing a conversation in', () => {
  it("starts it on main's own record of the session's harness", () => {
    const { conversations, signIn, driver } = setUp();
    expect(conversations.start(holds('ws-sprocket'), 'session-1', 'run-1')).toEqual({
      status: 'started',
    });
    expect(signIn.start).toHaveBeenCalledWith(
      driver,
      expect.objectContaining({ configDir: CONFIG.configDir, binaryPath: CONFIG.binaryPath }),
      'run-1',
    );
  });

  it('says what the sign-in refuses, in its words', () => {
    const { conversations, signIn } = setUp();
    signIn.start.mockReturnValue('Consola cannot start a sign-in for this agent.');
    expect(conversations.start(holds('ws-sprocket'), 'session-1', 'run-1')).toEqual({
      status: 'refused',
      reason: 'Consola cannot start a sign-in for this agent.',
    });
  });

  it.each([
    ['no such session', {}, 'ws-sprocket', 'session-9', 'There is no such session.'],
    ['no session id at all', {}, 'ws-sprocket', { id: 'session-1' }, 'There is no such session.'],
    [
      'another workspace’s session',
      {},
      'ws-catalog',
      'session-1',
      "That session is not in this window's workspace.",
    ],
    [
      'a window with no workspace',
      {},
      null,
      'session-1',
      "That session is not in this window's workspace.",
    ],
    [
      'a terminal session',
      { workspaces: [workspace([session({ onMachineHost: undefined })])] },
      'ws-sprocket',
      'session-1',
      TERMINAL_SESSION_WORDS,
    ],
    [
      'a session whose terminal runs',
      { terminalRunning: true },
      'ws-sprocket',
      'session-1',
      TERMINAL_SESSION_WORDS,
    ],
    [
      'a harness that is gone',
      { harnesses: [] },
      'ws-sprocket',
      'session-1',
      "This session's harness is gone.",
    ],
  ])('refuses %s, and starts nothing', (_name, setup, held, sessionId, reason) => {
    const { conversations, signIn } = setUp(setup);
    expect(conversations.start(holds(held), sessionId, 'run-1')).toEqual({
      status: 'refused',
      reason,
    });
    conversations.cancel(holds(held), sessionId);
    expect(conversations.state(holds(held), sessionId)).toEqual({ phase: 'signed_out' });
    expect(signIn.start).not.toHaveBeenCalled();
    expect(signIn.cancel).not.toHaveBeenCalled();
    expect(signIn.state).not.toHaveBeenCalled();
  });

  it.each([[undefined], [''], [7], ['x'.repeat(201)]])('refuses a run named %j', (runId) => {
    const { conversations, signIn } = setUp();
    expect(conversations.start(holds('ws-sprocket'), 'session-1', runId).status).toBe('refused');
    expect(signIn.start).not.toHaveBeenCalled();
  });

  it('tells each workspace its own conversations on that harness, and no other session', () => {
    const { conversations, changed } = setUp({
      workspaces: [
        workspace([
          session(),
          session({ id: 'session-2' }),
          session({ id: 'terminal', onMachineHost: undefined }),
          session({ id: 'work', harnessId: 'work' }),
        ]),
        workspace([session({ id: 'session-3', harnessId: 'twin' })], 'ws-catalog'),
        workspace([session({ id: 'session-4', harnessId: 'work' })], 'ws-other'),
      ],
      harnesses: [
        harness(),
        // Another record of the same profile launches as the same harness.
        harness({ id: 'twin', name: 'Twin' }),
        harness({ id: 'work', configDir: '/Users/sprocket/.claude-work' }),
      ],
    });
    const told: unknown[] = [];
    conversations.onChange((...args) => told.push(args));
    const state: HarnessSignInState = { phase: 'waiting', runIds: ['run-1'] };
    changed(signature('claude', CONFIG), state);
    expect(told).toEqual([
      ['ws-sprocket', ['session-1', 'session-2'], state],
      ['ws-catalog', ['session-3'], state],
    ]);
  });
});
