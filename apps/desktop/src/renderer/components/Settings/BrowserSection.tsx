import * as Collapsible from '@radix-ui/react-collapsible';
import { ChevronRight } from 'lucide-react';
import { BrowserViewportOption } from './BrowserViewportOption';
import { BrowserProfilesOption } from './BrowserProfilesOption';
import { AutoShowBrowserOption } from './AutoShowBrowserOption';
import { AgentBrowserAccessOption } from './AgentBrowserAccessOption';
import { BrowserAppearanceOption } from './BrowserAppearanceOption';
import { BrowserZoomOption } from './BrowserZoomOption';
import { LinkTargetOption } from './LinkTargetOption';
import { SearchEngineOption } from './SearchEngineOption';
import './styles.css';

/**
 * Settings › Browser, laid out as t3code's Browser settings are: who may use the browser, how
 * browsing works, then what a new tab starts with, folded under Advanced (closed as the page
 * opens, as the workspace's Advanced in its Sessions page is). Each row is a component of its own
 * beside this one, and each holds a preference main keeps for every window. The workspace's own
 * Browser page (`WorkspaceSettings/BrowserSettingsPanel.tsx`) holds what is the workspace's.
 */
export function BrowserSection() {
  return (
    <div className="settings-modal-section">
      <h2 className="settings-modal-section-title">Browser</h2>

      <h3 className="settings-modal-group-title">Agent access</h3>
      <AgentBrowserAccessOption />

      <h3 className="settings-modal-group-title">Browsing</h3>
      <BrowserProfilesOption />
      <LinkTargetOption />
      <AutoShowBrowserOption />
      <SearchEngineOption />

      <Collapsible.Root className="settings-advanced">
        <Collapsible.Trigger className="settings-advanced-trigger">
          <ChevronRight size={14} className="settings-advanced-chevron" aria-hidden />
          <span>Advanced</span>
        </Collapsible.Trigger>
        <Collapsible.Content className="settings-advanced-content">
          <BrowserViewportOption />
          <BrowserZoomOption />
          <BrowserAppearanceOption />
        </Collapsible.Content>
      </Collapsible.Root>
    </div>
  );
}
