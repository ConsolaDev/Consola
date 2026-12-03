import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Plugins } from '../../application/pluginViews.js';
import type { MembershipReader } from '../../application/ports.js';
import { requireCaller } from './caller.js';
import type { WhoIsAsking } from './caller.js';
import {
  deletePlugin,
  deletePluginSource,
  getAvailablePlugins,
  getPlugin,
  getPluginPreview,
  getPlugins,
  getPluginSource,
  getPluginUpdate,
  postPluginInstall,
  postPluginLink,
  postPluginRead,
  postPluginSourceSync,
  postPluginUpdate,
} from './pluginsContract.js';

/** Every route `registerPluginRoutes` registers, in the order it registers them. */
export const PLUGIN_ROUTES = [
  getPlugins,
  // Before `getPlugin`, whose path takes any one word after `/api/plugins/`.
  getAvailablePlugins,
  postPluginLink,
  getPluginSource,
  postPluginSourceSync,
  deletePluginSource,
  postPluginRead,
  getPluginPreview,
  postPluginInstall,
  getPlugin,
  getPluginUpdate,
  postPluginUpdate,
  deletePlugin,
];

/** What the plugins' routes need. */
export type PluginRouteDeps = {
  /** Who a request's session says is asking (accounts' `currentSession`). */
  whoIsAsking: WhoIsAsking;
  /** Who is a member of which workspace, as `member` holds it now. */
  membership: MembershipReader;
  /** The use cases, built on the stores and the GitHub reader the deployment has. */
  plugins: Plugins;
};

const NOT_ALLOWED = { error: 'not_allowed' } as const;
const SOURCE_NOT_FOUND = { error: 'source_not_found' } as const;
const PLUGIN_NOT_FOUND = { error: 'plugin_not_found' } as const;
const REPOSITORY_NOT_FOUND = { error: 'repository_not_found' } as const;
const REPOSITORY_UNAVAILABLE = { error: 'repository_unavailable' } as const;
const PLUGIN_MOVED = { error: 'plugin_moved' } as const;
const PLUGIN_NOT_READ = { error: 'plugin_not_read' } as const;

const gitHubLimited = (limited: { message: string; resetsAt: string | null }) =>
  ({
    error: 'github_rate_limited',
    message: limited.message,
    resetsAt: limited.resetsAt,
  }) as const;

/**
 * Registers the plugins' routes on `app` (CON-268). Each takes `requireCaller` as route
 * middleware, so the role is the caller's at this request, asks a use case and maps its answer to
 * a status and a body. Every answer says `Cache-Control: no-store`.
 */
export function registerPluginRoutes(app: OpenAPIHono, deps: PluginRouteDeps): void {
  const { whoIsAsking, membership, plugins } = deps;
  const caller = requireCaller({ whoIsAsking, membership });

  app.openapi({ ...getPlugins, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    return c.json(await plugins.list(c.var.caller), 200);
  });

  app.openapi({ ...getAvailablePlugins, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    return c.json(await plugins.available(c.var.caller), 200);
  });

  app.openapi({ ...postPluginLink, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await plugins.lookUpLink(c.var.caller, c.req.valid('json').link);
    switch (answer.kind) {
      case 'found':
        return c.json(answer.detail, 200);
      case 'invalid-source':
        return c.json({ error: 'invalid_source', problems: answer.problems } as const, 400);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'repository-not-found':
        return c.json(REPOSITORY_NOT_FOUND, 404);
      case 'repository-unavailable':
        return c.json(REPOSITORY_UNAVAILABLE, 503);
      case 'github-limited':
        return c.json(gitHubLimited(answer), 503);
    }
  });

  app.openapi({ ...getPluginSource, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await plugins.source(c.var.caller, c.req.valid('param').sourceId);
    if (answer.kind === 'source-not-found') return c.json(SOURCE_NOT_FOUND, 404);
    return c.json(answer.detail, 200);
  });

  app.openapi({ ...postPluginSourceSync, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await plugins.syncSource(c.var.caller, c.req.valid('param').sourceId);
    switch (answer.kind) {
      case 'synced':
        return c.json(answer.source, 200);
      case 'invalid-source':
        return c.json({ error: 'invalid_source', problems: answer.problems } as const, 400);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'source-not-found':
        return c.json(SOURCE_NOT_FOUND, 404);
      case 'repository-not-found':
        return c.json(REPOSITORY_NOT_FOUND, 404);
      case 'repository-unavailable':
        return c.json(REPOSITORY_UNAVAILABLE, 503);
      case 'github-limited':
        return c.json(gitHubLimited(answer), 503);
    }
  });

  app.openapi({ ...deletePluginSource, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await plugins.removeSource(c.var.caller, c.req.valid('param').sourceId);
    switch (answer.kind) {
      case 'removed':
        return c.body(null, 204);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'source-not-found':
        return c.json(SOURCE_NOT_FOUND, 404);
      case 'in-use':
        return c.json({ error: 'source_in_use', plugins: answer.plugins } as const, 409);
    }
  });

  app.openapi({ ...postPluginRead, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const { sourceId, name } = c.req.valid('param');
    const answer = await plugins.read(c.var.caller, sourceId, name);
    switch (answer.kind) {
      case 'read':
        return c.json(answer.reading, 200);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'source-not-found':
        return c.json(SOURCE_NOT_FOUND, 404);
      case 'plugin-not-found':
        return c.json(PLUGIN_NOT_FOUND, 404);
    }
  });

  app.openapi({ ...getPluginPreview, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const { sourceId, name } = c.req.valid('param');
    const answer = await plugins.preview(c.var.caller, sourceId, name);
    switch (answer.kind) {
      case 'read':
        return c.json(answer.preview, 200);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'source-not-found':
        return c.json(SOURCE_NOT_FOUND, 404);
      case 'plugin-not-found':
        return c.json(PLUGIN_NOT_FOUND, 404);
      case 'invalid-plugin':
        return c.json({ error: 'invalid_plugin', problems: answer.problems } as const, 422);
      case 'not-read':
        return c.json(PLUGIN_NOT_READ, 409);
    }
  });

  app.openapi({ ...postPluginInstall, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const { sourceId, name } = c.req.valid('param');
    const approved = c.req.valid('json');
    const answer = await plugins.install(c.var.caller, sourceId, name, approved);
    switch (answer.kind) {
      case 'installed':
        return c.json({ installed: answer.installed, missing: answer.missing }, 201);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'source-not-found':
        return c.json(SOURCE_NOT_FOUND, 404);
      case 'plugin-not-found':
        return c.json(PLUGIN_NOT_FOUND, 404);
      case 'moved':
        return c.json(PLUGIN_MOVED, 409);
      case 'already-installed':
        return c.json({ error: 'already_installed' } as const, 409);
      case 'invalid-plugin':
        return c.json({ error: 'invalid_plugin', problems: answer.problems } as const, 422);
      case 'not-read':
        return c.json(PLUGIN_NOT_READ, 409);
    }
  });

  app.openapi({ ...getPlugin, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await plugins.plugin(c.var.caller, c.req.valid('param').installId);
    if (answer.kind === 'plugin-not-found') return c.json(PLUGIN_NOT_FOUND, 404);
    return c.json(answer.plugin, 200);
  });

  app.openapi({ ...getPluginUpdate, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await plugins.previewUpdate(c.var.caller, c.req.valid('param').installId);
    switch (answer.kind) {
      case 'read':
        return c.json(answer.preview, 200);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'plugin-not-found':
        return c.json(PLUGIN_NOT_FOUND, 404);
      case 'unlisted':
        return c.json({ error: 'plugin_unlisted' } as const, 409);
      case 'invalid-plugin':
        return c.json({ error: 'invalid_plugin', problems: answer.problems } as const, 422);
      case 'not-read':
        return c.json(PLUGIN_NOT_READ, 409);
    }
  });

  app.openapi({ ...postPluginUpdate, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const { installId } = c.req.valid('param');
    const answer = await plugins.update(c.var.caller, installId, c.req.valid('json'));
    switch (answer.kind) {
      case 'updated': {
        const { updated, added, missing } = answer;
        return c.json({ updated, added, missing }, 200);
      }
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'plugin-not-found':
        return c.json(PLUGIN_NOT_FOUND, 404);
      case 'moved':
        return c.json(PLUGIN_MOVED, 409);
      case 'unlisted':
        return c.json({ error: 'plugin_unlisted' } as const, 409);
      case 'invalid-plugin':
        return c.json({ error: 'invalid_plugin', problems: answer.problems } as const, 422);
      case 'not-read':
        return c.json(PLUGIN_NOT_READ, 409);
    }
  });

  app.openapi({ ...deletePlugin, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await plugins.remove(c.var.caller, c.req.valid('param').installId);
    switch (answer.kind) {
      case 'removed':
        return c.body(null, 204);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'plugin-not-found':
        return c.json(PLUGIN_NOT_FOUND, 404);
      case 'needed':
        return c.json({ error: 'plugin_needed', plugins: answer.plugins } as const, 409);
    }
  });
}
