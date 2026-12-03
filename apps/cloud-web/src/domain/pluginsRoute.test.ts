import { describe, expect, it } from 'vitest';
import {
  hashOfAvailable,
  hashOfListed,
  hashOfMarketplace,
  hashOfPlugin,
  hashUnder,
  PLUGINS_HASH_LIST,
  PLUGINS_SECTION_ID,
  pluginsHashOfOldPart,
  pluginsPageKey,
  pluginsRouteKey,
  pluginsRouteOfHash,
  SKILLS_SECTION_ID,
} from './pluginsRoute';
import { sectionIdOfHash } from './sections';

describe('the plugin pages’ addresses', () => {
  it('are sections’ ids, which the dashboard reads', () => {
    expect([PLUGINS_SECTION_ID, SKILLS_SECTION_ID]).toEqual(['plugins', 'skills']);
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
        name: null,
      });
      expect(pluginsRouteOfHash(hashOfListed('m-1', id))).toEqual({
        kind: 'marketplace',
        marketplaceId: 'm-1',
        name: id,
      });
      expect(pluginsRouteOfHash(hashOfAvailable('m-1', id))).toEqual({
        kind: 'available',
        marketplaceId: 'm-1',
        name: id,
      });
    }
    expect(pluginsRouteOfHash('#/plugins/i-1/')).toEqual({ kind: 'plugin', installId: 'i-1' });
    expect(pluginsRouteOfHash('#/plugins/marketplaces/m-1?x')).toEqual({
      kind: 'marketplace',
      marketplaceId: 'm-1',
      name: null,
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
      '#/plugins/marketplaces/m-1/review-kit/more',
      '#/plugins/available',
      '#/plugins/available/m-1',
      '#/plugins/available/m-1/',
      '#/plugins/available/m-1/review-kit/more',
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

describe('an address of a section Customize no longer has', () => {
  it('leads to Plugins', () => {
    for (const section of ['subagents', 'commands', 'hooks']) {
      for (const rest of ['', '/', '/x', '?x=1']) {
        expect(pluginsHashOfOldPart(`#/${section}${rest}`)).toBe(PLUGINS_HASH_LIST);
      }
    }
    for (const hash of ['', '#/plugins', '#/skills', '#/mcps', '#/hooksx', '#/plugins/hooks']) {
      expect(pluginsHashOfOldPart(hash), hash).toBeNull();
    }
  });
});

describe('a place’s names', () => {
  const list = { kind: 'list' } as const;
  const installed = { kind: 'plugin', installId: 'x' } as const;
  const available = { kind: 'available', marketplaceId: 'x', name: 'kit' } as const;
  const marketplace = { kind: 'marketplace', marketplaceId: 'x', name: null } as const;
  const listed = { kind: 'marketplace', marketplaceId: 'x', name: 'kit' } as const;
  const other = { kind: 'marketplace', marketplaceId: 'y', name: null } as const;

  it('names each place apart', () => {
    const keys = [list, installed, available, marketplace, listed, other].map(pluginsRouteKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('names the page a drawer is over, and goes back to it', () => {
    expect(new Set([list, installed, available].map(pluginsPageKey)).size).toBe(1);
    expect(pluginsPageKey(listed)).toBe(pluginsPageKey(marketplace));
    expect(pluginsPageKey(other)).not.toBe(pluginsPageKey(marketplace));
    expect([installed, available, listed].map(hashUnder)).toEqual([
      PLUGINS_HASH_LIST,
      PLUGINS_HASH_LIST,
      hashOfMarketplace('x'),
    ]);
  });
});
