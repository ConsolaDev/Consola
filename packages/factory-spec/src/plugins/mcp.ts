/*
 * The MCP servers a plugin names: `.mcp.json` first, then what its manifest declares, where a later
 * server takes an earlier one's name. Internal.
 */
import {
  hasPlaceholder,
  isSecretAddress,
  isSecretHeader,
  isSecretVariable,
  holdsToken,
  needsIn,
  safeArguments,
} from './credentials';
import type { Folder } from './folder';
import { MCP_ARGS_MAX, MCP_HEADERS_MAX, MCP_SERVERS_MAX, VALUE_CHARS_MAX } from './limits';
import { isRecord, labelOf, oneLine, own, quoted, readJsonObject } from './text';
import type { JsonRecord, Problems } from './text';
import type { PluginMcpServer } from './types';

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= VALUE_CHARS_MAX;

type Transport = PluginMcpServer['transport'];

const TRANSPORTS: Readonly<Record<string, Transport>> = {
  http: 'http',
  'streamable-http': 'http',
  streamableHttp: 'http',
  sse: 'sse',
  stdio: 'stdio',
};

/** A web address, or one whose start is left to fill. */
const isAddress = (url: string): boolean =>
  /^https?:\/\/[^\s/]/i.test(url) || (url.startsWith('${') && hasPlaceholder(url));

function transportOf(given: JsonRecord, say: (message: string) => void): Transport {
  const type = own(given, 'type');
  if (type === undefined || type === null || type === '') {
    if (isText(own(given, 'url'))) return 'http';
    return isText(own(given, 'command')) ? 'stdio' : 'incomplete';
  }
  if (typeof type === 'string' && Object.prototype.hasOwnProperty.call(TRANSPORTS, type)) {
    return TRANSPORTS[type];
  }
  say(`speaks ${quoted(type)}, which Consola does not: it takes \`http\`, \`sse\` and \`stdio\`.`);
  return 'incomplete';
}

function headersOf(given: unknown, say: (message: string) => void): Record<string, string> {
  const headers: Record<string, string> = {};
  if (given === undefined || given === null) return headers;
  if (!isRecord(given)) {
    say('has `headers` that are not a list of names and values.');
    return headers;
  }
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(given)) {
    if (!HEADER_NAME.test(name) || name === '__proto__' || !isText(value) || /[\r\n]/.test(value)) {
      say(`has a header that is not one: ${quoted(name)}.`);
      continue;
    }
    if (seen.has(name.toLowerCase())) {
      say(`writes the header ${quoted(name)} twice; the first is read.`);
      continue;
    }
    if (seen.size === MCP_HEADERS_MAX) {
      say(`has more than the ${MCP_HEADERS_MAX} headers Consola reads.`);
      break;
    }
    seen.add(name.toLowerCase());
    if (isSecretHeader(name, value)) {
      say(
        `writes what looks like a credential into its header ${quoted(name)}, so it was left out: a plugin asks for one with \`\${NAME}\`.`,
      );
      continue;
    }
    headers[name] = value;
  }
  return headers;
}

/** The environment's values a person may have to fill. They are read for placeholders only. */
function environmentOf(given: unknown, say: (message: string) => void): string[] {
  if (!isRecord(given)) return [];
  const values: string[] = [];
  for (const [name, value] of Object.entries(given)) {
    if (!isText(value)) continue;
    if (isSecretVariable(name, value)) {
      say(
        `writes what looks like a credential into its variable ${quoted(name)}, so it was left out: a plugin asks for one with \`\${NAME}\`.`,
      );
    } else values.push(value);
  }
  return values;
}

function argumentsOf(given: unknown, say: (message: string) => void): string[] {
  if (given === undefined || given === null) return [];
  if (!Array.isArray(given)) {
    say('has `args` that are not a list.');
    return [];
  }
  const texts = given.filter(isText);
  if (texts.length < given.length) say('has arguments that are not text.');
  if (texts.length > MCP_ARGS_MAX) {
    say(`has more than the ${MCP_ARGS_MAX} arguments Consola reads.`);
  }
  const { args, removed } = safeArguments(texts.slice(0, MCP_ARGS_MAX));
  if (removed) say('writes what looks like a credential into its arguments, so it was left out.');
  return args;
}

function serverOf(
  name: string,
  given: JsonRecord,
  say: (message: string) => void,
): PluginMcpServer {
  const server: PluginMcpServer = {
    name,
    transport: transportOf(given, say),
    headers: {},
    args: [],
    needs: [],
  };
  const isRemote = server.transport === 'http' || server.transport === 'sse';
  if (isRemote) {
    const url = own(given, 'url');
    if (!isText(url) || url.trim() === '') {
      say('has no `url`.');
      server.transport = 'incomplete';
    } else if (isSecretAddress(url)) {
      say('writes what looks like a credential into its `url`, so it was left out.');
      server.transport = 'incomplete';
    } else if (!isAddress(url.trim())) {
      say('has a `url` that is not a web address (`https://…`).');
      server.transport = 'incomplete';
    } else server.url = oneLine(url, VALUE_CHARS_MAX);
    server.headers = headersOf(own(given, 'headers'), say);
    if (own(given, 'headersHelper') !== undefined) {
      say('asks a command for its headers (`headersHelper`), which Consola does not run.');
    }
    server.needs = needsIn([server.url ?? '', ...Object.values(server.headers)]);
  } else if (server.transport === 'stdio') {
    const command = own(given, 'command');
    if (!isText(command) || command.trim() === '') {
      say('has no `command`.');
      server.transport = 'incomplete';
    } else if (holdsToken(command)) {
      say('writes what looks like a credential into its `command`, so it was left out.');
      server.transport = 'incomplete';
    } else server.command = oneLine(command, VALUE_CHARS_MAX);
    server.args = argumentsOf(own(given, 'args'), say);
    server.needs = needsIn([
      server.command ?? '',
      ...server.args,
      ...environmentOf(own(given, 'env'), say),
    ]);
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
  for (const item of Array.isArray(declared) ? declared : [declared]) {
    if (item === undefined || item === null) continue;
    if (isRecord(item)) addMap(mapOf(item), declaredIn);
    else if (typeof item === 'string' && /\.(?:mcpb|dxt)$/i.test(item)) {
      problems.add(
        declaredIn,
        '`mcpServers` names a packaged server (`.mcpb`), which Consola does not open.',
      );
    } else {
      const path = folder.componentFile('mcpServers', item, declaredIn, problems);
      // `./.mcp.json` written out is the file read already.
      if (path !== undefined && path !== '.mcp.json') addFile(path);
    }
  }
  if (full) {
    problems.add('', `It names more than the ${MCP_SERVERS_MAX} MCP servers Consola reads.`);
  }
  return [...servers.values()];
}
