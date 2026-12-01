import { describe, expect, it } from 'vitest';
import {
  hasNativeStatus,
  SLACK_AGENT_DESCRIPTION_MAX,
  SLACK_APP_BACKGROUND_COLOR,
  SLACK_APP_DESCRIPTION_MAX,
  SLACK_APP_LONG_DESCRIPTION_MAX,
  SLACK_APP_LONG_DESCRIPTION_MIN,
  SLACK_BOT_EVENTS,
  SLACK_BOT_SCOPES,
  SLACK_SUGGESTED_PROMPTS,
  SLACK_SUGGESTED_PROMPTS_MAX,
  slackAgentDescription,
  slackAppDescription,
  slackAppLongDescription,
  slackAuthorizeUrl,
  slackManifest,
} from './slack.js';

const length = (text: string) => [...text].length;

describe("Slack's own working status", () => {
  it('is shown only by an app Slack granted `assistant:write`', () => {
    expect(hasNativeStatus({ scopes: ['chat:write', 'assistant:write'] })).toBe(true);
    expect(hasNativeStatus({ scopes: ['chat:write'] })).toBe(false);
    // Added before Consola kept its scopes, or not added at all.
    expect(hasNativeStatus({ scopes: null })).toBe(false);
    expect(hasNativeStatus(null)).toBe(false);
  });

  it('is asked for by the manifest, which declares the app an agent, and by Add to Slack', () => {
    const manifest = slackManifest({ id: 'f1', name: 'Code review' }, 'https://tunnel.test');
    expect(manifest.features.agent_view).toEqual({
      agent_description:
        "The Code review factory's bot in Consola. Mention it or message it with a request, and reply in its thread to carry on.",
      suggested_prompts: [
        {
          title: 'What can you do?',
          message: 'What can you help me with, and how should I ask?',
        },
      ],
    });
    expect(SLACK_BOT_SCOPES).toContain('assistant:write');
    const asked = new URL(
      slackAuthorizeUrl({ clientId: '1.2', redirectUri: 'https://x/cb', state: 's' }),
    );
    expect(asked.searchParams.get('scope')?.split(',')).toContain('assistant:write');
  });

  it("describes the agent in Slack's length at most", () => {
    expect([...slackAgentDescription('x'.repeat(400))].length).toBeLessThanOrEqual(
      SLACK_AGENT_DESCRIPTION_MAX,
    );
    expect(slackAgentDescription('  ')).toMatch(/^This factory's bot in Consola\./);
  });
});

describe("The app's manifest", () => {
  const LONG_NAME = 'Code review and release notes for the whole platform team, every repository';

  it('describes the app in one sentence, in Slack’s length, the sentence whole for a long name', () => {
    expect(slackAppDescription('Code review')).toBe(
      "The Code review factory's bot in Consola. Mention it or message it with a request: it works in a sandbox and answers in the thread.",
    );
    for (const name of [LONG_NAME, 'x'.repeat(400), '🏭'.repeat(60)]) {
      const description = slackAppDescription(name);
      expect(length(description)).toBeLessThanOrEqual(SLACK_APP_DESCRIPTION_MAX);
      expect(description).toMatch(/… factory's bot in Consola\. .* answers in the thread\.$/);
    }
    expect(slackAppDescription('  ')).toMatch(/^This factory's bot in Consola\./);
  });

  it('describes the app at length within Slack’s shortest and longest, for any name', () => {
    for (const name of ['', 'x', 'Code review', LONG_NAME, 'x'.repeat(4000)]) {
      const long = slackAppLongDescription(name);
      expect(length(long)).toBeGreaterThanOrEqual(SLACK_APP_LONG_DESCRIPTION_MIN);
      expect(length(long)).toBeLessThanOrEqual(SLACK_APP_LONG_DESCRIPTION_MAX);
    }
    const long = slackAppLongDescription('Code review');
    expect(long).toMatch(/^The Code review factory's bot in Consola\./);
    expect(long).toContain('(aside)');
    expect(long).toContain('Only people linked to Consola who can see the factory can use it.');
  });

  it('gives the app its colour, one suggested prompt within Slack’s most, and no Tasks tab', () => {
    const manifest = slackManifest({ id: 'f1', name: 'Code review' }, 'https://tunnel.test');
    expect(manifest.display_information).toEqual({
      name: 'Code review',
      description: slackAppDescription('Code review'),
      long_description: slackAppLongDescription('Code review'),
      background_color: SLACK_APP_BACKGROUND_COLOR,
    });
    expect(SLACK_APP_BACKGROUND_COLOR).toBe('#111111');
    expect(SLACK_SUGGESTED_PROMPTS.length).toBeLessThanOrEqual(SLACK_SUGGESTED_PROMPTS_MAX);
    expect(manifest.features.agent_view.suggested_prompts).toHaveLength(1);
    expect(manifest.features.app_home.agent_tasks_enabled).toBe(false);
  });

  it("subscribes to Slack's Stop button, which turns it on", () => {
    expect(SLACK_BOT_EVENTS).toContain('agent_session_stopped');
    const manifest = slackManifest({ id: 'f1', name: 'Code review' }, 'https://tunnel.test');
    expect(manifest.settings.event_subscriptions.bot_events).toContain('agent_session_stopped');
  });

  it("subscribes to the app's home being opened, which Slack asks of an agent's app", () => {
    const manifest = slackManifest({ id: 'f1', name: 'Code review' }, 'https://tunnel.test');
    expect(manifest.settings.event_subscriptions.bot_events).toContain('app_home_opened');
  });
});
