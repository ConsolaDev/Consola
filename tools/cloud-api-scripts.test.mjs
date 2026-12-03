import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { apiOrigin } from '../apps/cloud-api/scripts/api-origin.mjs';

test('the API is on 127.0.0.1:3100 when nothing says otherwise', () => {
  assert.equal(apiOrigin({}), 'http://127.0.0.1:3100');
  assert.equal(apiOrigin({ API_HOST: ' ', PORT: '' }), 'http://127.0.0.1:3100');
  assert.equal(apiOrigin({ HOST: '10.1.2.3' }), 'http://127.0.0.1:3100');
});

test('the API is where API_HOST and PORT say', () => {
  assert.equal(apiOrigin({ API_HOST: '10.1.2.3', PORT: '4000' }), 'http://10.1.2.3:4000');
  assert.equal(apiOrigin({ API_HOST: ' localhost ' }), 'http://localhost:3100');
});

test('an API on every address is reached on loopback', () => {
  assert.equal(apiOrigin({ API_HOST: '0.0.0.0' }), 'http://127.0.0.1:3100');
  assert.equal(apiOrigin({ API_HOST: '::' }), 'http://[::1]:3100');
});

test('an IPv6 host goes in brackets, its zone escaped', () => {
  assert.equal(apiOrigin({ API_HOST: '::1', PORT: '4000' }), 'http://[::1]:4000');
  assert.equal(apiOrigin({ API_HOST: 'fe80::1%en0' }), 'http://[fe80::1%25en0]:3100');
});

test('deliver-pull-request-event sends to the API that API_HOST and PORT name', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'consola-deliver-'));
  const received = [];
  const server = createServer((request, response) => {
    received.push(`${request.method} ${request.headers.host} ${request.url}`);
    request.resume();
    response.end('{}');
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    const pullRequest = join(folder, 'pull-request.json');
    writeFileSync(
      pullRequest,
      JSON.stringify({ number: 4, base: { repo: { full_name: 'sprocket/catalog-portal' } } }),
    );
    const script = fileURLToPath(
      new URL('../apps/cloud-api/scripts/deliver-pull-request-event.mjs', import.meta.url),
    );
    const child = spawn(
      process.execPath,
      [
        script,
        '--pull-request-json',
        pullRequest,
        '--installation',
        '1',
        // No such file: the settings are the ones below alone.
        '--env',
        join(folder, 'none.env'),
      ],
      {
        stdio: 'ignore',
        env: { API_HOST: '0.0.0.0', PORT: String(port), GITHUB_WEBHOOK_SECRET: 'x'.repeat(32) },
      },
    );
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
    assert.deepEqual(received, [`POST 127.0.0.1:${port} /api/github/webhooks`]);
  } finally {
    server.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
