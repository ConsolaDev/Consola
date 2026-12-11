// Static CI guardrail enforcing that no raw workspace model key or GitHub token can ever reach a
// runner or a cloud session sandbox (root `AGENTS.md`, "Secrets stay out of sight"). Every model,
// git and GitHub API call from a sandbox routes through `apps/relay` under a session-scoped relay
// token, backed by `@consola/sandbox`'s runtime guard.
//
// Enforces six repository-wide invariants:
// 1. `packages/runner-protocol`: no `GitToken` / `ModelKey` helpers and no `modelKey` / `gitToken`
//    fields on `SessionClaim`, `Renewal`, `SessionStart`, or `AgentRun`.
// 2. `apps/cloud-api/openapi.json`: no `/api/runner/*` route transitively reaches a schema named
//    for `GitToken` / `ModelKey` or declaring a `modelKey` / `gitToken` property.
// 3. `apps/cloud-api`: `runnerContract.ts` and `runner.ts` never declare or emit `modelKey` or
//    `gitToken`, and `runnerClaims.ts` never sets them on a returned claim, renewal, or start.
// 4. `apps/runner/src/`: no production file references raw model key / git token variables or
//    `/git-token` files (aside from `NO_LONGER_READ`'s presence-only warning list in
//    `runnerDecisions.ts`).
// 5. `packages/host/sandbox-template/`: no template file references raw model keys, git tokens,
//    `codex login`, or `GH_TOKEN`/`GITHUB_TOKEN` (except `unset GH_TOKEN GITHUB_TOKEN`).
// 6. `packages/sandbox`: the runtime guard (`FORBIDDEN_SANDBOX_ENV_NAMES`, `envProblem`, and
//    `sandboxFileCredentialProblem`) remains defined and wired into `sandboxes.ts`.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const REGEX_PREV_KEYWORDS = new Set([
  'await',
  'case',
  'default',
  'delete',
  'do',
  'else',
  'export',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);

const REGEX_PREV_PUNCTUATION = new Set([
  '',
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '!',
  '=',
  '&',
  '|',
  '^',
  '~',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
  '/',
]);

/**
 * Strips `//` and `/* ... *\/` comments from TypeScript or JavaScript source while preserving
 * strings, template literals, regex literals, and line breaks.
 *
 * @param {string} source
 * @returns {string}
 */
export function stripTsComments(source) {
  let out = '';
  let index = 0;
  let prevToken = '';
  /** Stack of remaining `{` depths for active `${...}` interpolations inside template literals. */
  const templateBraceDepths = [];

  const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch);
  const isIdentPart = (ch) => /[A-Za-z0-9_$]/.test(ch);
  const canStartRegex = () =>
    REGEX_PREV_PUNCTUATION.has(prevToken) || REGEX_PREV_KEYWORDS.has(prevToken);

  while (index < source.length) {
    const ch = source[index];
    const next = source[index + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      index += 2;
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }

    // Block comment (preserve newlines, or emit a single space so adjacent tokens never merge)
    if (ch === '/' && next === '*') {
      index += 2;
      let newlines = '';
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        if (source[index] === '\n') newlines += '\n';
        index += 1;
      }
      if (index < source.length) index += 2;
      out += newlines || ' ';
      continue;
    }

    // Single- or double-quoted string literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      index += 1;
      while (index < source.length) {
        const cur = source[index];
        out += cur;
        index += 1;
        if (cur === '\\' && index < source.length) {
          out += source[index];
          index += 1;
          continue;
        }
        if (cur === quote) break;
      }
      prevToken = quote;
      continue;
    }

    // Template literal
    if (ch === '`') {
      out += ch;
      index += 1;
      while (index < source.length) {
        const cur = source[index];
        if (cur === '\\' && index + 1 < source.length) {
          out += cur + source[index + 1];
          index += 2;
          continue;
        }
        if (cur === '$' && source[index + 1] === '{') {
          out += '${';
          index += 2;
          templateBraceDepths.push(0);
          prevToken = '{';
          break;
        }
        out += cur;
        index += 1;
        if (cur === '`') {
          prevToken = '`';
          break;
        }
      }
      continue;
    }

    // Resume template literal when closing its `${...}` interpolation
    if (ch === '}' && templateBraceDepths.length > 0 && templateBraceDepths.at(-1) === 0) {
      templateBraceDepths.pop();
      out += '}';
      index += 1;
      while (index < source.length) {
        const cur = source[index];
        if (cur === '\\' && index + 1 < source.length) {
          out += cur + source[index + 1];
          index += 2;
          continue;
        }
        if (cur === '$' && source[index + 1] === '{') {
          out += '${';
          index += 2;
          templateBraceDepths.push(0);
          prevToken = '{';
          break;
        }
        out += cur;
        index += 1;
        if (cur === '`') {
          prevToken = '`';
          break;
        }
      }
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex()) {
      let scan = index + 1;
      let inClass = false;
      let closed = false;
      while (scan < source.length) {
        const cur = source[scan];
        if (cur === '\n' || cur === '\r') break;
        if (cur === '\\' && scan + 1 < source.length) {
          scan += 2;
          continue;
        }
        if (cur === '[') inClass = true;
        else if (cur === ']') inClass = false;
        else if (cur === '/' && !inClass) {
          scan += 1;
          while (scan < source.length && /[A-Za-z]/.test(source[scan])) scan += 1;
          closed = true;
          break;
        }
        scan += 1;
      }
      if (closed) {
        out += source.slice(index, scan);
        index = scan;
        prevToken = 'regex';
        continue;
      }
    }

    // Track braces inside active template interpolations
    if (templateBraceDepths.length > 0) {
      if (ch === '{') templateBraceDepths[templateBraceDepths.length - 1] += 1;
      else if (ch === '}') templateBraceDepths[templateBraceDepths.length - 1] -= 1;
    }

    // Identifiers and keywords
    if (isIdentStart(ch)) {
      let end = index + 1;
      while (end < source.length && isIdentPart(source[end])) end += 1;
      const ident = source.slice(index, end);
      out += ident;
      prevToken = ident;
      index = end;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      let end = index + 1;
      while (end < source.length && /[0-9A-Za-z_.]/.test(source[end])) end += 1;
      out += source.slice(index, end);
      prevToken = 'number';
      index = end;
      continue;
    }

    // `++` and `--` cannot precede a regex literal (they end an expression or prefix an operand)
    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      out += ch + next;
      prevToken = ch + next;
      index += 2;
      continue;
    }

    out += ch;
    if (!/\s/.test(ch)) prevToken = ch;
    index += 1;
  }

  return out;
}

/**
 * Strips `# ...` comments from shell scripts and Dockerfiles while keeping single/double-quoted
 * strings, escaped `\#`, `${#var}`, `$#`, and parameter prefix removal `${var#...}` intact.
 *
 * @param {string} source
 * @returns {string}
 */
export function stripShellComments(source) {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let atWordStart = true;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];

    if (inSingle) {
      out += ch;
      if (ch === "'") inSingle = false;
      atWordStart = false;
      continue;
    }

    if (inDouble) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      atWordStart = false;
      continue;
    }

    if (escaped) {
      out += ch;
      escaped = false;
      atWordStart = ch === '\n';
      continue;
    }

    if (ch === '\\') {
      out += ch;
      escaped = true;
      atWordStart = false;
      continue;
    }

    if (ch === "'") {
      out += ch;
      inSingle = true;
      atWordStart = false;
      continue;
    }

    if (ch === '"') {
      out += ch;
      inDouble = true;
      atWordStart = false;
      continue;
    }

    if (ch === '#' && atWordStart) {
      while (index < source.length && source[index] !== '\n') index += 1;
      if (index < source.length && source[index] === '\n') {
        out += '\n';
        atWordStart = true;
      }
      continue;
    }

    out += ch;
    atWordStart =
      ch === '\n' ||
      ch === '\r' ||
      ch === ' ' ||
      ch === '\t' ||
      ch === ';' ||
      ch === '|' ||
      ch === '&' ||
      ch === '(' ||
      ch === ')';
  }

  return out;
}

/**
 * Extracts a balanced `{ ... }` block from comment-stripped TS source starting at `openIndex`.
 *
 * @param {string} source
 * @param {number} openIndex
 * @returns {{ content: string, endIndex: number } | null}
 */
function extractBalancedBraces(source, openIndex) {
  if (source[openIndex] !== '{') return null;
  let depth = 0;
  let index = openIndex;

  while (index < source.length) {
    const ch = source[index];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      index += 1;
      while (index < source.length) {
        const cur = source[index];
        index += 1;
        if (cur === '\\' && index < source.length) {
          index += 1;
          continue;
        }
        if (cur === quote) break;
      }
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return { content: source.slice(openIndex, index + 1), endIndex: index + 1 };
      }
    }
    index += 1;
  }
  return null;
}

/**
 * Extracts the declaration text of `type <name> = ...;` or `interface <name> { ... }` from
 * comment-stripped TS source.
 *
 * @param {string} source
 * @param {string} typeName
 * @returns {string | null}
 */
function extractTypeDeclaration(source, typeName) {
  const declRe = new RegExp(`(?:^|[^\\w$])(?:export\\s+)?(type|interface)\\s+${typeName}\\b`, 'm');
  const match = declRe.exec(source);
  if (match === null) return null;

  const kind = match[1];
  const start = match.index + match[0].length;
  if (kind === 'interface') {
    const open = source.indexOf('{', start);
    if (open === -1) return null;
    const block = extractBalancedBraces(source, open);
    return block === null ? null : source.slice(match.index, block.endIndex);
  }

  // `type Name = ...;` — scan until `;` at nesting depth 0.
  const eq = source.indexOf('=', start);
  if (eq === -1) return null;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let index = eq + 1; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      index += 1;
      while (index < source.length) {
        if (source[index] === '\\') {
          index += 2;
          continue;
        }
        if (source[index] === quote) break;
        index += 1;
      }
      continue;
    }
    if (ch === '{') braceDepth += 1;
    else if (ch === '}') braceDepth -= 1;
    else if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth -= 1;
    else if (ch === ';' && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
      return source.slice(match.index, index + 1);
    }
  }
  return source.slice(match.index);
}

/**
 * Extracts the body `{ ... }` of a function declaration `function <name>(...) { ... }` (or
 * `const <name> = (...) => ...;`) from comment-stripped TS source.
 *
 * @param {string} source
 * @param {string} fnName
 * @returns {string | null}
 */
function extractFunctionBody(source, fnName) {
  const fnRe = new RegExp(`(?:^|[^\\w$])(?:export\\s+)?(?:async\\s+)?function\\s+${fnName}\\s*\\(`);
  const match = fnRe.exec(source);
  if (match === null) return null;
  // Walk past the parameter list `(...)` to locate the opening `{` of the body.
  let parenDepth = 0;
  let index = match.index + match[0].length - 1;
  for (; index < source.length; index += 1) {
    if (source[index] === '(') parenDepth += 1;
    else if (source[index] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        index += 1;
        break;
      }
    }
  }
  // Skip optional return type annotation (`: ...`) before the function body `{`.
  let angleDepth = 0;
  let braceTypeDepth = 0;
  for (; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === '<') angleDepth += 1;
    else if (ch === '>') angleDepth = Math.max(0, angleDepth - 1);
    else if (ch === '{') {
      if (angleDepth === 0 && braceTypeDepth === 0) {
        const block = extractBalancedBraces(source, index);
        return block === null ? null : block.content;
      }
      braceTypeDepth += 1;
    } else if (ch === '}' && braceTypeDepth > 0) {
      braceTypeDepth -= 1;
    }
  }
  return null;
}

/**
 * Reads a repository file relative to `rootDir`, recording a problem if it is missing.
 *
 * @param {string} rootDir
 * @param {string} relPath
 * @param {string[]} problems
 * @returns {string | null}
 */
function readRequiredFile(rootDir, relPath, problems) {
  const fullPath = join(rootDir, relPath);
  if (!existsSync(fullPath)) {
    problems.push(`${relPath}: required file is missing (check cannot guard a missing file).`);
    return null;
  }
  return readFileSync(fullPath, 'utf8');
}

/**
 * Recursively lists files under `dir`, returning paths relative to `rootDir` with POSIX slashes,
 * sorted deterministically.
 *
 * @param {string} rootDir
 * @param {string} dir
 * @param {(name: string, isDir: boolean, relPath: string) => boolean} include
 * @returns {string[]}
 */
function collectFiles(rootDir, dir, include) {
  const results = [];
  const walk = (current) => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const fullPath = join(current, entry.name);
      const relPath = relative(rootDir, fullPath).split(sep).join(posix.sep);
      if (entry.isDirectory()) {
        if (include(entry.name, true, relPath)) walk(fullPath);
      } else if (entry.isFile()) {
        if (include(entry.name, false, relPath)) results.push(relPath);
      }
    }
  };
  walk(dir);
  return results;
}

// --- Rule 1: packages/runner-protocol ------------------------------------------------------------

const RUNNER_PROTOCOL_FILES = [
  'packages/runner-protocol/src/pool.ts',
  'packages/runner-protocol/src/messages.ts',
  'packages/runner-protocol/src/agentRun.ts',
  'packages/runner-protocol/src/index.ts',
];

const RUNNER_PROTOCOL_FORBIDDEN_SYMBOLS = [
  'GitToken',
  'isGitToken',
  'readGitToken',
  'GIT_TOKEN_MAX',
  'isModelKey',
  'MODEL_KEY_MIN',
  'MODEL_KEY_MAX',
];

const RUNNER_PROTOCOL_TYPES = [
  { file: 'packages/runner-protocol/src/pool.ts', typeName: 'SessionClaim' },
  { file: 'packages/runner-protocol/src/pool.ts', typeName: 'Renewal' },
  { file: 'packages/runner-protocol/src/messages.ts', typeName: 'SessionStart' },
  { file: 'packages/runner-protocol/src/agentRun.ts', typeName: 'AgentRun' },
];

function checkRunnerProtocol(rootDir, problems) {
  const strippedByFile = new Map();
  for (const relPath of RUNNER_PROTOCOL_FILES) {
    const raw = readRequiredFile(rootDir, relPath, problems);
    if (raw === null) continue;
    const stripped = stripTsComments(raw);
    strippedByFile.set(relPath, stripped);

    for (const symbol of RUNNER_PROTOCOL_FORBIDDEN_SYMBOLS) {
      const pattern = new RegExp(`\\b${symbol}\\b`);
      if (pattern.test(stripped)) {
        problems.push(
          `${relPath}: forbidden credential symbol \`${symbol}\` must not exist in runner-protocol.`,
        );
      }
    }
  }

  const reportedFieldsByFile = new Map();
  for (const { file, typeName } of RUNNER_PROTOCOL_TYPES) {
    const stripped = strippedByFile.get(file);
    if (stripped === undefined) continue;
    const decl = extractTypeDeclaration(stripped, typeName);
    if (decl === null) {
      problems.push(`${file}: expected protocol type \`${typeName}\` was not found.`);
      continue;
    }
    for (const field of ['modelKey', 'gitToken']) {
      if (new RegExp(`\\b${field}\\b`).test(decl)) {
        problems.push(
          `${file}: \`${typeName}\` must not carry \`${field}\` (raw model keys and git tokens stay behind the relay).`,
        );
        const seen = reportedFieldsByFile.get(file) ?? new Set();
        seen.add(field);
        reportedFieldsByFile.set(file, seen);
      }
    }
  }

  // Catch `modelKey` or `gitToken` anywhere else in runner-protocol code (readers, helpers, exports).
  for (const [relPath, stripped] of strippedByFile.entries()) {
    const already = reportedFieldsByFile.get(relPath);
    for (const field of ['modelKey', 'gitToken']) {
      if (already?.has(field)) continue;
      if (new RegExp(`\\b${field}\\b`).test(stripped)) {
        problems.push(
          `${relPath}: runner-protocol must not reference \`${field}\` (raw model keys and git tokens stay behind the relay).`,
        );
      }
    }
  }
}

// --- Rule 2: apps/cloud-api/openapi.json ---------------------------------------------------------

const OPENAPI_PATH = 'apps/cloud-api/openapi.json';
const FORBIDDEN_SCHEMA_NAME_RE = /(?:gittoken|modelkey)/i;
const FORBIDDEN_OPENAPI_PROPERTIES = new Set(['modelKey', 'gitToken']);

/**
 * Resolves a local JSON pointer (`#/...`) against `doc`.
 *
 * @param {unknown} doc
 * @param {string} ref
 * @returns {unknown}
 */
function resolveJsonPointer(doc, ref) {
  if (!ref.startsWith('#/')) return undefined;
  const parts = ref
    .slice(2)
    .split('/')
    .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'));
  let current = doc;
  for (const part of parts) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function checkOpenApi(rootDir, problems) {
  const raw = readRequiredFile(rootDir, OPENAPI_PATH, problems);
  if (raw === null) return;
  let spec;
  try {
    spec = JSON.parse(raw);
  } catch (error) {
    problems.push(
      `${OPENAPI_PATH}: failed to parse JSON (${error instanceof Error ? error.message : String(error)}).`,
    );
    return;
  }

  const paths = spec && typeof spec === 'object' ? spec.paths : null;
  if (!paths || typeof paths !== 'object') {
    problems.push(`${OPENAPI_PATH}: missing \`paths\` object.`);
    return;
  }

  const runnerPaths = Object.keys(paths)
    .filter((routePath) => routePath.startsWith('/api/runner/'))
    .sort();
  if (runnerPaths.length === 0) {
    problems.push(`${OPENAPI_PATH}: no \`/api/runner/*\` paths found.`);
    return;
  }

  const reported = new Set();
  const reportOnce = (message) => {
    if (reported.has(message)) return;
    reported.add(message);
    problems.push(message);
  };

  const visited = new Set();

  /**
   * @param {unknown} node
   * @param {string} routePath
   * @param {string | null} schemaName
   */
  const walk = (node, routePath, schemaName) => {
    if (node === null || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, routePath, schemaName);
      return;
    }

    if (typeof node.$ref === 'string') {
      const ref = node.$ref;
      let targetSchemaName = schemaName;
      if (ref.startsWith('#/components/schemas/')) {
        const rawName = ref.slice('#/components/schemas/'.length);
        targetSchemaName = rawName.replaceAll('~1', '/').replaceAll('~0', '~');
        if (FORBIDDEN_SCHEMA_NAME_RE.test(targetSchemaName)) {
          reportOnce(
            `${OPENAPI_PATH}: \`${routePath}\` reaches forbidden schema \`${targetSchemaName}\`.`,
          );
        }
      }
      const target = resolveJsonPointer(spec, ref);
      if (target !== undefined) walk(target, routePath, targetSchemaName);
    }

    const where =
      schemaName === null ? `\`${routePath}\`` : `\`${routePath}\` (via \`${schemaName}\`)`;

    // Check parameter objects (`{ name: 'modelKey', in: 'query' | 'header' | 'path' | 'cookie' }`).
    if (typeof node.name === 'string' && typeof node.in === 'string') {
      if (FORBIDDEN_OPENAPI_PROPERTIES.has(node.name)) {
        reportOnce(`${OPENAPI_PATH}: ${where} declares forbidden parameter \`${node.name}\`.`);
      }
    }

    // Check object schema properties and `required` lists.
    const declaredProps = new Set();
    if (
      node.properties !== null &&
      typeof node.properties === 'object' &&
      !Array.isArray(node.properties)
    ) {
      for (const [propName, propSchema] of Object.entries(node.properties)) {
        declaredProps.add(propName);
        if (FORBIDDEN_OPENAPI_PROPERTIES.has(propName)) {
          reportOnce(`${OPENAPI_PATH}: ${where} declares forbidden property \`${propName}\`.`);
        }
        walk(propSchema, routePath, schemaName);
      }
    }

    if (Array.isArray(node.required)) {
      for (const reqName of node.required) {
        if (
          typeof reqName === 'string' &&
          FORBIDDEN_OPENAPI_PROPERTIES.has(reqName) &&
          !declaredProps.has(reqName)
        ) {
          reportOnce(`${OPENAPI_PATH}: ${where} requires forbidden property \`${reqName}\`.`);
        }
      }
    }

    for (const [key, value] of Object.entries(node)) {
      if (key === 'properties' || key === '$ref') continue;
      if (value !== null && typeof value === 'object') walk(value, routePath, schemaName);
    }
  };

  for (const routePath of runnerPaths) {
    walk(paths[routePath], routePath, null);
  }
}

// --- Rule 3: apps/cloud-api runner claims and routes ---------------------------------------------

const CLOUD_API_RUNNER_CLAIMS = 'apps/cloud-api/src/company/application/runnerClaims.ts';
const CLOUD_API_RUNNER_ROUTES = [
  'apps/cloud-api/src/company/adapters/http/runner.ts',
  'apps/cloud-api/src/company/adapters/http/runnerContract.ts',
];

function checkCloudApiRunner(rootDir, problems) {
  for (const relPath of CLOUD_API_RUNNER_ROUTES) {
    const raw = readRequiredFile(rootDir, relPath, problems);
    if (raw === null) continue;
    const stripped = stripTsComments(raw);
    for (const term of ['modelKey', 'gitToken', 'RunnerGitToken', 'RunnerModelKey']) {
      if (new RegExp(`\\b${term}\\b`).test(stripped)) {
        problems.push(
          `${relPath}: runner HTTP route/contract must not declare or emit \`${term}\`.`,
        );
      }
    }
  }

  const claimsRaw = readRequiredFile(rootDir, CLOUD_API_RUNNER_CLAIMS, problems);
  if (claimsRaw === null) return;
  const claims = stripTsComments(claimsRaw);

  if (!/\bfunction\s+claimSession\b/.test(claims) || !/\bfunction\s+renewSession\b/.test(claims)) {
    problems.push(
      `${CLOUD_API_RUNNER_CLAIMS}: expected \`claimSession\` and \`renewSession\` functions were not found.`,
    );
  }

  const reportedFields = new Set();
  const reportClaimField = (field, context) => {
    if (reportedFields.has(field)) return;
    reportedFields.add(field);
    problems.push(
      `${CLOUD_API_RUNNER_CLAIMS}: ${context} must not include \`${field}\` (raw model keys and git tokens stay behind the relay).`,
    );
  };

  // 1. Every `return { ... }` or `=> ({ ... })` object literal in runnerClaims.ts.
  for (const match of claims.matchAll(/(?:\breturn\s*\{|=>\s*\(\s*\{)/g)) {
    const openIndex = match.index + match[0].length - 1;
    const block = extractBalancedBraces(claims, openIndex);
    if (block === null) continue;
    for (const field of ['modelKey', 'gitToken']) {
      if (new RegExp(`\\b${field}\\b`).test(block.content)) {
        reportClaimField(field, 'returned claim/renewal object');
      }
    }
  }

  // 2. Every object literal assigned to `claim`, `renewal`, or `start`.
  const targetObjectRe =
    /(?:(?:const|let|var)\s+(claim|renewal|start)\b[^=;]*=|\b(claim|renewal|start)\s*[:=])\s*\{/g;
  for (const match of claims.matchAll(targetObjectRe)) {
    const targetName = match[1] ?? match[2];
    const openIndex = match.index + match[0].length - 1;
    const block = extractBalancedBraces(claims, openIndex);
    if (block === null) continue;
    for (const field of ['modelKey', 'gitToken']) {
      if (new RegExp(`\\b${field}\\b`).test(block.content)) {
        reportClaimField(field, `\`${targetName}\` object`);
      }
    }
  }

  // 3. Direct property assignments on `claim`, `renewal`, or `start`.
  const directAssignRe =
    /\b(claim|renewal|start)\s*(?:\.\s*(modelKey|gitToken)|\[\s*['"](modelKey|gitToken)['"]\s*\])\s*=/g;
  for (const match of claims.matchAll(directAssignRe)) {
    const targetName = match[1];
    const field = match[2] ?? match[3];
    reportClaimField(field, `\`${targetName}\` assignment`);
  }
}

// --- Rule 4: apps/runner/src/ production source --------------------------------------------------

const RUNNER_SRC_DIR = 'apps/runner/src';
const RUNNER_DECISIONS_PATH = 'apps/runner/src/core/runnerDecisions.ts';

const RUNNER_FORBIDDEN_IDENTIFIERS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GIT_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'CONSOLA_GIT_TOKEN_FILE',
  'CONSOLA_GH_TOKEN_FILE',
  'HARNESS_API_KEYS',
  'GIT_TOKEN_FILE',
  'GIT_TOKEN_NEXT_FILE',
  'writeGitToken',
];

const NO_LONGER_READ_DECL_RE =
  /export\s+const\s+NO_LONGER_READ\s*=\s*\[(?:\s*(?:'[^']*'|"[^"]*")\s*,?)*\s*\]\s*(?:as\s+const\s*)?;?/;

const NO_LONGER_READ_PRESENCE_RE =
  /^NO_LONGER_READ\s*\.\s*(?:filter|some|every)\s*\(\s*\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>\s*(?:\1\s+in\s+[A-Za-z_$][\w$.]*|Object\.hasOwn\s*\(\s*[A-Za-z_$][\w$.]*\s*,\s*\1\s*\))\s*\)/;

function checkRunnerProductionSource(rootDir, problems) {
  const runnerSrcFull = join(rootDir, RUNNER_SRC_DIR);
  if (!existsSync(runnerSrcFull) || !statSync(runnerSrcFull).isDirectory()) {
    problems.push(`${RUNNER_SRC_DIR}: runner source directory is missing.`);
    return;
  }

  const files = collectFiles(rootDir, runnerSrcFull, (name, isDir) => {
    if (isDir) return name !== 'testing';
    return name.endsWith('.ts') && !name.endsWith('.test.ts');
  });

  if (files.length === 0) {
    problems.push(`${RUNNER_SRC_DIR}: no production TypeScript files found.`);
    return;
  }

  if (!files.includes(RUNNER_DECISIONS_PATH)) {
    problems.push(`${RUNNER_DECISIONS_PATH}: expected runner decisions file is missing.`);
  }

  for (const relPath of files) {
    const raw = readFileSync(join(rootDir, relPath), 'utf8');
    const stripped = stripTsComments(raw);
    let textToScan = stripped;

    if (relPath === RUNNER_DECISIONS_PATH) {
      const declMatch = NO_LONGER_READ_DECL_RE.exec(stripped);
      if (declMatch !== null) {
        textToScan =
          stripped.slice(0, declMatch.index) +
          stripped.slice(declMatch.index + declMatch[0].length);
        // Every remaining reference to `NO_LONGER_READ` must be a presence-only check (`name in env`).
        for (const refMatch of textToScan.matchAll(/\bNO_LONGER_READ\b/g)) {
          const rest = textToScan.slice(refMatch.index);
          if (!NO_LONGER_READ_PRESENCE_RE.test(rest)) {
            problems.push(
              `${relPath}: \`NO_LONGER_READ\` may only check presence (\`name in env\`), never read variable values.`,
            );
            break;
          }
        }
      }
    } else if (/\bNO_LONGER_READ\b/.test(stripped)) {
      problems.push(
        `${relPath}: \`NO_LONGER_READ\` may only be used for presence-only warnings in ${RUNNER_DECISIONS_PATH}.`,
      );
    }

    for (const term of RUNNER_FORBIDDEN_IDENTIFIERS) {
      if (new RegExp(`\\b${term}\\b`).test(textToScan)) {
        problems.push(
          `${relPath}: production runner code must not reference \`${term}\` (sessions use relay tokens only).`,
        );
      }
    }

    if (textToScan.includes('/git-token')) {
      problems.push(
        `${relPath}: production runner code must not reference \`/git-token\` (git credentials stay behind the relay).`,
      );
    }
  }
}

// --- Rule 5: packages/host/sandbox-template/ -----------------------------------------------------

const SANDBOX_TEMPLATE_DIR = 'packages/host/sandbox-template';

const TEMPLATE_FORBIDDEN_PATTERNS = [
  { label: 'ANTHROPIC_API_KEY', pattern: /\bANTHROPIC_API_KEY\b/ },
  { label: 'OPENAI_API_KEY', pattern: /\bOPENAI_API_KEY\b/ },
  { label: 'GIT_TOKEN', pattern: /\bGIT_TOKEN\b/ },
  { label: 'CONSOLA_GIT_TOKEN_FILE', pattern: /\bCONSOLA_GIT_TOKEN_FILE\b/ },
  { label: 'CONSOLA_GH_TOKEN_FILE', pattern: /\bCONSOLA_GH_TOKEN_FILE\b/ },
  { label: 'git-token', pattern: /git-token/ },
  { label: 'codex login', pattern: /\bcodex\s+login\b/ },
];

const ALLOWED_GH_TOKEN_UNSET_RE = /^\s*unset(?:\s+(?:GH_TOKEN|GITHUB_TOKEN))+\s*;?\s*$/;

function checkSandboxTemplate(rootDir, problems) {
  const templateFull = join(rootDir, SANDBOX_TEMPLATE_DIR);
  if (!existsSync(templateFull) || !statSync(templateFull).isDirectory()) {
    problems.push(`${SANDBOX_TEMPLATE_DIR}: sandbox template directory is missing.`);
    return;
  }

  const files = collectFiles(rootDir, templateFull, (name, isDir) => {
    if (isDir) return true;
    return name !== 'README.md';
  });

  if (files.length === 0) {
    problems.push(`${SANDBOX_TEMPLATE_DIR}: no template files found.`);
    return;
  }

  for (const relPath of files) {
    const raw = readFileSync(join(rootDir, relPath), 'utf8');
    const stripped = stripShellComments(raw);

    for (const { label, pattern } of TEMPLATE_FORBIDDEN_PATTERNS) {
      if (pattern.test(stripped)) {
        problems.push(
          `${relPath}: sandbox template must not reference \`${label}\` (sandboxes authenticate through the relay only).`,
        );
      }
    }

    const lines = stripped.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (!/\b(?:GH_TOKEN|GITHUB_TOKEN)\b/.test(line)) continue;
      if (ALLOWED_GH_TOKEN_UNSET_RE.test(line)) continue;
      problems.push(
        `${relPath}:${index + 1}: sandbox template must not read or set \`GH_TOKEN\`/\`GITHUB_TOKEN\` (only \`unset GH_TOKEN GITHUB_TOKEN\` is allowed).`,
      );
    }
  }
}

// --- Rule 6: packages/sandbox runtime guard ------------------------------------------------------

const SANDBOX_RULES_PATH = 'packages/sandbox/src/domain/rules.ts';
const SANDBOX_APP_PATH = 'packages/sandbox/src/application/sandboxes.ts';

function checkSandboxRuntimeGuard(rootDir, problems) {
  const rulesRaw = readRequiredFile(rootDir, SANDBOX_RULES_PATH, problems);
  const sandboxesRaw = readRequiredFile(rootDir, SANDBOX_APP_PATH, problems);

  if (rulesRaw !== null) {
    const rules = stripTsComments(rulesRaw);

    if (!/\bexport\s+const\s+FORBIDDEN_SANDBOX_ENV_NAMES\b/.test(rules)) {
      problems.push(
        `${SANDBOX_RULES_PATH}: \`FORBIDDEN_SANDBOX_ENV_NAMES\` must remain exported to guard sandbox environments at runtime.`,
      );
    } else {
      const refs = rules.match(/\bFORBIDDEN_SANDBOX_ENV_NAMES\b/g) ?? [];
      if (refs.length < 2) {
        problems.push(
          `${SANDBOX_RULES_PATH}: \`FORBIDDEN_SANDBOX_ENV_NAMES\` is declared but not enforced.`,
        );
      }
    }

    if (!/\bexport\s+(?:function|const)\s+sandboxFileCredentialProblem\b/.test(rules)) {
      problems.push(
        `${SANDBOX_RULES_PATH}: \`sandboxFileCredentialProblem\` must remain exported to guard sandbox file writes at runtime.`,
      );
    }

    const envBody = extractFunctionBody(rules, 'envProblem');
    if (envBody === null) {
      problems.push(
        `${SANDBOX_RULES_PATH}: \`envProblem\` must remain exported to guard sandbox environments at runtime.`,
      );
    } else if (!/\bFORBIDDEN_SANDBOX_ENV_NAME(?:S|_SET)\b/.test(envBody)) {
      problems.push(
        `${SANDBOX_RULES_PATH}: \`envProblem\` must check \`FORBIDDEN_SANDBOX_ENV_NAMES\` at runtime.`,
      );
    }

    const createOptionsBody = extractFunctionBody(rules, 'createOptionsProblem');
    if (createOptionsBody === null || !/\benvProblem\s*\(/.test(createOptionsBody)) {
      problems.push(
        `${SANDBOX_RULES_PATH}: \`createOptionsProblem\` must call \`envProblem\` so \`create()\` enforces the credential guard.`,
      );
    }

    const commandBody = extractFunctionBody(rules, 'commandProblem');
    if (commandBody === null || !/\benvProblem\s*\(/.test(commandBody)) {
      problems.push(
        `${SANDBOX_RULES_PATH}: \`commandProblem\` must call \`envProblem\` so \`start()\`/\`run()\` enforces the credential guard.`,
      );
    }
  }

  if (sandboxesRaw !== null) {
    const sandboxes = stripTsComments(sandboxesRaw);

    if (!/\b(?:createOptionsProblem|envProblem)\s*\(/.test(sandboxes)) {
      problems.push(
        `${SANDBOX_APP_PATH}: must invoke \`createOptionsProblem\` (or \`envProblem\`) before creating a sandbox.`,
      );
    }

    if (!/\b(?:commandProblem|envProblem)\s*\(/.test(sandboxes)) {
      problems.push(
        `${SANDBOX_APP_PATH}: must invoke \`commandProblem\` (or \`envProblem\`) before starting a sandbox command.`,
      );
    }

    if (!/\bsandboxFileCredentialProblem\s*\(/.test(sandboxes)) {
      problems.push(
        `${SANDBOX_APP_PATH}: must invoke \`sandboxFileCredentialProblem\` before writing files into a sandbox.`,
      );
    }
  }
}

/**
 * Runs all six static sandbox-secret guardrails against `rootDir`.
 *
 * @param {string} rootDir
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkSandboxSecrets(rootDir) {
  const problems = [];
  checkRunnerProtocol(rootDir, problems);
  checkOpenApi(rootDir, problems);
  checkCloudApiRunner(rootDir, problems);
  checkRunnerProductionSource(rootDir, problems);
  checkSandboxTemplate(rootDir, problems);
  checkSandboxRuntimeGuard(rootDir, problems);
  return { ok: problems.length === 0, problems };
}

function main() {
  const rootDir = process.cwd();
  const result = checkSandboxSecrets(rootDir);
  if (result.ok) {
    console.log(
      'Sandbox secret guardrails passed: no raw model keys or GitHub tokens reach runner protocol, OpenAPI, cloud-api runner routes, runner code, sandbox template, and @consola/sandbox runtime guards are intact.',
    );
    return;
  }
  for (const problem of result.problems) {
    console.error(`::error title=Sandbox secret guardrail::${problem}`);
  }
  console.error(
    `\n${result.problems.length} sandbox secret guardrail problem(s) found.\nRaw workspace model keys and GitHub tokens must stay behind apps/relay.`,
  );
  process.exitCode = 1;
}

const isDirectRun =
  import.meta.main === true ||
  (process.argv[1] !== undefined &&
    pathToFileURL(resolve(process.argv[1])).href === import.meta.url);

if (isDirectRun) main();
