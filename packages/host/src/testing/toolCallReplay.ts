// @effect-diagnostics nodeBuiltinImport:off - A test's tool calls are read from a file.
/**
 * A replay whose Claude calls tools first, for tests only: the calls a test names, each with the
 * result its tool answered, put before the recording's first answer as Claude sends them (the
 * call's message, then its result's). No tool runs: the test makes whatever its calls stand for,
 * such as the files an edit says it changed. `testing/replayMachine.ts` reads the calls from the
 * JSON file `CONSOLA_TEST_TOOL_CALLS` names.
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
          ...(call.result === undefined ? {} : { tool_use_result: call.result }),
        },
      },
    ];
  });
  return {
    ...transcript,
    entries: [...transcript.entries.slice(0, at), ...called, ...transcript.entries.slice(at)],
  };
};
