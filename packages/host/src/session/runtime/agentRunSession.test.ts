import type { ClaudeReplayMcp } from '@consola/harness-claude/testing';
import { ThreadId } from '@consola/conversation';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import { describe, expect, it } from 'vite-plus/test';
import * as ThreadRuntime from '../../runtime/threadRuntime.ts';
import { isolateMachine } from '../../testing/machine.ts';
import {
  loadReplay,
  REPLAY_TIMEOUT_MS,
  replayClaudeDriver,
  sessionSpec,
  withState,
} from '../../testing/replay.ts';
import type { SessionHostSpec } from '../core/sessionHostSpec.ts';
import { openSession } from './agentRunSession.ts';

/** Every test runs on a machine of its own, with fake CLIs (`../../testing/machine.ts`). */
isolateMachine();

const RELAY = 'https://relay.sprocket.dev';
const ORCHESTRATORS = `SprocketOrch${'o'.repeat(52)}`;
const REVIEWERS = `SprocketReview${'r'.repeat(50)}`;

/** What one agent's CLI was handed as its query opened. */
type Heard = {
  readonly servers: Parameters<NonNullable<ClaudeReplayMcp['connect']>>[0];
  readonly onlyThese: boolean;
  readonly claudeAiConnectors: boolean;
};

/** A server as the relay gives it to the agent whose token `token` is. */
const through = (name: string, token: string) => ({
  type: 'http',
  url: `${RELAY}/mcp/${name}`,
  headers: { Authorization: `Bearer ${token}` },
});

describe('an agent run opened as a session', () => {
  it(
    "hands each agent's CLI exactly its own servers, with its own token, and nothing else to load",
    () =>
      Effect.gen(function* () {
        const { variant, transcript, text, cwd } = yield* loadReplay('simple');
        const heard: Heard[] = [];
        // The replay's CLI writes down what it is handed, then fails: its recording is of no run.
        const connect: ClaudeReplayMcp['connect'] = (servers, loads) => {
          heard.push({ servers, ...loads });
        };
        const spec: SessionHostSpec = {
          ...sessionSpec('agent-run-servers', cwd, variant.modelSelection),
          agentRun: {
            agent: 'orchestrator',
            prompt: text,
            agents: [
              { name: 'review', description: 'Reviews.', instructions: 'You review.' },
              { name: 'lint', description: 'Lints.', instructions: 'You lint.' },
            ],
            files: [],
            relay: {
              url: RELAY,
              agents: [
                { agent: 'orchestrator', token: ORCHESTRATORS, servers: ['tracker'] },
                { agent: 'review', token: REVIEWERS, servers: ['tracker', 'docs'] },
              ],
            },
          },
        };
        yield* withState((stateDir) =>
          Effect.gen(function* () {
            const handle = yield* openSession(spec);
            const { agentRun, mcp } = handle;
            if (agentRun === null || mcp === null) {
              return yield* Effect.die(new Error('no agent run'));
            }
            yield* mcp.setPort(7420);
            const delegate = (agent: string) =>
              agentRun.callTool(ThreadId.make(spec.sessionId), 'delegate_task', {
                agent,
                task: 'Look at #12.',
              });
            // Each query's servers but Consola's own, which is there for every agent, at the host
            // and never the relay. A report opens another query of the orchestrator's, so what each
            // agent is handed is checked, not the order the queries open in.
            const others = () =>
              heard.map(({ servers }) => {
                const { 't3-code': own, ...rest } = servers ?? {};
                expect(own).toMatchObject({ type: 'http', url: 'http://127.0.0.1:7420/mcp' });
                return rest;
              });
            const orchestrators = { tracker: through('tracker', ORCHESTRATORS) };
            const reviewers = {
              tracker: through('tracker', REVIEWERS),
              docs: through('docs', REVIEWERS),
            };
            const times = (expected: object) =>
              others().filter((each) => JSON.stringify(each) === JSON.stringify(expected)).length;
            const until = (expected: object, count: number) =>
              Effect.gen(function* () {
                while (times(expected) < count) yield* Effect.sleep(Duration.millis(10));
              }).pipe(
                Effect.timeoutOrElse({
                  duration: Duration.seconds(20),
                  orElse: () =>
                    Effect.die(new Error(`never handed; heard ${JSON.stringify(others())}`)),
                }),
              );

            yield* agentRun.start;
            yield* until(orchestrators, 1);
            expect(yield* delegate('review')).not.toMatchObject({ isError: true });
            yield* until(reviewers, 1);
            // An agent whose file names no server is handed none, and no other agent's.
            expect(yield* delegate('lint')).not.toMatchObject({ isError: true });
            yield* until({}, 1);
            // The same agent again has a thread and a query of its own, with the same servers.
            expect(yield* delegate('review')).not.toMatchObject({ isError: true });
            yield* until(reviewers, 2);

            // Nothing else was handed to anyone, and no agent got two agents' servers.
            expect(times({})).toBe(1);
            expect(times(reviewers)).toBe(2);
            expect(times(orchestrators)).toBe(heard.length - 3);
            for (const { onlyThese, claudeAiConnectors } of heard) {
              expect({ onlyThese, claudeAiConnectors }).toEqual({
                onlyThese: true,
                claudeAiConnectors: false,
              });
            }
          }).pipe(
            Effect.scoped,
            Effect.provide(
              ThreadRuntime.layerForTests(
                { stateDir },
                { drivers: [replayClaudeDriver(transcript, [], { connect }, true)] },
              ),
            ),
          ),
        );
      }).pipe(Effect.scoped, Effect.runPromise),
    REPLAY_TIMEOUT_MS,
  );
});
