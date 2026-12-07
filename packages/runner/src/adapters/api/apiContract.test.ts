// @effect-diagnostics nodeBuiltinImport:off - The test reads cloud-api's spec from disk.
import { readFileSync } from 'node:fs';
import openapiTS, { astToString } from 'openapi-typescript';
import { describe, expect, it } from 'vite-plus/test';

/**
 * The API's contract is `cloud-api`'s `openapi.json`, read as a file: the runner imports nothing
 * from an app. `apiContract.ts` holds the types of the runner's routes alone, generated here from
 * the spec filtered to the paths under `/api/runner/` and the components they reach, so it
 * changes only with those routes, and a change the runner has not followed fails this test and
 * then the typecheck wherever its client no longer fits.
 */
const SPEC = new URL('../../../../../apps/cloud-api/openapi.json', import.meta.url);

const RUNNER_PATHS = '/api/runner/';

const HEADER = `/**
 * The types of Consola Cloud's runner routes, generated from apps/cloud-api/openapi.json,
 * filtered to the runner's routes, by \`pnpm --filter @consola/runner api:generate\`. Never edit
 * this file by hand.
 */

`;

/** What JSON holds. */
type JsonValue = string | number | boolean | null | JsonValue[] | Json;
type Json = { [key: string]: JsonValue };

const isObject = (value: JsonValue | undefined): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The spec on disk, which must be an object. */
function loadSpec(): Json {
  const parsed = JSON.parse(readFileSync(SPEC, 'utf8')) as JsonValue;
  if (!isObject(parsed)) throw new Error("cloud-api's openapi.json is not an object");
  return parsed;
}

/** The object at `value`, or none. */
const objectOf = (value: JsonValue | undefined): Json => (isObject(value) ? value : {});

/** Every `#/components/<group>/<name>` a value refers to, found anywhere inside it. */
function refsIn(value: JsonValue | undefined, found: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const each of value) refsIn(each, found);
  } else if (isObject(value)) {
    for (const [key, each] of Object.entries(value)) {
      if (key === '$ref' && typeof each === 'string') found.add(each);
      else refsIn(each, found);
    }
  }
  return found;
}

/**
 * The spec with only the runner's paths, and only the components they reach, walking `$ref`s
 * transitively. `openapi`, `info` and the like stay, so the generator accepts it.
 */
export function runnerSpecOf(spec: Json): Json {
  const paths = isObject(spec.paths) ? spec.paths : {};
  const kept = Object.fromEntries(
    Object.entries(paths).filter(([path]) => path.startsWith(RUNNER_PATHS)),
  );
  const components = isObject(spec.components) ? spec.components : {};
  const reached = new Set<string>();
  const queue = [...refsIn(kept)];
  while (queue.length > 0) {
    const ref = queue.pop();
    if (ref === undefined || reached.has(ref)) continue;
    reached.add(ref);
    const [, , group, name] = ref.split('/');
    const group_ = group === undefined ? undefined : components[group];
    const target = isObject(group_) && name !== undefined ? group_[name] : undefined;
    if (target === undefined) throw new Error(`${ref} is in no component of the spec`);
    for (const next of refsIn(target)) if (!reached.has(next)) queue.push(next);
  }
  const filtered: Json = {};
  for (const ref of [...reached].sort()) {
    const [, , group, name] = ref.split('/');
    if (group === undefined || name === undefined) continue;
    const into = objectOf(filtered[group]);
    const value = objectOf(components[group])[name];
    if (value !== undefined) into[name] = value;
    filtered[group] = into;
  }
  const { paths: _paths, components: _components, ...rest } = spec;
  const result = { ...rest, paths: kept };
  return reached.size > 0 ? { ...result, components: filtered } : result;
}

describe('apiContract.ts', () => {
  it('keeps only the runner routes, and the schemas they reach', () => {
    const filtered = runnerSpecOf(loadSpec());
    expect(Object.keys(objectOf(filtered.paths)).sort()).toEqual([
      '/api/runner/sessions/{sessionId}/claim',
      '/api/runner/sessions/{sessionId}/give-up',
      '/api/runner/sessions/{sessionId}/record/batches',
      '/api/runner/sessions/{sessionId}/record/seal',
      '/api/runner/sessions/{sessionId}/release',
      '/api/runner/sessions/{sessionId}/renew',
      '/api/runner/sessions/{sessionId}/update',
      '/api/runner/work',
    ]);
    const schemas = Object.keys(objectOf(objectOf(filtered.components).schemas));
    expect(schemas).toContain('RunnerSessionClaim');
    expect(schemas).not.toContain('SignInMethods');
  });

  it("is cloud-api's openapi.json, filtered to the runner's routes, as generated", async () => {
    const filtered = runnerSpecOf(loadSpec());
    const types = astToString(
      await openapiTS(filtered as unknown as Parameters<typeof openapiTS>[0], {
        alphabetize: false,
      }),
    );
    await expect(`${HEADER}${types}`).toMatchFileSnapshot('./apiContract.ts');
  });
});
