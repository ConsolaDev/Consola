import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { createRoute, z } from '@hono/zod-openapi';
import { beforeEach, describe, expect, it } from 'vitest';
import { createFrontDoor, describeApi } from './frontDoor.js';

const WEB = 'http://localhost:5175';
const HOOKS = '/api/hooks';
/** An exempt prefix, as Better Auth's `/api/auth/` is. */
const SIGNED = '/api/signed/';

const NewThing = z.object({ name: z.string() });
const body = {
  body: { content: { 'application/json': { schema: NewThing } }, required: true },
};
const made = {
  content: { 'application/json': { schema: z.strictObject({ name: z.string() }) } },
  description: 'Made.',
};

const postThing = createRoute({
  method: 'post',
  path: '/api/things',
  request: body,
  responses: { 201: made },
});
const putThing = createRoute({
  method: 'put',
  path: '/api/things',
  request: body,
  responses: { 201: made },
});
const listThings = createRoute({
  method: 'get',
  path: '/api/things',
  responses: { 200: { description: 'Listed.' } },
});
const postHook = createRoute({
  method: 'post',
  path: HOOKS,
  responses: { 202: { description: 'Taken.' } },
});
const postBroken = createRoute({
  method: 'post',
  path: '/api/broken',
  responses: { 200: { description: 'Never.' } },
});
const getThing = createRoute({
  method: 'get',
  path: '/api/things/{thingId}',
  request: { params: z.object({ thingId: z.string() }) },
  responses: { 200: { description: 'Read.' } },
});

/** A secret the logger knows, which a route's error quotes. */
const SECRET = 'sprocket-front-door-secret-0123456789';

/** The front door with a few dummy routes behind it, as a part would register its own. */
function door() {
  const app = createFrontDoor({ publicUrl: WEB, originExempt: [HOOKS, SIGNED], log: logged.log });
  app.openapi(postThing, (c) => c.json({ name: c.req.valid('json').name }, 201));
  app.openapi(putThing, (c) => c.json({ name: c.req.valid('json').name }, 201));
  app.openapi(listThings, (c) => c.body(null, 200));
  app.openapi(postHook, (c) => c.body(null, 202));
  app.openapi(postBroken, () => {
    throw new Error(`the route broke: ${SECRET} and https://sprocket.test/x?grant=g-123`);
  });
  app.openapi(getThing, (c) => c.body(null, 200));
  app.get('/api/health', (c) => c.body(null, 200));
  app.delete('/api/things', (c) => c.body(null, 204));
  app.patch('/api/things', (c) => c.body(null, 204));
  // Paths under the exempt prefix, and two beside it that are not under it.
  app.all('/api/signed/*', (c) => c.body(null, 202));
  app.all('/api/signed', (c) => c.body(null, 202));
  app.all('/api/signedout/x', (c) => c.body(null, 202));
  return app;
}

const fromWeb = { origin: WEB, 'content-type': 'application/json' };

let logged: MemoryLog;
beforeEach(() => {
  logged = memoryLog({ service: 'cloud-api', secrets: () => [SECRET] });
});

describe('the front door', () => {
  it('lets a change from the web app through to its route', async () => {
    const response = await door().request('/api/things', {
      method: 'POST',
      headers: fromWeb,
      body: JSON.stringify({ name: 'sprocket' }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ name: 'sprocket' });
  });

  it('answers a body of the wrong shape 400 invalid_request', async () => {
    const response = await door().request('/api/things', {
      method: 'POST',
      headers: fromWeb,
      body: JSON.stringify({ name: 7 }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
  });

  it('answers a body that is not JSON 400 invalid_request', async () => {
    const response = await door().request('/api/things', {
      method: 'POST',
      headers: fromWeb,
      body: '{ not json',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
  });

  it('answers a body without a JSON content type 415 unsupported_media_type', async () => {
    const response = await door().request('/api/things', {
      method: 'POST',
      headers: { origin: WEB, 'content-type': 'text/plain' },
      body: JSON.stringify({ name: 'sprocket' }),
    });
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: 'unsupported_media_type' });
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'answers a %s from another origin, or none, 403 bad_origin before its route',
    async (method) => {
      for (const origin of ['http://localhost:3000', 'null', null]) {
        const headers = new Headers({ 'content-type': 'application/json' });
        if (origin !== null) headers.set('origin', origin);
        // A body of the wrong shape too: the origin is refused before the body is read.
        const response = await door().request('/api/things', {
          method,
          headers,
          body: JSON.stringify({ name: 7 }),
        });
        expect(response.status, `${method} from ${origin}`).toBe(403);
        expect(await response.json()).toEqual({ error: 'bad_origin' });
      }
    },
  );

  it('lets a read from anywhere through', async () => {
    const response = await door().request('/api/things', {
      headers: { origin: 'http://localhost:3000' },
    });
    expect(response.status).toBe(200);
  });

  it('lets a change to an exempt path through from anywhere, and only that path', async () => {
    const app = door();
    for (const origin of ['https://github.com', null]) {
      const headers = new Headers();
      if (origin !== null) headers.set('origin', origin);
      expect((await app.request(HOOKS, { method: 'POST', headers })).status).toBe(202);
    }
    const near = await app.request(`${HOOKS}/again`, { method: 'POST' });
    expect(near.status).toBe(403);
    expect(await near.json()).toEqual({ error: 'bad_origin' });
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'lets a %s to any path under an exempt prefix through from anywhere, and none beside it',
    async (method) => {
      const app = door();
      for (const path of [`${SIGNED}in`, `${SIGNED}callback/google`, `${SIGNED}a/b/c`]) {
        const response = await app.request(path, {
          method,
          headers: { origin: 'http://localhost:3000' },
        });
        expect(response.status, `${method} ${path}`).toBe(202);
      }
      for (const path of ['/api/signed', '/api/signedout/x']) {
        const response = await app.request(path, {
          method,
          headers: { origin: 'http://localhost:3000' },
        });
        expect(response.status, `${method} ${path}`).toBe(403);
        expect(await response.json()).toEqual({ error: 'bad_origin' });
      }
    },
  );

  it('answers an error no route handled 500 internal_error, not stored, with its request id', async () => {
    const response = await door().request('/api/broken', { method: 'POST', headers: fromWeb });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    const id = response.headers.get('x-request-id');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const [thrown] = logged.lines().filter((line) => line.level === 'error');
    expect(thrown).toMatchObject({
      msg: 'A route threw: it answers 500.',
      route: '/api/broken',
      requestId: id,
      err: { type: 'Error', message: expect.stringContaining('the route broke') },
    });
  });

  it("logs a thrown error's cause with every secret and grant in it scrubbed", async () => {
    await door().request('/api/broken', { method: 'POST', headers: fromWeb });
    expect(logged.text()).toContain('the route broke');
    expect(logged.text()).not.toContain(SECRET);
    expect(logged.text()).not.toContain('g-123');
  });

  it("keeps a caller's request id that is a plain token, and makes one for any other", async () => {
    const app = door();
    const kept = await app.request('/api/things', {
      headers: { 'x-request-id': 'req-sprocket.1' },
    });
    expect(kept.headers.get('x-request-id')).toBe('req-sprocket.1');
    const made = await app.request('/api/things', { headers: { 'x-request-id': 'two words' } });
    expect(made.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    const refused = await app.request('/api/things', { method: 'POST', headers: { origin: 'x' } });
    expect(refused.status).toBe(403);
    expect(refused.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('logs one line per answer, by the route template, never the path, its values or the query', async () => {
    const app = door();
    await app.request('/api/things/thing-7?secret=s', { headers: { 'x-request-id': 'req-7' } });
    await app.request('/api/things', { method: 'POST', headers: { origin: 'x' } });
    await app.request('/api/health');
    expect(logged.lines()).toEqual([
      expect.objectContaining({
        level: 'info',
        msg: 'Answered a request.',
        method: 'GET',
        route: '/api/things/:thingId',
        status: 200,
        ms: expect.any(Number),
        requestId: 'req-7',
      }),
      expect.objectContaining({ method: 'POST', route: '/api/things', status: 403 }),
    ]);
    expect(logged.text()).not.toMatch(/thing-7|secret=/);
  });

  it("describes the routes behind it in the app's document", () => {
    const document = describeApi(door());
    expect(document.info.title).toBe('Consola Cloud API');
    expect(Object.keys(document.paths ?? {})).toEqual([
      '/api/things',
      HOOKS,
      '/api/broken',
      '/api/things/{thingId}',
    ]);
  });
});
