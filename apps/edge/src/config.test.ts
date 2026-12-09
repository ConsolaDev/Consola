/** What `wrangler.jsonc` must say, and what it must never hold: everything production's is the deploy's. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

const APP = join(import.meta.dirname, '..');

function readWranglerConfig(): object {
  const file = join(APP, 'wrangler.jsonc');
  const parsed = ts.parseConfigFileTextToJson(file, readFileSync(file, 'utf8'));
  const config: unknown = parsed.config;
  if (parsed.error !== undefined || typeof config !== 'object' || config === null) {
    throw new Error('wrangler.jsonc does not parse');
  }
  return config;
}

describe("the Worker's configuration", () => {
  const config = readWranglerConfig();

  it('is consola-edge, reached on the routes the deploy names alone', () => {
    expect(config).toMatchObject({
      name: 'consola-edge',
      main: 'src/index.ts',
      workers_dev: false,
      preview_urls: false,
    });
  });

  it("serves the web app's built page, the Worker first, with no fallback to index.html", () => {
    expect(config).toHaveProperty('assets', {
      directory: '../cloud-web/dist',
      binding: 'ASSETS',
      run_worker_first: true,
      not_found_handling: 'none',
    });
  });

  it('holds no production value: no route, account, variable or secret', () => {
    for (const key of ['routes', 'route', 'account_id', 'vars', 'env', 'zone_id', 'domains']) {
      expect(config, key).not.toHaveProperty(key);
    }
    expect(config).toHaveProperty('secrets', { required: ['EDGE_PRIVATE_KEY'] });
  });

  it('keeps its own log lines, and no request URL or header in Workers Logs', () => {
    expect(config).toHaveProperty('observability', {
      enabled: true,
      logs: { enabled: true, invocation_logs: false },
      traces: { enabled: false },
    });
  });

  it('runs on a date the cache option is the default on (cache: no-store)', () => {
    expect(config).toHaveProperty(
      'compatibility_date',
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    );
    const date = 'compatibility_date' in config ? String(config.compatibility_date) : '';
    expect(date >= '2024-11-11').toBe(true);
    expect(config).not.toHaveProperty('compatibility_flags');
  });
});
