import { BrowserAppearanceOption } from './BrowserAppearanceOption';
import { BrowserZoomOption } from './BrowserZoomOption';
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
      {/* Browser profiles */}
      <LinkTargetOption />
      {/* Auto-show floating preview */}
      {/* Search engine */}

      <h3 className="settings-modal-group-title">Advanced</h3>
      {/* Default browser viewport */}
      <BrowserZoomOption />
      <BrowserAppearanceOption />
    </div>
  );
}
