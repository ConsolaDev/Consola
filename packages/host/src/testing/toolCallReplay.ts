// @effect-diagnostics nodeBuiltinImport:off - A test's tool calls are read from a file.
/**
 * A replay whose Claude calls tools first, for tests only: the calls a test names, each with the
 * result its tool answered, put before the recording's first answer as Claude sends them (the
 * call's message, then its result's). No tool runs: the test makes whatever its calls stand for,
 * such as the files an edit says it changed. A call may leave a command running (`leftRunning`): the
 * process then stays up after the recording, until the commands left running have been stopped, in
 * their order. `testing/replayMachine.ts` reads the calls from the JSON file
 * `CONSOLA_TEST_TOOL_CALLS` names.
 */
import { readFileSync } from 'node:fs';
import type { ReplayTranscript } from './replay.ts';

/** One call of a tool: its name, what Claude called it with and what it answered. */
export interface ReplayToolCall {
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
  /** The result's text, as the model reads it. */
  readonly content: string;
  readonly isError?: boolean;
  /** The structured result beside it (`tool_use_result`), where the tool has one. */
  readonly result?: unknown;
  /**
   * The call leaves a command running in the background under this task id, which Claude lists
   * until it is asked to stop it.
   */
  readonly leftRunning?: string;
}

export const readReplayToolCalls = (file: string): readonly ReplayToolCall[] =>
  JSON.parse(readFileSync(file, 'utf8')) as ReplayToolCall[];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `transcript`, its Claude making `calls` before its first message. */
export const withToolCalls = (
  transcript: ReplayTranscript,
  calls: readonly ReplayToolCall[],
): ReplayTranscript => {
  const at = transcript.entries.findIndex(
    (entry) =>
      entry.type === 'emit_inbound' && isObject(entry.frame) && entry.frame.type === 'assistant',
  );
  const first = transcript.entries[at];
  if (first?.type !== 'emit_inbound' || !isObject(first.frame) || !isObject(first.frame.message)) {
    throw new Error('The recording has no message of Claude’s to put the calls before.');
  }
  const { frame } = first;
  const message = first.frame.message;
  const system = (label: string, uuid: string, fields: Readonly<Record<string, unknown>>) => ({
    ...first,
    label,
    frame: { type: 'system', session_id: frame.session_id, uuid, ...fields },
  });
  const listed = (uuid: string, taskIds: readonly string[]) =>
    system('background_tasks_changed', uuid, {
      subtype: 'background_tasks_changed',
      tasks: taskIds.map((taskId) => ({ task_id: taskId, task_type: 'local_bash' })),
    });
  const left = calls.flatMap((call) => (call.leftRunning === undefined ? [] : [call.leftRunning]));
  const called = calls.flatMap((call, index) => {
    const id = `toolu_sprocket_${index + 1}`;
    const uuid = (part: string) =>
      `00000000-0000-4000-8${part}00-${String(index).padStart(12, '0')}`;
    return [
      {
        ...first,
        frame: {
          ...frame,
          uuid: uuid('1'),
          message: {
            ...message,
            id: `msg_sprocket_${index + 1}`,
            content: [{ type: 'tool_use', id, name: call.name, input: call.input }],
          },
        },
      },
      ...(call.leftRunning === undefined
        ? []
        : [
            system('task_started', uuid('3'), {
              subtype: 'task_started',
              task_id: call.leftRunning,
              tool_use_id: id,
              task_type: 'local_bash',
              description: call.input.description ?? call.input.command,
              is_backgrounded: true,
            }),
            listed(uuid('4'), left.slice(0, left.indexOf(call.leftRunning) + 1)),
          ]),
      {
        ...first,
        label: 'user',
        frame: {
          type: 'user',
          parent_tool_use_id: null,
          session_id: frame.session_id,
          uuid: uuid('2'),
          message: {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: id,
                content: call.content,
                ...(call.isError === true ? { is_error: true } : {}),
              },
            ],
          },
          ...(call.result === undefined && call.leftRunning === undefined
            ? {}
            : {
                tool_use_result: call.result ?? {
                  stdout: '',
                  stderr: '',
                  interrupted: false,
                  backgroundTaskId: call.leftRunning,
                },
              }),
        },
      },
    ];
  });
  // Claude says a stopped command is gone from its list, then that it was stopped.
  const stops = left.flatMap((taskId, index) => {
    const uuid = (part: string) =>
      `00000000-0000-4000-9${part}00-${String(index).padStart(12, '0')}`;
    return [
      {
        type: 'expect_outbound' as const,
        label: 'query.stop_task',
        frame: { type: 'query.stop_task', taskId },
      },
      listed(uuid('1'), left.slice(index + 1)),
      system('task_notification', uuid('2'), {
        subtype: 'task_notification',
        task_id: taskId,
        status: 'stopped',
        output_file: '',
        summary: 'Stopped',
      }),
    ];
  });
  const entries = [...transcript.entries.slice(0, at), ...called, ...transcript.entries.slice(at)];
  const end = entries.findIndex((entry) => entry.type === 'runtime_exit');
  const before = end === -1 ? entries.length : end;
  return {
    ...transcript,
    entries: [...entries.slice(0, before), ...stops, ...entries.slice(before)],
  };
};
