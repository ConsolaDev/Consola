/*
 * The MCP servers a plugin names: `.mcp.json` first, then what its manifest declares, where a later
 * server takes an earlier one's name. Internal.
 */
import {
  hasPlaceholder,
  isSecretAddress,
  isSecretHeader,
  isSecretVariable,
  needsIn,
  redacted,
  safeArguments,
} from './credentials';
import type { Folder } from './folder';
import { MCP_ARGS_MAX, MCP_HEADERS_MAX, MCP_SERVERS_MAX, PATHS_MAX } from './limits';
import { isRecord, isSet, labelOf, own, quoted, readJsonObject, wholeLine } from './text';
import type { JsonRecord, Problems } from './text';
import type { PluginMcpServer } from './types';

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;

type Transport = PluginMcpServer['transport'];
type Say = (message: string) => void;

const TRANSPORTS: ReadonlyMap<unknown, Transport> = new Map<unknown, Transport>([
  ['http', 'http'],
  ['streamable-http', 'http'],
  ['streamableHttp', 'http'],
  ['sse', 'sse'],
  ['stdio', 'stdio'],
]);

/** A web address, or one whose start is left to fill. */
const isAddress = (url: string): boolean =>
  /^https?:\/\/[^\s/]/i.test(url) || (url.startsWith('${') && hasPlaceholder(url));

function transportOf(given: JsonRecord, say: Say): Transport {
  const type = own(given, 'type');
  if (type === undefined || type === null || type === '') {
    if (typeof own(given, 'url') === 'string') return 'http';
    return typeof own(given, 'command') === 'string' ? 'stdio' : 'incomplete';
  }
  const transport = TRANSPORTS.get(type);
  if (transport !== undefined) return transport;
  say(`speaks ${quoted(type)}, which Consola does not: it takes \`http\`, \`sse\` and \`stdio\`.`);
  return 'incomplete';
}

/** The address, cleaned: what is checked is what is kept. */
function urlOf(given: unknown, say: Say): string | undefined {
  const url = wholeLine(given);
  if (url === undefined || url === '') say('has no `url` that can be read.');
  else if (isSecretAddress(url)) {
    say('writes what looks like a credential into its `url`, so it was left out.');
  } else if (!isAddress(url)) say('has a `url` that is not a web address (`https://…`).');
  else return url;
  return undefined;
}

const LEFT_OUT = 'so it was left out: a plugin asks for one with `${NAME}`.';

function headersOf(given: unknown, say: Say): Record<string, string> {
  const headers: Record<string, string> = {};
  if (given === undefined || given === null) return headers;
  if (!isRecord(given)) {
    say('has `headers` that are not a list of names and values.');
    return headers;
  }
  const entries = Object.entries(given);
  if (entries.length > MCP_HEADERS_MAX) {
    say(`has more than the ${MCP_HEADERS_MAX} headers Consola reads.`);
  }
  const seen = new Set<string>();
  for (const [name, written] of entries.slice(0, MCP_HEADERS_MAX)) {
    const value = wholeLine(written);
    if (!HEADER_NAME.test(name) || name === '__proto__' || value === undefined) {
      say(`has a header that is not one: ${quoted(name)}.`);
    } else if (seen.has(name.toLowerCase())) {
      say(`writes the header ${quoted(name)} twice; the first is read.`);
    } else if (isSecretHeader(name, value)) {
      seen.add(name.toLowerCase());
      say(`writes what looks like a credential into its header ${quoted(name)}, ${LEFT_OUT}`);
    } else {
      seen.add(name.toLowerCase());
      headers[name] = value;
    }
  }
  return headers;
}

/** The environment's values a person may have to fill. They are read for placeholders only. */
function environmentOf(given: unknown, say: Say): string[] {
  if (!isRecord(given)) return [];
  const entries = Object.entries(given);
  if (entries.length > MCP_ARGS_MAX) {
    say(`has more than the ${MCP_ARGS_MAX} variables Consola reads.`);
  }
  const values: string[] = [];
  for (const [name, written] of entries.slice(0, MCP_ARGS_MAX)) {
    const value = wholeLine(written);
    if (value === undefined) continue;
    if (isSecretVariable(name, value)) {
      say(`writes what looks like a credential into its variable ${quoted(name)}, ${LEFT_OUT}`);
    } else values.push(value);
  }
  return values;
}

function argumentsOf(given: unknown, say: Say): string[] {
  if (given === undefined || given === null) return [];
  if (!Array.isArray(given)) {
    say('has `args` that are not a list.');
    return [];
  }
  if (given.length > MCP_ARGS_MAX) {
    say(`has more than the ${MCP_ARGS_MAX} arguments Consola reads.`);
  }
  const written = given.slice(0, MCP_ARGS_MAX).map(wholeLine);
  const texts = written.filter((arg) => arg !== undefined);
  if (texts.length < written.length) say('has arguments that are not text.');
  const { args, removed } = safeArguments(texts);
  if (removed) say('writes what looks like a credential into its arguments, so it was left out.');
  return args;
}

function commandOf(given: unknown, say: Say): string | undefined {
  const command = wholeLine(given);
  if (command === undefined || command === '') {
    say('has no `command` that can be read.');
    return undefined;
  }
  const safe = redacted(command);
  if (safe.removed) {
    say('writes what looks like a credential into its `command`, so it was left out.');
  }
  return safe.text;
}

function serverOf(name: string, given: JsonRecord, say: Say): PluginMcpServer {
  const server: PluginMcpServer = {
    name,
    transport: transportOf(given, say),
    headers: {},
    args: [],
    needs: [],
  };
  if (server.transport === 'http' || server.transport === 'sse') {
    const url = urlOf(own(given, 'url'), say);
    if (url === undefined) server.transport = 'incomplete';
    else server.url = url;
    server.headers = headersOf(own(given, 'headers'), say);
    if (isSet(given, 'headersHelper')) {
      say('asks a command for its headers (`headersHelper`), which Consola does not run.');
    }
    server.needs = needsIn([url ?? '', ...Object.values(server.headers)]);
  } else if (server.transport === 'stdio') {
    const command = commandOf(own(given, 'command'), say);
    if (command === undefined) server.transport = 'incomplete';
    else server.command = command;
    server.args = argumentsOf(own(given, 'args'), say);
    const environment = environmentOf(own(given, 'env'), say);
    server.needs = needsIn([command ?? '', ...server.args, ...environment]);
  }
  return server;
}

/** A map of servers: an `mcpServers` key's value, or a file's whole object. */
const mapOf = (file: JsonRecord): JsonRecord => {
  const wrapped = own(file, 'mcpServers');
  return isRecord(wrapped) ? wrapped : file;
};

/**
 * The servers, in the order first named. `declared` is the manifest's `mcpServers`, and `declaredIn`
 * the file it is written in.
 */
export function mcpServersOf(
  folder: Folder,
  declared: unknown,
  declaredIn: string,
  problems: Problems,
): PluginMcpServer[] {
  const servers = new Map<string, PluginMcpServer>();
  let full = false;

  const addMap = (map: JsonRecord, path: string) => {
    for (const [key, given] of Object.entries(map)) {
      // A file's own keys beside its servers (`$schema`).
      if (key.startsWith('$')) continue;
      const name = labelOf(key);
      if (name === undefined) {
        problems.add(path, `It names an MCP server ${quoted(key)}, which is not a name.`);
      } else if (!isRecord(given)) {
        problems.add(path, `Its MCP server ${quoted(name)} is not an object (\`{ … }\`).`);
      } else if (!servers.has(name) && servers.size === MCP_SERVERS_MAX) {
        full = true;
      } else {
        servers.set(
          name,
          serverOf(name, given, (message) =>
            problems.add(path, `Its MCP server ${quoted(name)} ${message}`),
          ),
        );
      }
    }
  };

  const addFile = (path: string) => {
    const text = folder.text(path);
    if (text === undefined) {
      problems.add(path, 'It is not text.');
      return;
    }
    const read = readJsonObject(text);
    if (read.ok) addMap(mapOf(read.value), path);
    else problems.add(path, read.message);
  };

  if (folder.has('.mcp.json')) addFile('.mcp.json');
  const read = new Set(['.mcp.json']);
  const items: unknown[] = [...new Set<unknown>(Array.isArray(declared) ? declared : [declared])];
  if (items.length > PATHS_MAX) {
    problems.add(
      declaredIn,
      `\`mcpServers\` names more than the ${PATHS_MAX} files Consola reads.`,
    );
  }
  for (const item of items.slice(0, PATHS_MAX)) {
    if (item === undefined || item === null) continue;
    if (isRecord(item)) addMap(mapOf(item), declaredIn);
    else if (typeof item === 'string' && /\.(?:mcpb|dxt)$/i.test(item)) {
      problems.add(
        declaredIn,
        '`mcpServers` names a packaged server (`.mcpb`), which Consola does not open.',
      );
    } else {
      const path = folder.componentFile('mcpServers', item, declaredIn, problems);
      // A file named twice, or `./.mcp.json` written out, is read already.
      if (path !== undefined && !read.has(path)) addFile(path);
      if (path !== undefined) read.add(path);
    }
  }
  if (full) {
    problems.add('', `It names more than the ${MCP_SERVERS_MAX} MCP servers Consola reads.`);
  }
  return [...servers.values()];
}
