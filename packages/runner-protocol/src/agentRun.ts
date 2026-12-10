import { isOwnServerName } from './ownServers.js';
import { isId, isOrigin, isRecord, read, refused, utf8Length } from './read.js';
import type { ReadResult } from './read.js';

/** Where a runner writes an agent run's factory files in its sandbox. */
export const AGENT_RUN_FACTORY_DIR = '/workspace/factory';
/**
 * Where a session's repository is cloned in its sandbox (the start script's folder), and the folder
 * it works in: left empty for a session with no repository.
 */
export const SESSION_REPOSITORY_DIR = '/workspace/repo';

/** The most characters an agent run's `prompt`, or an agent's `instructions`, may hold. */
export const AGENT_RUN_PROMPT_MAX = 262_144;
/** The most characters an agent run's files may hold together (their `content`). */
export const AGENT_RUN_FILES_MAX_BYTES = 1_048_576;
/**
 * The most files an agent run carries: the factory's own, and the skills of the plugins installed
 * for its workspace. It was 128: runners read 512 before any cell sends more than 128.
 */
export const AGENT_RUN_FILES_MAX = 512;
/** The longest path one of an agent run's files may have, in characters. */
export const AGENT_RUN_FILE_PATH_MAX = 300;
/**
 * The most an agent run may weigh as JSON, in bytes of UTF-8: a claim's answer
 * (`SESSION_CLAIM_MAX_BYTES`, 40 MiB) less the 8 MiB of room it keeps for the rest of the claim, so
 * a run the reader takes always reaches its runner whole. The caps on its texts alone do not see to
 * that: a character can weigh six bytes in JSON (`\u0001`), every agent's instructions are a prompt
 * of their own, and with `AGENT_RUN_FILES_MAX` files at their longest paths, every cap at once
 * weighs about 32.5 MiB.
 */
export const AGENT_RUN_MAX_BYTES = 32 * 1024 * 1024;
/** The most characters a report's `summary`, or a dispatched agent's, may hold. */
export const AGENT_RUN_SUMMARY_MAX = 16_000;
/** What the host cuts a dispatched agent's `summary` to, so a run of many still fits one report. */
export const DISPATCHED_SUMMARY_MAX = 2000;

/**
 * What a report's `summary` begins with when a run failed and the host knows why: the reason follows
 * on the same line, and the orchestrator's last message, if any, after a blank line. The cell shows
 * the reason as the run's error.
 */
export const AGENT_RUN_FAILED_PREFIX = 'The run failed: ';

const DESCRIPTION_MAX = 1000;
const AGENTS_MAX = 32;
/**
 * The most MCP servers one agent of a run may be given: as many as an agent's file may name, so a
 * start the cell can make is never refused here.
 */
export const AGENT_RUN_RELAY_SERVERS_MAX = 20;
/** The most agents of a run that may be given servers: its first and those it may dispatch. */
export const AGENT_RUN_RELAY_AGENTS_MAX = AGENTS_MAX + 1;
const DISPATCHED_MAX = 32;

/** An agent the run's orchestrator may dispatch. `instructions` is its whole standing preamble, composed by the cell. */
export type AgentRunAgent = {
  name: string;
  description: string;
  instructions: string;
  model?: string;
};
/** A factory file the runner writes under AGENT_RUN_FACTORY_DIR: a relative path, and its text. */
export type AgentRunFile = { path: string; content: string };
/** The commit to check out instead of the default branch: a ref to fetch, and the commit it must be. */
export type AgentRunCheckout = { ref: string; sha: string };

/**
 * What one agent of a run is given: its own token, and the MCP servers its file names, by their
 * names. It reaches each at `<url>/mcp/<name>` on the relay, with `Authorization: Bearer <token>`.
 * `token` is a secret, this agent's alone in this run: it reaches this agent's servers and tools
 * and no other's, it goes in no log, no command line and no environment variable, and it stops
 * working with the run.
 */
export type AgentRunRelayAgent = {
  /** The agent: the run's first, or one of those it may dispatch. */
  agent: string;
  token: string;
  /** At least one, each once. */
  servers: string[];
};
/** How a run's agents reach their MCP servers: the relay, and what each agent is given there. */
export type AgentRunRelay = {
  /** The relay's origin, as a sandbox reaches it. */
  url: string;
  /** Only the agents that name a server: at least one, each once, no two with one token. */
  agents: AgentRunRelayAgent[];
};

/** What starts a session as an agent run: nobody types its first message, and nobody approves its commands. */
export type AgentRun = {
  /** The factory agent that takes the first turn (the orchestrator), by name. */
  agent: string;
  /** The first message, whole: the agent's instructions, the automation's prompt and the event. */
  prompt: string;
  model?: string;
  checkout?: AgentRunCheckout;
  agents: AgentRunAgent[];
  files: AgentRunFile[];
  /** Only when an agent of the run names an MCP server. */
  relay?: AgentRunRelay;
};

export const AGENT_RUN_STATES = ['working', 'waiting', 'done', 'failed'] as const;
export type AgentRunState = (typeof AGENT_RUN_STATES)[number];
export const DISPATCHED_AGENT_STATUSES = ['working', 'done', 'failed'] as const;
export type DispatchedAgentStatus = (typeof DISPATCHED_AGENT_STATUSES)[number];
/** One agent the orchestrator dispatched: `id` names its conversation, `agent` its factory name. */
export type DispatchedAgent = {
  id: string;
  agent: string;
  status: DispatchedAgentStatus;
  summary?: string;
};
/** What the runner says of an agent run as it changes. `summary` is the orchestrator's last message. */
export type AgentRunReport = {
  state: AgentRunState;
  summary?: string;
  agents?: DispatchedAgent[];
};

const AGENT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}(?::[a-z0-9][a-z0-9_-]{0,62})?$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const CHECKOUT_REF = /^refs\/(pull\/[1-9][0-9]{0,9}\/head|heads\/[A-Za-z0-9._/-]{1,200})$/;
const SHA = /^[0-9a-f]{40}$/;
/** A run token as the cell makes one: 48 bytes in base64url, so exactly 64 of its letters. */
const RELAY_TOKEN = /^[A-Za-z0-9_-]{64}$/;
const SERVER_NAME = /^[a-z][a-z0-9-]{0,63}$/;

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

const isAgentName = (value: unknown): value is string =>
  typeof value === 'string' && AGENT_NAME.test(value);

const isModel = (value: unknown): value is string => typeof value === 'string' && MODEL.test(value);

/** Text with something in it, up to `max` characters. */
const isText = (value: unknown, max: number): value is string => isId(value) && value.length <= max;

/** Text that may be empty, up to `max` characters. */
const isTextUpTo = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

/** The first field of `record` that `fields` does not name, if any. */
const unnamedField = (record: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(record).find((key) => !fields.includes(key));

/** Each item of a list, read in turn: the first refusal, named by `what` and the item's place. */
function readEach<T>(
  items: unknown[],
  what: string,
  readItem: (item: unknown) => ReadResult<T>,
): ReadResult<T[]> {
  const values: T[] = [];
  for (const [index, item] of items.entries()) {
    const each = readItem(item);
    if (!each.ok) return refused(`\`${what}[${index}]\`: ${each.reason}`);
    values.push(each.value);
  }
  return read(values);
}

function isControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** A relative path: segments joined by `/`, none empty, `.` or `..`, no backslash or control. */
function isRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > AGENT_RUN_FILE_PATH_MAX) {
    return false;
  }
  if (value.includes('\\') || isControl(value)) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function isCheckoutRef(value: unknown): value is string {
  return typeof value === 'string' && CHECKOUT_REF.test(value) && !value.split('/').includes('..');
}

const AGENT_FIELDS = ['name', 'description', 'instructions', 'model'] as const;

function readAgent(value: unknown): ReadResult<AgentRunAgent> {
  if (!isRecord(value)) return refused('the agent is not an object');
  const extra = unnamedField(value, AGENT_FIELDS);
  if (extra !== undefined) {
    return refused(`the agent has \`${extra}\`, which the protocol does not name`);
  }
  const { name, description, instructions, model } = value;
  if (!isAgentName(name)) return refused("`name` is not an agent's name");
  if (!isTextUpTo(description, DESCRIPTION_MAX)) {
    return refused(`\`description\` is not text of at most ${DESCRIPTION_MAX} characters`);
  }
  if (!isText(instructions, AGENT_RUN_PROMPT_MAX)) {
    return refused(`\`instructions\` is not text of 1 to ${AGENT_RUN_PROMPT_MAX} characters`);
  }
  const agent: AgentRunAgent = { name, description, instructions };
  if (model !== undefined) {
    if (!isModel(model)) return refused("`model` is not a model's name");
    agent.model = model;
  }
  return read(agent);
}

const FILE_FIELDS = ['path', 'content'] as const;

function readFile(value: unknown): ReadResult<AgentRunFile> {
  if (!isRecord(value)) return refused('the file is not an object');
  const extra = unnamedField(value, FILE_FIELDS);
  if (extra !== undefined) {
    return refused(`the file has \`${extra}\`, which the protocol does not name`);
  }
  const { path, content } = value;
  if (!isRelativePath(path)) return refused('`path` is not a relative path');
  if (typeof content !== 'string') return refused('`content` is not text');
  return read({ path, content });
}

const CHECKOUT_FIELDS = ['ref', 'sha'] as const;

function readCheckout(value: unknown): ReadResult<AgentRunCheckout> {
  if (!isRecord(value)) return refused('`checkout` is not an object');
  const missing = CHECKOUT_FIELDS.find((field) => !Object.hasOwn(value, field));
  if (missing !== undefined) return refused(`\`checkout\` has no \`${missing}\``);
  const extra = unnamedField(value, CHECKOUT_FIELDS);
  if (extra !== undefined) {
    return refused(`\`checkout\` has \`${extra}\`, which the protocol does not name`);
  }
  const { ref, sha } = value;
  if (!isCheckoutRef(ref)) return refused('`checkout.ref` is not a pull request or branch ref');
  if (typeof sha !== 'string' || !SHA.test(sha)) return refused('`checkout.sha` is not a commit');
  return read({ ref, sha });
}

const RELAY_FIELDS = ['url', 'agents'] as const;
const RELAY_AGENT_FIELDS = ['agent', 'token', 'servers'] as const;

/**
 * The first of `fields` that `record` lacks, or that it has one `fields` does not name: unnamed
 * here, unlike elsewhere, since a relay holds secrets that a bad sender could misplace in a name.
 */
function relayFieldsProblem(
  record: Record<string, unknown>,
  fields: readonly string[],
  what: string,
): string | null {
  const missing = fields.find((field) => !Object.hasOwn(record, field));
  if (missing !== undefined) return `${what} has no \`${missing}\``;
  return unnamedField(record, fields) === undefined
    ? null
    : `${what} has a field the protocol does not name`;
}

/** The names of one agent's servers: at least one, each once, none of them Consola's own. */
function readRelayServers(value: unknown): ReadResult<string[]> {
  if (!Array.isArray(value)) return refused('`servers` is not a list');
  if (value.length === 0) return refused('`servers` names no server');
  if (value.length > AGENT_RUN_RELAY_SERVERS_MAX) {
    return refused(`\`servers\` holds more than ${AGENT_RUN_RELAY_SERVERS_MAX}`);
  }
  const names: string[] = [];
  for (const name of value as unknown[]) {
    if (typeof name !== 'string' || !SERVER_NAME.test(name)) {
      return refused("`servers` holds what is not a server's name");
    }
    if (isOwnServerName(name)) return refused("`servers` names Consola's own server");
    if (names.includes(name)) return refused('`servers` names a server twice');
    names.push(name);
  }
  return read(names);
}

function readRelayAgent(
  value: unknown,
  agents: ReadonlySet<string>,
): ReadResult<AgentRunRelayAgent> {
  if (!isRecord(value)) return refused('the agent is not an object');
  const problem = relayFieldsProblem(value, RELAY_AGENT_FIELDS, 'the agent');
  if (problem !== null) return refused(problem);
  const { agent, token } = value;
  if (typeof agent !== 'string' || !agents.has(agent)) {
    return refused('`agent` is not an agent of the run');
  }
  if (typeof token !== 'string' || !RELAY_TOKEN.test(token)) {
    return refused("`token` is not a run token's shape");
  }
  const servers = readRelayServers(value.servers);
  return servers.ok ? read({ agent, token, servers: servers.value }) : servers;
}

/** Reads a run's `relay`. No reason holds a token, or anything else the other side sent. */
function readRelay(value: unknown, agents: ReadonlySet<string>): ReadResult<AgentRunRelay> {
  if (!isRecord(value)) return refused('`relay` is not an object');
  const problem = relayFieldsProblem(value, RELAY_FIELDS, '`relay`');
  if (problem !== null) return refused(problem);
  const { url } = value;
  if (!isOrigin(url)) {
    return refused('`relay.url` is not an https origin (or an http one on loopback)');
  }
  if (!Array.isArray(value.agents)) return refused('`relay.agents` is not a list');
  if (value.agents.length === 0) return refused('`relay.agents` names no agent');
  if (value.agents.length > AGENT_RUN_RELAY_AGENTS_MAX) {
    return refused(`\`relay.agents\` holds more than ${AGENT_RUN_RELAY_AGENTS_MAX}`);
  }
  const given = readEach(value.agents, 'relay.agents', (each) => readRelayAgent(each, agents));
  if (!given.ok) return given;
  const names = new Set(given.value.map((each) => each.agent));
  if (names.size !== given.value.length) return refused('`relay.agents` names an agent twice');
  // One token between two agents would give each what the other's file names.
  const tokens = new Set(given.value.map((each) => each.token));
  if (tokens.size !== given.value.length) return refused('`relay.agents` gives a token twice');
  return read({ url, agents: given.value });
}

const RUN_FIELDS = ['agent', 'prompt', 'model', 'checkout', 'agents', 'files', 'relay'] as const;
const RUN_REQUIRED = ['agent', 'prompt', 'agents', 'files'] as const;

/**
 * Reads what starts a session as an agent run. It refuses a field the protocol does not name, and
 * a reason names the field, never what it held.
 */
export function readAgentRun(value: unknown): ReadResult<AgentRun> {
  if (!isRecord(value)) return refused('the agent run is not an object');
  const missing = RUN_REQUIRED.find((field) => !Object.hasOwn(value, field));
  if (missing !== undefined) return refused(`the agent run has no \`${missing}\``);
  const extra = unnamedField(value, RUN_FIELDS);
  if (extra !== undefined) {
    return refused(`the agent run has \`${extra}\`, which the protocol does not name`);
  }
  const { agent, prompt, model, checkout, relay } = value;
  if (!isAgentName(agent)) return refused("`agent` is not an agent's name");
  if (!isText(prompt, AGENT_RUN_PROMPT_MAX)) {
    return refused(`\`prompt\` is not text of 1 to ${AGENT_RUN_PROMPT_MAX} characters`);
  }

  if (!Array.isArray(value.agents)) return refused('`agents` is not a list');
  if (value.agents.length > AGENTS_MAX) return refused(`\`agents\` holds more than ${AGENTS_MAX}`);
  const agents = readEach(value.agents, 'agents', readAgent);
  if (!agents.ok) return agents;
  const names = new Set(agents.value.map((each) => each.name));
  if (names.size !== agents.value.length) return refused('`agents` names an agent twice');

  if (!Array.isArray(value.files)) return refused('`files` is not a list');
  if (value.files.length > AGENT_RUN_FILES_MAX) {
    return refused(`\`files\` holds more than ${AGENT_RUN_FILES_MAX}`);
  }
  const files = readEach(value.files, 'files', readFile);
  if (!files.ok) return files;
  const paths = new Set(files.value.map((each) => each.path));
  if (paths.size !== files.value.length) return refused('`files` names a path twice');
  const size = files.value.reduce((total, each) => total + each.content.length, 0);
  if (size > AGENT_RUN_FILES_MAX_BYTES) {
    return refused(`\`files\` hold more than ${AGENT_RUN_FILES_MAX_BYTES} characters together`);
  }

  const run: AgentRun = { agent, prompt, agents: agents.value, files: files.value };
  if (model !== undefined) {
    if (!isModel(model)) return refused("`model` is not a model's name");
    run.model = model;
  }
  if (checkout !== undefined) {
    const checked = readCheckout(checkout);
    if (!checked.ok) return checked;
    run.checkout = checked.value;
  }
  if (relay !== undefined) {
    const checked = readRelay(relay, new Set([agent, ...names]));
    if (!checked.ok) return checked;
    run.relay = checked.value;
  }
  // Last, so it weighs all the runner is sent, the way to its servers included.
  if (utf8Length(JSON.stringify(run)) > AGENT_RUN_MAX_BYTES) {
    return refused(`the agent run weighs more than ${AGENT_RUN_MAX_BYTES} bytes as JSON`);
  }
  return read(run);
}

const DISPATCHED_FIELDS = ['id', 'agent', 'status', 'summary'] as const;

function readDispatched(value: unknown): ReadResult<DispatchedAgent> {
  if (!isRecord(value)) return refused('the agent is not an object');
  const extra = unnamedField(value, DISPATCHED_FIELDS);
  if (extra !== undefined) {
    return refused(`the agent has \`${extra}\`, which the protocol does not name`);
  }
  const { id, agent, status, summary } = value;
  if (!isId(id)) return refused("`id` is not a conversation's id");
  if (!isAgentName(agent)) return refused("`agent` is not an agent's name");
  if (!isOneOf(DISPATCHED_AGENT_STATUSES, status)) {
    return refused("`status` is not a dispatched agent's status");
  }
  const dispatched: DispatchedAgent = { id, agent, status };
  if (summary !== undefined) {
    if (!isTextUpTo(summary, AGENT_RUN_SUMMARY_MAX)) {
      return refused(`\`summary\` is not text of at most ${AGENT_RUN_SUMMARY_MAX} characters`);
    }
    dispatched.summary = summary;
  }
  return read(dispatched);
}

const REPORT_FIELDS = ['state', 'summary', 'agents'] as const;

/** Reads what a runner says of an agent run, as strictly as `readAgentRun`. */
export function readAgentRunReport(value: unknown): ReadResult<AgentRunReport> {
  if (!isRecord(value)) return refused('the report is not an object');
  const extra = unnamedField(value, REPORT_FIELDS);
  if (extra !== undefined) {
    return refused(`the report has \`${extra}\`, which the protocol does not name`);
  }
  const { state, summary, agents } = value;
  if (!isOneOf(AGENT_RUN_STATES, state)) return refused("`state` is not an agent run's state");
  const report: AgentRunReport = { state };
  if (summary !== undefined) {
    if (!isTextUpTo(summary, AGENT_RUN_SUMMARY_MAX)) {
      return refused(`\`summary\` is not text of at most ${AGENT_RUN_SUMMARY_MAX} characters`);
    }
    report.summary = summary;
  }
  if (agents !== undefined) {
    if (!Array.isArray(agents)) return refused('`agents` is not a list');
    if (agents.length > DISPATCHED_MAX) {
      return refused(`\`agents\` holds more than ${DISPATCHED_MAX}`);
    }
    const dispatched = readEach(agents, 'agents', readDispatched);
    if (!dispatched.ok) return dispatched;
    report.agents = dispatched.value;
  }
  return read(report);
}
