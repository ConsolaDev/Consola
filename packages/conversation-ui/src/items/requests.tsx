/**
 * What a turn waits on the person for: an approval, an answer, a secret, a link to another
 * machine, a report to send. The timeline says what was asked and how it ended; the person
 * answers in the composer (42.29), so nothing here acts.
 */
import { getQuestionAnswerPreview } from '@consola/conversation-client/work-log/user-input';

import { Markdown } from '../markdown/Markdown.tsx';
import type { ItemOf } from './messages.tsx';
import { ItemHeader, ItemRow, Preformatted, Tag } from './parts.tsx';

type TagColor = 'gray' | 'blue' | 'amber' | 'red' | 'green';

const isWaiting = (status: ItemOf<'approval_request'>['status']) =>
  status === 'pending' || status === 'waiting' || status === 'running';

/** What an approval asks for, in words. */
export const REQUEST_KINDS: Record<ItemOf<'approval_request'>['requestKind'], string> = {
  command: 'Run a command',
  'file-read': 'Read a file',
  'file-change': 'Change a file',
  'mcp-elicitation': 'Answer a tool',
  permission: 'Allow',
};

export function ApprovalRequestView({ item }: { readonly item: ItemOf<'approval_request'> }) {
  const waiting = isWaiting(item.status);
  return (
    <ItemRow kind={item.type} status={item.status} tone="request">
      <div className="cui-card">
        <ItemHeader label={item.title ?? `Approval: ${REQUEST_KINDS[item.requestKind]}`}>
          {waiting ? (
            <Tag color="amber">Waiting for you</Tag>
          ) : (
            <Tag color={item.status === 'completed' ? 'green' : 'gray'}>
              {item.status === 'completed' ? 'Answered' : 'Closed'}
            </Tag>
          )}
        </ItemHeader>
        {item.appName === undefined ? null : <div className="cui-item-detail">{item.appName}</div>}
        {item.prompt?.trim() ? <Preformatted text={item.prompt} /> : null}
        {item.reason?.trim() ? <div className="cui-muted">{item.reason}</div> : null}
        {item.pushHooks === undefined ? null : (
          <div className="cui-item-detail">Push hooks on {item.pushHooks.branch}</div>
        )}
        {waiting && item.options !== undefined && item.options.length > 0 ? (
          <ul className="cui-list cui-muted">
            {item.options.map((option) => (
              <li key={option.decision}>
                {option.label}
                {option.warning === undefined ? null : ` (${option.warning})`}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </ItemRow>
  );
}

export function UserInputRequestView({ item }: { readonly item: ItemOf<'user_input_request'> }) {
  const answer =
    item.questionAnswer === undefined ? null : getQuestionAnswerPreview(item.questionAnswer);
  const waiting = answer === null && (item.status === 'pending' || item.status === 'waiting');
  return (
    <ItemRow kind={item.type} status={item.status} tone="request">
      <div className="cui-card">
        <ItemHeader label={item.title ?? 'A question for you'}>
          {waiting ? <Tag color="amber">Waiting for you</Tag> : null}
        </ItemHeader>
        {item.questions.map((question) => (
          <div className="cui-question" key={question.id}>
            <div className="cui-item-label">{question.header}</div>
            <Markdown text={question.question} />
            {question.options.length === 0 ? null : (
              <ul className="cui-list">
                {question.options.map((option) => (
                  <li key={option.label}>
                    <span className="cui-item-label">{option.label}</span>{' '}
                    <span className="cui-muted">{option.description}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {answer === null || answer.trim() === '' ? null : (
          <div className="cui-answer">
            <span className="cui-item-detail">Answered</span> {answer}
          </div>
        )}
      </div>
    </ItemRow>
  );
}

const SECRET_STATUSES: Record<ItemOf<'secret_request'>['secretStatus'], [string, TagColor]> = {
  pending: ['Waiting for you', 'amber'],
  saved: ['Saved', 'green'],
  declined: ['Declined', 'gray'],
  cancelled: ['Cancelled', 'gray'],
};

export function SecretRequestView({ item }: { readonly item: ItemOf<'secret_request'> }) {
  const [label, color] = SECRET_STATUSES[item.secretStatus];
  return (
    <ItemRow kind={item.type} status={item.status} tone="request">
      <div className="cui-card">
        <ItemHeader label={`A secret: ${item.label}`}>
          <Tag color={color}>{label}</Tag>
        </ItemHeader>
        {item.reason.trim() ? <div className="cui-muted">{item.reason}</div> : null}
        {item.fields === undefined || item.fields.length === 0 ? null : (
          <ul className="cui-list">
            {item.fields.map((field) => (
              <li key={field.name}>{field.label}</li>
            ))}
          </ul>
        )}
      </div>
    </ItemRow>
  );
}

const LINK_STATUSES: Record<ItemOf<'link_request'>['linkStatus'], [string, TagColor]> = {
  pending: ['Waiting for you', 'amber'],
  linked: ['Linked', 'green'],
  declined: ['Declined', 'gray'],
  cancelled: ['Cancelled', 'gray'],
  failed: ['Failed', 'red'],
};

export function LinkRequestView({ item }: { readonly item: ItemOf<'link_request'> }) {
  const [label, color] = LINK_STATUSES[item.linkStatus];
  return (
    <ItemRow kind={item.type} status={item.status} tone="request">
      <div className="cui-card">
        <ItemHeader label="Link another machine">
          <Tag color={color}>{label}</Tag>
        </ItemHeader>
        {item.reason.trim() ? <div className="cui-muted">{item.reason}</div> : null}
        {item.url === undefined ? null : <code className="cui-path">{item.url}</code>}
        {item.linkedLabel === undefined ? null : (
          <div className="cui-item-detail">Linked to {item.linkedLabel}</div>
        )}
        {item.failure === undefined ? null : <div className="cui-muted">{item.failure}</div>}
      </div>
    </ItemRow>
  );
}

const FEEDBACK_STATUSES: Record<ItemOf<'feedback_request'>['feedbackStatus'], [string, TagColor]> =
  {
    pending: ['Waiting for you', 'amber'],
    sent: ['Sent', 'green'],
    declined: ['Declined', 'gray'],
    cancelled: ['Cancelled', 'gray'],
  };

export function FeedbackRequestView({ item }: { readonly item: ItemOf<'feedback_request'> }) {
  const [label, color] = FEEDBACK_STATUSES[item.feedbackStatus];
  const { preview } = item;
  return (
    <ItemRow kind={item.type} status={item.status} tone="request">
      <div className="cui-card">
        <ItemHeader label={`A report to send: ${preview.subject}`}>
          <Tag color={color}>{label}</Tag>
        </ItemHeader>
        <dl className="cui-args">
          <div>
            <dt>Expected</dt>
            <dd>{preview.expected}</dd>
          </div>
          <div>
            <dt>Actual</dt>
            <dd>{preview.actual}</dd>
          </div>
          {preview.workaround.trim() ? (
            <div>
              <dt>Workaround</dt>
              <dd>{preview.workaround}</dd>
            </div>
          ) : null}
        </dl>
      </div>
    </ItemRow>
  );
}
