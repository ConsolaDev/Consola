import { describe, expect, it } from 'vitest';
import {
  hasNativeStatus,
  SLACK_AGENT_DESCRIPTION_MAX,
  SLACK_BOT_SCOPES,
  slackAgentDescription,
  slackAuthorizeUrl,
  slackManifest,
} from './slack.js';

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
