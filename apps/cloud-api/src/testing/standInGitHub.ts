// The HTTP suites' stand-in GitHub: a `node:http` server on loopback that a runner's claim reaches
// through the app's own GitHub adapter (`GITHUB_API_URL`), and what a suite sets up around it (the
// GitHub App's settings and key, an installation, the workspace's model key). For tests only:
// nothing but a test imports this (`src/boundary.test.ts`), and the build leaves it out.

import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { expect } from 'vitest';
import { createGitHubStores } from '../company/adapters/persistence/gitHubStores.js';
import type { Harness, Member } from './harness.js';

// Stand-ins, never real credentials.
export const MODEL_KEY = 'sk-ant-sprocket-model-key-0123456789';
export const REPOSITORY = { id: 101, fullName: 'sprocket/catalog-portal' };
/** Every token the stand-in hands out starts so, so a test can look for any of them. */
export const TOKEN_PREFIX = 'ghs_sprocket';

/**
 * A made-up token in the shape of GitHub's stateless installation tokens, every app's since
 * 2026-11-30 (`ghs_<app id>_<JWT>`, about 520 characters, no maximum documented): `name` (which
 * starts with `TOKEN_PREFIX`), then a JWT's three base64url parts, its signature made up.
 */
export function statelessToken(name: string): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = `${name}_${part({ alg: 'RS256', typ: 'JWT' })}.${part({ sub: name, note: 'made up' })}.`;
  return `${head}${'FakeSignature-0123456789_'.repeat(24).slice(0, Math.max(16, 520 - head.length))}`;
}

/** A token the stand-in minted: to list an installation's repositories, or for a session's. */
export type Mint = {
  token: string;
  repositoryIds: number[] | null;
  permissions: Record<string, string>;
};

export type StandInGitHub = {
  /** The app's settings that point it at the stand-in (`GITHUB_APP_*`, `GITHUB_API_URL`). */
  environment: Record<string, string>;
  /** Every token minted so far, in order. */
  mints: Mint[];
  /** How long the stand-in's tokens last. A test that wants a renewal to bring one shortens it. */
  tokenLifetimeSeconds: number;
  /** The session tokens minted so far, in order. */
  sessionMints(): Mint[];
  close(): Promise<void>;
};

// GitHub, as far as a session's token needs it: any installation covers sprocket/catalog-portal,
// grants contents, pull requests and workflows, and mints narrowed tokens as asked.
const { privateKey: appKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

/** Starts the stand-in, with a key folder of its own; `close` stops it and removes the folder. */
export async function startStandInGitHub(): Promise<StandInGitHub> {
  const stand: StandInGitHub = {
    environment: {},
    mints: [],
    tokenLifetimeSeconds: 3600,
    sessionMints: () => stand.mints.filter((mint) => mint.repositoryIds !== null),
    close: async () => {},
  };
  const server: Server = createServer((request, response) => answer(stand, request, response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const folder = await mkdtemp(join(tmpdir(), 'consola-github-'));
  stand.close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(folder, { recursive: true, force: true });
  };
  try {
    const keyPath = join(folder, 'app.pem');
    await writeFile(keyPath, appKey.export({ type: 'pkcs1', format: 'pem' }));
    stand.environment = {
      GITHUB_APP_CLIENT_ID: 'Iv23liSprocketPool',
      GITHUB_APP_CLIENT_SECRET: 'sprocket-pool-client-secret',
      GITHUB_APP_SLUG: 'consola-dev',
      GITHUB_APP_PRIVATE_KEY_PATH: keyPath,
      GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      LOCAL_SANDBOXES: 'true',
    };
  } catch (error) {
    await stand.close();
    throw error;
  }
  return stand;
}

function answer(stand: StandInGitHub, request: IncomingMessage, response: ServerResponse) {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const url = new URL(request.url ?? '/', 'http://github.test');
    const json = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const expiresAt = new Date(Date.now() + stand.tokenLifetimeSeconds * 1000).toISOString();
    const route = `${request.method} ${url.pathname}`;
    if (/^GET \/app\/installations\/\d+$/.test(route)) {
      return json(200, {
        permissions: {
          contents: 'write',
          pull_requests: 'write',
          workflows: 'write',
          metadata: 'read',
        },
      });
    }
    if (/^POST \/app\/installations\/\d+\/access_tokens$/.test(route)) {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        repository_ids?: number[];
        permissions?: Record<string, string>;
      };
      const repositoryIds = body.repository_ids ?? null;
      const permissions = body.permissions ?? {};
      const kind = repositoryIds === null ? 'listing' : 'session';
      const token = statelessToken(`${TOKEN_PREFIX}_${kind}_${stand.mints.length + 1}`);
      stand.mints.push({ token, repositoryIds, permissions });
      if (repositoryIds === null) return json(201, { token, expires_at: expiresAt });
      return json(201, {
        token,
        expires_at: expiresAt,
        permissions: { ...permissions, metadata: 'read' },
        repositories: repositoryIds.map((id) => ({ id, full_name: REPOSITORY.fullName })),
      });
    }
    if (route === 'GET /installation/repositories') {
      return json(200, {
        total_count: 1,
        repositories: [
          {
            id: REPOSITORY.id,
            full_name: REPOSITORY.fullName,
            private: true,
            html_url: `https://github.com/${REPOSITORY.fullName}`,
          },
        ],
      });
    }
    return json(404, { message: 'Not Found' });
  });
}

/**
 * Gives `owner`'s workspace a model key for Claude (through `app`) and connects `installation`
 * to it. An installation belongs to one workspace, so each workspace takes its own.
 */
export async function readyWorkspace(
  harness: Harness,
  app: OpenAPIHono,
  owner: Member,
  installation = 11,
): Promise<void> {
  const set = await app.request('/api/model-keys/claude', {
    method: 'PUT',
    headers: owner.headers,
    body: JSON.stringify({ key: MODEL_KEY }),
  });
  expect(set.status).toBe(200);
  expect(await set.text()).not.toContain(MODEL_KEY);
  await createGitHubStores(harness.db.company).installations.connect({
    installation: {
      id: installation,
      account: { id: 9000 + installation, login: 'sprocket', type: 'Organization' },
    },
    workspaceId: owner.workspaceId,
    connectedBy: owner.personId,
    at: new Date(),
  });
}
