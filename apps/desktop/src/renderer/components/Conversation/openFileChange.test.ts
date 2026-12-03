import { beforeEach, describe, expect, it, vi } from 'vitest';

// The stores below reach main through bridges that read `window` at load, and the side panel's
// store writes localStorage: mocked, as in sidePanelActions.test.ts.
vi.mock('../../services/windowBridge', () => ({
  windowBridge: {
    context: { workspaceId: null, activeSessionId: null, overlay: null },
    activateWorkspace: vi.fn(),
    openWindow: vi.fn(),
    setView: vi.fn(),
    onWorkspaceChanged: vi.fn(() => () => {}),
    onActivateSession: vi.fn(() => () => {}),
    onShowAutomations: vi.fn(() => () => {}),
  },
}));
const getStatus = vi.hoisted(() => vi.fn());
vi.mock('../../services/gitBridge', () => ({ gitBridge: { getStatus, getCheckout: vi.fn() } }));
vi.hoisted(() => {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  (globalThis as { document?: unknown }).document = { activeElement: null };
});

import { createSessionRecord, createWorkspaceRecord } from '../../../shared/workspace';
import { isInFront } from '../../sidePanel/layout';
import { useCheckoutStore } from '../../stores/checkoutStore';
import { useGitReviewStore } from '../../stores/gitReviewStore';
import { useGitStatusStore } from '../../stores/gitStatusStore';
import { useNavigationStore } from '../../stores/navigationStore';
import { useSidePanelStore } from '../../stores/sidePanelStore';
import { useToastStore } from '../../stores/toastStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import {
  NO_CHANGE_TO_SHOW,
  NOT_IN_THE_FOLDER,
  openFileInChanges,
  pathInCheckout,
} from './openFileChange';

const ROOT = '/repos/catalog-portal';

describe('where an edited file is in the checkout', () => {
  it('reads an absolute path under the folder, and a relative one from it', () => {
    expect(pathInCheckout(`${ROOT}/src/app.ts`, [ROOT])).toBe('src/app.ts');
    expect(pathInCheckout(`${ROOT}//src/./lib/../app.ts`, [`${ROOT}/`])).toBe('src/app.ts');
    expect(pathInCheckout('src/app.ts', [ROOT])).toBe('src/app.ts');
    expect(pathInCheckout('./src/app.ts', [ROOT])).toBe('src/app.ts');
    expect(pathInCheckout('app/[slug]/pàge one.tsx', [ROOT])).toBe('app/[slug]/pàge one.tsx');
  });

  it('knows the folder by the name git has for it too', () => {
    const real = '/private/repos/catalog-portal';
    expect(pathInCheckout(`${real}/src/app.ts`, [ROOT])).toBeNull();
    expect(pathInCheckout(`${real}/src/app.ts`, [ROOT, real])).toBe('src/app.ts');
  });

  it('refuses a path outside it, the folder itself, and one that climbs out', () => {
    for (const path of [
      '/etc/passwd',
      '/repos/catalog-portal-secrets/key.pem',
      `${ROOT}/../other/app.ts`,
      '../other/app.ts',
      'src/../../other/app.ts',
      ROOT,
      `${ROOT}/`,
      '/',
      '.',
      '',
      'src/app.ts\0.png',
    ]) {
      expect(pathInCheckout(path, [ROOT]), path).toBeNull();
    }
    expect(pathInCheckout('/src/app.ts', [''])).toBeNull();
  });
});

describe('an edited file shown in Changes', () => {
  const workspace = createWorkspaceRecord('catalog-portal', ROOT, true);
  const session = {
    ...createSessionRecord({
      name: 'Paginate the catalog search',
      workspaceId: workspace.id,
      instanceId: 'i1',
      harnessId: 'default',
      scopeId: workspace.scopes[0].id,
    }),
    onMachineHost: true as const,
  };
  const other = { ...session, id: 'session-other', instanceId: 'i2' };
  const changed = (...files: string[]) => ({
    files: files.map((path) => ({ path, status: 'modified' as const })),
    stats: { modifiedCount: files.length, addedLines: 0, removedLines: 0 },
    isGitRepo: true,
    branch: 'main',
  });
  const open = (path: string) => openFileInChanges({ sessionId: session.id, root: ROOT, path });
  const said = () => useToastStore.getState().toasts.map((toast) => toast.message);
  const changesShown = () => isInFront(useSidePanelStore.getState().layout, 'changes');
  const scrolledTo = () => useGitReviewStore.getState().scrollToFile;

  beforeEach(() => {
    useSidePanelStore.setState({
      layout: useSidePanelStore.getInitialState().layout,
      focusRequest: null,
    });
    useGitReviewStore.getState().reset();
    useGitStatusStore.getState().clear();
    useToastStore.setState({ toasts: [] });
    useCheckoutStore.setState({ byPath: {} });
    useWorkspaceStore.setState({
      workspaces: [{ ...workspace, sessions: [session, other] }],
    });
    useNavigationStore.setState({
      activeWorkspaceId: workspace.id,
      activeSessionId: session.id,
      overlay: null,
    });
    getStatus.mockReset();
    getStatus.mockResolvedValue(changed('src/app.ts', 'README.md'));
  });

  it('opens the tab on the file git lists as changed', async () => {
    await open(`${ROOT}/src/app.ts`);
    expect(changesShown()).toBe(true);
    expect(scrolledTo()).toBe('src/app.ts');
    expect(useGitReviewStore.getState().expandedFiles.has('src/app.ts')).toBe(true);
    expect(said()).toEqual([]);
    expect(getStatus).toHaveBeenCalledWith(ROOT);
  });

  it('says why and opens nothing for a file outside the checkout, without asking git', async () => {
    await open('/etc/passwd');
    await open('../elsewhere/app.ts');
    expect(said()).toEqual([NOT_IN_THE_FOLDER, NOT_IN_THE_FOLDER]);
    expect(changesShown()).toBe(false);
    expect(scrolledTo()).toBeNull();
    expect(getStatus).not.toHaveBeenCalled();
  });

  it('says so and opens nothing for a file with no change in git', async () => {
    await open(`${ROOT}/src/committed.ts`);
    expect(said()).toEqual([NO_CHANGE_TO_SHOW]);
    expect(changesShown()).toBe(false);
    expect(scrolledTo()).toBeNull();
  });

  it('opens nothing where git could not be read, or is not there', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    getStatus.mockRejectedValueOnce(new Error('git failed'));
    await open('src/app.ts');
    getStatus.mockResolvedValueOnce({ ...changed('src/app.ts'), isGitRepo: false });
    await open('src/app.ts');
    expect(said()).toEqual([NO_CHANGE_TO_SHOW, NO_CHANGE_TO_SHOW]);
    expect(changesShown()).toBe(false);
    quiet.mockRestore();
  });

  it('opens nothing once the person moved to another session, or opened something over it', async () => {
    const leaving = open('src/app.ts');
    useNavigationStore.setState({ activeSessionId: other.id });
    await leaving;
    useNavigationStore.setState({ activeSessionId: session.id });
    const covered = open('src/app.ts');
    useNavigationStore.setState({ overlay: 'inbox' });
    await covered;
    expect(changesShown()).toBe(false);
    expect(scrolledTo()).toBeNull();
    expect(said()).toEqual([]);
  });

  it('shows the file pressed last, when two presses overlap', async () => {
    const first = open('src/app.ts');
    const second = open('README.md');
    await Promise.all([first, second]);
    expect(scrolledTo()).toBe('README.md');
    expect(useGitReviewStore.getState().expandedFiles.has('src/app.ts')).toBe(false);
  });
});
