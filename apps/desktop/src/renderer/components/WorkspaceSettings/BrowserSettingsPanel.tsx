import { useState } from 'react';
import { Check } from 'lucide-react';
import type { BrowserAgentAccessOverride } from '../../../shared/browser';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import type { Workspace } from '../../stores/workspaceStore';
import { ClearBrowsingDataDialog } from '../Browser/ClearBrowsingDataDialog';

/** The workspace's answer: the app's setting (no answer of its own), on, or off. */
type AccessChoice = 'app' | BrowserAgentAccessOverride;

const CHOICES: ReadonlyArray<{ choice: AccessChoice; label: string }> = [
  { choice: 'app', label: 'Inherit' },
  { choice: 'on', label: 'On' },
  { choice: 'off', label: 'Off' },
];

function hintFor(choice: AccessChoice, appAllows: boolean): string {
  if (choice === 'on') return "Agents may use this workspace's browser, whatever the app says.";
  if (choice === 'off') return "Agents never use this workspace's browser.";
  return `Use Agent browser access in Settings → Browser, which is ${appAllows ? 'on' : 'off'}.`;
}

/**
 * The workspace's in-app browser: whether its agents may use it (the app's
 * setting, `Preferences.agentBrowserAccess`, unless the workspace answers on
 * or off itself, as t3code's projects override its own), and its logins,
 * which live in a partition of their own, shared by the workspace's sessions
 * and by nothing else.
 */
export function BrowserSettingsPanel({ workspace }: { workspace: Workspace }) {
  const updateWorkspace = useWorkspaceStore((state) => state.updateWorkspace);
  const appAllows = usePreferencesStore((state) => state.agentBrowserAccess);
  const [confirming, setConfirming] = useState(false);
  const current: AccessChoice = workspace.browserAgentAccess ?? 'app';

  // Inherit removes the field, so the workspace follows the app again.
  const choose = (choice: AccessChoice) => {
    if (choice === current) return;
    void updateWorkspace(workspace.id, {
      browserAgentAccess: choice === 'app' ? undefined : choice,
    });
  };

  return (
    <section className="ws-panel">
      <div className="ws-panel-header">
        <h3 className="ws-panel-title">Browser</h3>
      </div>
      {/* A session's tools are given as its agent starts, so turning access on reaches it at its next start. */}
      <p className="ws-panel-hint">
        A session's agent can open, read and use pages in its own session's tabs. It never takes
        your keyboard. Read-only sessions never can. Turning access off stops agents at once;
        turning it on reaches a session the next time it starts.
      </p>
      <div className="ws-choice-list" role="radiogroup" aria-label="Agent browser access">
        {CHOICES.map(({ choice, label }) => (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={current === choice}
            className={`ws-choice-row ${current === choice ? 'selected' : ''}`}
            onClick={() => choose(choice)}
          >
            <span className="ws-choice-name">
              {label}
              <span className="ws-choice-hint">{hintFor(choice, appAllows)}</span>
            </span>
            {current === choice && <Check size={14} />}
          </button>
        ))}
      </div>
      <div className="ws-danger-row">
        <p className="ws-panel-hint">
          Sites you sign in to are remembered for this workspace only, by each browser profile
          apart: its sessions share them, no other workspace sees them, and neither does Consola.
          Clearing removes the cookies, site storage and cache of every profile, the visited pages
          and the approved certificates.
        </p>
        <button
          type="button"
          className="dialog-button-secondary"
          onClick={() => setConfirming(true)}
        >
          Clear browsing data…
        </button>
      </div>
      <ClearBrowsingDataDialog open={confirming} onOpenChange={setConfirming} />
    </section>
  );
}
