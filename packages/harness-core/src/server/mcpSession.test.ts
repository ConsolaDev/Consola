import { describe, expect, it } from 'vite-plus/test';
import { servesOrchestration, withAgentDeviceEnvironment } from './mcpSession.ts';

describe('device CLI environment', () => {
  it('preserves provider credentials and commands while routing devices to the owned daemon', () => {
    const environment = withAgentDeviceEnvironment(
      { PATH: '/provider/bin:/usr/bin', PROVIDER_KEY: 'fixture' },
      {
        agentDeviceEnvironment: {
          PATH: '/t3/device/bin',
          PATH_SEPARATOR: ':',
          AGENT_DEVICE_DAEMON_BASE_URL: 'http://127.0.0.1:9000',
          AGENT_DEVICE_DAEMON_AUTH_TOKEN: 'fixture-device',
        },
      },
    );
    expect(environment).toEqual({
      PATH: '/t3/device/bin:/provider/bin:/usr/bin',
      PROVIDER_KEY: 'fixture',
      AGENT_DEVICE_DAEMON_BASE_URL: 'http://127.0.0.1:9000',
      AGENT_DEVICE_DAEMON_AUTH_TOKEN: 'fixture-device',
    });
  });

  it('does not grant CLI access when device access was not supplied', () => {
    const environment = { PATH: '/usr/bin', PROVIDER_KEY: 'fixture' };
    expect(withAgentDeviceEnvironment(environment, undefined)).toBe(environment);
    expect(withAgentDeviceEnvironment(environment, {})).toBe(environment);
  });
});

describe('orchestration instructions', () => {
  it("are given only where the session's server serves t3's orchestration tools", () => {
    expect(servesOrchestration(undefined)).toBe(false);
    // t3's own server states no capabilities and serves every tool.
    expect(servesOrchestration({})).toBe(true);
    // Consola's server for an agent run.
    expect(servesOrchestration({ capabilities: new Set(['orchestration', 'consola-apps']) })).toBe(
      true,
    );
    // Consola's server for every other session: its apps alone.
    expect(servesOrchestration({ capabilities: new Set(['consola-apps']) })).toBe(false);
  });
});
