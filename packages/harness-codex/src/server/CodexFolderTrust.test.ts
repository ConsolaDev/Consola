import * as NodeServices from '@effect/platform-node/NodeServices';
import { assert, describe, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';

import { codexTrustedFolders, readCodexFolderTrust } from './CodexFolderTrust.ts';

describe('codexTrustedFolders', () => {
  it('reads the folders a projects table trusts, in either quoting, and no others', () => {
    const trusted = codexTrustedFolders(
      [
        'model = "gpt-5"',
        '[projects."/Users/sprocket/catalog-portal"]',
        'trust_level = "trusted" # the person answered Codex',
        String.raw`[projects.'/Users/sprocket/literal \ path']`,
        "trust_level = 'trusted'",
        String.raw`[projects."/Users/sprocket/escaped \"quote\""]`,
        'trust_level = "trusted"',
        '[projects."/Users/sprocket/untrusted"]',
        'trust_level = "untrusted"',
        '[projects."/Users/sprocket/later"]',
        '[profiles.other]',
        'trust_level = "trusted"',
      ].join('\n'),
    );
    assert.deepEqual(
      [...trusted],
      [
        '/Users/sprocket/catalog-portal',
        String.raw`/Users/sprocket/literal \ path`,
        '/Users/sprocket/escaped "quote"',
      ],
    );
  });

  it('follows no inline table or dotted key: those read untrusted', () => {
    const trusted = codexTrustedFolders(
      [
        'projects = { "/Users/sprocket/inline" = { trust_level = "trusted" } }',
        '[projects]',
        '"/Users/sprocket/dotted".trust_level = "trusted"',
      ].join('\n'),
    );
    assert.equal(trusted.size, 0);
  });
});

describe('readCodexFolderTrust', () => {
  it.effect(
    "trusts the folder's real path or its repository's, from the instance's Codex home",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
        const codexHome = `${root}/codex-home`;
        const repository = `${root}/catalog-portal`;
        const nested = `${repository}/packages/web`;
        const outside = `${root}/elsewhere/inner`;
        yield* fileSystem.makeDirectory(codexHome, { recursive: true });
        yield* fileSystem.makeDirectory(`${repository}/.git`, { recursive: true });
        yield* fileSystem.makeDirectory(nested, { recursive: true });
        yield* fileSystem.makeDirectory(outside, { recursive: true });
        yield* fileSystem.symlink(repository, `${root}/link`);
        const trust = (cwd: string, homePath = codexHome, environment: NodeJS.ProcessEnv = {}) =>
          readCodexFolderTrust({ homePath, cwd, environment });

        // No record: untrusted.
        assert.equal(yield* trust(repository), 'untrusted');
        yield* fileSystem.writeFileString(
          `${codexHome}/config.toml`,
          [
            `[projects.${JSON.stringify(repository)}]`,
            'trust_level = "trusted"',
            `[projects.${JSON.stringify(`${root}/elsewhere`)}]`,
            'trust_level = "trusted"',
          ].join('\n'),
        );
        assert.equal(yield* trust(repository), 'trusted');
        // A folder inside the repository, and the repository through a link, by its real path.
        assert.equal(yield* trust(nested), 'trusted');
        assert.equal(yield* trust(`${root}/link`), 'trusted');
        // A parent that is no repository's own trusts nothing below it.
        assert.equal(yield* trust(outside), 'untrusted');
        // The environment's CODEX_HOME stands in for an instance that names none.
        assert.equal(yield* trust(repository, '', { CODEX_HOME: codexHome }), 'trusted');
        assert.equal(yield* trust(repository, `${root}/other-home`), 'untrusted');
        assert.equal(yield* trust(`${root}/missing`), 'untrusted');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
