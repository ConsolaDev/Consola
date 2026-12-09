/**
 * An agent team's `factory.yml`: what the factory is, and the settings its runs read.
 *
 *   version: 2                   the file's format (`FACTORY_YML_VERSION`)
 *   name: Code review team       the factory's name, as people see it
 *   alias: code-review-team      its short handle
 *   repos: [owner/name]          the repositories it works in (optional)
 *   defaults:                    what every agent gets unless its agent.md sets it (optional)
 *     harness: claude            the harness it runs on
 *     model: claude-sonnet-5-5   a model of that harness, which needs `harness`
 *
 * The team's own reader, apart from the steps design's (`parseFactoryYml`), which the desktop's
 * automations still run on, so the two files change apart. Every version this reader ever took is
 * read, and `upgraded` alone turns an older one into the current shape. Version 1 is
 * `{ version: 1, repos? }`, the file the steps design wrote; a run reads past the steps keys it may
 * hold, as it always did.
 *
 * Two readers of one text: a run takes `factory` (`factoryYmlOf`), and never stops on a problem of
 * this file, so a version saved before a rule changed runs as it did; the stored check
 * (`checkAgentTeamFiles`) takes `issues`, and refuses any version but the current one. Pure;
 * never throws.
 */
import { LineCounter, isMap, isPair, isScalar, parseDocument, stringify } from 'yaml';
import type { Document, YAMLMap } from 'yaml';
import { closestNode, formatPath, toIssue } from '../issues';
import type { FactorySpecIssue } from '../issues';
import { MODEL_ID_PATTERN, modelIdWords, TEAM_NAME_PATTERN } from '../names';
import { reposSchema } from '../schema';
import { documentValue } from '../yamlValue';
import type { AgentHarness, FactoryDefaults } from './types';

/** The version the stored check takes, and every new `factory.yml` is written in. */
export const FACTORY_YML_VERSION = 2;

/** Every version the reader reads, oldest first. */
export const FACTORY_YML_VERSIONS: readonly number[] = [1, 2];

/** The longest a factory's name may be, in characters once trimmed, as Consola Cloud keeps it. */
export const MAX_FACTORY_NAME_LENGTH = 64;

/** A factory's alias: its short handle, by the rule of an agent's name. */
export const FACTORY_ALIAS_PATTERN = TEAM_NAME_PATTERN;

/** What `suggestFactoryAlias` gives a name with no letter or digit it can use. */
export const FALLBACK_FACTORY_ALIAS = 'factory';

/** A `factory.yml` in the current version's shape, whatever version it is written in. */
export type FactoryYml = {
  /** The version it is written in: `FACTORY_YML_VERSION`, or an older one it was upgraded from. */
  version: number;
  /** The factory's name, trimmed; null in a file written before version 2, which has none. */
  name: string | null;
  /** The factory's handle; null in a file written before version 2, which has none. */
  alias: string | null;
  /** The repositories it works in, each `owner/name`, in the order written. */
  repos: string[];
  defaults: FactoryDefaults;
};

export type FactoryYmlRead = {
  /**
   * The file as a run reads it: undefined when it cannot be read whole at a version this reader
   * knows. An older version's issue saying how to move it does not stop this, nor does a
   * `defaults.model` with no `defaults.harness`, which no agent is given.
   */
  factory: FactoryYml | undefined;
  /** Every problem, as the stored check reports it, each on `factory.yml`. */
  issues: FactorySpecIssue[];
};

const FILE = 'factory.yml';
const OLD_STEPS = 'the old steps format, which factories no longer run';

/** `factory.yml`'s keys the steps design read, and what the team does instead. */
const STEPS_KEYS = new Map([
  [
    'automations',
    `\`automations:\` is in ${OLD_STEPS}. An automation is a file of its own now: \`automations/<name>/automation.md\`.`,
  ],
  [
    'mcpServers',
    `\`mcpServers:\` is in ${OLD_STEPS}. An agent names the MCP servers it uses in its own \`agent.md\`.`,
  ],
]);

const CURRENT_KEYS = ['version', 'name', 'alias', 'repos', 'defaults'];
const VERSION_1_KEYS = new Set(['version', 'repos']);
const DEFAULTS_KEYS = ['harness', 'model'];
/**
 * The defaults that go together: a model is its harness's, so a template's join a file only both
 * at once (`completedFactoryYmlText`).
 */
const PAIRED_DEFAULTS = ['harness', 'model'];
const HARNESSES: readonly AgentHarness[] = ['claude', 'codex'];

/** `a`, `a and b`, `a, b and c`. */
const joinList = (items: readonly string[]) =>
  items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

const code = (key: string) => `\`${key}\``;

const WANTS = `It needs \`version: ${FACTORY_YML_VERSION}\`, the factory's \`name\` and its \`alias\`.`;

/** What the stored check says of a set with no `factory.yml`. */
export const MISSING_FACTORY_YML = `Every factory needs a factory.yml, with \`version: ${FACTORY_YML_VERSION}\`, the factory's \`name\` and its \`alias\`.`;

const SAY = {
  empty: `factory.yml is empty. ${WANTS}`,
  notMapping: `factory.yml is a mapping of keys, such as \`version: ${FACTORY_YML_VERSION}\`.`,
  version: `Expected \`version: ${FACTORY_YML_VERSION}\` at the top of the file.`,
  newer: (version: number) =>
    `This factory.yml is version ${version}, and this Consola reads only versions ${joinList(FACTORY_YML_VERSIONS.map(String))}.`,
  older: (version: number, missing: string[]) =>
    `This factory.yml is version ${version}. Set \`version: ${FACTORY_YML_VERSION}\`${missing.length > 0 ? ` and add ${joinList(missing.map(code))}` : ''}.`,
  unknownKey: (key: string) =>
    `Unknown key \`${key}\` in factory.yml: it takes ${joinList(CURRENT_KEYS.map(code))}.`,
  nameMissing:
    "factory.yml needs `name`: the factory's name, as people see it, e.g. `name: Code review team`.",
  nameShape: "Expected `name` to be the factory's name on one line, e.g. `name: Code review team`.",
  nameLong: (length: number) =>
    `\`name\` is at most ${MAX_FACTORY_NAME_LENGTH} characters; this one has ${length}.`,
  aliasMissing:
    "factory.yml needs `alias`: the factory's short handle, e.g. `alias: code-review-team`.",
  aliasShape:
    '`alias` is not a handle: lowercase letters, digits, `-` and `_`, starting with a letter or a digit, at most 63 characters, e.g. `alias: code-review-team`.',
  defaultsShape:
    'Expected `defaults` to be a mapping of settings every agent gets, e.g. `harness: claude`.',
  defaultsKey: (key: string) =>
    `Unknown key \`${key}\` in \`defaults\`: it takes ${joinList(DEFAULTS_KEYS.map(code))}.`,
  harness: 'Expected `defaults.harness` to be `claude` or `codex`.',
  model: modelIdWords('defaults.model'),
  modelWithoutHarness:
    '`defaults.model` is a model of `defaults.harness`: add the harness it is for, `claude` or `codex`, e.g. `harness: claude`.',
};

/** A control character: a line break, a tab, an escape. */
const CONTROL = /\p{Cc}/u;

/** What a plain value YAML reads as something other than text is told: to quote it. */
function notText(key: string, value: unknown): string | undefined {
  if (typeof value === 'number') {
    return `\`${key}\` reads as a number here, not as text: put it in quotes.`;
  }
  if (typeof value === 'boolean') {
    return `\`${key}\` reads as \`true\` or \`false\` here, not as text: put it in quotes.`;
  }
  return undefined;
}

/** Why `value` is no factory's name, or undefined when it is one (`checkFactoryName`'s rule). */
function nameProblem(value: unknown): string | undefined {
  if (typeof value !== 'string') return notText('name', value) ?? SAY.nameShape;
  const trimmed = value.trim();
  if (trimmed === '' || CONTROL.test(trimmed)) return SAY.nameShape;
  const length = [...trimmed].length;
  return length > MAX_FACTORY_NAME_LENGTH ? SAY.nameLong(length) : undefined;
}

/** Why `value` is no factory's alias, or undefined when it is one. */
function aliasProblem(value: unknown): string | undefined {
  if (typeof value !== 'string') return notText('alias', value) ?? SAY.aliasShape;
  return FACTORY_ALIAS_PATTERN.test(value) ? undefined : SAY.aliasShape;
}

/** A model id, as an agent's `model:` is one: one a run can carry (`MODEL_ID_PATTERN`). */
const isModel = (value: unknown): value is string =>
  typeof value === 'string' && MODEL_ID_PATTERN.test(value);

/** A harness, as an agent's `harness:` is one. */
const isHarness = (value: unknown): value is AgentHarness =>
  HARNESSES.some((harness) => harness === value);

/** A YAML mapping as the file holds it: every value is checked before it is used. */
// oxlint-disable-next-line quality/no-unsafe-dictionary-type -- a mapping parsed from a person's YAML; each key is read through a check.
type Mapping = Readonly<Record<string, unknown>>;

const isMapping = (value: unknown): value is Mapping =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const has = (data: Mapping, key: string) => Object.prototype.hasOwnProperty.call(data, key);

/** The file as version 1 was: what the steps design's `factory.yml` gave an agent team. */
type Version1 = { version: 1; repos: string[] };
type Version2 = {
  version: 2;
  name: string;
  alias: string;
  repos: string[];
  defaults: FactoryDefaults;
};

/** The one place an older version becomes the current shape. */
function upgraded(file: Version1 | Version2): FactoryYml {
  if (file.version === 1) {
    return { version: 1, name: null, alias: null, repos: file.repos, defaults: {} };
  }
  return { ...file };
}

/** One reading of one text: its document, where its nodes are, and what was found. */
class Reading {
  readonly issues: FactorySpecIssue[] = [];
  /** False once a problem means a run reads nothing of the file. */
  readable = true;
  private readonly lineCounter = new LineCounter();
  readonly doc: Document;

  constructor(text: string) {
    this.doc = parseDocument(text, { lineCounter: this.lineCounter, prettyErrors: false });
  }

  lineOf = (offset: number | undefined) =>
    offset === undefined ? undefined : this.lineCounter.linePos(offset).line;

  /** The line of the key at `path`, else of the nearest node there is. */
  keyLine(path: Array<string | number>): number | undefined {
    const parent = path.length <= 1 ? this.doc.contents : this.doc.getIn(path.slice(0, -1), true);
    if (isMap(parent)) {
      const last = path[path.length - 1];
      const pair = parent.items.find(
        (item) => isPair(item) && isScalar(item.key) && item.key.value === last,
      );
      if (pair && isScalar(pair.key) && pair.key.range) return this.lineOf(pair.key.range[0]);
    }
    return this.lineOf(closestNode(this.doc, path)?.range?.[0]);
  }

  /** An issue that leaves the file readable for a run. */
  note(message: string, path: Array<string | number> = [], line = this.keyLine(path)): void {
    this.push({ message, file: FILE, path: formatPath(path) }, line);
  }

  private push(issue: FactorySpecIssue, line: number | undefined): void {
    if (line !== undefined) issue.line = line;
    this.issues.push(issue);
  }

  /** An issue that leaves a run nothing of the file. */
  fail(message: string, path: Array<string | number> = [], line = this.keyLine(path)): void {
    this.readable = false;
    this.note(message, path, line);
  }

  repos(root: Mapping): string[] {
    if (!has(root, 'repos')) return [];
    const read = reposSchema().safeParse(root.repos);
    if (read.success) return read.data ?? [];
    for (const each of read.error.issues) {
      const { message, path, line } = toIssue(each, ['repos'], this.doc, this.lineOf);
      this.readable = false;
      this.push({ message, file: FILE, path }, line);
    }
    return [];
  }

  name(root: Mapping): string {
    const value = root.name;
    const problem = has(root, 'name') ? nameProblem(value) : SAY.nameMissing;
    if (problem === undefined && typeof value === 'string') return value.trim();
    this.fail(problem ?? SAY.nameShape, ['name']);
    return '';
  }

  alias(root: Mapping): string {
    const value = root.alias;
    const problem = has(root, 'alias') ? aliasProblem(value) : SAY.aliasMissing;
    if (problem === undefined && typeof value === 'string') return value;
    this.fail(problem ?? SAY.aliasShape, ['alias']);
    return '';
  }

  defaults(root: Mapping): FactoryDefaults {
    const value = root.defaults;
    if (value === undefined || value === null) return {};
    if (!isMapping(value)) {
      this.fail(SAY.defaultsShape, ['defaults']);
      return {};
    }
    for (const key of Object.keys(value)) {
      if (!DEFAULTS_KEYS.includes(key)) this.fail(SAY.defaultsKey(key), ['defaults', key]);
    }
    const defaults: FactoryDefaults = {};
    if (has(value, 'harness')) {
      if (isHarness(value.harness)) defaults.harness = value.harness;
      else this.fail(SAY.harness, ['defaults', 'harness']);
    }
    if (has(value, 'model')) {
      if (isModel(value.model)) defaults.model = value.model;
      else this.fail(SAY.model, ['defaults', 'model']);
      // A run still reads the file: a model no harness is named for is given to no agent
      // (`agentModelOf`), so the run is as it would be with none.
      if (!has(value, 'harness')) this.note(SAY.modelWithoutHarness, ['defaults', 'model']);
    }
    return defaults;
  }

  /** The current version's keys: every key outside them is a problem, worded for what it is. */
  current(root: Mapping): Version2 {
    for (const key of Object.keys(root)) {
      if (CURRENT_KEYS.includes(key)) continue;
      this.fail(STEPS_KEYS.get(key) ?? SAY.unknownKey(key), [key]);
    }
    return {
      version: 2,
      name: this.name(root),
      alias: this.alias(root),
      repos: this.repos(root),
      defaults: this.defaults(root),
    };
  }

  /**
   * Version 1's keys. Its first issue says how to move to the current version, naming the keys the
   * file still lacks; a key only a later version takes is said by it alone, and a run reads
   * nothing of a file holding one, as before. The steps design's keys are named, and a run reads
   * past them, as it always did.
   */
  version1(root: Mapping): Version1 {
    const missing = ['name', 'alias'].filter((key) => !has(root, key));
    this.note(SAY.older(1, missing), ['version']);
    for (const key of Object.keys(root)) {
      if (VERSION_1_KEYS.has(key)) continue;
      const steps = STEPS_KEYS.get(key);
      if (steps !== undefined) this.note(steps, [key]);
      else if (CURRENT_KEYS.includes(key)) this.readable = false;
      else this.fail(SAY.unknownKey(key), [key]);
    }
    return { version: 1, repos: this.repos(root) };
  }
}

/** `text` as a `factory.yml` of an agent team: the file in the current shape, and its problems. */
export function readFactoryYml(text: string): FactoryYmlRead {
  const reading = new Reading(text);
  const done = (file?: Version1 | Version2): FactoryYmlRead => ({
    factory: file !== undefined && reading.readable ? upgraded(file) : undefined,
    issues: reading.issues,
  });

  const { doc } = reading;
  if (doc.errors.length > 0) {
    for (const error of doc.errors) {
      const line = error.linePos?.[0]?.line ?? reading.lineOf(error.pos?.[0]);
      reading.fail(error.message.split('\n')[0].trim(), [], line);
    }
    return done();
  }
  const value = documentValue(doc);
  if (!value.ok) {
    reading.fail(value.message, [], 1);
    return done();
  }
  const root = value.value;
  if (root === null || root === undefined) {
    reading.fail(SAY.empty, [], 1);
    return done();
  }
  if (!isMapping(root)) {
    reading.fail(SAY.notMapping, [], 1);
    return done();
  }

  const version = root.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    // With no version to go by, the rest is checked as the current version's, so every problem
    // shows at once; a run reads nothing of it.
    reading.fail(SAY.version, ['version']);
    reading.current(root);
    return done();
  }
  if (version > FACTORY_YML_VERSION) {
    reading.fail(SAY.newer(version), ['version']);
    return done();
  }
  return done(version === 1 ? reading.version1(root) : reading.current(root));
}

/**
 * A set's `factory.yml` as a run reads it (`readFactoryYml`'s `factory`): undefined when the set
 * has none or it cannot be read. A path given twice is read as `storedFactoryFiles` reads a set:
 * the last one.
 */
export function factoryYmlOf(
  files: ReadonlyArray<{ path: string; content: string }>,
): FactoryYml | undefined {
  let text: string | undefined;
  for (const file of files) if (file.path === FILE) text = file.content;
  return text === undefined ? undefined : readFactoryYml(text).factory;
}

/**
 * `factory.yml`'s `repos:` in a set of files, as a run reads them (`factoryYmlOf`): the
 * repositories the factory works in, each `owner/name`, in the order written. None without a
 * `factory.yml`, or with one that cannot be read: the stored check reports why. Never throws.
 */
export function factoryRepositories(
  files: ReadonlyArray<{ path: string; content: string }>,
): string[] {
  return [...(factoryYmlOf(files)?.repos ?? [])];
}

/**
 * A `factory.yml`'s version, name and alias as its text holds them, read past every other problem
 * it has (an unknown key, a bad default, an older version): each null where the file has none, or
 * holds something else there (a version that is no whole number, a name or alias that is no
 * text). The name is trimmed, as a factory's is kept. Undefined for a text that does not parse as
 * YAML, or is no mapping. For a page that changes the file while the person edits it, so their
 * other mistakes never stop it; a save reads the file with `readFactoryYml`. Never throws.
 */
export function factoryYmlNames(
  text: string,
): { version: number | null; name: string | null; alias: string | null } | undefined {
  const doc = parseDocument(text, { prettyErrors: false });
  if (doc.errors.length > 0) return undefined;
  const value = documentValue(doc);
  if (!value.ok || !isMapping(value.value)) return undefined;
  const { version, name, alias } = value.value;
  return {
    version: typeof version === 'number' && Number.isInteger(version) ? version : null,
    name: typeof name === 'string' ? name.trim() : null,
    alias: typeof alias === 'string' ? alias : null,
  };
}

/**
 * `value` as one YAML scalar on one line, quoted only when YAML needs it (`2024`, `a: b`), never
 * folded. Written into a block mapping only: a flow mapping's braces read more as markup.
 */
const scalar = (value: string) => stringify(value, { lineWidth: 0 }).replace(/\n$/, '');

/**
 * `text` with the newlines at its end taken off, in one pass. A regular expression such as
 * `/\n*$/` would retry at every newline, which is quadratic on a file of a great many of them.
 */
function withoutTrailingNewlines(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '\n') end -= 1;
  return text.slice(0, end);
}

/** The line over each key that names the factory, in a file Consola writes those keys into. */
const NAMING_COMMENTS: Readonly<Record<Naming[0], string>> = {
  name: "# The factory's name, as people see it.",
  alias: '# Its short handle: lowercase letters, digits, `-` and `_`.',
};

/** A new `factory.yml`'s text for `name` and `alias`, as `newFactoryYmlText` writes it, unchecked. */
function newText(name: string, alias: string): string {
  return [
    "# The version of this file's format, which Consola reads it by.",
    `version: ${FACTORY_YML_VERSION}`,
    NAMING_COMMENTS.name,
    `name: ${scalar(name)}`,
    NAMING_COMMENTS.alias,
    `alias: ${scalar(alias)}`,
    '# The GitHub repositories it works in, each `owner/name`. A request that names none works in',
    '# the first.',
    'repos: []',
    '# Settings every agent gets unless its own agent.md sets them, such as the harness it runs on',
    '# and the model it runs on there:',
    '# defaults:',
    '#   harness: claude',
    '#   model: claude-sonnet-5-5',
    '',
  ].join('\n');
}

/**
 * The text of a new factory's `factory.yml`, in the current version, with no repositories and a
 * default harness and model shown commented out, each key with a line that says what it is for.
 * It reads back with no issue. Throws when the name or the alias is not one `factory.yml` takes (a
 * factory's name, `checkFactoryName`'s rule, trimmed; `FACTORY_ALIAS_PATTERN`): the caller checks
 * both first.
 */
export function newFactoryYmlText(factory: { name: string; alias: string }): string {
  const name = factory.name.trim();
  const problem = nameProblem(name) ?? aliasProblem(factory.alias);
  if (problem !== undefined) throw new Error(`A new factory.yml cannot be written: ${problem}`);
  return newText(name, factory.alias);
}

/** A key of `factory.yml` that names the factory, and the text it is to hold. */
type Naming = readonly ['name' | 'alias', string];

/** `doc` with each of `namings` set, through the Document API: comments kept, layout redone. */
function namedThroughDocument(doc: Document, namings: readonly Naming[]): string {
  for (const [key, value] of namings) doc.set(key, value);
  return doc.toString({ lineWidth: 0 });
}

/** A scalar written on one line, which an edit can replace in place by its range. */
function isOneLineScalar(node: unknown): node is { range: [number, number, number] } {
  return (
    isScalar(node) &&
    node.range !== undefined &&
    node.range !== null &&
    node.range[0] < node.range[1] &&
    node.type !== 'BLOCK_LITERAL' &&
    node.type !== 'BLOCK_FOLDED'
  );
}

/**
 * Whether `root`, the document's mapping, takes a key as a line added at the end of `text`, and a
 * version as one added at its top: a block mapping at the left margin, in a document with no
 * `---` or `...` marker, past either of which a line would be a document of its own. Otherwise
 * the file is changed through the YAML document.
 */
function takesLines(text: string, doc: Document, root: YAMLMap): boolean {
  if (root.flow || doc.directives?.docStart || doc.directives?.docEnd) return false;
  const start = root.range?.[0] ?? 0;
  return start === 0 || text[start - 1] === '\n';
}

/**
 * `text`, a `factory.yml`, with its `name` and its `alias` set to what `change` gives, and every
 * other byte as written: its comments, its other keys, their order and their style. A key the file
 * lacks is added at its end. A value that is no one-line scalar (empty, a block, a mapping), a
 * flow mapping, and a key missing from a file that takes no line at its end (`takesLines`) are set
 * through the YAML document instead, which keeps the comments but may lay the file out anew. A
 * text that does not parse, or is no mapping, is answered as it is, and so is the version: a
 * version 1 file stays one. The caller checks the name and the alias first; the stored check that
 * follows says what is wrong with the file. Never throws.
 */
export function renameFactoryYmlText(
  text: string,
  change: { readonly name?: string; readonly alias?: string },
): string {
  const doc = parseDocument(text, { prettyErrors: false });
  const root = doc.contents;
  if (doc.errors.length > 0 || !isMap(root)) return text;
  const namings: Naming[] = [];
  if (change.name !== undefined) namings.push(['name', change.name]);
  if (change.alias !== undefined) namings.push(['alias', change.alias]);
  if (namings.length === 0) return text;
  if (root.flow) return namedThroughDocument(doc, namings);

  const edits: Array<{ start: number; end: number; text: string }> = [];
  let added = '';
  for (const [key, value] of namings) {
    const pair = root.items.find((item) => isScalar(item.key) && item.key.value === key);
    if (pair === undefined) {
      if (!takesLines(text, doc, root)) return namedThroughDocument(doc, namings);
      added += `${key}: ${scalar(value)}\n`;
      continue;
    }
    const node = pair.value;
    if (!isOneLineScalar(node)) return namedThroughDocument(doc, namings);
    const [start, end] = node.range;
    edits.push({ start, end, text: scalar(value) });
  }

  let renamed = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    renamed = renamed.slice(0, edit.start) + edit.text + renamed.slice(edit.end);
  }
  if (added === '') return renamed;
  return `${renamed}${renamed.endsWith('\n') ? '' : '\n'}${added}`;
}

/**
 * `text`, a `factory.yml`, completed for the factory it names: in the current version, with
 * `factory`'s `name` and `alias` where it has none, and the settings of `defaults` it lacks under
 * `defaults:`. A model is its harness's, so `harness` and `model` are added together, and only to
 * a file that sets neither; any other setting is added where the file sets none. Whatever it holds
 * already stands: its name and alias, its repositories, a default it sets, its comments and its
 * other keys. So a version 1 file moves to the current one keeping its repositories, and a
 * template's defaults join a factory's file only where it is silent, never splitting a harness
 * from its model. A version it lacks is added at its top, a name or alias it lacks under its
 * version, each under the line a new file gives it, and defaults at its end, every other byte as
 * written; a version that is no one-line scalar, a `defaults:` that holds nothing
 * yet, or a file that takes no line at its end or top (`takesLines`: a flow mapping, a `---` or
 * `...` marker) is completed through the YAML document instead, which keeps the comments but may
 * lay the file out anew. A file with nothing in it (empty, comments alone, `null`) is written as a
 * new one would be (`newFactoryYmlText`), after its comments. A newer version than this reader's,
 * a text that does not parse or is no mapping, and a `defaults` that is no mapping are answered as
 * they are: the stored check says what is wrong with them. The caller checks the name and the
 * alias first. Never throws.
 */
export function completedFactoryYmlText(
  text: string,
  fill: {
    readonly factory: { readonly name: string; readonly alias: string };
    readonly defaults?: FactoryDefaults;
  },
): string {
  const doc = parseDocument(text, { prettyErrors: false });
  const root = doc.contents;
  if (doc.errors.length > 0) return text;
  if (root === null || (isScalar(root) && root.value === null)) {
    // Comments a person wrote in a file with nothing else stay above what is written.
    const kept = root === null && text.trim() !== '' ? `${withoutTrailingNewlines(text)}\n` : '';
    return `${kept}${completedFactoryYmlText(newText(fill.factory.name.trim(), fill.factory.alias), fill)}`;
  }
  if (!isMap(root)) return text;
  const pairOf = (key: string) =>
    root.items.find((item) => isScalar(item.key) && item.key.value === key);

  const version = pairOf('version');
  const versionValue = isScalar(version?.value) ? version.value.value : undefined;
  if (typeof versionValue === 'number' && versionValue > FACTORY_YML_VERSION) return text;
  const setVersion = versionValue !== FACTORY_YML_VERSION;
  const namings: Naming[] = [];
  if (pairOf('name') === undefined) namings.push(['name', fill.factory.name.trim()]);
  if (pairOf('alias') === undefined) namings.push(['alias', fill.factory.alias]);

  const wanted = Object.entries(fill.defaults ?? {}).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string',
  );
  const defaultsPair = pairOf('defaults');
  const defaults = defaultsPair?.value;
  // `defaults:` with nothing under it but comments, or `{}`, holds none yet.
  const holdsNone =
    defaults === undefined ||
    defaults === null ||
    (isScalar(defaults) && defaults.value === null) ||
    (isMap(defaults) && defaults.items.length === 0);
  const sets = (key: string) => isMap(defaults) && defaults.has(key);
  const setsPair = PAIRED_DEFAULTS.some(sets);
  const missing =
    isMap(defaults) || holdsNone
      ? wanted.filter(([key]) => (PAIRED_DEFAULTS.includes(key) ? !setsPair : !sets(key)))
      : [];
  if (!setVersion && namings.length === 0 && missing.length === 0) return text;

  const inPlace =
    takesLines(text, doc, root) &&
    (version === undefined || isOneLineScalar(version.value)) &&
    (missing.length === 0 || defaultsPair === undefined);
  if (!inPlace) {
    if (setVersion) doc.set('version', FACTORY_YML_VERSION);
    // A version the file lacked, which `set` adds at its end, goes at its top.
    const first = setVersion && version === undefined ? root.items.pop() : undefined;
    if (first) root.items.unshift(first);
    for (const [key, value] of namings) doc.set(key, value);
    if (isMap(defaults) && defaults.items.length > 0) {
      for (const [key, value] of missing) doc.setIn(['defaults', key], value);
    } else if (missing.length > 0) {
      const filled = doc.createNode(Object.fromEntries(missing));
      // The comments a person left under an empty `defaults:` stay where they were.
      if (isScalar(defaults) && defaults.comment) filled.commentBefore = defaults.comment;
      doc.set('defaults', filled);
    }
    return doc.toString({ lineWidth: 0 });
  }

  // A name or alias the file lacks goes under the last of its version, name and alias, each under
  // its line as a new file has it, so the factory's identity reads in one place.
  let anchorStart = -1;
  for (const pair of [version, pairOf('name'), pairOf('alias')]) {
    const value = pair?.value;
    if (isOneLineScalar(value)) anchorStart = Math.max(anchorStart, value.range[0]);
  }
  const lineEnd = anchorStart === -1 ? -1 : text.indexOf('\n', anchorStart);
  const at = anchorStart === -1 ? 0 : lineEnd === -1 ? text.length : lineEnd + 1;
  const named = namings
    .map(([key, value]) => `${NAMING_COMMENTS[key]}\n${key}: ${scalar(value)}\n`)
    .join('');
  const glue = named !== '' && at === text.length && !text.endsWith('\n') ? '\n' : '';
  let completed = `${text.slice(0, at)}${glue}${named}${text.slice(at)}`;
  // The version's line comes before `at`, so its range still holds in `completed`.
  if (setVersion && version !== undefined && isOneLineScalar(version.value)) {
    const [start, end] = version.value.range;
    completed = `${completed.slice(0, start)}${FACTORY_YML_VERSION}${completed.slice(end)}`;
  } else if (setVersion) {
    completed = `version: ${FACTORY_YML_VERSION}\n${completed}`;
  }
  if (missing.length === 0) return completed;
  const filled = `defaults:\n${missing.map(([key, value]) => `  ${key}: ${scalar(value)}\n`).join('')}`;
  return `${completed}${completed.endsWith('\n') ? '' : '\n'}${filled}`;
}

/**
 * The marks NFKD takes off a letter (accents and their kind), in the blocks migration
 * `0021_factory_alias` takes them from, so the alias it gave a factory from its name and the one
 * suggested here are one. A mark of another block (Devanagari's, Hebrew's points) stays, and parts
 * the words it sits between, in both.
 */
// oxlint-disable-next-line no-misleading-character-class -- whole blocks of marks, each to match alone, as 0020's class does
const COMBINING_MARKS = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g;

/** Letters an accent cannot be taken off, spelled the way an alias can hold them, as 0020 does. */
const SPELLED = new Map([
  ['ß', 'ss'],
  ['ẞ', 'ss'],
  ['æ', 'ae'],
  ['Æ', 'ae'],
  ['œ', 'oe'],
  ['Œ', 'oe'],
  ['þ', 'th'],
  ['Þ', 'th'],
  ['ø', 'o'],
  ['Ø', 'o'],
  ['đ', 'd'],
  ['Đ', 'd'],
  ['ð', 'd'],
  ['Ð', 'd'],
  ['ł', 'l'],
  ['Ł', 'l'],
  ['ı', 'i'],
]);
const UNSPELLED = new RegExp(`[${[...SPELLED.keys()].join('')}]`, 'g');
const MAX_ALIAS_LENGTH = 63;

/**
 * An alias for a factory's name, to suggest as a new factory is named: its words taken apart
 * (NFKD, so `𝐁old` is `Bold` and `℃` is `°C`), without accents, lowercased and joined by single
 * dashes, as many whole words as fit (a first word too long alone is cut), so it is also a name a
 * web address or a host name can hold. Migration `0021_factory_alias` gave every factory made
 * before aliases its alias by the same steps, in the same order. A name with no letter or digit it
 * can use (Japanese, say, or only symbols) gives `FALLBACK_FACTORY_ALIAS`. Always an alias
 * `factory.yml` takes; whether another factory has it is the caller's to say.
 */
export function suggestFactoryAlias(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(COMBINING_MARKS, '')
    .replace(UNSPELLED, (letter) => SPELLED.get(letter) ?? letter)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
  let alias = '';
  for (const word of words) {
    const longer = alias === '' ? word : `${alias}-${word}`;
    if (longer.length > MAX_ALIAS_LENGTH) {
      return alias === '' ? word.slice(0, MAX_ALIAS_LENGTH) : alias;
    }
    alias = longer;
  }
  return alias === '' ? FALLBACK_FACTORY_ALIAS : alias;
}
