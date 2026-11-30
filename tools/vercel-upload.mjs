// Copies what Vercel uploads for the website, the tracked files `.vercelignore` lets through, into
// a folder of its own. CI's Website job builds the site there, as Vercel does, so a file the site
// needs that the upload leaves out fails a pull request rather than main's deployment: a pull
// request that touches only the desktop or a package it bundles gets no preview to fail on
// (`tools/vercel-ignore.mjs`).
//
// Usage: node tools/vercel-upload.mjs <folder>
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inputsOf } from './vercel-ignore.mjs';

/**
 * The files among `files` that Vercel uploads: each one under an input of the allow-list.
 *
 * @param {string[]} files paths from the repository's root
 * @param {string} vercelignore
 * @returns {string[]}
 */
export function uploadedOf(files, vercelignore) {
  const inputs = inputsOf(vercelignore);
  return files.filter((file) =>
    inputs.some((input) => file === input || file.startsWith(`${input}/`)),
  );
}

const invokedDirectly = process.argv[1] === import.meta.filename;
if (invokedDirectly) {
  const target = process.argv[2];
  if (!target) throw new Error('Usage: node tools/vercel-upload.mjs <folder>');
  const root = dirname(import.meta.dirname);
  const folder = resolve(target);
  mkdirSync(folder, { recursive: true });
  if (readdirSync(folder).length > 0) throw new Error(`${folder} is not empty.`);
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const files = uploadedOf(tracked, readFileSync(join(root, '.vercelignore'), 'utf8'));
  for (const file of files) {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    copyFileSync(join(root, file), join(folder, file));
  }
  console.log(`Copied the ${files.length} files Vercel uploads into ${folder}.`);
}
