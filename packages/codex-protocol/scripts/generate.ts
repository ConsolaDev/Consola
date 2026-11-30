#!/usr/bin/env node
/* oxlint-disable typescript/no-misused-spread -- every spread copies a JSON schema node, which Schema.Json types as the rule takes for a class instance */

import { pipe } from 'effect/Function';
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import * as NodeServices from '@effect/platform-node/NodeServices';
import { make as makeJsonSchemaGenerator } from '@effect/openapi-generator/JsonSchemaGenerator';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Path from 'effect/Path';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http';
import { ChildProcess, ChildProcessSpawner } from 'effect/process';

// The Codex release this package is generated from, and the commit its tag names. The
// schema is read at the commit, which cannot move; the generator checks the tag still
// names it. Releases: https://github.com/openai/codex/releases. The README says how to
// move to a later one.
const CODEX_RELEASE = 'rust-v0.159.0';
const UPSTREAM_REF = '687a119f0fcaace47e1f1abcc77cec6c813fd6da';
const USER_AGENT = 'consola-codex-protocol-generator';
const GITHUB_API_BASE =
  'https://api.github.com/repos/openai/codex/contents/codex-rs/app-server-protocol';
const GITHUB_COMMITS_API = 'https://api.github.com/repos/openai/codex/commits';

const GithubCommit = Schema.Struct({ sha: Schema.String });
const decodeGithubCommit = Schema.decodeEffect(Schema.fromJsonString(GithubCommit));

const GithubContentEntries = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    path: Schema.String,
    download_url: Schema.NullOr(Schema.String),
    type: Schema.String,
  }),
);
type GithubContentEntry = (typeof GithubContentEntries.Type)[number];

const JsonSchemaDocument = Schema.StructWithRest(
  Schema.Struct({
    definitions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  }),
  [Schema.Record(Schema.String, Schema.Json)],
);
const decodeGithubContentEntries = Schema.decodeEffect(Schema.fromJsonString(GithubContentEntries));
const decodeJsonSchemaDocument = Schema.decodeEffect(Schema.fromJsonString(JsonSchemaDocument));

interface GeneratedPaths {
  readonly generatedDir: string;
  readonly schemaOutputPath: string;
  readonly metaOutputPath: string;
  readonly namespacesOutputPath: string;
}

interface MethodEntry {
  readonly method: string;
  readonly paramsType?: string;
}

interface JsonSchemaFile {
  readonly namespace?: string;
  readonly exportName: string;
  readonly fileName: string;
  readonly downloadUrl: string;
  readonly qualifiedName: string;
}

class GeneratorError extends Schema.TaggedError<GeneratorError>()('GeneratorError', {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    return this.detail;
  }
}

// Codex leaves experimental requests out of its published schema.
const ManualClientRequests: readonly MethodEntry[] = [
  { method: 'thread/settings/update', paramsType: 'ThreadSettingsUpdateParams' },
];

const ManualSchemas: Record<string, Schema.Json> = {
  ThreadSettingsUpdateParams: {
    type: 'object',
    title: 'ThreadSettingsUpdateParams',
    properties: {
      threadId: { type: 'string' },
      serviceTier: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
      },
    },
    required: ['threadId'],
  },
  ThreadSettingsUpdateResponse: {
    type: 'object',
    title: 'ThreadSettingsUpdateResponse',
  },
  GetAuthStatusParams: {
    type: 'object',
    title: 'GetAuthStatusParams',
    properties: {
      includeToken: {
        anyOf: [{ type: 'boolean' }, { type: 'null' }],
      },
      refreshToken: {
        anyOf: [{ type: 'boolean' }, { type: 'null' }],
      },
    },
  },
  GetConversationSummaryParams: {
    title: 'GetConversationSummaryParams',
    oneOf: [
      {
        type: 'object',
        properties: {
          rolloutPath: { type: 'string' },
        },
        required: ['rolloutPath'],
      },
      {
        type: 'object',
        properties: {
          conversationId: { type: 'string' },
        },
        required: ['conversationId'],
      },
    ],
  },
  GetConversationSummaryResponse: {
    type: 'object',
    title: 'GetConversationSummaryResponse',
    properties: {
      summary: {},
    },
    required: ['summary'],
  },
  GitDiffToRemoteParams: {
    type: 'object',
    title: 'GitDiffToRemoteParams',
    properties: {
      cwd: { type: 'string' },
    },
    required: ['cwd'],
  },
  GitDiffToRemoteResponse: {
    type: 'object',
    title: 'GitDiffToRemoteResponse',
    properties: {
      sha: { type: 'string' },
      diff: { type: 'string' },
    },
    required: ['sha', 'diff'],
  },
  GetAuthStatusResponse: {
    type: 'object',
    title: 'GetAuthStatusResponse',
    properties: {
      authMethod: {
        anyOf: [{}, { type: 'null' }],
      },
      authToken: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
      },
      requiresOpenaiAuth: {
        anyOf: [{ type: 'boolean' }, { type: 'null' }],
      },
    },
    required: ['authMethod', 'authToken', 'requiresOpenaiAuth'],
  },
};

// Consola only uses the plan for labels, so an unknown slug must not fail the whole
// `account/read` decode and take the provider down with it.
const DefinitionOverrides: Record<string, Schema.Json> = {
  PlanType: { type: 'string' },
  // Newer Codex releases add hook events (e.g. `preModelRequest`); a closed enum drops their notifications.
  HookEventName: { type: 'string' },
  // Newer custom Codex binaries emit partial answers before additional tools or text.
  MessagePhase: {
    description:
      'Classifies an assistant message as interim commentary or final answer text.\n\nProviders do not emit this consistently, so callers must treat `None` as "phase unknown" and keep compatibility behavior for legacy models.',
    oneOf: [
      {
        type: 'string',
        enum: ['commentary'],
        description:
          'Mid-turn assistant text (for example preamble/progress narration).\n\nAdditional tool calls or assistant output may follow before turn completion.',
      },
      {
        type: 'string',
        enum: ['partial_answer'],
        description: 'Stable answer text that may be followed by more assistant output or tools.',
      },
      {
        type: 'string',
        enum: ['final_answer'],
        description: "The assistant's terminal answer text for the current turn.",
      },
    ],
  },
};

// Codex sends error codes this ref does not list yet (e.g. `modelNotFound`). A closed enum
// fails the whole notification decode, which drops a failed `turn/completed` and leaves the turn running.
const OpenStringEnumDefinitions = new Set(['CodexErrorInfo']);

function openStringEnum(schema: Schema.Json): Schema.Json {
  if (!isJsonSchemaNode(schema) || !Array.isArray(schema.oneOf)) return schema;
  return {
    ...schema,
    oneOf: schema.oneOf.map((variant: Schema.Json) =>
      isJsonSchemaNode(variant) && variant.type === 'string' && Array.isArray(variant.enum)
        ? { type: 'string' }
        : variant,
    ),
  };
}

// Newer Codex identifies a generated image by `fileId` and omits the inline `result`.
// Requiring `result` fails the whole notification decode and drops the finished image.
function acceptImageFileIds(schema: Schema.Json): Schema.Json {
  if (!isJsonSchemaNode(schema) || !Array.isArray(schema.oneOf)) return schema;
  return {
    ...schema,
    oneOf: schema.oneOf.map((variant: Schema.Json) => {
      if (
        !isJsonSchemaNode(variant) ||
        !isJsonSchemaNode(variant.properties) ||
        !isJsonSchemaNode(variant.properties.type) ||
        !Array.isArray(variant.properties.type.enum) ||
        !variant.properties.type.enum.includes('imageGeneration') ||
        !Array.isArray(variant.required)
      ) {
        return variant;
      }
      return {
        ...variant,
        properties: { ...variant.properties, fileId: { type: 'string' } },
        required: variant.required.filter((key: Schema.Json) => key !== 'result'),
      };
    }),
  };
}

// `generatedDir` is the package's `src/_generated`, or with `--check` a temporary folder
// whose output is compared with it.
const getGeneratedPaths = Effect.fn('getGeneratedPaths')(function* (generatedDir: string) {
  const path = yield* Path.Path;
  return {
    generatedDir,
    schemaOutputPath: path.join(generatedDir, 'schema.gen.ts'),
    metaOutputPath: path.join(generatedDir, 'meta.gen.ts'),
    namespacesOutputPath: path.join(generatedDir, 'namespaces.gen.ts'),
  } satisfies GeneratedPaths;
});

const githubToken = process.env.GITHUB_TOKEN;

const fetchText = Effect.fn('fetchText')(function* (url: string) {
  return yield* HttpClientRequest.get(url).pipe(
    HttpClientRequest.setHeader('user-agent', USER_AGENT),
    githubToken && url.startsWith('https://api.github.com/')
      ? HttpClientRequest.bearerToken(githubToken)
      : (request) => request,
    HttpClient.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((okResponse) => okResponse.text),
    // Tried three times, a second and then two apart, before the generator gives up.
    Effect.retry({ times: 2, schedule: Schedule.exponential('1 second') }),
    Effect.mapError(
      (cause) =>
        new GeneratorError({
          detail: `Could not fetch ${url} after three tries (${cause.message}). The generator reads Codex's release from GitHub: check the network${githubToken ? '' : " (or set GITHUB_TOKEN, if GitHub's API limit was reached)"}, then run it again.`,
          cause,
        }),
    ),
  );
});

const fetchDirectoryEntries = Effect.fn('fetchDirectoryEntries')(function* (path: string) {
  const raw = yield* fetchText(`${GITHUB_API_BASE}/${path}?ref=${UPSTREAM_REF}`);
  return yield* decodeGithubContentEntries(raw);
});

function collectSchemaEntries(
  chunk: string,
): ReadonlyArray<{ readonly name: string; readonly code: string }> {
  const lines = chunk
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//'));
  const entries: Array<{ name: string; code: string }> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const typeLine = lines[index];
    if (!typeLine?.startsWith('export type ')) {
      continue;
    }

    const constLine = lines[index + 1];
    if (!constLine?.startsWith('export const ')) {
      throw new Error(`Malformed generator output near: ${typeLine}`);
    }

    const match = /^export type ([A-Za-z0-9_]+)/.exec(typeLine);
    if (!match?.[1]) {
      throw new Error(`Could not extract schema name from: ${typeLine}`);
    }

    entries.push({
      name: match[1],
      code: `${typeLine}\n${constLine}`,
    });
    index += 1;
  }

  return entries;
}

function normalizeNullableTypes(value: Schema.Json): Schema.Json {
  if (Array.isArray(value)) {
    return value.map(normalizeNullableTypes);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }

  const normalizedEntries = Object.entries(value).map(([key, child]) => [
    key,
    normalizeNullableTypes(child),
  ]);
  const normalizedObject = Object.fromEntries(normalizedEntries) as Record<string, Schema.Json>;
  const typeValue = normalizedObject.type;

  if (!Array.isArray(typeValue)) {
    return normalizedObject;
  }

  const normalizedTypes = typeValue.filter((entry): entry is string => typeof entry === 'string');
  if (normalizedTypes.length !== typeValue.length || !normalizedTypes.includes('null')) {
    return normalizedObject;
  }

  const nonNullTypes = normalizedTypes.filter((entry) => entry !== 'null');
  if (nonNullTypes.length !== 1) {
    return normalizedObject;
  }
  const nonNullType = nonNullTypes[0]!;

  const nextObject: Record<string, Schema.Json> = {};
  for (const [key, child] of Object.entries(normalizedObject)) {
    if (key !== 'type') {
      nextObject[key] = child;
    }
  }

  return {
    anyOf: [
      {
        ...nextObject,
        type: nonNullType,
      },
      { type: 'null' },
    ],
  };
}

function stripNullDefaults(value: Schema.Json): Schema.Json {
  if (Array.isArray(value)) {
    return value.map(stripNullDefaults);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key, child]) => !(key === 'default' && child === null))
      .map(([key, child]) => [key, stripNullDefaults(child)]),
  ) as Schema.Json;
}

type JsonSchemaNode = { readonly [key: string]: Schema.Json };

function isJsonSchemaNode(value: Schema.Json | undefined): value is JsonSchemaNode {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Visit only schema positions so fields literally named properties stay untouched.
// Close Codex structs that omit additionalProperties; Effect otherwise imports open records.
// Fold shared fields into each object alternative because Effect cannot intersect them.
function adaptSchemaForEffect(value: Schema.Json): Schema.Json {
  if (!isJsonSchemaNode(value)) {
    return value;
  }
  const node: Record<string, Schema.Json> = { ...value };
  for (const key of ['items', 'additionalProperties']) {
    const child = node[key];
    if (isJsonSchemaNode(child)) node[key] = adaptSchemaForEffect(child);
  }
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    const child = node[key];
    if (Array.isArray(child)) node[key] = child.map(adaptSchemaForEffect);
  }
  for (const key of ['properties', 'definitions']) {
    const child = node[key];
    if (isJsonSchemaNode(child)) {
      node[key] = Object.fromEntries(
        Object.entries(child).map(([name, schema]) => [name, adaptSchemaForEffect(schema)]),
      );
    }
  }

  const { properties } = node;
  if (
    isJsonSchemaNode(properties) &&
    Object.keys(properties).length > 0 &&
    !('additionalProperties' in node)
  ) {
    node.additionalProperties = false;
  }

  const alternativesKey = 'anyOf' in node ? 'anyOf' : 'oneOf';
  const alternatives = node[alternativesKey];
  if (
    !isJsonSchemaNode(properties) ||
    !Array.isArray(alternatives) ||
    !alternatives.every(
      (alternative) => isJsonSchemaNode(alternative) && alternative.type === 'object',
    )
  ) {
    return node;
  }
  const {
    properties: _shared,
    required,
    type: _type,
    additionalProperties: _closed,
    ...rest
  } = node;
  const sharedRequired = Array.isArray(required) ? required : [];
  return {
    ...rest,
    [alternativesKey]: alternatives.map((alternative) => {
      const branch = alternative as JsonSchemaNode;
      const branchProperties = isJsonSchemaNode(branch.properties) ? branch.properties : {};
      const branchRequired = Array.isArray(branch.required) ? branch.required : [];
      return {
        ...branch,
        properties: { ...properties, ...branchProperties },
        required: [...new Set([...sharedRequired, ...branchRequired])],
      };
    }),
  };
}

function toPascalCaseMethod(method: string) {
  return method
    .split('/')
    .flatMap((segment) => segment.split(/(?=[A-Z])/))
    .flatMap((segment) => segment.split(/[-_]/))
    .filter(Boolean)
    .map((segment) => segment[0]!.toUpperCase() + segment.slice(1))
    .join('');
}

function parseRequestEntries(fileContents: string): readonly MethodEntry[] {
  const entryPattern = /\{\s*"method":\s*"([^"]+)",\s*id:\s*RequestId,\s*params(\??):\s*([^,}|]+)/g;
  const entries: MethodEntry[] = [];
  let match: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: walks each match of the global pattern in turn
  while ((match = entryPattern.exec(fileContents)) !== null) {
    entries.push({
      method: match[1]!,
      paramsType: `${match[2] ? 'Nullable' : ''}${match[3]!.trim()}`,
    });
  }
  return entries;
}

function parseNotificationEntries(fileContents: string): readonly MethodEntry[] {
  const entryPattern = /\{\s*"method":\s*"([^"]+)"(?:,\s*"params":\s*([^ }]+))?\s*\}/g;
  const entries: MethodEntry[] = [];
  let match: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: walks each match of the global pattern in turn
  while ((match = entryPattern.exec(fileContents)) !== null) {
    entries.push({
      method: match[1]!,
      ...(match[2] ? { paramsType: match[2].trim() } : {}),
    });
  }
  return entries;
}

function resolveSchemaTypeName(
  rawTypeName: string,
  generatedSchemaNames: ReadonlySet<string>,
): string {
  if (rawTypeName === 'undefined') {
    return 'undefined';
  }

  const candidates = [
    rawTypeName,
    `V2${rawTypeName}`,
    `V1${rawTypeName}`,
    `SerdeJson${rawTypeName}`,
  ];
  for (const candidate of candidates) {
    if (generatedSchemaNames.has(candidate)) {
      return candidate;
    }
  }

  throw new Error(`Unable to resolve schema type name: ${rawTypeName}`);
}

function resolveResponseTypeName(
  method: string,
  paramsType: string | undefined,
  generatedSchemaNames: ReadonlySet<string>,
): string {
  const overrides: Record<string, string> = {
    'account/gatewayOAuth/cancel': 'GatewayOAuthCancelResponse',
    'account/gatewayOAuth/login': 'GatewayOAuthLoginResponse',
    'account/gatewayOAuth/read': 'GatewayOAuthReadResponse',
    'account/logout': 'LogoutAccountResponse',
    'account/rateLimits/read': 'GetAccountRateLimitsResponse',
    'account/usage/read': 'GetAccountTokenUsageResponse',
    'account/workspaceMessages/read': 'GetWorkspaceMessagesResponse',
    'config/batchWrite': 'ConfigWriteResponse',
    'config/mcpServer/reload': 'McpServerRefreshResponse',
    'config/value/write': 'ConfigWriteResponse',
    'configRequirements/read': 'ConfigRequirementsReadResponse',
    'externalAgentConfig/import/readHistories': 'ExternalAgentConfigImportHistoriesReadResponse',
  };

  const override = overrides[method];
  if (override) {
    return resolveSchemaTypeName(override, generatedSchemaNames);
  }

  if (paramsType && paramsType !== 'undefined') {
    const fromParams = paramsType.replace(/Params$/, 'Response');
    try {
      return resolveSchemaTypeName(fromParams, generatedSchemaNames);
    } catch {}
  }

  return resolveSchemaTypeName(`${toPascalCaseMethod(method)}Response`, generatedSchemaNames);
}

function renderMethodConstants(constantName: string, entries: readonly MethodEntry[]) {
  return [
    `export const ${constantName} = {`,
    ...entries.map(
      (entry) => `  ${JSON.stringify(entry.method)}: ${JSON.stringify(entry.method)},`,
    ),
    '} as const;',
    '',
  ].join('\n');
}

function renderTypeInterface(
  interfaceName: string,
  entries: readonly MethodEntry[],
  typeName: (entry: MethodEntry) => string,
) {
  return [
    `export interface ${interfaceName} {`,
    ...entries.map((entry) => `  readonly ${JSON.stringify(entry.method)}: ${typeName(entry)};`),
    '}',
    '',
  ].join('\n');
}

function renderSchemaMap(
  constantName: string,
  entries: readonly MethodEntry[],
  typeName: (entry: MethodEntry) => string,
) {
  return [
    `export const ${constantName} = {`,
    ...entries.map((entry) => {
      const schemaName = typeName(entry);
      return `  ${JSON.stringify(entry.method)}: ${
        schemaName === 'undefined' ? 'undefined' : `CodexSchema.${schemaName}`
      },`;
    }),
    '} as const;',
    '',
  ].join('\n');
}

function renderSchemaTypeReference(schemaName: string) {
  return schemaName === 'undefined' ? 'undefined' : `CodexSchema.${schemaName}`;
}

function exportNameForPath(filePath: string): string {
  const relative = filePath.replace(/^schema\/json\//, '').replace(/\.json$/, '');
  if (!relative.includes('/')) {
    return relative;
  }

  const [namespace, name] = relative.split('/', 2) as [string, string];
  const namespacePrefix = namespace
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((segment) => segment[0]!.toUpperCase() + segment.slice(1))
    .join('');
  return `${namespacePrefix}${name}`;
}

function buildJsonSchemaFiles(entries: readonly GithubContentEntry[]): readonly JsonSchemaFile[] {
  return entries
    .filter(
      (entry) =>
        entry.type === 'file' &&
        entry.name.endsWith('.json') &&
        entry.download_url !== null &&
        !entry.name.startsWith('codex_app_server_protocol.'),
    )
    .map((entry) => {
      const relative = entry.path.replace(/^codex-rs\/app-server-protocol\/schema\/json\//, '');
      const parts = relative.split('/');
      if (parts.length > 1) {
        return {
          namespace: parts[0]!,
          exportName: exportNameForPath(relative),
          fileName: entry.name,
          downloadUrl: entry.download_url!,
          qualifiedName: relative.replace(/\.json$/, ''),
        } satisfies JsonSchemaFile;
      }
      return {
        exportName: exportNameForPath(relative),
        fileName: entry.name,
        downloadUrl: entry.download_url!,
        qualifiedName: relative.replace(/\.json$/, ''),
      } satisfies JsonSchemaFile;
    });
}

function rewriteExternalRefs(
  value: Schema.Json,
  localDefinitionNames: ReadonlyMap<string, string>,
  currentNamespace: string | undefined,
  exportNameByQualifiedName: ReadonlyMap<string, string>,
): Schema.Json {
  if (Array.isArray(value)) {
    return value.map((entry) =>
      rewriteExternalRefs(entry, localDefinitionNames, currentNamespace, exportNameByQualifiedName),
    );
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      if (key === '$ref' && typeof child === 'string' && child.startsWith('#/definitions/')) {
        const definitionName = child.slice('#/definitions/'.length);
        const localRewrite = localDefinitionNames.get(definitionName);
        if (localRewrite) {
          return [key, `#/components/schemas/${localRewrite}`];
        }

        const candidates = [
          ...(currentNamespace ? [`${currentNamespace}/${definitionName}`] : []),
          definitionName,
          definitionName.replace(/^v[12]\//, ''),
          definitionName.replace(/^serde_json\//, ''),
          `v2/${definitionName}`,
          `v1/${definitionName}`,
          `serde_json/${definitionName}`,
        ];

        const rewritten = candidates
          .map((candidate) => exportNameByQualifiedName.get(candidate))
          .find((candidate) => candidate !== undefined);

        if (!rewritten) {
          throw new Error(`Missing rewritten definition for ref: ${child}`);
        }

        return [key, `#/components/schemas/${rewritten}`];
      }

      return [
        key,
        rewriteExternalRefs(
          child,
          localDefinitionNames,
          currentNamespace,
          exportNameByQualifiedName,
        ),
      ];
    }),
  ) as Schema.Json;
}

// Fails unless the release's tag still names the commit the schema is read at.
const checkReleaseCommit = Effect.fn('checkReleaseCommit')(function* () {
  const commit = yield* fetchText(`${GITHUB_COMMITS_API}/${CODEX_RELEASE}`).pipe(
    Effect.flatMap(decodeGithubCommit),
  );
  if (commit.sha !== UPSTREAM_REF) {
    return yield* new GeneratorError({
      detail: `Codex's tag ${CODEX_RELEASE} names ${commit.sha}, not ${UPSTREAM_REF}. Check the release before regenerating.`,
    });
  }
});

// Fails, naming each file, unless what was generated into `fresh` is what is committed.
const compareWithCommitted = Effect.fn('compareWithCommitted')(function* (
  fresh: GeneratedPaths,
  committed: GeneratedPaths,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pairs = [
    [fresh.schemaOutputPath, committed.schemaOutputPath],
    [fresh.metaOutputPath, committed.metaOutputPath],
    [fresh.namespacesOutputPath, committed.namespacesOutputPath],
  ] as const;
  const differing: string[] = [];
  for (const [freshPath, committedPath] of pairs) {
    const [freshText, committedText] = yield* Effect.all([
      fs.readFileString(freshPath),
      fs.readFileString(committedPath),
    ]);
    if (freshText !== committedText) differing.push(path.basename(committedPath));
  }
  if (differing.length > 0) {
    return yield* new GeneratorError({
      detail: `src/_generated does not match Codex ${CODEX_RELEASE}: ${differing.join(', ')} ${differing.length === 1 ? 'differs' : 'differ'}. Run \`pnpm --filter @consola/codex-protocol generate\`.`,
    });
  }
  yield* Effect.log(`src/_generated matches Codex ${CODEX_RELEASE} (${UPSTREAM_REF})`);
});

const generateFiles = Effect.fn('generateFiles')(function* (check: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const committed = yield* getGeneratedPaths(
    path.join(import.meta.dirname, '..', 'src', '_generated'),
  );
  const paths = check
    ? yield* getGeneratedPaths(yield* fs.makeTempDirectoryScoped({ prefix: 'codex-protocol-' }))
    : committed;
  yield* fs.makeDirectory(paths.generatedDir, { recursive: true });

  yield* checkReleaseCommit();

  const [rootJsonEntries, v1JsonEntries, v2JsonEntries] = yield* Effect.all([
    fetchDirectoryEntries('schema/json'),
    fetchDirectoryEntries('schema/json/v1'),
    fetchDirectoryEntries('schema/json/v2'),
  ]);

  const jsonSchemaFiles = [
    ...buildJsonSchemaFiles(rootJsonEntries),
    ...buildJsonSchemaFiles(v1JsonEntries),
    ...buildJsonSchemaFiles(v2JsonEntries),
  ].toSorted((left, right) => left.exportName.localeCompare(right.exportName));

  const exportNameByQualifiedName = new Map(
    jsonSchemaFiles.map((file) => [file.qualifiedName, file.exportName]),
  );
  const aggregateSchemas: Record<string, Schema.Json> = {};
  // Downloaded side by side, then read in the files' sorted order, so the output does not
  // depend on which download finishes first.
  const rawFiles = yield* Effect.forEach(jsonSchemaFiles, (file) => fetchText(file.downloadUrl), {
    concurrency: 8,
  });

  for (const [index, file] of jsonSchemaFiles.entries()) {
    const parsed = yield* decodeJsonSchemaDocument(rawFiles[index]!);
    const localDefinitionNames = new Map(
      Object.keys(parsed.definitions ?? {}).map((definitionName) => [
        definitionName,
        `${file.exportName}__${definitionName.replaceAll(/[^A-Za-z0-9]/g, '')}`,
      ]),
    );

    for (const [definitionName, definitionSchema] of Object.entries(parsed.definitions ?? {})) {
      aggregateSchemas[localDefinitionNames.get(definitionName)!] = pipe(
        rewriteExternalRefs(
          DefinitionOverrides[definitionName] ??
            (OpenStringEnumDefinitions.has(definitionName)
              ? openStringEnum(definitionSchema)
              : definitionName === 'ThreadItem'
                ? acceptImageFileIds(definitionSchema)
                : definitionSchema),
          localDefinitionNames,
          file.namespace,
          exportNameByQualifiedName,
        ),
        normalizeNullableTypes,
        stripNullDefaults,
      );
    }

    const topLevelSchema: Record<string, Schema.Json> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (key !== 'definitions') {
        topLevelSchema[key] = value;
      }
    }

    aggregateSchemas[file.exportName] = pipe(
      rewriteExternalRefs(
        topLevelSchema,
        localDefinitionNames,
        file.namespace,
        exportNameByQualifiedName,
      ),
      normalizeNullableTypes,
      stripNullDefaults,
    );
  }

  for (const [name, schema] of Object.entries(ManualSchemas)) {
    if (!(name in aggregateSchemas)) {
      aggregateSchemas[name] = stripNullDefaults(normalizeNullableTypes(schema));
    }
  }

  const generator = makeJsonSchemaGenerator();
  const schemaNames = Object.keys(aggregateSchemas).toSorted((left, right) =>
    left.localeCompare(right),
  );
  for (const name of schemaNames) {
    aggregateSchemas[name] = adaptSchemaForEffect(aggregateSchemas[name]!);
  }

  const generatedEntries = new Map<string, string>();
  // Every definition is emitted once, under its own name (`includeSchemas`): registering
  // each one as a named root as well, as t3 did, makes Effect 4.1.6's generator emit a
  // second copy of every definition (`ClientRequest__ClientInfo1`, …). Objects stay
  // closed without `closeObjects`, since adaptSchemaForEffect closes them first.
  const output = generator
    .generate('openapi-3.1', aggregateSchemas as never, false, { includeSchemas: schemaNames })
    .trim();
  if (output.length > 0) {
    for (const entry of collectSchemaEntries(output)) {
      if (!generatedEntries.has(entry.name)) {
        generatedEntries.set(entry.name, entry.code);
      }
    }
  }

  const generatedSchemaNames = new Set(generatedEntries.keys());
  const clientRequestRaw = yield* fetchText(
    `https://raw.githubusercontent.com/openai/codex/${UPSTREAM_REF}/codex-rs/app-server-protocol/schema/typescript/ClientRequest.ts`,
  );
  const clientNotificationRaw = yield* fetchText(
    `https://raw.githubusercontent.com/openai/codex/${UPSTREAM_REF}/codex-rs/app-server-protocol/schema/typescript/ClientNotification.ts`,
  );
  const serverRequestRaw = yield* fetchText(
    `https://raw.githubusercontent.com/openai/codex/${UPSTREAM_REF}/codex-rs/app-server-protocol/schema/typescript/ServerRequest.ts`,
  );
  const serverNotificationRaw = yield* fetchText(
    `https://raw.githubusercontent.com/openai/codex/${UPSTREAM_REF}/codex-rs/app-server-protocol/schema/typescript/ServerNotification.ts`,
  );

  const clientRequestEntries = [...parseRequestEntries(clientRequestRaw), ...ManualClientRequests];
  const clientNotificationEntries = parseNotificationEntries(clientNotificationRaw);
  const serverRequestEntries = parseRequestEntries(serverRequestRaw);
  const serverNotificationEntries = parseNotificationEntries(serverNotificationRaw);

  const prelude = [
    '// This file is generated by the @consola/codex-protocol package. Do not edit manually.',
    `// Codex release: ${CODEX_RELEASE} (${UPSTREAM_REF})`,
    '',
  ];

  const schemaOutput = [
    ...prelude,
    'import * as Schema from "effect/Schema";',
    '',
    [...generatedEntries.values()].join('\n\n'),
    '',
  ].join('\n');

  const metaOutput = [
    ...prelude,
    'import * as CodexSchema from "./schema.gen.ts";',
    '',
    renderMethodConstants('CLIENT_REQUEST_METHODS', clientRequestEntries),
    renderMethodConstants('CLIENT_NOTIFICATION_METHODS', clientNotificationEntries),
    renderMethodConstants('SERVER_REQUEST_METHODS', serverRequestEntries),
    renderMethodConstants('SERVER_NOTIFICATION_METHODS', serverNotificationEntries),
    'export type ClientRequestMethod = keyof typeof CLIENT_REQUEST_METHODS;',
    'export type ClientNotificationMethod = keyof typeof CLIENT_NOTIFICATION_METHODS;',
    'export type ServerRequestMethod = keyof typeof SERVER_REQUEST_METHODS;',
    'export type ServerNotificationMethod = keyof typeof SERVER_NOTIFICATION_METHODS;',
    '',
    renderTypeInterface('ClientRequestParamsByMethod', clientRequestEntries, (entry) =>
      renderSchemaTypeReference(
        resolveSchemaTypeName(entry.paramsType ?? 'undefined', generatedSchemaNames),
      ),
    ),
    renderTypeInterface('ClientRequestResponsesByMethod', clientRequestEntries, (entry) =>
      renderSchemaTypeReference(
        resolveResponseTypeName(entry.method, entry.paramsType, generatedSchemaNames),
      ),
    ),
    renderTypeInterface('ClientNotificationParamsByMethod', clientNotificationEntries, (entry) =>
      renderSchemaTypeReference(
        resolveSchemaTypeName(entry.paramsType ?? 'undefined', generatedSchemaNames),
      ),
    ),
    renderTypeInterface('ServerRequestParamsByMethod', serverRequestEntries, (entry) =>
      renderSchemaTypeReference(
        resolveSchemaTypeName(entry.paramsType ?? 'undefined', generatedSchemaNames),
      ),
    ),
    renderTypeInterface('ServerRequestResponsesByMethod', serverRequestEntries, (entry) =>
      renderSchemaTypeReference(
        resolveResponseTypeName(entry.method, entry.paramsType, generatedSchemaNames),
      ),
    ),
    renderTypeInterface('ServerNotificationParamsByMethod', serverNotificationEntries, (entry) =>
      renderSchemaTypeReference(
        resolveSchemaTypeName(entry.paramsType ?? 'undefined', generatedSchemaNames),
      ),
    ),
    renderSchemaMap('CLIENT_REQUEST_PARAMS', clientRequestEntries, (entry) =>
      resolveSchemaTypeName(entry.paramsType ?? 'undefined', generatedSchemaNames),
    ),
    renderSchemaMap('CLIENT_REQUEST_RESPONSES', clientRequestEntries, (entry) =>
      resolveResponseTypeName(entry.method, entry.paramsType, generatedSchemaNames),
    ),
    renderSchemaMap('CLIENT_NOTIFICATION_PARAMS', clientNotificationEntries, (entry) =>
      resolveSchemaTypeName(entry.paramsType ?? 'undefined', generatedSchemaNames),
    ),
    renderSchemaMap('SERVER_REQUEST_PARAMS', serverRequestEntries, (entry) =>
      resolveSchemaTypeName(entry.paramsType ?? 'undefined', generatedSchemaNames),
    ),
    renderSchemaMap('SERVER_REQUEST_RESPONSES', serverRequestEntries, (entry) =>
      resolveResponseTypeName(entry.method, entry.paramsType, generatedSchemaNames),
    ),
    renderSchemaMap('SERVER_NOTIFICATION_PARAMS', serverNotificationEntries, (entry) =>
      resolveSchemaTypeName(entry.paramsType ?? 'undefined', generatedSchemaNames),
    ),
  ].join('\n');

  const namespaceGroups = new Map<string, JsonSchemaFile[]>();
  for (const file of jsonSchemaFiles) {
    if (!file.namespace) {
      continue;
    }
    const current = namespaceGroups.get(file.namespace) ?? [];
    current.push(file);
    namespaceGroups.set(file.namespace, current);
  }

  const namespacesOutput = [
    ...prelude,
    'import * as CodexSchema from "./schema.gen.ts";',
    '',
    ...[...namespaceGroups.entries()]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([namespace, files]) => {
        const constantName = namespace.replaceAll(/[^A-Za-z0-9]/g, '');
        return [
          `export const ${constantName} = {`,
          ...files
            .toSorted((left, right) => left.fileName.localeCompare(right.fileName))
            .map(
              (file) =>
                `  ${JSON.stringify(file.fileName.replace(/\.json$/, ''))}: CodexSchema.${file.exportName},`,
            ),
          '} as const;',
          '',
        ].join('\n');
      }),
  ].join('\n');

  const { generatedDir, metaOutputPath, namespacesOutputPath, schemaOutputPath } = paths;
  yield* fs.writeFileString(schemaOutputPath, schemaOutput);
  yield* fs.writeFileString(metaOutputPath, metaOutput);
  yield* fs.writeFileString(namespacesOutputPath, namespacesOutput);

  yield* Effect.log(`Generated Codex App Server schemas from ${CODEX_RELEASE} (${UPSTREAM_REF})`);

  yield* Effect.service(ChildProcessSpawner.ChildProcessSpawner).pipe(
    Effect.flatMap((spawner) =>
      spawner.spawn(ChildProcess.make('pnpm', ['exec', 'vp', 'fmt', generatedDir, '--write'])),
    ),
    Effect.flatMap((child) => child.exitCode),
    Effect.tap((code) =>
      code === 0
        ? Effect.void
        : Effect.fail(
            new GeneratorError({
              detail: `vp fmt failed with exit code ${code}`,
            }),
          ),
    ),
  );

  if (check) yield* compareWithCommitted(paths, committed);
});

// `--check` generates into a temporary folder and fails unless it matches src/_generated.
generateFiles(process.argv.slice(2).includes('--check')).pipe(
  Effect.scoped,
  Effect.provide(
    Layer.mergeAll(
      Logger.layer([Logger.consolePretty()]),
      NodeServices.layer,
      FetchHttpClient.layer,
    ),
  ),
  NodeRuntime.runMain,
);
