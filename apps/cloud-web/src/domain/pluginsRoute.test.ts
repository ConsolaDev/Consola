import { describe, expect, it } from 'vitest';
import {
  hashOfAvailable,
  hashOfLinked,
  hashOfPlugin,
  hashOfSource,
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

const LIST = { kind: 'list', sourceId: null } as const;

describe('the plugin pages’ addresses', () => {
  it('are sections’ ids, which the dashboard reads', () => {
    expect([PLUGINS_SECTION_ID, SKILLS_SECTION_ID]).toEqual(['plugins', 'skills']);
    for (const hash of [PLUGINS_HASH_LIST, hashOfPlugin('i-1'), hashOfLinked('s-1')]) {
      expect(sectionIdOfHash(hash)).toBe(PLUGINS_SECTION_ID);
    }
  });
});

describe('pluginsRouteOfHash', () => {
  it('reads the list', () => {
    for (const hash of ['#/plugins', '#/plugins/', '#/plugins?x=1', '#/plugins/?x']) {
      expect(pluginsRouteOfHash(hash), hash).toEqual(LIST);
    }
  });

  it('reads a plugin, a source and what a link leads to, whatever their ids hold', () => {
    for (const id of ['i-1', '7f1c', 'a/b', 'a?b', 'a b', 'é']) {
      expect(pluginsRouteOfHash(hashOfPlugin(id))).toEqual({ kind: 'plugin', installId: id });
      expect(pluginsRouteOfHash(hashOfSource(id))).toEqual({ kind: 'list', sourceId: id });
      expect(pluginsRouteOfHash(hashOfLinked(id))).toEqual({
        kind: 'from',
        sourceId: id,
        name: null,
      });
      expect(pluginsRouteOfHash(hashOfLinked('s-1', id))).toEqual({
        kind: 'from',
        sourceId: 's-1',
        name: id,
      });
      expect(pluginsRouteOfHash(hashOfAvailable('s-1', id))).toEqual({
        kind: 'available',
        sourceId: 's-1',
        name: id,
      });
    }
    expect(pluginsRouteOfHash('#/plugins/i-1/')).toEqual({ kind: 'plugin', installId: 'i-1' });
    expect(pluginsRouteOfHash('#/plugins/from/s-1?x')).toEqual({
      kind: 'from',
      sourceId: 's-1',
      name: null,
    });
  });

  it('leads the address of a source’s old page to its plugins in the list', () => {
    expect(pluginsRouteOfHash('#/plugins/marketplaces/s-1')).toEqual({
      kind: 'list',
      sourceId: 's-1',
    });
    expect(pluginsRouteOfHash('#/plugins/marketplaces/s-1/review-kit')).toEqual({
      kind: 'available',
      sourceId: 's-1',
      name: 'review-kit',
    });
  });

  it('is the list for an address under it that names nothing', () => {
    for (const hash of [
      '#/plugins/marketplaces',
      '#/plugins/marketplaces/',
      '#/plugins/marketplaces/s-1/review-kit/more',
      '#/plugins/%E0%A4%A',
      '#/plugins/%20',
      '#/plugins/%00',
      '#/plugins/i-1/skills',
      '#/plugins/available',
      '#/plugins/available/s-1',
      '#/plugins/available/s-1/',
      '#/plugins/available/s-1/review-kit/more',
      '#/plugins/from',
      '#/plugins/from/s-1/review-kit/more',
      '#/plugins/sources',
      '#/plugins/sources/s-1/review-kit',
      `#/plugins/${'a'.repeat(201)}`,
    ]) {
      expect(pluginsRouteOfHash(hash), hash).toEqual(LIST);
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
  const chosen = { kind: 'list', sourceId: 'x' } as const;
  const installed = { kind: 'plugin', installId: 'x' } as const;
  const available = { kind: 'available', sourceId: 'x', name: 'kit' } as const;
  const linked = { kind: 'from', sourceId: 'x', name: null } as const;
  const listed = { kind: 'from', sourceId: 'x', name: 'kit' } as const;
  const other = { kind: 'from', sourceId: 'y', name: null } as const;

  it('names each place apart', () => {
    const keys = [LIST, chosen, installed, available, linked, listed, other].map(pluginsRouteKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('names the page a drawer is over, and goes back to it', () => {
    expect(new Set([LIST, chosen, installed, available].map(pluginsPageKey)).size).toBe(1);
    expect(pluginsPageKey(listed)).toBe(pluginsPageKey(linked));
    expect(pluginsPageKey(other)).not.toBe(pluginsPageKey(linked));
    expect([installed, available, listed].map(hashUnder)).toEqual([
      PLUGINS_HASH_LIST,
      PLUGINS_HASH_LIST,
      hashOfLinked('x'),
    ]);
  });
});
