import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FactoriesState, Factory } from '../domain/factories';
import { FACTORY_GONE, messageForFactoriesState } from '../domain/factoryMessages';
import { messageForSlackResult } from '../domain/slackMessages';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { FactorySettingsDialog } from './FactorySettingsDialog';
import { FACTORY_SETTINGS_GROUPS, FACTORY_SETTINGS_PAGES } from './factorySettingsPages';

const teamGeneral: Team = {
  id: 't-1',
  name: 'General',
  first: true,
  memberIds: ['p-ada'],
  invitationIds: [],
};

const workspace: MyWorkspace = {
  id: 'w-1',
  name: 'Consola',
  slug: 'consola',
  region: 'eu',
  role: 'owner',
  icon: null,
  canManage: true,
};

const releases: Factory = {
  id: 'f-1',
  name: 'Releases',
  alias: 'releases',
  teamId: 't-1',
  source: { kind: 'stored' },
  latestVersion: 1,
  updatedAt: '2026-11-22T10:00:00.000Z',
  starredAt: null,
};

const listedState: FactoriesState = {
  kind: 'listed',
  factories: [releases],
  teams: [teamGeneral],
};

function stubWindow(href: string) {
  const replaceState = vi.fn();
  vi.stubGlobal('window', {
    location: {
      href,
      hash: new URL(href).hash,
      origin: new URL(href).origin,
      assign: vi.fn(),
      replace: vi.fn(),
    },
    history: { replaceState },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  return { replaceState };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('factorySettingsPages registry', () => {
  it('registers only the existing factory settings groups and subsections in order', () => {
    expect(FACTORY_SETTINGS_GROUPS).toEqual(['factory', 'connections']);
    expect(FACTORY_SETTINGS_PAGES.map(({ id, label, group }) => ({ id, label, group }))).toEqual([
      { id: 'general', label: 'General', group: 'factory' },
      { id: 'mcps', label: 'MCP servers', group: 'connections' },
      { id: 'slack', label: 'Slack', group: 'connections' },
    ]);
  });
});

describe('FactorySettingsDialog', () => {
  it('renders the dialog shell, factory identity, grouped nav, and defaults to General', () => {
    stubWindow('http://localhost:5175/#/factories/f-1/settings');
    const html = renderToStaticMarkup(
      <FactorySettingsDialog
        factoryId="f-1"
        state={listedState}
        workspace={workspace}
        onChanged={async () => {}}
        onClose={() => {}}
      />,
    );

    expect(html).toContain('<dialog class="settings-dialog" aria-label="Releases settings">');
    expect(html).toContain('aria-label="Factory settings pages"');
    expect(html).toContain('aria-label="Close factory settings"');
    expect(html).toContain('Releases');
    expect(html).toContain('releases · General');

    // Grouped nav links point at each subsection and mark General current.
    expect(html).toContain('href="#/factories/f-1/settings/general" aria-current="page"');
    expect(html).toContain('href="#/factories/f-1/settings/mcps"');
    expect(html).toContain('href="#/factories/f-1/settings/slack"');

    // Only General is mounted in the body.
    expect(html).toContain('class="settings-section-title">General</h2>');
    expect(html).not.toContain('Loading the MCP servers');
    expect(html).not.toContain('Loading the Slack app');
  });

  it('mounts only the MCP servers subsection when section is mcps', () => {
    stubWindow('http://localhost:5175/#/factories/f-1/settings/mcps');
    const html = renderToStaticMarkup(
      <FactorySettingsDialog
        factoryId="f-1"
        section="mcps"
        state={listedState}
        workspace={workspace}
        onChanged={async () => {}}
        onClose={() => {}}
      />,
    );

    expect(html).toContain('href="#/factories/f-1/settings/mcps" aria-current="page"');
    expect(html).toContain('class="settings-section-title">MCP servers</h2>');
    expect(html).toContain('Loading the MCP servers');
    expect(html).not.toContain('class="settings-section-title">General</h2>');
    expect(html).not.toContain('Loading the Slack app');
  });

  it('mounts only the Slack subsection when section is slack', () => {
    stubWindow('http://localhost:5175/#/factories/f-1/settings/slack');
    const html = renderToStaticMarkup(
      <FactorySettingsDialog
        factoryId="f-1"
        section="slack"
        state={listedState}
        workspace={workspace}
        onChanged={async () => {}}
        onClose={() => {}}
      />,
    );

    expect(html).toContain('href="#/factories/f-1/settings/slack" aria-current="page"');
    expect(html).toContain('class="settings-section-title factory-slack-heading">Slack</h2>');
    expect(html).toContain('Loading the Slack app');
    expect(html).not.toContain('class="settings-section-title">General</h2>');
    expect(html).not.toContain('Loading the MCP servers');
  });

  it('opens straight onto Slack when returning from Slack OAuth without a subsection', () => {
    const { replaceState } = stubWindow(
      'http://localhost:5175/?slack=installed#/factories/f-1/settings',
    );
    const html = renderToStaticMarkup(
      <FactorySettingsDialog
        factoryId="f-1"
        state={listedState}
        workspace={workspace}
        onChanged={async () => {}}
        onClose={() => {}}
      />,
    );

    expect(html).toContain('href="#/factories/f-1/settings/slack" aria-current="page"');
    expect(html).toContain('class="settings-section-title factory-slack-heading">Slack</h2>');
    expect(html).toContain(messageForSlackResult('installed'));
    expect(replaceState).toHaveBeenCalledWith(null, '', '/#/factories/f-1/settings');
  });

  it('renders loading, error, and missing-factory states inside the modal body', () => {
    stubWindow('http://localhost:5175/#/factories/f-1/settings');

    const loadingHtml = renderToStaticMarkup(
      <FactorySettingsDialog
        factoryId="f-1"
        state={null}
        workspace={workspace}
        onChanged={async () => {}}
        onClose={() => {}}
      />,
    );
    expect(loadingHtml).toContain('aria-label="Factory settings"');
    expect(loadingHtml).toContain('Loading the factory');

    const unavailable: FactoriesState = { kind: 'unavailable' };
    const unavailableHtml = renderToStaticMarkup(
      <FactorySettingsDialog
        factoryId="f-1"
        state={unavailable}
        workspace={workspace}
        onChanged={async () => {}}
        onClose={() => {}}
      />,
    );
    expect(unavailableHtml).toContain(messageForFactoriesState(unavailable));
    expect(unavailableHtml).toContain('Try again');

    const switched: FactoriesState = { kind: 'switched' };
    const switchedHtml = renderToStaticMarkup(
      <FactorySettingsDialog
        factoryId="f-1"
        state={switched}
        workspace={workspace}
        onChanged={async () => {}}
        onClose={() => {}}
      />,
    );
    expect(switchedHtml).toContain(messageForFactoriesState(switched));
    expect(switchedHtml).not.toContain('Try again');

    const missingHtml = renderToStaticMarkup(
      <FactorySettingsDialog
        factoryId="f-missing"
        state={listedState}
        workspace={workspace}
        onChanged={async () => {}}
        onClose={() => {}}
      />,
    );
    expect(missingHtml).toContain(FACTORY_GONE);
  });
});
