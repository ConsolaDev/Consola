import { describe, expect, it } from 'vitest';
import {
  CONFIGURE,
  connectedCount,
  connectionsIntro,
  STATUS_WORDS,
  unreadWords,
} from './connectionMessages';
import type { GitHubConnection } from './connections';
import {
  CONNECTION_CATALOGUE,
  CONNECTION_PAGES,
  connectionPageOfHash,
  connectionPageOfReturn,
  gitHubStatus,
  hashOfConnectionPage,
  slackStatus,
} from './connectionsCatalogue';
import { messageForRefusal } from './refusal';
import { settingsPageIdOfHash } from './settings';
import type { SlackApp, SlackLink } from './slack';
import { SLACK_CONNECTIONS_UNAVAILABLE } from './slackMessages';

describe('a place on Connections, in the address', () => {
  it('is a service’s page after #/settings/connections/', () => {
    expect(connectionPageOfHash('#/settings/connections/github')).toBe('github');
    expect(connectionPageOfHash('#/settings/connections/slack?x=1')).toBe('slack');
    expect(connectionPageOfHash('#/settings/connections/github/more')).toBe('github');
  });

  it('is the overview for Connections alone, or a page this build does not have', () => {
    for (const hash of [
      '',
      '#/settings/connections',
      '#/settings/connections/',
      '#/settings/connections?github=connected',
      '#/settings/connections/gitlab',
      '#/settings/connections/GitHub',
      '#/settings/members/github',
      '#/connections/github',
    ]) {
      expect(connectionPageOfHash(hash)).toBeNull();
    }
  });

  it('opens Settings on Connections, whichever page it names', () => {
    expect(hashOfConnectionPage(null)).toBe('#/settings/connections');
    expect(hashOfConnectionPage('slack')).toBe('#/settings/connections/slack');
    for (const page of [null, ...CONNECTION_PAGES]) {
      const hash = hashOfConnectionPage(page);
      expect(connectionPageOfHash(hash)).toBe(page);
      expect(settingsPageIdOfHash(hash)).toBe('connections');
    }
  });
});

describe('where a Connect that came back belongs', () => {
  const sent = (over: { github?: string; choice?: string; slack?: string }) => ({
    github: over.github ?? null,
    choice: over.choice ?? null,
    slack: over.slack ?? null,
  });

  it('is GitHub’s page for what GitHub sent back, a choice included', () => {
    expect(connectionPageOfReturn(sent({ github: 'connected' }))).toBe('github');
    expect(connectionPageOfReturn(sent({ choice: 'eyJ3.c2ln' }))).toBe('github');
    expect(connectionPageOfReturn(sent({ github: 'choose', slack: 'installed' }))).toBe('github');
  });

  it('is Slack’s page for how an "Add to Slack" with no factory ended, known or not', () => {
    expect(connectionPageOfReturn(sent({ slack: 'installed' }))).toBe('slack');
    expect(connectionPageOfReturn(sent({ slack: 'nonsense' }))).toBe('slack');
  });

  it('is nowhere when nothing came back', () => {
    expect(connectionPageOfReturn(sent({}))).toBeNull();
  });
});

describe('the catalogue', () => {
  const services = CONNECTION_CATALOGUE.flatMap((group) => group.services);

  it('groups the services Consola has or has planned, by kind', () => {
    expect(CONNECTION_CATALOGUE.map((group) => group.label)).toEqual([
      'Git providers',
      'Communication',
      'Task management',
    ]);
    expect(services.map((service) => service.id)).toEqual(['github', 'slack', 'linear', 'jira']);
    for (const group of CONNECTION_CATALOGUE) expect(group.purpose).not.toBe('');
  });

  it('gives every service with a page its own, and none to those that come later', () => {
    const pages = services.flatMap((service) => (service.page === null ? [] : [service.page]));
    expect(pages).toEqual([...CONNECTION_PAGES]);
    expect(
      services.filter((service) => service.page === null).map((service) => service.id),
    ).toEqual(['linear', 'jira']);
  });

  it('offers nothing Consola cannot connect', () => {
    for (const id of ['gitlab', 'bitbucket', 'teams']) {
      expect(services.some((service) => service.id === id)).toBe(false);
    }
  });
});

const installation = (id: number): GitHubConnection => ({
  id,
  account: { id: 100 + id, login: `sprocket-${id}`, type: 'Organization' },
  connectedAt: '2026-11-27T10:00:00.000Z',
  settingsUrl: `https://github.com/organizations/sprocket/settings/installations/${id}`,
  repositories: { kind: 'listed', repositories: [] },
  workflows: 'accepted',
});

describe('GitHub’s status', () => {
  const loaded = (configured: boolean, count: number) =>
    ({
      kind: 'loaded',
      connections: {
        canManage: true,
        github: {
          configured,
          installations: Array.from({ length: count }, (_, at) => installation(at + 1)),
        },
      },
    }) as const;

  it('loads, then counts the accounts connected', () => {
    expect(gitHubStatus(null)).toEqual({ kind: 'loading' });
    expect(gitHubStatus(loaded(true, 2))).toEqual({ kind: 'connected', count: 2 });
  });

  it('is not connected with none, and not set up on a server without the app', () => {
    expect(gitHubStatus(loaded(true, 0))).toEqual({ kind: 'not-connected' });
    expect(gitHubStatus(loaded(false, 0))).toEqual({ kind: 'not-set-up' });
    // An account the workspace holds still shows, so it can be disconnected.
    expect(gitHubStatus(loaded(false, 1))).toEqual({ kind: 'connected', count: 1 });
  });

  it('says why it could not be read', () => {
    expect(gitHubStatus({ kind: 'unavailable' })).toEqual({
      kind: 'unread',
      refusal: 'unavailable',
    });
    expect(gitHubStatus({ kind: 'switched' })).toEqual({ kind: 'unread', refusal: 'switched' });
    expect(gitHubStatus({ kind: 'signed-out' })).toEqual({ kind: 'unread', refusal: 'signed-out' });
  });
});

const app: SlackApp = {
  canManage: true,
  state: 'installed',
  handle: 'code-review',
  clientId: '123.456',
  appId: 'A012',
  appSettingsUrl: 'https://api.slack.com/apps/A012',
  team: { id: 'T024BE7LD', name: 'Sprocket' },
  installedAt: '2026-11-27T10:00:00.000Z',
  nativeStatus: true,
  setup: {
    manifest: {
      display_information: {
        name: 'Code review',
        description: "The Code review factory's bot in Consola.",
        long_description: "The Code review factory's bot in Consola, at length.",
        background_color: '#111111',
      },
      features: {
        app_home: {
          home_tab_enabled: false,
          messages_tab_enabled: true,
          messages_tab_read_only_enabled: false,
          agent_tasks_enabled: false,
        },
        bot_user: { display_name: 'code-review', always_online: false },
        agent_view: {
          agent_description: "The Code review factory's bot in Consola.",
          suggested_prompts: [{ title: 'What can you do?', message: 'What can you help me with?' }],
        },
      },
      oauth_config: {
        redirect_urls: ['https://cloud.sprocket.example/api/slack/oauth/callback'],
        scopes: { bot: ['app_mentions:read'] },
      },
      settings: {
        event_subscriptions: {
          request_url: 'https://cloud.sprocket.example/api/slack/events/f-1',
          bot_events: ['app_mention'],
        },
        org_deploy_enabled: false,
        socket_mode_enabled: false,
        token_rotation_enabled: false,
      },
    },
    createAppUrl: 'https://api.slack.com/apps?new_app=1&manifest_json=%7B%7D',
    requestUrl: 'https://cloud.sprocket.example/api/slack/events/f-1',
    redirectUrl: 'https://cloud.sprocket.example/api/slack/oauth/callback',
  },
};

const link: SlackLink = {
  id: 'l-1',
  slackTeamId: 'T024BE7LD',
  slackTeamName: 'Sprocket',
  slackUserId: 'U012AB3CD',
  linkedAt: '2026-11-27T10:00:00.000Z',
};

describe('Slack’s status', () => {
  const listed = (apps: number, links: SlackLink[] = []) =>
    ({
      kind: 'listed',
      apps: Array.from({ length: apps }, (_, at) => ({
        factory: { id: `f-${at}`, name: `Factory ${at}` },
        app,
      })),
      factoryCount: apps,
      canManage: true,
      links,
    }) as const;

  it('loads, then counts the factories with an app', () => {
    expect(slackStatus(null)).toEqual({ kind: 'loading' });
    expect(slackStatus(listed(3))).toEqual({ kind: 'connected', count: 3 });
  });

  it('is not set up with no factory app, a linked account or not, or off on the server', () => {
    expect(slackStatus(listed(0))).toEqual({ kind: 'not-set-up' });
    expect(slackStatus(listed(0, [link]))).toEqual({ kind: 'not-set-up' });
    expect(slackStatus({ kind: 'not-configured' })).toEqual({ kind: 'not-set-up' });
  });

  it('says why it could not be read', () => {
    expect(slackStatus({ kind: 'unavailable' })).toEqual({
      kind: 'unread',
      refusal: 'unavailable',
    });
    expect(slackStatus({ kind: 'switched' })).toEqual({ kind: 'unread', refusal: 'switched' });
  });
});

describe('what a status says', () => {
  it('names each state in a word or two', () => {
    expect(STATUS_WORDS).toEqual({
      connected: 'Connected',
      'not-connected': 'Not connected',
      'not-set-up': 'Not set up',
      'coming-later': 'Coming later',
    });
    expect(CONFIGURE).toBe('Configure');
  });

  it('counts accounts for GitHub and factories for Slack', () => {
    expect(connectedCount('github', 1)).toBe('1 account');
    expect(connectedCount('github', 3)).toBe('3 accounts');
    expect(connectedCount('slack', 1)).toBe('1 factory');
    expect(connectedCount('slack', 2)).toBe('2 factories');
  });

  it('says which service could not be read, and why', () => {
    expect(unreadWords('github', 'unavailable')).toContain('GitHub');
    expect(unreadWords('slack', 'unavailable')).toBe(SLACK_CONNECTIONS_UNAVAILABLE);
    expect(unreadWords('slack', 'switched')).toBe(messageForRefusal({ kind: 'switched' }));
    expect(unreadWords('github', 'signed-out')).toBe(messageForRefusal({ kind: 'signed-out' }));
  });

  it('opens on the workspace by name', () => {
    expect(connectionsIntro('Sprocket')).toContain('Sprocket');
  });
});
