/**
 * What a turn waits on the person for, answered in place above the message box: an approval (a
 * command, a write, a tool's question) and an agent's questions. The timeline draws the same
 * requests as read only; these are where the person answers, through the app's runner
 * (`runner.ts`), and a refusal shows the host's words under the card.
 *
 * Everything the request carries is the agent's or the provider's text: a command is drawn as
 * text, a question as untrusted Markdown (with the image policy of the `ConversationViewContext`
 * around the composer: by default, no images), the options' labels as text.
 *
 * A press while an answer is on its way sends nothing (`useCommand`): its button says so with
 * `aria-disabled` rather than `disabled`, which would drop the keyboard off the button to the page.
 */
import type {
  CommandId,
  ProviderApprovalDecision,
  ProviderApprovalOption,
  ThreadId,
} from '@consola/conversation';
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
} from '@consola/conversation-client/state/pending-user-input';
import { Button, DropdownMenu, Text } from '@radix-ui/themes';
import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import { Preformatted } from '../items/parts.tsx';
import { REQUEST_KINDS } from '../items/requests.tsx';
import { Markdown } from '../markdown/Markdown.tsx';
import { MESSAGE_APPROVAL_DECISIONS } from './facts.ts';
import type { PendingRequest } from './facts.ts';
import { newCommandId } from './ids.ts';
import { NO_QUESTION_DRAFTS, withQuestionDraft } from './questionDrafts.ts';
import type { QuestionDraft, QuestionDrafts, QuestionDraftsUpdate } from './questionDrafts.ts';
import type { ComposerCommandRunner } from './runner.ts';
import { useCommand } from './runner.ts';
import { unavailable } from './unavailable.ts';

/**
 * The answers t3's chat offers when the provider names none. `cancel` declines and stops the turn
 * too (Claude's adapter answers it with `interrupt: true`), so it says so.
 */
export const DEFAULT_APPROVAL_OPTIONS: readonly ProviderApprovalOption[] = [
  { decision: 'decline', label: 'Decline' },
  { decision: 'accept', label: 'Approve' },
  { decision: 'acceptForSession', label: 'Always allow this session' },
  { decision: 'cancel', label: 'Decline and stop' },
];

/** The answers drawn as buttons, as t3's chat draws them; the rest are under "More". */
const PRIMARY_DECISIONS: ReadonlySet<ProviderApprovalDecision> = new Set(['decline', 'accept']);

interface CardProps<K extends PendingRequest['kind']> {
  readonly request: Extract<PendingRequest, { kind: K }>;
  readonly threadId: ThreadId;
  readonly runCommand: ComposerCommandRunner;
}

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

function RefusalLine({ error }: { readonly error: string | null }) {
  return error === null ? null : (
    <div className="cui-composer-error" role="alert">
      {error}
    </div>
  );
}

export function ApprovalCard({ request, threadId, runCommand }: CardProps<'approval'>) {
  const { item, answerable } = request;
  const { busy, error, send } = useCommand(runCommand);
  const attemptId = useAttemptId();
  const titleId = useId();
  const warningId = useId();
  const offered =
    item.options !== undefined && item.options.length > 0 ? item.options : DEFAULT_APPROVAL_OPTIONS;
  // The provider stopped waiting: only a refusal is left to give.
  const options =
    answerable.by === 'message'
      ? offered.filter((option) => MESSAGE_APPROVAL_DECISIONS.has(option.decision))
      : offered;
  const primary = options.filter((option) => PRIMARY_DECISIONS.has(option.decision));
  const more = options.filter((option) => !PRIMARY_DECISIONS.has(option.decision));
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
      {answerable.by === 'nobody' ? (
        <div className="cui-muted">It can no longer be answered: {answerable.reason}</div>
      ) : (
        <>
          {answerable.by === 'message' ? (
            <div className="cui-muted">
              The agent stopped waiting for this answer, so it can only be declined.
            </div>
          ) : null}
          <div className="cui-composer-request-actions">
            {primary.map((option) => (
              <span className="cui-composer-option" key={option.decision}>
                <Button
                  aria-describedby={
                    option.warning === undefined ? undefined : `${warningId}-${option.decision}`
                  }
                  {...unavailable(busy)}
                  {...(option.decision === 'accept' ? {} : { color: 'gray' as const })}
                  onClick={() => answer(option.decision)}
                  size="1"
                  type="button"
                  variant={option.decision === 'accept' ? 'solid' : 'soft'}
                >
                  {option.label}
                </Button>
                {option.warning === undefined ? null : (
                  <span className="cui-muted" id={`${warningId}-${option.decision}`}>
                    {option.warning}
                  </span>
                )}
              </span>
            ))}
            {more.length === 0 ? null : (
              <DropdownMenu.Root>
                <DropdownMenu.Trigger>
                  <Button
                    {...unavailable(busy)}
                    aria-label="More answers"
                    color="gray"
                    size="1"
                    type="button"
                    variant="ghost"
                  >
                    More
                    <DropdownMenu.TriggerIcon />
                  </Button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Content size="1">
                  {more.map((option) => (
                    <DropdownMenu.Item
                      key={option.decision}
                      onSelect={() => answer(option.decision)}
                      textValue={option.label}
                    >
                      {/* The menu is drawn in a portal, outside the composer's styles. */}
                      <Text>{option.label}</Text>
                      {option.warning === undefined ? null : (
                        <Text color="gray" ml="2" size="1">
                          {option.warning}
                        </Text>
                      )}
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Root>
            )}
          </div>
        </>
      )}
      <RefusalLine error={error} />
    </fieldset>
  );
}

/** A question's suggested answer starts as its answer, which the person can change. */
const suggested = (questions: CardProps<'questions'>['request']['item']['questions']) =>
  Object.fromEntries(
    questions.flatMap((question) =>
      question.initialAnswer === undefined
        ? []
        : [[question.id, { customAnswer: question.initialAnswer }]],
    ),
  );

/** What an agent ends the label of the option it would choose with. */
const RECOMMENDED = /\s*\(recommended\)\s*$/i;

/** An option's label, with a closing "(Recommended)" drawn as a badge. What is sent is unchanged. */
function ChoiceLabel({ label }: { readonly label: string }) {
  const name = label.replace(RECOMMENDED, '');
  if (name === label || name === '') return label;
  return (
    <>
      {name} <span className="cui-composer-choice-badge">Recommended</span>
    </>
  );
}

export interface QuestionsCardProps extends CardProps<'questions'> {
  /** The answers so far, when the app holds them; left out, the card holds its own. */
  readonly drafts?: QuestionDrafts | undefined;
  readonly onDraftsChange?: ((update: QuestionDraftsUpdate) => void) | undefined;
}

export function QuestionsCard({
  request,
  threadId,
  runCommand,
  drafts: held,
  onDraftsChange,
}: QuestionsCardProps) {
  const { item, answerable } = request;
  const { busy, error, send } = useCommand(runCommand);
  const attemptId = useAttemptId();
  const titleId = useId();
  const fieldId = useId();
  const [own, setOwn] = useState(NO_QUESTION_DRAFTS);
  const drafts: QuestionDraft = (held ?? own)[item.requestId] ?? suggested(item.questions);
  const setDrafts = (update: (current: QuestionDraft) => QuestionDraft) => {
    const change: QuestionDraftsUpdate = (current) =>
      withQuestionDraft(
        current,
        item.requestId,
        update(current[item.requestId] ?? suggested(item.questions)),
      );
    if (held === undefined) setOwn(change);
    else onDraftsChange?.(change);
  };
  const closed = answerable.by === 'nobody';
  const answers = buildPendingUserInputAnswers(item.questions, drafts);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (answers === null || closed || busy) return;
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
      {/* Each question says what it is about, so only a title of the agent's own is drawn. */}
      <div className={item.title ? 'cui-item-label' : 'cui-visually-hidden'} id={titleId}>
        {item.title || 'A question for you'}
      </div>
      <div className="cui-composer-questions">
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
            <fieldset className="cui-composer-question" disabled={closed} key={question.id}>
              <legend className="cui-composer-question-header">{question.header}</legend>
              <div className="cui-composer-question-text">
                <Markdown text={question.question} />
              </div>
              <div className="cui-composer-choices">
                {question.options.map((option) => {
                  const value = option.value ?? option.label;
                  return (
                    <label className="cui-composer-choice" key={value}>
                      <input
                        checked={isPendingUserInputOptionSelected(question, draft, value)}
                        className="cui-composer-mark"
                        name={name}
                        onChange={() => choose(value)}
                        type={question.multiSelect ? 'checkbox' : 'radio'}
                      />
                      <span className="cui-composer-choice-text">
                        <span className="cui-composer-choice-label">
                          <ChoiceLabel label={option.label} />
                        </span>{' '}
                        <span className="cui-muted">{option.description}</span>
                      </span>
                    </label>
                  );
                })}
                {question.allowCustomAnswer === false ? null : (
                  <label className="cui-composer-custom">
                    {question.options.length === 0 ? null : (
                      <span
                        aria-hidden="true"
                        className="cui-composer-mark"
                        data-checked={draft?.customAnswer?.trim() ? '' : undefined}
                        data-type={question.multiSelect ? 'checkbox' : 'radio'}
                      />
                    )}
                    <input
                      aria-label={
                        question.options.length === 0 ? 'Your answer' : 'Or your own answer'
                      }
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
                      placeholder={
                        question.options.length === 0 ? 'Your answer' : 'Or your own answer'
                      }
                      type="text"
                      value={draft?.customAnswer ?? ''}
                    />
                  </label>
                )}
              </div>
            </fieldset>
          );
        })}
      </div>
      {answerable.by === 'nobody' ? (
        <div className="cui-muted">It can no longer be answered: {answerable.reason}</div>
      ) : (
        <>
          {answerable.by === 'message' ? (
            <div className="cui-muted">
              The agent stopped waiting for this answer: it goes to the agent as your next message.
            </div>
          ) : null}
          <div className="cui-composer-request-actions" data-align="end">
            <Button {...unavailable(answers === null || busy)} size="1" type="submit">
              {busy ? 'Sending…' : 'Send the answer'}
            </Button>
          </div>
        </>
      )}
      <RefusalLine error={error} />
    </form>
  );
}
