import { describe, expect, it } from 'vitest';
import {
  COMMANDS_SECTION_ID,
  HOOKS_SECTION_ID,
  hashOfMarketplace,
  hashOfPlugin,
  PLUGINS_HASH_LIST,
  PLUGINS_SECTION_ID,
  pluginsRouteKey,
  pluginsRouteOfHash,
  SKILLS_SECTION_ID,
  SUBAGENTS_SECTION_ID,
} from './pluginsRoute';
import { sectionIdOfHash } from './sections';

describe('the plugin pages’ addresses', () => {
  it('are sections’ ids, which the dashboard reads', () => {
    expect([
      PLUGINS_SECTION_ID,
      SKILLS_SECTION_ID,
      SUBAGENTS_SECTION_ID,
      COMMANDS_SECTION_ID,
      HOOKS_SECTION_ID,
    ]).toEqual(['plugins', 'skills', 'subagents', 'commands', 'hooks']);
    for (const hash of [PLUGINS_HASH_LIST, hashOfPlugin('i-1'), hashOfMarketplace('m-1')]) {
      expect(sectionIdOfHash(hash)).toBe(PLUGINS_SECTION_ID);
    }
  });
});

describe('pluginsRouteOfHash', () => {
  it('reads the list', () => {
    for (const hash of ['#/plugins', '#/plugins/', '#/plugins?x=1', '#/plugins/?x']) {
      expect(pluginsRouteOfHash(hash), hash).toEqual({ kind: 'list' });
    }
  });

  it('reads an installed plugin and a marketplace, whatever their ids hold', () => {
    for (const id of ['i-1', '7f1c', 'a/b', 'a?b', 'a b', 'é']) {
      expect(pluginsRouteOfHash(hashOfPlugin(id))).toEqual({ kind: 'plugin', installId: id });
      expect(pluginsRouteOfHash(hashOfMarketplace(id))).toEqual({
        kind: 'marketplace',
        marketplaceId: id,
      });
    }
    expect(pluginsRouteOfHash('#/plugins/i-1/')).toEqual({ kind: 'plugin', installId: 'i-1' });
    expect(pluginsRouteOfHash('#/plugins/marketplaces/m-1?x')).toEqual({
      kind: 'marketplace',
      marketplaceId: 'm-1',
    });
  });

  it('is the list for an address under it that names nothing', () => {
    for (const hash of [
      '#/plugins/marketplaces',
      '#/plugins/marketplaces/',
      '#/plugins/%E0%A4%A',
      '#/plugins/%20',
      '#/plugins/%00',
      '#/plugins/i-1/skills',
      '#/plugins/marketplaces/m-1/review-kit',
      `#/plugins/${'a'.repeat(201)}`,
    ]) {
      expect(pluginsRouteOfHash(hash), hash).toEqual({ kind: 'list' });
    }
  });

  it('is null for a hash that is not the section’s', () => {
    for (const hash of ['', '#/settings/connections', '#/pluginsx', '#/skills', '#/mcps']) {
      expect(pluginsRouteOfHash(hash), hash).toBeNull();
    }
  });
});

describe('pluginsRouteKey', () => {
  it('names each place apart', () => {
    const keys = [
      pluginsRouteKey({ kind: 'list' }),
      pluginsRouteKey({ kind: 'plugin', installId: 'x' }),
      pluginsRouteKey({ kind: 'marketplace', marketplaceId: 'x' }),
      pluginsRouteKey({ kind: 'marketplace', marketplaceId: 'y' }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});
