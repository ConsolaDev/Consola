import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Plugins } from '../../application/pluginViews.js';
import { rateLimitWords } from '../../domain/plugins.js';
import type { MembershipReader } from '../../application/ports.js';
import { requireCaller } from './caller.js';
import type { WhoIsAsking } from './caller.js';
import {
  deletePlugin,
  deletePluginMarketplace,
  getPlugin,
  getPluginMarketplace,
  getPluginPreview,
  getPlugins,
  getPluginUpdate,
  postPluginInstall,
  postPluginMarketplace,
  postPluginMarketplaceRefresh,
  postPluginUpdate,
} from './pluginsContract.js';

/** Every route `registerPluginRoutes` registers, in the order it registers them. */
export const PLUGIN_ROUTES = [
  getPlugins,
  postPluginMarketplace,
  getPluginMarketplace,
  postPluginMarketplaceRefresh,
  deletePluginMarketplace,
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
const MARKETPLACE_NOT_FOUND = { error: 'marketplace_not_found' } as const;
const PLUGIN_NOT_FOUND = { error: 'plugin_not_found' } as const;
const REPOSITORY_NOT_FOUND = { error: 'repository_not_found' } as const;
const REPOSITORY_UNAVAILABLE = { error: 'repository_unavailable' } as const;
const PLUGIN_MOVED = { error: 'plugin_moved' } as const;

/** A reached limit for reading GitHub, in words, and when it resets. */
const rateLimited = (limit: { by: 'github' | 'workspace'; resetsAt: string | null }) => ({
  error: 'github_rate_limited' as const,
  message: rateLimitWords(limit),
  resetsAt: limit.resetsAt,
});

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

  app.openapi({ ...postPluginMarketplace, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await plugins.addMarketplace(c.var.caller, c.req.valid('json'));
    switch (answer.kind) {
      case 'added':
        return c.json(answer.marketplace, 201);
      case 'invalid-marketplace':
        return c.json({ error: 'invalid_marketplace', problems: answer.problems } as const, 400);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'repository-not-found':
        return c.json(REPOSITORY_NOT_FOUND, 404);
      case 'exists':
        return c.json({ error: 'marketplace_exists' } as const, 409);
      case 'repository-unavailable':
        return c.json(REPOSITORY_UNAVAILABLE, 503);
      case 'rate-limited':
        return c.json(rateLimited(answer), 503);
    }
  });

  app.openapi({ ...getPluginMarketplace, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const answer = await plugins.marketplace(c.var.caller, c.req.valid('param').marketplaceId);
    if (answer.kind === 'marketplace-not-found') return c.json(MARKETPLACE_NOT_FOUND, 404);
    return c.json(answer.marketplace, 200);
  });

  app.openapi({ ...postPluginMarketplaceRefresh, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const { marketplaceId } = c.req.valid('param');
    const answer = await plugins.refreshMarketplace(c.var.caller, marketplaceId);
    switch (answer.kind) {
      case 'refreshed':
        return c.json(answer.marketplace, 200);
      case 'invalid-marketplace':
        return c.json({ error: 'invalid_marketplace', problems: answer.problems } as const, 400);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'marketplace-not-found':
        return c.json(MARKETPLACE_NOT_FOUND, 404);
      case 'repository-not-found':
        return c.json(REPOSITORY_NOT_FOUND, 404);
      case 'repository-unavailable':
        return c.json(REPOSITORY_UNAVAILABLE, 503);
      case 'rate-limited':
        return c.json(rateLimited(answer), 503);
    }
  });

  app.openapi({ ...deletePluginMarketplace, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const { marketplaceId } = c.req.valid('param');
    const answer = await plugins.removeMarketplace(c.var.caller, marketplaceId);
    switch (answer.kind) {
      case 'removed':
        return c.body(null, 204);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'marketplace-not-found':
        return c.json(MARKETPLACE_NOT_FOUND, 404);
      case 'in-use':
        return c.json({ error: 'marketplace_in_use', plugins: answer.plugins } as const, 409);
    }
  });

  app.openapi({ ...getPluginPreview, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const { marketplaceId, name } = c.req.valid('param');
    const answer = await plugins.preview(c.var.caller, marketplaceId, name);
    switch (answer.kind) {
      case 'read':
        return c.json(answer.preview, 200);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'marketplace-not-found':
        return c.json(MARKETPLACE_NOT_FOUND, 404);
      case 'plugin-not-found':
        return c.json(PLUGIN_NOT_FOUND, 404);
      case 'repository-not-found':
        return c.json(REPOSITORY_NOT_FOUND, 404);
      case 'invalid-plugin':
        return c.json({ error: 'invalid_plugin', problems: answer.problems } as const, 422);
      case 'repository-unavailable':
        return c.json(REPOSITORY_UNAVAILABLE, 503);
      case 'rate-limited':
        return c.json(rateLimited(answer), 503);
    }
  });

  app.openapi({ ...postPluginInstall, middleware: [caller] as const }, async (c) => {
    c.header('cache-control', 'no-store');
    const { marketplaceId, name } = c.req.valid('param');
    const approved = c.req.valid('json');
    const answer = await plugins.install(c.var.caller, marketplaceId, name, approved);
    switch (answer.kind) {
      case 'installed':
        return c.json({ installed: answer.installed, missing: answer.missing }, 201);
      case 'not-allowed':
        return c.json(NOT_ALLOWED, 403);
      case 'marketplace-not-found':
        return c.json(MARKETPLACE_NOT_FOUND, 404);
      case 'plugin-not-found':
        return c.json(PLUGIN_NOT_FOUND, 404);
      case 'repository-not-found':
        return c.json(REPOSITORY_NOT_FOUND, 404);
      case 'moved':
        return c.json(PLUGIN_MOVED, 409);
      case 'already-installed':
        return c.json({ error: 'already_installed' } as const, 409);
      case 'invalid-plugin':
        return c.json({ error: 'invalid_plugin', problems: answer.problems } as const, 422);
      case 'repository-unavailable':
        return c.json(REPOSITORY_UNAVAILABLE, 503);
      case 'rate-limited':
        return c.json(rateLimited(answer), 503);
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
      case 'repository-not-found':
        return c.json(REPOSITORY_NOT_FOUND, 404);
      case 'unlisted':
        return c.json({ error: 'plugin_unlisted' } as const, 409);
      case 'invalid-plugin':
        return c.json({ error: 'invalid_plugin', problems: answer.problems } as const, 422);
      case 'repository-unavailable':
        return c.json(REPOSITORY_UNAVAILABLE, 503);
      case 'rate-limited':
        return c.json(rateLimited(answer), 503);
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
      case 'repository-not-found':
        return c.json(REPOSITORY_NOT_FOUND, 404);
      case 'moved':
        return c.json(PLUGIN_MOVED, 409);
      case 'unlisted':
        return c.json({ error: 'plugin_unlisted' } as const, 409);
      case 'invalid-plugin':
        return c.json({ error: 'invalid_plugin', problems: answer.problems } as const, 422);
      case 'repository-unavailable':
        return c.json(REPOSITORY_UNAVAILABLE, 503);
      case 'rate-limited':
        return c.json(rateLimited(answer), 503);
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
