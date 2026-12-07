import React, { Component } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Theme } from '@radix-ui/themes';
import App from '../../desktop/src/renderer/App';
import { hydrateWorkspaceStore } from '../../desktop/src/renderer/stores/workspaceStore';
import { hydrateHarnessStore } from '../../desktop/src/renderer/stores/harnessStore';
import { hydrateTerminalStatus } from '../../desktop/src/renderer/stores/terminalStore';
import { subscribeToBrowser } from '../../desktop/src/renderer/stores/browserStore';
import { useNavigationStore } from '../../desktop/src/renderer/stores/navigationStore';
import { useGitReviewStore } from '../../desktop/src/renderer/stores/gitReviewStore';
import { useGitStatusStore } from '../../desktop/src/renderer/stores/gitStatusStore';
import { useSettingsStore } from '../../desktop/src/renderer/stores/settingsStore';
import { layoutOf, useSidePanelStore } from '../../desktop/src/renderer/stores/sidePanelStore';
import { isInFront } from '../../desktop/src/renderer/sidePanel/layout';
import '@fontsource-variable/jetbrains-mono';
import '@radix-ui/themes/styles.css';
import '../../desktop/src/renderer/styles/themes/index.css';
import '../../desktop/src/renderer/styles/global.css';
import '../../desktop/src/renderer/styles/statusDots.css';
import './styles.css';

class DemoBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="demo-error">
        <h1>Let’s start fresh.</h1>
        <p>The demo hit an unexpected state.</p>
        <button type="button" onClick={() => location.reload()}>
          Reset demo
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}
function Root() {
  const theme = useSettingsStore((state) => state.resolvedTheme);
  const [notice, setNotice] = React.useState('');
  React.useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const show = (event: Event) => {
      setNotice((event as CustomEvent<string>).detail);
      clearTimeout(timeout);
      timeout = setTimeout(() => setNotice(''), 6500);
    };
    document.addEventListener('demo:notice', show);
    return () => {
      document.removeEventListener('demo:notice', show);
      clearTimeout(timeout);
    };
  }, []);
  return (
    <Theme appearance={theme} accentColor="cyan" grayColor="slate">
      <DemoBoundary>
        <App />
      </DemoBoundary>
      {notice && (
        <div className="demo-notice" role="status">
          {notice}
          <button type="button" aria-label="Dismiss demo notice" onClick={() => setNotice('')}>
            ×
          </button>
        </div>
      )}
    </Theme>
  );
}
async function openChanges() {
  await useNavigationStore.getState().setActiveWorkspace('acme');
  useNavigationStore.getState().setActiveSession('retry');
  useSidePanelStore.getState().openKind('retry', 'changes');
  await useGitStatusStore.getState().refresh('/demo/acme/platform');
}
/** The sample agent changed files in a session's folder: its Changes tab shows them. */
async function showChanges(event: Event): Promise<void> {
  const { cwd, sessionId } = (event as CustomEvent<{ cwd: string; sessionId: string | null }>)
    .detail;
  await useGitStatusStore.getState().refresh(cwd);
  if (sessionId !== null) useSidePanelStore.getState().openKind(sessionId, 'changes');
}
document.addEventListener('demo:changes', (event) => void showChanges(event));
async function runDemoCommand(event: MessageEvent): Promise<void> {
  const data = event.data as { type?: unknown; command?: unknown } | null;
  if (
    event.origin !== location.origin ||
    event.source !== window.parent ||
    data?.type !== 'consola:demo-command'
  ) {
    return;
  }
  if (data.command === 'home') {
    await useNavigationStore.getState().setActiveWorkspace('acme');
    useNavigationStore.getState().setActiveSession('onboarding');
    useSidePanelStore.getState().setVisible('onboarding', false);
  }
  if (data.command === 'personal') {
    await useNavigationStore.getState().setActiveWorkspace('personal');
  }
  if (data.command === 'inbox') {
    await useNavigationStore.getState().setActiveWorkspace('acme');
    useNavigationStore.getState().openInbox();
  }
  if (data.command === 'changes') await openChanges();
  if (data.command === 'reset') location.reload();
}
window.addEventListener('message', (event) => void runDemoCommand(event));
// As the desktop's own bootstrap does: the browser panel shows only what is
// pushed, so the subscription comes before anything can open a tab.
subscribeToBrowser();
await Promise.all([hydrateWorkspaceStore(), hydrateHarnessStore(), hydrateTerminalStatus()]);
useGitReviewStore.setState({ isSidebarCollapsed: true });
useNavigationStore.setState({
  sidebarWidth: 220,
  isSidebarHidden: false,
});
createRoot(document.getElementById('root')!).render(<Root />);
// Keep the website shortcuts in sync even when visitors navigate inside the app.
function reportView() {
  const navigation = useNavigationStore.getState();
  const view =
    navigation.activeWorkspaceId === 'personal'
      ? 'personal'
      : navigation.activeWorkspaceId !== 'acme'
        ? null
        : navigation.overlay === 'inbox'
          ? 'inbox'
          : navigation.activeSessionId &&
              isInFront(
                layoutOf(useSidePanelStore.getState(), navigation.activeSessionId),
                'changes',
              )
            ? 'changes'
            : 'home';
  window.parent.postMessage({ type: 'consola:demo-view', view }, location.origin);
}
useNavigationStore.subscribe(reportView);
useSidePanelStore.subscribe(reportView);
reportView();
window.parent.postMessage({ type: 'consola:demo-ready' }, location.origin);
