/*
 * The hooks a plugin declares, for a person to read: Consola runs none. Internal.
 */
import { redacted, safeArguments } from './credentials';
import type { Folder } from './folder';
import { HOOKS_MAX, MCP_ARGS_MAX, PATHS_MAX, VALUE_CHARS_MAX } from './limits';
import { cut, isRecord, labelOf, lineOf, own, quoted, readJsonObject, visibleText } from './text';
import type { JsonRecord, Problems } from './text';
import type { PluginHook } from './types';

const DEFAULT_HOOKS = 'hooks/hooks.json';
/** The longest command read. Past it, part of a credential could be shown whole. */
const READ_MAX = VALUE_CHARS_MAX * 4;

type Say = (message: string) => void;

/** Hooks up to the cap. Nothing is read once it is full. */
type HookList = { hooks: PluginHook[]; modules: boolean; isCut: boolean };

const emptyList = (): HookList => ({ hooks: [], modules: false, isCut: false });

function isFull(list: HookList): boolean {
  if (list.hooks.length < HOOKS_MAX) return false;
  list.isCut = true;
  return true;
}

/** An argument as a person would read it in a command line. */
const shownArgument = (arg: string): string =>
  /[\s"']/.test(arg) || arg === '' ? JSON.stringify(arg) : arg;

/** What a hook runs, cleaned, then with its credentials taken out, then cut: in that order. */
function shown(written: string, inShell: boolean, say: Say): string | undefined {
  if (written.length > READ_MAX) {
    say('runs something too long to show.');
    return undefined;
  }
  const safe = redacted(visibleText(written, READ_MAX), inShell);
  if (safe.removed) say('writes what looks like a credential, so it was left out.');
  return cut(safe.text, VALUE_CHARS_MAX);
}

function shownArguments(given: unknown, say: Say): string {
  if (!Array.isArray(given)) return '';
  const texts = given
    .slice(0, MCP_ARGS_MAX)
    .filter((arg) => typeof arg === 'string')
    .map((arg) => visibleText(arg, READ_MAX));
  const safe = safeArguments(texts);
  if (safe.removed) say('writes what looks like a credential, so it was left out.');
  return safe.args.map((arg) => ` ${shownArgument(arg)}`).join('');
}

/** What a handler runs: its command and arguments, its address, its prompt or its MCP tool. */
function runs(handler: JsonRecord, say: Say): string | undefined {
  const command = own(handler, 'command');
  if (typeof command === 'string') {
    const line = `${command}${shownArguments(own(handler, 'args'), say)}`;
    return shown(line, true, say);
  }
  for (const key of ['url', 'prompt'] as const) {
    const value = own(handler, key);
    if (typeof value === 'string') return shown(value, false, say);
  }
  const tool = lineOf(own(handler, 'tool'));
  if (tool === undefined) return undefined;
  const server = lineOf(own(handler, 'server'));
  return shown(server === undefined ? tool : `${server}/${tool}`, false, say);
}

function addEvent(list: HookList, event: string, groups: unknown, say: Say): void {
  if (!Array.isArray(groups)) {
    say(`\`hooks\` has ${quoted(event)}, which is not a list.`);
    return;
  }
  for (const group of groups) {
    if (isFull(list)) return;
    const handlers = isRecord(group) ? own(group, 'hooks') : undefined;
    if (!isRecord(group) || !Array.isArray(handlers)) {
      say(`${quoted(event)} holds an entry with no \`hooks\` list.`);
      continue;
    }
    const matcher = lineOf(own(group, 'matcher'));
    for (const handler of handlers) {
      if (isFull(list)) return;
      const command = isRecord(handler)
        ? runs(handler, (message) => say(`A hook of ${quoted(event)} ${message}`))
        : undefined;
      const type =
        (isRecord(handler) ? lineOf(own(handler, 'type'), 50) : undefined) ??
        (command === undefined ? undefined : 'command');
      if (type === undefined) {
        say(`${quoted(event)} holds a hook that does not say what it is (\`type\`).`);
        continue;
      }
      const hook: PluginHook = { event, type };
      if (matcher !== undefined) hook.matcher = matcher;
      if (command !== undefined) hook.command = command;
      list.hooks.push(hook);
    }
  }
}

function addMap(list: HookList, map: JsonRecord, path: string, problems: Problems): void {
  for (const [key, groups] of Object.entries(map)) {
    if (isFull(list)) return;
    const event = labelOf(key);
    if (event === undefined) problems.add(path, `\`hooks\` has ${quoted(key)}, which is no event.`);
    else addEvent(list, event, groups, (message) => problems.add(path, message));
  }
}

function addFile(list: HookList, folder: Folder, path: string, problems: Problems): void {
  const text = folder.text(path);
  if (text === undefined) {
    problems.add(path, 'It is not text.');
    return;
  }
  const read = readJsonObject(text);
  if (!read.ok) {
    problems.add(path, read.message);
    return;
  }
  const modules = Array.isArray(own(read.value, 'modules'));
  list.modules = list.modules || modules;
  const map = own(read.value, 'hooks');
  if (isRecord(map)) addMap(list, map, path, problems);
  else if (!modules) problems.add(path, 'It has no `hooks` (`{ "hooks": { … } }`).');
}

/** A `hooks` key: a file, an inline map, or a list of either. */
function declaredHooks(
  folder: Folder,
  declared: unknown,
  declaredIn: string,
  problems: Problems,
): HookList {
  const list = emptyList();
  // Written out, the default file is the one read already.
  const read = new Set([DEFAULT_HOOKS]);
  const items: unknown[] = [...new Set<unknown>(Array.isArray(declared) ? declared : [declared])];
  if (items.length > PATHS_MAX) {
    problems.add(declaredIn, `\`hooks\` names more than the ${PATHS_MAX} files Consola reads.`);
  }
  for (const item of items.slice(0, PATHS_MAX)) {
    if (item === undefined || item === null) continue;
    if (isRecord(item)) {
      const wrapped = own(item, 'hooks');
      addMap(list, isRecord(wrapped) ? wrapped : item, declaredIn, problems);
      continue;
    }
    const path = folder.componentFile('hooks', item, declaredIn, problems);
    if (path === undefined || read.has(path)) continue;
    read.add(path);
    addFile(list, folder, path, problems);
  }
  return list;
}

/**
 * Every hook: `hooks/hooks.json`, then the manifest's, then the marketplace entry's, which takes the
 * place of the manifest's for each event it names.
 */
export function hooksOf(
  folder: Folder,
  declarations: ReadonlyArray<{ value: unknown; path: string }>,
  problems: Problems,
): { hooks: PluginHook[]; modules: boolean } {
  const file = emptyList();
  if (folder.has(DEFAULT_HOOKS)) addFile(file, folder, DEFAULT_HOOKS, problems);
  let declared: PluginHook[] = [];
  let { modules, isCut } = file;
  for (const { value, path } of declarations) {
    const read = declaredHooks(folder, value, path, problems);
    const events = new Set(read.hooks.map((hook) => hook.event));
    declared = [...declared.filter((hook) => !events.has(hook.event)), ...read.hooks];
    modules = modules || read.modules;
    isCut = isCut || read.isCut;
  }
  const hooks = [...file.hooks, ...declared];
  if (isCut || hooks.length > HOOKS_MAX) {
    problems.add('', `It has more than the ${HOOKS_MAX} hooks Consola reads.`);
  }
  return { hooks: hooks.slice(0, HOOKS_MAX), modules };
}
