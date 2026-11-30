import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSession } from './helpers/agentWorkspace';
import { createProfileDir, launchElectron, removeProfile } from './helpers/electron';

/**
 * A window reaches a session's conversation on the machine host only through main (42.37,
 * CON-205), in the real app: main starts the host (here the stand-in
 * `tests/fixtures/machine-host.cjs`, on Electron's own Node), builds the open from its own
 * records, and posts the port to the asking main frame, whose preload hands it to the page by
 * `window.postMessage`. Frames cross both ways; a session with a terminal is refused, a
 * conductor and an interactive session that ran in a terminal before there was a host alike
 * (CON-204); Quit stops the host. The conversation itself, on the real host and `conversation-client`, is
 * `src/main/machineHost/machineConversation.test.ts`.
 */

const STAND_IN = path.resolve(__dirname, '../fixtures/machine-host.cjs');

/** A `claude` that says its version, and otherwise idles as an agent at its prompt. */
const STUB = [
  '#!/bin/sh',
  '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
  String.raw`printf "Agent ready\n"`,
  'exec sleep 300',
  '',
].join('\n');

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Asks main for a session's port as the renderer's bridge takes it: only the window's own message,
 * of the preload's type, under the ask's id. A Ping crosses to the host and its Pong back; a
 * request reaches it.
 */
const exchange = (page: Page, sessionId: string) =>
  page.evaluate(async (sessionId) => {
    const requestId = crypto.randomUUID();
    const arrived = new Promise<MessagePort>((resolve) => {
      window.addEventListener('message', (event) => {
        const data = event.data as { type?: string; requestId?: string } | null;
        if (
          event.source === window &&
          data?.type === 'consola:conversation-port' &&
          data.requestId === requestId &&
          event.ports[0]
        ) {
          resolve(event.ports[0]);
        }
      });
    });
    const asked = await window.conversationAPI.openPort(sessionId, requestId);
    if (asked.status !== 'port') return { asked };
    const port = await arrived;
    const answered = new Promise<unknown>((resolve) => {
      port.onmessage = (event) => resolve(event.data);
    });
    port.postMessage(JSON.stringify({ _tag: 'Ping' }));
    const answer = await answered;
    port.postMessage(JSON.stringify({ _tag: 'Request', id: '1', tag: 'sprocket.catalog' }));
    return { asked, answer };
  }, sessionId);

test('a window reaches its session on the machine host through a port main relays', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-machine-host-'));
  const userDataDir = createProfileDir();
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, STUB, { mode: 0o755 });
  const { app, page } = await launchElectron({
    userDataDir,
    env: { CONSOLA_TEST_MACHINE_HOST: STAND_IN },
  });
  try {
    const made = await page.evaluate(
      async ({ root, stub }) => {
        await window.harnessStateAPI.addHarness({
          id: 'machine-stub',
          driverId: 'claude',
          name: 'Stub',
          binaryPath: stub,
          accentColor: '#555555',
        });
        const workspace = await window.workspaceAPI.createWorkspace(
          'Sprocket',
          root,
          false,
          'machine-stub',
        );
        const create = (name: string, index: number, kind: 'interactive' | 'conductor') =>
          window.workspaceAPI.createSession(workspace.id, {
            name,
            nameIsUserSet: true,
            workspaceId: workspace.id,
            instanceId: `machine-host-${index}`,
            harnessId: 'machine-stub',
            scopeId: workspace.scopes[0].id,
            kind,
          });
        const conversation = await create('Catalog conversation', 0, 'interactive');
        // A conductor is a terminal session, which main never makes a conversation (42.39).
        const terminal = await create('Catalog terminal', 1, 'conductor');
        return {
          conversation: {
            id: conversation!.id,
            hostId: conversation!.claudeSessionId,
            onMachineHost: conversation!.onMachineHost,
          },
          terminal: {
            id: terminal!.id,
            name: 'Catalog terminal',
            onMachineHost: terminal!.onMachineHost,
          },
        };
      },
      { root, stub },
    );
    expect(made.conversation.onMachineHost).toBe(true);
    expect(made.terminal.onMachineHost).toBeUndefined();
    // The window holds the workspace; neither session's pane is mounted yet.
    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();

    await expect(exchange(page, made.conversation.id)).resolves.toEqual({
      asked: { status: 'port' },
      answer: JSON.stringify({ _tag: 'Pong' }),
    });

    // Main built the open from its own records: the harness record whole, the session's folder.
    const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
    const stateDir = path.join(userData, 'machine-host');
    const lines = (file: string) =>
      fs
        .readFileSync(path.join(stateDir, file), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as unknown);
    expect(lines('opens.jsonl')).toEqual([
      expect.objectContaining({
        sessionId: made.conversation.hostId,
        cwd: root,
        harness: expect.objectContaining({
          id: 'machine-stub',
          driverId: 'claude',
          binaryPath: stub,
        }),
      }),
    ]);
    const windowFrame = JSON.stringify({ _tag: 'Request', id: '1', tag: 'sprocket.catalog' });
    const frames = () =>
      (fs.existsSync(path.join(stateDir, 'frames.jsonl')) ? lines('frames.jsonl') : []) as Array<{
        session: string;
        frame: string;
      }>;
    await expect
      .poll(() => frames().filter((entry) => entry.frame === windowFrame))
      .toEqual([{ session: made.conversation.hostId, frame: windowFrame }]);
    // Main follows the open conversation itself too, on a socket of its own to the same session
    // (42.38): it only subscribes, and asks the host to do nothing.
    await expect
      .poll(() => frames().some((entry) => entry.frame.includes('subscribeServerConfig')))
      .toBe(true);
    for (const entry of frames()) {
      expect(entry.session).toBe(made.conversation.hostId);
      if (entry.frame === windowFrame) continue;
      // Requests only to read; the rest is the RPC protocol's own (an interrupt, an ack).
      const frame = JSON.parse(entry.frame) as { _tag?: string; tag?: string };
      if (frame._tag !== 'Request') continue;
      expect(frame.tag).toMatch(
        /^(subscribeServerConfig|orchestration\.subscribeThread|server\.probe)$/,
      );
    }

    // A terminal session, whose pane runs its terminal, is never opened on the host (CON-204).
    await openSession(app, page, 'Sprocket', made.terminal);
    await expect(exchange(page, made.terminal.id)).resolves.toEqual({
      asked: { status: 'refused', reason: 'A conductor runs in a terminal.' },
    });
    expect(lines('opens.jsonl')).toHaveLength(1);

    // Quit stops the host.
    const pid = Number(fs.readFileSync(path.join(stateDir, 'pid'), 'utf8'));
    expect(alive(pid)).toBe(true);
    await app.close();
    await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an interactive session that ran in a terminal before there was a host stays one (CON-204)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-machine-host-'));
  const userDataDir = createProfileDir();
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, STUB, { mode: 0o755 });
  try {
    // First, a run with no machine host: a new interactive session is a terminal, and runs in it.
    const before = await launchElectron({ userDataDir });
    const made = await before.page.evaluate(
      async ({ root, stub }) => {
        await window.harnessStateAPI.addHarness({
          id: 'machine-stub',
          driverId: 'claude',
          name: 'Stub',
          binaryPath: stub,
          accentColor: '#555555',
        });
        const workspace = await window.workspaceAPI.createWorkspace(
          'Sprocket',
          root,
          false,
          'machine-stub',
        );
        const session = await window.workspaceAPI.createSession(workspace.id, {
          name: 'Catalog terminal',
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: 'machine-host-earlier',
          harnessId: 'machine-stub',
          scopeId: workspace.scopes[0].id,
          kind: 'interactive',
        });
        return { id: session!.id, name: 'Catalog terminal', onMachineHost: session!.onMachineHost };
      },
      { root, stub },
    );
    expect(made.onMachineHost).toBeUndefined();
    await openSession(before.app, before.page, 'Sprocket', made);
    const started = () =>
      before.page.evaluate(async (sessionId) => {
        const { workspaces } = await window.workspaceAPI.getSnapshot();
        const sessions = workspaces.flatMap((workspace) => workspace.sessions);
        return sessions.find((session) => session.id === sessionId)?.hasStarted;
      }, made.id);
    await expect.poll(started).toBe(true);
    await before.app.close();

    // Then a run with a host: that session is still a terminal session, never opened there.
    const { app, page } = await launchElectron({
      userDataDir,
      env: { CONSOLA_TEST_MACHINE_HOST: STAND_IN },
    });
    try {
      await page
        .getByRole('navigation', { name: 'Workspaces', exact: true })
        .getByRole('button', { name: /Sprocket/ })
        .click();
      await expect(exchange(page, made.id)).resolves.toEqual({
        asked: {
          status: 'refused',
          reason: 'This session runs in a terminal, and stays one until it is closed.',
        },
      });
      const userData = await app.evaluate(({ app: electronApp }) =>
        electronApp.getPath('userData'),
      );
      expect(fs.existsSync(path.join(userData, 'machine-host', 'opens.jsonl'))).toBe(false);
    } finally {
      await app.close().catch(() => undefined);
    }
  } finally {
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
