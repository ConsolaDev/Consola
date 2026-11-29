/**
 * What a turn waits on the person for, answered in place above the message box: an approval (a
 * command, a write, a tool's question) and an agent's questions. The timeline draws the same
 * requests as read only; these are where the person answers, through the app's runner
 * (`runner.ts`), and a refusal shows the host's words under the card.
 *
 * Everything the request carries is the agent's or the provider's text: a command is drawn as
 * text, a question as untrusted Markdown, the options' labels as text.
 */
import type {
  CommandId,
  ProviderApprovalDecision,
  ProviderApprovalOption,
  ThreadId,
} from '@consola/conversation';
import type { PendingUserInputDraftAnswer } from '@consola/conversation-client/state/pending-user-input';
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from '@consola/conversation-client/state/pending-user-input';
import { Button } from '@radix-ui/themes';
import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { Preformatted } from '../items/parts.tsx';
import { REQUEST_KINDS } from '../items/requests.tsx';
import { Markdown } from '../markdown/Markdown.tsx';
import type { Answerable, PendingRequest } from './facts.ts';
import { newCommandId } from './ids.ts';
import type { ComposerCommandRunner } from './runner.ts';
import { useCommand } from './runner.ts';

/** The answers t3's chat offers when the provider names none, in its order. */
export const DEFAULT_APPROVAL_OPTIONS: readonly ProviderApprovalOption[] = [
  { decision: 'cancel', label: 'Cancel' },
  { decision: 'decline', label: 'Decline' },
  { decision: 'acceptForSession', label: 'Always allow this session' },
  { decision: 'accept', label: 'Approve' },
];

interface CardProps<K extends PendingRequest['kind']> {
  readonly request: Extract<PendingRequest, { kind: K }>;
  readonly threadId: ThreadId;
  readonly runCommand: ComposerCommandRunner;
}

/** Why a request cannot be answered here, in words, or null when it can. */
function notHere(answerable: Answerable): string | null {
  if (answerable.by === 'composer') return null;
  if (answerable.by === 'message') return 'Answer it in your next message.';
  return `It can no longer be answered: ${answerable.reason}`;
}

// A press while an answer is on its way sends nothing (`useCommand`): its button says so with
// `aria-disabled` rather than `disabled`, which would drop the keyboard off the button to the page.

/**
 * The id a retry of the same answer keeps: the host runs a command id once, so pressing the same
 * answer again after a lost confirmation never answers twice. Another answer gets a new id.
 */
function useAttemptId(): (key: string) => CommandId {
  const attempt = useRef<{ readonly key: string; readonly commandId: CommandId } | null>(null);
  return (key) => {
    if (attempt.current?.key !== key) attempt.current = { key, commandId: newCommandId() };
    return attempt.current.commandId;
  };
}

export function ApprovalCard({ request, threadId, runCommand }: CardProps<'approval'>) {
  const { item, answerable } = request;
  const { busy, error, send } = useCommand(runCommand);
  const attemptId = useAttemptId();
  const titleId = useId();
  const warningId = useId();
  const options =
    item.options !== undefined && item.options.length > 0 ? item.options : DEFAULT_APPROVAL_OPTIONS;
  const why = notHere(answerable);
  const answer = (decision: ProviderApprovalDecision) =>
    void send({
      type: 'answer-approval',
      input: { threadId, requestId: item.requestId, decision, commandId: attemptId(decision) },
    });
  return (
    <fieldset
      aria-labelledby={titleId}
      className="cui-card cui-composer-request"
      data-request-kind="approval"
    >
      <div className="cui-item-label" id={titleId}>
        {item.title ?? `Approval: ${REQUEST_KINDS[item.requestKind]}`}
      </div>
      {item.appName === undefined ? null : <div className="cui-item-detail">{item.appName}</div>}
      {item.prompt?.trim() ? <Preformatted text={item.prompt} /> : null}
      {item.reason?.trim() ? <div className="cui-muted">{item.reason}</div> : null}
      {why === null ? (
        <div className="cui-composer-request-actions">
          {options.map((option, index) => (
            <span className="cui-composer-option" key={option.decision}>
              <Button
                aria-describedby={
                  option.warning === undefined ? undefined : `${warningId}-${index}`
                }
                {...(option.decision === 'accept' ? {} : { color: 'gray' as const })}
                aria-disabled={busy}
                onClick={() => answer(option.decision)}
                size="1"
                type="button"
                variant={option.decision === 'accept' ? 'solid' : 'soft'}
              >
                {option.label}
              </Button>
              {option.warning === undefined ? null : (
                <span className="cui-muted" id={`${warningId}-${index}`}>
                  {option.warning}
                </span>
              )}
            </span>
          ))}
        </div>
      ) : (
        <div className="cui-muted">{why}</div>
      )}
      {error === null ? null : (
        <div className="cui-composer-error" role="alert">
          {error}
        </div>
      )}
    </fieldset>
  );
}

type Drafts = Readonly<Record<string, PendingUserInputDraftAnswer>>;

export function QuestionsCard({ request, threadId, runCommand }: CardProps<'questions'>) {
  const { item, answerable } = request;
  const { busy, error, send } = useCommand(runCommand);
  const attemptId = useAttemptId();
  const titleId = useId();
  const fieldId = useId();
  // A question's suggested answer starts as its answer, which the person can change.
  const [drafts, setDrafts] = useState<Drafts>(() =>
    Object.fromEntries(
      item.questions.flatMap((question) =>
        question.initialAnswer === undefined
          ? []
          : [[question.id, { customAnswer: question.initialAnswer }]],
      ),
    ),
  );
  const why = notHere(answerable);
  const answers = buildPendingUserInputAnswers(item.questions, drafts);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (answers === null || why !== null) return;
    void send({
      type: 'answer-questions',
      input: {
        threadId,
        requestId: item.requestId,
        answers,
        commandId: attemptId(JSON.stringify(answers)),
      },
    });
  };
  return (
    <form
      aria-labelledby={titleId}
      className="cui-card cui-composer-request"
      data-request-kind="questions"
      onSubmit={submit}
    >
      <div className="cui-item-label" id={titleId}>
        {item.title ?? 'A question for you'}
      </div>
      {item.questions.map((question, questionIndex) => {
        const draft = drafts[question.id];
        const name = `${fieldId}-${questionIndex}`;
        const choose = (value: string) =>
          setDrafts((current) => ({
            ...current,
            [question.id]: togglePendingUserInputOptionSelection(
              question,
              current[question.id],
              value,
            ),
          }));
        return (
          <fieldset className="cui-composer-question" disabled={why !== null} key={question.id}>
            <legend className="cui-item-label">{question.header}</legend>
            <Markdown text={question.question} />
            {question.options.map((option) => {
              const value = option.value ?? option.label;
              return (
                <label className="cui-composer-choice" key={value}>
                  <input
                    checked={isPendingUserInputOptionSelected(question, draft, value)}
                    name={name}
                    onChange={() => choose(value)}
                    type={question.multiSelect ? 'checkbox' : 'radio'}
                  />
                  <span>
                    {option.label} <span className="cui-muted">{option.description}</span>
                  </span>
                </label>
              );
            })}
            {question.allowCustomAnswer === false ? null : (
              <label className="cui-composer-custom">
                <span className="cui-muted">
                  {question.options.length === 0 ? 'Your answer' : 'Or your own answer'}
                </span>
                <input
                  onChange={(event) => {
                    const text = event.currentTarget.value;
                    setDrafts((current) => ({
                      ...current,
                      [question.id]: setPendingUserInputCustomAnswer(
                        question,
                        current[question.id],
                        text,
                      ),
                    }));
                  }}
                  type="text"
                  value={draft?.customAnswer ?? ''}
                />
              </label>
            )}
          </fieldset>
        );
      })}
      {why === null ? (
        <div className="cui-composer-request-actions">
          <Button aria-disabled={busy} disabled={answers === null} size="1" type="submit">
            Send the answer
          </Button>
        </div>
      ) : (
        <div className="cui-muted">{why}</div>
      )}
      {error === null ? null : (
        <div className="cui-composer-error" role="alert">
          {error}
        </div>
      )}
    </form>
  );
}
