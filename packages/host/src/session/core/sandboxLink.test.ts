import { SANDBOX_LINK_TOOL } from '@consola/conversation/sandboxLink';
import { SANDBOX_LINKS_PER_SESSION_MAX, SANDBOX_PROVIDER_PORTS } from '@consola/runner-protocol';
import { describe, expect, it } from 'vite-plus/test';
import { CONSOLA_APP_TOOLS } from '../../core/consolaApps.ts';
import {
  decideSandboxLink,
  readSandboxLinkAsk,
  SANDBOX_LINK_TOOL_LISTING,
  sandboxLinkAnswer,
} from './sandboxLink.ts';

describe('the sandbox link tool', () => {
  it('is listed under the name the conversation finds its row by, with a port and nothing else', () => {
    expect(SANDBOX_LINK_TOOL_LISTING.name).toBe(SANDBOX_LINK_TOOL);
    expect(SANDBOX_LINK_TOOL_LISTING.inputSchema).toEqual({
      type: 'object',
      properties: {
        port: expect.objectContaining({ type: 'integer', minimum: 1, maximum: 65_535 }),
      },
      required: ['port'],
    });
    // Consola draws its own card for it: no app document, so no frame the sandbox could feed.
    expect(SANDBOX_LINK_TOOL_LISTING._meta).toBeUndefined();
    expect(CONSOLA_APP_TOOLS.map((tool) => tool.name)).not.toContain(SANDBOX_LINK_TOOL);
  });

  it('names no one: who may open a link is the person’s to choose', () => {
    expect(JSON.stringify(SANDBOX_LINK_TOOL_LISTING.inputSchema)).not.toMatch(
      /scope|share|workspace/,
    );
  });
});

describe('readSandboxLinkAsk', () => {
  it('reads a port', () => {
    expect(readSandboxLinkAsk({ port: 5173 })).toEqual({ ok: true, port: 5173 });
  });

  it.each([
    ['no arguments', undefined],
    ['a list', [5173]],
    ['no port', {}],
    ['port 0', { port: 0 }],
    ['a port past 65535', { port: 65_536 }],
    ['a port as text', { port: '5173' }],
    ['a fractional port', { port: 51.73 }],
    ['a scope beside the port', { port: 5173, scope: 'workspace' }],
  ])('refuses %s, in words', (_name, args) => {
    const ask = readSandboxLinkAsk(args);
    expect(ask.ok).toBe(false);
    if (!ask.ok) expect(ask.error).toMatch(/port/i);
  });
});

describe('decideSandboxLink', () => {
  const none: ReadonlySet<number> = new Set();

  it('asks the runner for a port the session has not linked', () => {
    expect(decideSandboxLink({ hostPort: 7420, linked: none }, 5173)).toEqual({
      kind: 'ask-runner',
    });
  });

  it('answers a port linked before without asking again', () => {
    expect(decideSandboxLink({ hostPort: 7420, linked: new Set([5173]) }, 5173)).toEqual({
      kind: 'linked-already',
    });
  });

  it("refuses the host's own port, and any port before the host listens", () => {
    expect(decideSandboxLink({ hostPort: 7420, linked: none }, 7420)).toMatchObject({
      kind: 'refuse',
      text: expect.stringMatching(/conversation is served on/),
    });
    expect(decideSandboxLink({ hostPort: null, linked: none }, 5173).kind).toBe('refuse');
  });

  it("refuses a port the sandbox provider's own service holds, asking the runner nothing", () => {
    expect(SANDBOX_PROVIDER_PORTS).toContain(49_983);
    for (const port of SANDBOX_PROVIDER_PORTS) {
      expect(decideSandboxLink({ hostPort: 7420, linked: none }, port)).toEqual({
        kind: 'refuse',
        text: `Port ${port} is the sandbox's own service's, not a server of yours, so it has no link.`,
      });
    }
  });

  it('refuses a port past the most a session may have', () => {
    const full = new Set(
      Array.from({ length: SANDBOX_LINKS_PER_SESSION_MAX }, (_, at) => 3000 + at),
    );
    expect(decideSandboxLink({ hostPort: 7420, linked: full }, 9000)).toMatchObject({
      kind: 'refuse',
      text: expect.stringMatching(/the most it may have/),
    });
    // A port it has is still answered.
    expect(decideSandboxLink({ hostPort: 7420, linked: full }, 3000).kind).toBe('linked-already');
  });
});

describe('sandboxLinkAnswer', () => {
  it('tells the model the person has the link, never the link itself', () => {
    const answer = sandboxLinkAnswer(5173, false);
    expect(answer).toEqual({
      isError: false,
      text: expect.stringContaining('only they can open it'),
      structured: { port: 5173 },
    });
    expect(JSON.stringify(answer)).not.toMatch(/https?:/);
    expect(sandboxLinkAnswer(5173, true)).toMatchObject({
      text: expect.stringContaining('has its link already'),
    });
  });
});
