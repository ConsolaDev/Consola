import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

/*
 * No start of an agent run can leave out the MCP servers its agents use (CON-269). What each start
 * hands over is in its own tests (`agentRuns.test.ts`, `slackRequests.test.ts`,
 * `webSessions.test.ts`); these read the source, so a start path added later is held too.
 */

const COMPANY = join(import.meta.dirname, '..');

/** One call in the app's own code: the file it is in, what it calls, and its arguments as text. */
type Call = { file: string; callee: string; args: string[] };

/** Every call in `source`, by the last name of what it calls (`runners.startSession` is `startSession`). */
function callsIn(file: string, source: string): Call[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const calls: Call[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const { expression } = node;
      const callee = ts.isIdentifier(expression)
        ? expression.text
        : ts.isPropertyAccessExpression(expression)
          ? expression.name.text
          : null;
      const args = node.arguments.map((argument) => argument.getText(tree));
      if (callee !== null) calls.push({ file, callee, args });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return calls;
}

/** Every call in company's code, tests aside. */
const CALLS: Call[] = readdirSync(COMPANY, { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts') && !/\.test(?:-helpers)?\.ts$/.test(file))
  .flatMap((file) => callsIn(file, readFileSync(join(COMPANY, file), 'utf8')));

const filesCalling = (callee: string, matching: (call: Call) => boolean = () => true) =>
  [
    ...new Set(
      CALLS.filter((call) => call.callee === callee && matching(call)).map((call) => call.file),
    ),
  ].sort();

describe('every start of an agent run', () => {
  it('reaches its runner through `handToRunner`, the one caller of the runner channel', () => {
    const channel = (call: Call) => call.args.length === 2;
    expect(filesCalling('startSession', channel)).toEqual(['application/cloudSessions.ts']);
  });

  it('is handed over by `handAgentRun` alone, which gives it its servers', () => {
    // `startSession`, a person's session on a repository, is no agent run: it hands over nothing more.
    const bare = CALLS.filter(
      (call) => call.callee === 'handToRunner' && call.file !== 'application/runServers.ts',
    );
    expect(bare.map(({ file, args }) => [file, args.at(-1)])).toEqual([
      ['application/cloudSessions.ts', '{}'],
    ]);
    expect(filesCalling('handToRunner')).toEqual([
      'application/cloudSessions.ts',
      'application/runServers.ts',
    ]);
  });

  it('goes through a start that checks its servers first: an event, or the shared one', () => {
    expect(filesCalling('handAgentRun')).toEqual([
      'application/agentRuns.ts',
      'application/orchestratorStart.ts',
    ]);
    // Besides `handAgentRun` itself, which checks again before it makes a token.
    expect(filesCalling('checkRunServers')).toEqual([
      'application/agentRuns.ts',
      'application/orchestratorStart.ts',
      'application/runServers.ts',
    ]);
    // Both starts of the shared file ask, so neither is recorded first.
    const asked = CALLS.filter((call) => call.callee === 'unreachedServers');
    expect(asked.map((call) => call.file)).toEqual([
      'application/orchestratorStart.ts',
      'application/orchestratorStart.ts',
    ]);
  });

  it('carries the installed plugins’ skills, read in one place for each kind of start', () => {
    expect(filesCalling('readInstalledSkills')).toEqual([
      'application/agentRuns.ts',
      'application/orchestratorStart.ts',
    ]);
    // Each plan is made once, with those skills: its type takes no plan without them.
    const plans = ['agentRunStart', 'slackRequestStart', 'webRequestStart'].map((plan) =>
      CALLS.filter((call) => call.callee === plan).map(({ file, args }) => [file, args.at(-1)]),
    );
    expect(plans).toEqual([
      [['application/agentRuns.ts', 'installed.skills']],
      [['application/slackRequests.ts', 'installed.skills']],
      [['application/webSessions.ts', 'installed.skills']],
    ]);
  });

  it('is found by this test as it would be written', () => {
    const forgetful = 'await handToRunner(ports, session, runnerId, { agentRun: start });';
    expect(callsIn('x.ts', forgetful)).toEqual([
      {
        file: 'x.ts',
        callee: 'handToRunner',
        args: ['ports', 'session', 'runnerId', '{ agentRun: start }'],
      },
    ]);
  });
});
