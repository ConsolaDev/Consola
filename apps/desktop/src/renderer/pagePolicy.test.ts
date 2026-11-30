import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MCP_APP_DOCUMENT_SCHEME } from '../shared/machineConversation';

/**
 * The renderer page's own policy (`index.html`). Its `frame-src` is what holds an MCP app's frame
 * to main's scheme (`main/machineHost/appDocuments.ts`): Chromium checks the page's `frame-src` on
 * every navigation of a child frame, one the frame starts itself and every redirect included, so
 * a frame can never be moved to a source the page's policy does not allow. Widening it would let
 * any app put any web page in its frame.
 */
const PAGE = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

/** Every policy the page declares in a `<meta http-equiv="Content-Security-Policy">`. */
function pagePolicies(html: string): string[] {
  const metas = html.match(/<meta\b[^>]*>/gi) ?? [];
  return metas
    .filter((meta) => /http-equiv\s*=\s*["']content-security-policy["']/i.test(meta))
    .map((meta) => {
      const content =
        /\bcontent\s*=\s*"([^"]*)"/i.exec(meta) ?? /\bcontent\s*=\s*'([^']*)'/i.exec(meta);
      if (!content) throw new Error(`A policy with no content: ${meta}`);
      return content[1] ?? '';
    });
}

/** A policy's directives, by name, each with its sources. */
function directives(policy: string): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (!name) continue;
    expect(found.has(name.toLowerCase()), `${name} is declared once`).toBe(false);
    found.set(name.toLowerCase(), sources);
  }
  return found;
}

describe("the renderer page's policy", () => {
  it('is declared once, in the page', () => {
    expect(pagePolicies(PAGE)).toHaveLength(1);
  });

  it(`lets frames load ${MCP_APP_DOCUMENT_SCHEME}: and nothing else`, () => {
    const policy = directives(pagePolicies(PAGE)[0] ?? '');
    expect(policy.get('frame-src')).toEqual([`${MCP_APP_DOCUMENT_SCHEME}:`]);
  });
});
