import { BrowserViewportOption } from './BrowserViewportOption';
import { BrowserProfilesOption } from './BrowserProfilesOption';
import { AutoShowBrowserOption } from './AutoShowBrowserOption';
import { LinkTargetOption } from './LinkTargetOption';
import './styles.css';

/**
 * Settings › Browser, laid out as t3code's Browser settings are: who may use the browser, how
 * browsing works, then what a new tab starts with. Each row is a component of its own beside this
 * one, and each holds a preference main keeps for every window. The workspace's own Browser page
 * (`WorkspaceSettings/BrowserSettingsPanel.tsx`) holds what is the workspace's.
 */
export function BrowserSection() {
  return (
    <div className="settings-modal-section">
      <h2 className="settings-modal-section-title">Browser</h2>

      <h3 className="settings-modal-group-title">Agent access</h3>
      {/* Agent browser access */}

      <h3 className="settings-modal-group-title">Browsing</h3>
      <BrowserProfilesOption />
      <LinkTargetOption />
      <AutoShowBrowserOption />
      {/* Search engine */}

      <h3 className="settings-modal-group-title">Advanced</h3>
      <BrowserViewportOption />
      {/* Default browser zoom */}
      {/* Default browser appearance */}
    </div>
  );
}
