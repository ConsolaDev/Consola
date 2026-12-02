import { describe, expect, it } from 'vitest';
import {
  CONSOLA_MCP_DIRECT_SERVER,
  CONSOLA_MCP_SERVER,
  isOwnServerName,
  OWN_SERVER_NAMES,
  OWN_SERVER_PREFIXES,
} from './ownServers.js';

describe("Consola's own MCP server names", () => {
  it.each([
    'consola',
    'consola-',
    'consola-tools',
    't3-code',
    't3-code-',
    't3-code-direct',
    't3-code-tools',
    't3code',
  ])('reserves %s', (name) => {
    expect(isOwnServerName(name)).toBe(true);
  });

  it.each(['tracker', 'consolation', 'consolas', 't3', 't3-codex', 't3-coder', 'sprocket-consola'])(
    'leaves %s to a connection',
    (name) => {
      expect(isOwnServerName(name)).toBe(false);
    },
  );

  it('reserves every name a harness gives its own server', () => {
    expect(isOwnServerName(CONSOLA_MCP_SERVER)).toBe(true);
    expect(isOwnServerName(CONSOLA_MCP_DIRECT_SERVER)).toBe(true);
  });

  it('is one list of names and one of prefixes', () => {
    for (const name of OWN_SERVER_NAMES) expect(isOwnServerName(name)).toBe(true);
    for (const prefix of OWN_SERVER_PREFIXES) expect(isOwnServerName(`${prefix}x`)).toBe(true);
  });
});
