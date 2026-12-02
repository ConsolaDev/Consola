/*
 * The hooks a plugin declares, for a person to read: Consola runs none. Internal.
 */
import type { Folder } from './folder';
import { HOOKS_MAX, LINE_CHARS_MAX, VALUE_CHARS_MAX } from './limits';
import { isRecord, labelOf, lineOf, own, quoted, readJsonObject, shownText } from './text';
import type { JsonRecord, Problems } from './text';
import type { PluginHook } from './types';

const DEFAULT_HOOKS = 'hooks/hooks.json';

/** An argument as a person would read it in a command line. */
const shownArgument = (arg: string): string =>
  /[\s"']/.test(arg) || arg === '' ? JSON.stringify(arg) : arg;

/** What a handler runs: its command and arguments, its address, its prompt or its MCP tool. */
function runs(handler: JsonRecord): string | undefined {
  const command = own(handler, 'command');
  if (typeof command === 'string') {
    const given = own(handler, 'args');
    const args = Array.isArray(given) ? given.filter((arg) => typeof arg === 'string') : [];
    return shownText([command, ...args.map(shownArgument)].join(' '), VALUE_CHARS_MAX);
  }
  for (const key of ['url', 'prompt'] as const) {
    const value = own(handler, key);
    if (typeof value === 'string') return shownText(value, VALUE_CHARS_MAX);
  }
  const tool = lineOf(own(handler, 'tool'));
  if (tool === undefined) return undefined;
  const server = lineOf(own(handler, 'server'));
  return server === undefined ? tool : `${server}/${tool}`;
}

function eventHooks(event: string, groups: unknown, say: (message: string) => void): PluginHook[] {
  if (!Array.isArray(groups)) {
    say(`\`hooks\` has ${quoted(event)}, which is not a list.`);
    return [];
  }
  const hooks: PluginHook[] = [];
  for (const group of groups) {
    const handlers = isRecord(group) ? own(group, 'hooks') : undefined;
    if (!isRecord(group) || !Array.isArray(handlers)) {
      say(`${quoted(event)} holds an entry with no \`hooks\` list.`);
      continue;
    }
    const matcher = lineOf(own(group, 'matcher'), LINE_CHARS_MAX);
    for (const handler of handlers) {
      const command = isRecord(handler) ? runs(handler) : undefined;
      const type =
        (isRecord(handler) ? lineOf(own(handler, 'type'), 50) : undefined) ??
        (command === undefined ? undefined : 'command');
      if (type === undefined) {
        say(`${quoted(event)} holds a hook that does not say what it is (\`type\`).`);
        continue;
      }
      hooks.push({
        event,
        ...(matcher === undefined ? {} : { matcher }),
        type,
        ...(command === undefined ? {} : { command }),
      });
    }
  }
  return hooks;
}

function mapHooks(map: JsonRecord, path: string, problems: Problems): PluginHook[] {
  const hooks: PluginHook[] = [];
  for (const [key, groups] of Object.entries(map)) {
    const event = labelOf(key);
    if (event === undefined) problems.add(path, `\`hooks\` has ${quoted(key)}, which is no event.`);
    else hooks.push(...eventHooks(event, groups, (message) => problems.add(path, message)));
  }
  return hooks;
}

type HooksRead = {
  hooks: PluginHook[];
  /** It also lists modules that run inside Claude Code. */
  modules: boolean;
};

function fileHooks(folder: Folder, path: string, problems: Problems): HooksRead {
  const text = folder.text(path);
  if (text === undefined) {
    problems.add(path, 'It is not text.');
    return { hooks: [], modules: false };
  }
  const read = readJsonObject(text);
  if (!read.ok) {
    problems.add(path, read.message);
    return { hooks: [], modules: false };
  }
  const modules = Array.isArray(own(read.value, 'modules'));
  const map = own(read.value, 'hooks');
  if (isRecord(map)) return { hooks: mapHooks(map, path, problems), modules };
  if (!modules) problems.add(path, 'It has no `hooks` (`{ "hooks": { … } }`).');
  return { hooks: [], modules };
}

/** A `hooks` key: a file, an inline map, or a list of either. */
function declaredHooks(
  folder: Folder,
  declared: unknown,
  declaredIn: string,
  problems: Problems,
): HooksRead {
  const all: HooksRead = { hooks: [], modules: false };
  for (const item of Array.isArray(declared) ? declared : [declared]) {
    if (item === undefined || item === null) continue;
    if (isRecord(item)) {
      const wrapped = own(item, 'hooks');
      all.hooks.push(...mapHooks(isRecord(wrapped) ? wrapped : item, declaredIn, problems));
      continue;
    }
    const path = folder.componentFile('hooks', item, declaredIn, problems);
    // Written out, the default file is the one read already.
    if (path === undefined || path === DEFAULT_HOOKS) continue;
    const read = fileHooks(folder, path, problems);
    all.hooks.push(...read.hooks);
    all.modules = all.modules || read.modules;
  }
  return all;
}

/**
 * Every hook: `hooks/hooks.json`, then the manifest's, then the marketplace entry's, which takes the
 * place of the manifest's for each event it names.
 */
export function hooksOf(
  folder: Folder,
  declarations: ReadonlyArray<{ value: unknown; path: string }>,
  problems: Problems,
): HooksRead {
  const file = folder.has(DEFAULT_HOOKS)
    ? fileHooks(folder, DEFAULT_HOOKS, problems)
    : { hooks: [], modules: false };
  let declared: PluginHook[] = [];
  let { modules } = file;
  for (const { value, path } of declarations) {
    const read = declaredHooks(folder, value, path, problems);
    const events = new Set(read.hooks.map((hook) => hook.event));
    declared = [...declared.filter((hook) => !events.has(hook.event)), ...read.hooks];
    modules = modules || read.modules;
  }
  const hooks = [...file.hooks, ...declared];
  if (hooks.length > HOOKS_MAX) {
    problems.add('', `It has ${hooks.length} hooks; Consola reads the first ${HOOKS_MAX}.`);
  }
  return { hooks: hooks.slice(0, HOOKS_MAX), modules };
}
