import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * `testing/` is the browser tests' (a fake of every bridge, mount helpers):
 * the app's build follows imports from `main.tsx`, so one import of it from
 * the app would ship a fake preload. And the one file the website's demo
 * ships from here, the browser's stand-in, imports no test code.
 */
const RENDERER = path.resolve(__dirname, '..');
const TESTING = __dirname;

/** Every source file under `folder`, as an absolute path. */
function sources(folder: string): string[] {
  return fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** What a file imports or loads, by the specifier it names. */
function specifiers(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8');
  return [...text.matchAll(/(?:from|import|import\()\s*['"]([^'"]+)['"]/g)].map(
    (match) => match[1] ?? '',
  );
}

const isTest = (file: string) => /\.test\.tsx?$/.test(file);

describe('the browser tests’ helpers', () => {
  it('are imported by no module of the app', () => {
    const offenders = sources(RENDERER)
      .filter((file) => !file.startsWith(TESTING + path.sep) && !isTest(file))
      .flatMap((file) =>
        specifiers(file)
          .filter((specifier) => specifier.startsWith('.'))
          .filter((specifier) => {
            const target = path.resolve(path.dirname(file), specifier);
            return target === TESTING || target.startsWith(TESTING + path.sep);
          })
          .map((specifier) => `${path.relative(RENDERER, file)} imports ${specifier}`),
      );
    expect(offenders).toEqual([]);
  });

  it('let the website’s demo ship the browser’s stand-in, which loads no test code', () => {
    const imported = specifiers(path.join(TESTING, 'browserStandIn.ts'));
    expect(imported.length).toBeGreaterThan(0);
    for (const specifier of imported) {
      expect(specifier, specifier).toMatch(/^\.\.\/\.\.\/shared\//);
    }
  });
});
