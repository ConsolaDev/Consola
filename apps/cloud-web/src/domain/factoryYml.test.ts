import { describe, expect, it } from 'vitest';
import { checkFactory } from './factoryCheck';
import { factoryYmlFixOf, factoryYmlFor, identityOf, withRenameCarried } from './factoryYml';

const catalog = { name: 'Catalog reviews', alias: 'catalog-reviews' };

/** What the page's check says of a factory whose only file is this `factory.yml`. */
const problemsOf = (text: string) => checkFactory([{ path: 'factory.yml', content: text }]);

describe('factoryYmlFor', () => {
  it('names the factory in the current version, with no repositories yet, and passes the check', () => {
    const text = factoryYmlFor(catalog);
    expect(text).toMatch(/^version: 2$/m);
    expect(text).toMatch(/^name: Catalog reviews$/m);
    expect(text).toMatch(/^alias: catalog-reviews$/m);
    expect(text).toMatch(/^repos: \[\]$/m);
    expect(problemsOf(text)).toEqual([]);
  });
});

describe('withRenameCarried', () => {
  const base = factoryYmlFor(catalog);
  const renamed = base
    .replace('name: Catalog reviews', 'name: Storefront reviews')
    .replace('alias: catalog-reviews', 'alias: storefront');

  it('carries a rename saved since into the person’s own edits of factory.yml', () => {
    const mine = base.replace('repos: []', 'repos: [sprocket/catalog-portal]');
    expect(withRenameCarried(mine, base, renamed)).toBe(
      renamed.replace('repos: []', 'repos: [sprocket/catalog-portal]'),
    );
  });

  it('carries only what the person left as it was', () => {
    const mine = base.replace('name: Catalog reviews', 'name: Our reviews');
    expect(withRenameCarried(mine, base, renamed)).toBe(
      mine.replace('alias: catalog-reviews', 'alias: storefront'),
    );
  });

  it('changes nothing when their version did not rename it, or a file cannot be read', () => {
    const mine = base.replace('repos: []', 'repos: [sprocket/catalog-portal]');
    const theirs = base.replace('repos: []', 'repos: [sprocket/storefront]');
    expect(withRenameCarried(mine, base, theirs)).toBe(mine);
    const broken = 'name: [unclosed\n';
    expect(withRenameCarried(broken, base, renamed)).toBe(broken);
  });

  it('carries it into a file with other problems, so bringing a rename in never undoes it', () => {
    for (const extra of ['colour: blue\n', 'defaults:\n  model: claude sonnet\n']) {
      const mine = `${base}${extra}`;
      expect(problemsOf(mine), extra).not.toEqual([]);
      expect(withRenameCarried(mine, base, renamed), extra).toBe(`${renamed}${extra}`);
    }
  });
});

describe('identityOf', () => {
  it('is the name and alias the list holds', () => {
    expect(identityOf(catalog)).toEqual(catalog);
  });

  it('suggests an alias from the name where the API gave none yet, never an empty one', () => {
    expect(identityOf({ name: 'Catalog reviews', alias: '' })).toEqual(catalog);
    const text = factoryYmlFor({ name: 'Catalog reviews', alias: '' });
    expect(text).toMatch(/^alias: catalog-reviews$/m);
    expect(problemsOf(text)).toEqual([]);
  });
});

describe('factoryYmlFixOf', () => {
  it('offers a factory with no factory.yml one naming it', () => {
    expect(factoryYmlFixOf(undefined, catalog)).toEqual({
      kind: 'add',
      text: factoryYmlFor(catalog),
    });
  });

  it('offers to move a version 1 file to the current version, its repositories and comments kept', () => {
    const old = '# Where it works.\nversion: 1\nrepos: [sprocket/catalog-portal]\n';
    const fix = factoryYmlFixOf(old, catalog);
    expect(fix).toMatchObject({ kind: 'move', from: 1, to: 2 });
    const text = fix?.text ?? '';
    expect(text).toContain('# Where it works.');
    expect(text).toMatch(/^repos: \[sprocket\/catalog-portal\]$/m);
    expect(text).toMatch(/^name: Catalog reviews$/m);
    expect(text).toMatch(/^alias: catalog-reviews$/m);
    expect(problemsOf(text)).toEqual([]);
  });

  it("keeps a version 1 file's own name and alias, and its other problems for the person", () => {
    const old = 'version: 1\nname: Ours\nrepos: []\nautomations: []\n';
    const text = factoryYmlFixOf(old, catalog)?.text ?? '';
    expect(text).toMatch(/^name: Ours$/m);
    expect(text).toMatch(/^alias: catalog-reviews$/m);
    expect(problemsOf(text).map((problem) => problem.message)).toEqual([
      expect.stringContaining('`automations:` is in the old steps format'),
    ]);
  });

  it('offers nothing for a current file, one it cannot read, or a version it does not know', () => {
    for (const text of [
      factoryYmlFor(catalog),
      `${factoryYmlFor(catalog)}colour: blue\n`,
      'name: [unclosed\n',
      'version: 3\n',
      'version: 0\n',
      'repos: []\n',
    ]) {
      expect(factoryYmlFixOf(text, catalog), text).toBeNull();
    }
  });
});
