/**
 * How the composer reaches its thread without opening a connection: the app hands it a runner,
 * which runs each command on the conversation's host, and the composer says what came back.
 *
 * The composer names the command as data (`conversation-client`'s `ComposerCommand`, imported as a
 * type: its module reaches the socket client, which cloud-web's `ui` may not load), and the app
 * that holds the connection runs it with `composerCommand` through its conversation's `command`, so
 * a conversation that has ended sends nothing:
 *
 *   const runCommand = (command: ComposerCommand) =>
 *     runtime.runPromise(conversation.command(composerCommand(command)));
 */
import type { ComposerCommand } from '@consola/conversation-client/operations';
import { errorDisplayMessage } from '@consola/conversation-client/errors';
import { useCallback, useRef, useState } from 'react';

/**
 * Runs `command` on the conversation's host. It settles once the host took the command (with the
 * thread's sequence then, which the composer does not read), and fails with what refused it (the
 * host's error, whose words the composer shows, or the client's own: the conversation has ended,
 * the host did not confirm a message in time).
 */
export type ComposerCommandRunner = (
  command: ComposerCommand,
) => Promise<{ readonly sequence: number }>;

/** The words for a command that failed: the host's or the client's own, never a stack. */
export function refusalText(failure: unknown): string {
  return errorDisplayMessage(failure) ?? 'It was not sent, and no reason was given.';
}

/** Whether `failure` is the host's refusal, by its tag: the class's module may not load here. */
function refusedByHost(failure: unknown): boolean {
  return (
    typeof failure === 'object' &&
    failure !== null &&
    '_tag' in failure &&
    failure._tag === 'OrchestrationV2DispatchCommandError'
  );
}

/** What became of a command: taken, refused (`reason`), or not sent since one was on its way. */
export type SendOutcome =
  | { readonly sent: true }
  | {
      readonly sent: false;
      readonly reason: string | null;
      /** The host answered no: it did not take the command (a timeout says nothing of that). */
      readonly byHost: boolean;
    };

export interface CommandState {
  /** A command is on its way. */
  readonly busy: boolean;
  /** What the last command's refusal said, until the next one is sent. */
  readonly error: string | null;
  /** Sends `command`, one at a time. */
  readonly send: (command: ComposerCommand) => Promise<SendOutcome>;
}

/** One action's commands: sent one at a time, with the words of the last refusal kept. */
export function useCommand(runCommand: ComposerCommandRunner): CommandState {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second press before the first has re-rendered must not send twice.
  const inFlight = useRef(false);
  const send = useCallback(
    async (command: ComposerCommand): Promise<SendOutcome> => {
      if (inFlight.current) return { sent: false, reason: null, byHost: false };
      inFlight.current = true;
      setBusy(true);
      setError(null);
      try {
        await runCommand(command);
        return { sent: true };
      } catch (failure: unknown) {
        const reason = refusalText(failure);
        setError(reason);
        return { sent: false, reason, byHost: refusedByHost(failure) };
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [runCommand],
  );
  return { busy, error, send };
}
