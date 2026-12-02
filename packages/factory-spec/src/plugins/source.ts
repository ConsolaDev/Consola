/*
 * Where a marketplace's entry says its plugin is. Consola fetches from GitHub alone, so every other
 * place is `unsupported`, in words. No message repeats an address: one can hold a password. Internal.
 */
import { refFormatProblem } from '../branchName';
import { insidePath, joined, OUTSIDE } from './paths';
import { isRecord, quoted } from './text';
import type { PluginSource } from './types';

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPOSITORY = /^(?!\.)[A-Za-z0-9._-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;
/** A GitHub repository's address, by https or ssh, with no password in it. */
const GITHUB_ADDRESS =
  /^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)\/?$/i;

/** `owner/name`, or undefined. A `.git` at its end is dropped. */
export function repositoryOf(text: string): string | undefined {
  const parts = text.split('/');
  if (parts.length !== 2) return undefined;
  const [owner, written] = parts;
  const name = written.endsWith('.git') ? written.slice(0, -'.git'.length) : written;
  return OWNER.test(owner) && REPOSITORY.test(name) ? `${owner}/${name}` : undefined;
}

/** The repository a git address names on GitHub, or undefined. */
export function repositoryOfAddress(address: string): string | undefined {
  if (address.length > 500) return undefined;
  const found = GITHUB_ADDRESS.exec(address.trim());
  return found ? repositoryOf(`${found[1]}/${found[2]}`) : undefined;
}

const unsupported = (message: string): PluginSource => ({ kind: 'unsupported', message });

/** A host as an address writes it, when it is one a person could read. Never the rest of the address. */
function hostOf(address: string): string | undefined {
  const found = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^/@\s]*@)?([A-Za-z0-9.-]{1,100})(?=[:/]|$)/i.exec(
    address.slice(0, 500),
  );
  // A host has a dot; without one it could be a name or a password.
  return found?.[1].includes('.') ? found[1].toLowerCase() : undefined;
}

function notOnGitHub(address: string): PluginSource {
  const host = hostOf(address);
  if (host === 'github.com' || host === 'www.github.com') {
    return unsupported('Its address is not one of a GitHub repository (`owner/name`).');
  }
  return unsupported(
    host === undefined
      ? 'Its address is not a GitHub repository, and Consola fetches plugins from GitHub only.'
      : `It is on ${quoted(host)}, and Consola fetches plugins from GitHub only.`,
  );
}

/** The folder, ref and commit an object source adds to its repository, or why they are refused. */
function gitHubSource(repository: string, given: Record<string, unknown>): PluginSource {
  const source: Extract<PluginSource, { kind: 'github' }> = { kind: 'github', repository };
  if (given.path !== undefined && given.path !== null) {
    const path = typeof given.path === 'string' ? insidePath(given.path) : undefined;
    if (path === undefined) {
      return unsupported(`Its \`path\` ${quoted(given.path)} ${OUTSIDE}.`);
    }
    if (path !== '') source.path = path;
  }
  if (given.ref !== undefined && given.ref !== null) {
    if (
      typeof given.ref !== 'string' ||
      given.ref.length > 255 ||
      // `HEAD` is a ref to read from, though never a branch's name.
      (given.ref !== 'HEAD' && refFormatProblem(given.ref) !== null)
    ) {
      return unsupported('Its `ref` is not a branch or a tag.');
    }
    source.ref = given.ref;
  }
  if (given.sha !== undefined && given.sha !== null) {
    // A pin that cannot be read (an empty one too) is never dropped: another commit would be installed.
    if (typeof given.sha !== 'string' || !SHA.test(given.sha)) {
      return unsupported(
        'Its `sha` is not a whole commit: 40 digits and lowercase letters a to f.',
      );
    }
    source.sha = given.sha;
  }
  return source;
}

const NOT_FETCHED: Readonly<Record<string, string>> = {
  npm: 'It is an npm package, which Consola does not fetch.',
  archive: 'It is an archive to download, which Consola does not fetch.',
  command: 'It comes from a command run on a computer, which Consola does not run.',
};

/** A path as written, or no more than what it is when it is an address, which can hold a password. */
const shownPath = (written: string): string =>
  /[@:]/.test(written) ? 'an address' : quoted(written);

/** A relative path, from the marketplace's root. */
function relativeSource(written: string, pluginRoot: string | undefined): PluginSource {
  const bare = !written.includes('/') && written !== '.' && written !== '..';
  const isFromRoot = written === '.' || written.startsWith('./');
  if (!isFromRoot && !(bare && pluginRoot !== undefined)) {
    return unsupported(
      `Its source is ${shownPath(written)}, not a path from the marketplace's root, which starts with \`./\`.`,
    );
  }
  const path = written.includes('://') ? undefined : insidePath(written);
  if (path === undefined) {
    return unsupported(`Its source is ${shownPath(written)}, which ${OUTSIDE}.`);
  }
  return { kind: 'path', path: isFromRoot ? path : joined(pluginRoot ?? '', path) };
}

/**
 * An entry's source. `pluginRoot` is `metadata.pluginRoot` as a folder inside the repository, where
 * a bare name (`review`) is looked for. Anything that cannot be fetched is `unsupported`.
 */
export function sourceOf(value: unknown, pluginRoot: string | undefined): PluginSource {
  if (typeof value === 'string') return relativeSource(value, pluginRoot);
  if (!isRecord(value)) return unsupported('It does not say where the plugin is (`source`).');
  const type = value.source;
  if (type === 'github') {
    const repository = typeof value.repo === 'string' ? repositoryOf(value.repo) : undefined;
    return repository === undefined
      ? unsupported('Its `repo` is not a GitHub repository (`owner/name`).')
      : gitHubSource(repository, value);
  }
  if (type === 'url' || type === 'git-subdir') {
    const { url } = value;
    if (typeof url !== 'string' || url === '') return unsupported('Its source has no `url`.');
    const repository =
      repositoryOfAddress(url) ?? (type === 'git-subdir' ? repositoryOf(url) : undefined);
    if (repository === undefined) return notOnGitHub(url);
    if (type === 'git-subdir' && (typeof value.path !== 'string' || value.path === '')) {
      return unsupported('Its source names no folder (`path`).');
    }
    return gitHubSource(repository, value);
  }
  if (typeof type === 'string' && Object.prototype.hasOwnProperty.call(NOT_FETCHED, type)) {
    return unsupported(NOT_FETCHED[type]);
  }
  return unsupported(
    type === undefined
      ? 'Its source names no kind (`source`).'
      : `Its source is of a kind Consola does not know: ${quoted(type)}.`,
  );
}
