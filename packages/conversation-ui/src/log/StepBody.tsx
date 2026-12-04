/**
 * What a step's row shows once it is opened: a command with its output, a tool's input and result,
 * an edit's change, a search's results, a thought, a subagent's task and answer. What the thread's
 * projection leaves out is read through the app, and only then. An agent's or a program's text is
 * drawn as text; a thought and a subagent's words are Markdown, cleaned like a message.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import {
  commandDisplayText,
  commandHighlightLanguage,
} from '@consola/conversation-client/work-log/command-label';
import { shortPath } from '@consola/conversation-client/work-log/command-summary';
import {
  groupFileSearchResults,
  isJsonToolText,
  toolCallLines,
  turnItemOutputText,
} from '@consola/conversation-client/work-log/item-detail';
import { getQuestionAnswerText } from '@consola/conversation-client/work-log/user-input';
import { Button } from '@radix-ui/themes';
import { useMemo } from 'react';
import type { ReactNode } from 'react';

import { CodeTokens } from '../code/CodeTokens.tsx';
import { useConversationView } from '../context.ts';
import { ExternalLink } from '../items/ExternalLink.tsx';
import type { ItemOf } from '../items/messages.tsx';
import { count, MAX_TEXT_CHARS } from '../items/parts.tsx';
import { Markdown } from '../markdown/Markdown.tsx';
import { stepImages } from '../timeline/entries.ts';
import type { WorkStep } from '../timeline/nodes.ts';
import { CommandOutput, ReadingLine, RunningLine } from './CommandOutput.tsx';
import { cutDiff, diffLines, replacementLines } from './diff.ts';
import type { CutDiff, DiffLine } from './diff.ts';
import { cutEdges } from './cutEdges.ts';
import { LogIcon } from './icons.tsx';
import { StepImages } from './Images.tsx';
import { editCounts, neverRan, waitingWords } from './present.ts';
import type { StepDoing } from './present.ts';
import { useItemDetail } from './reads.ts';

/** A step whose item is of one kind. */
type StepOf<K extends OrchestrationV2TurnItem['type']> = WorkStep & { readonly item: ItemOf<K> };

interface BodyProps<K extends OrchestrationV2TurnItem['type']> {
  readonly step: StepOf<K>;
  /** What it is doing now. */
  readonly doing: StepDoing | null;
}

/** Text an agent or a program wrote, as it is, cut when it is very long. */
function PlainText({ text, language }: { readonly text: string; readonly language?: string }) {
  const cut = text.length > MAX_TEXT_CHARS;
  return (
    <>
      <CodeTokens code={cut ? text.slice(0, MAX_TEXT_CHARS) : text} language={language} />
      {cut ? (
        <span className="cui-cut">
          {`\n… ${(text.length - MAX_TEXT_CHARS).toLocaleString('en')} more characters not shown`}
        </span>
      ) : null}
    </>
  );
}

/** A value as JSON is coloured, any other text plain. */
function ValueText({ text }: { readonly text: string }) {
  return isJsonToolText(text) && /^[[{]/u.test(text.trim()) ? (
    <PlainText language="json" text={text} />
  ) : (
    <PlainText text={text} />
  );
}

function CommandBody({ step, doing }: BodyProps<'command_execution'>) {
  const { input, exitCode } = step.item;
  const command = commandDisplayText(input);
  // What its harness answered in its place is for the agent.
  const ran = !neverRan(step);
  return (
    <div className="cui-log-panel">
      <pre className="cui-log-code" ref={cutEdges}>
        <PlainText language={commandHighlightLanguage(command)} text={command} />
      </pre>
      {ran ? <CommandOutput doing={doing} step={step} /> : null}
      {!ran || exitCode === undefined || exitCode === 0 ? null : (
        <div className="cui-log-note" data-tone="danger">
          exit {exitCode}
        </div>
      )}
    </div>
  );
}

function ToolBody({ step, doing }: BodyProps<'dynamic_tool'>) {
  const ran = !neverRan(step);
  const { item: whole, reading } = useItemDetail(step, ran);
  const item = whole.type === 'dynamic_tool' ? whole : step.item;
  const call = toolCallLines({ args: item.input });
  const output = item.outputOmitted === true ? null : turnItemOutputText(item);
  const images = whole === step.item ? [] : stepImages([{ ...step, item: whole }]);
  const returned = images.filter(({ image }) => image.kind === 'output');
  return (
    <div className="cui-log-panel">
      {call.args === null ? null : (
        <dl className="cui-log-args">
          {call.args.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                <ValueText text={value} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      {call.argsText === null ? null : (
        <pre className="cui-log-code" ref={cutEdges}>
          <ValueText text={call.argsText} />
        </pre>
      )}
      {!ran ? null : output === null ? (
        <ReadingLine
          doing={doing}
          empty={returned.length === 0 && step.item.outputOmitted === true ? 'No output.' : null}
          reading={reading}
          step={step}
        />
      ) : (
        <pre className="cui-log-output" ref={cutEdges}>
          <ValueText text={output} />
        </pre>
      )}
      {returned.length === 0 ? null : <StepImages images={returned} />}
    </div>
  );
}

/** What was left out, in words, or null for nothing. */
function cutWords({ missing, shortened }: CutDiff): string | null {
  const words = [
    missing === 0 ? null : `${count(missing, 'more line', 'more lines')} not shown`,
    shortened === 0 ? null : `${count(shortened, 'long line', 'long lines')} cut short`,
  ].filter((each) => each !== null);
  return words.length === 0 ? null : `… ${words.join(', ')}`;
}

function DiffText({ lines }: { readonly lines: readonly DiffLine[] }) {
  const cut = useMemo(() => cutDiff(lines), [lines]);
  const words = cutWords(cut);
  return (
    <pre className="cui-log-diff" ref={cutEdges}>
      <code>
        {cut.lines.map(({ kind, text }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a change's lines never reorder; each is its place
          <span className="cui-log-diff-line" data-kind={kind} key={index}>
            {text}
            {'\n'}
          </span>
        ))}
      </code>
      {words === null ? null : <span className="cui-cut">{words}</span>}
    </pre>
  );
}

/** An edit's lines, or null when the item holds none. */
function editLines(item: ItemOf<'file_change'>): readonly DiffLine[] | null {
  if (item.diffStr !== undefined && item.diffStr.trim() !== '') return diffLines(item.diffStr);
  if (item.oldStr === undefined && item.newStr === undefined) return null;
  return replacementLines(item.oldStr ?? '', item.newStr ?? '');
}

/** The lines an edit added and removed: `+2 −1`. */
export function EditCountsView({ step }: { readonly step: WorkStep }) {
  const counts = editCounts(step);
  if (counts === null || neverRan(step)) return null;
  return (
    <span className="cui-log-counts">
      <span aria-hidden="true" data-kind="add">
        +{counts.additions}
      </span>
      <span aria-hidden="true" data-kind="remove">
        −{counts.deletions}
      </span>
      <span className="cui-visually-hidden">
        {`, ${count(counts.additions, 'line', 'lines')} added, ${counts.deletions} removed`}
      </span>
    </span>
  );
}

function EditBody({ step, doing }: BodyProps<'file_change'>) {
  const { item: whole, reading } = useItemDetail(step);
  const { onOpenFileChange, workspaceRoot } = useConversationView();
  const item = whole.type === 'file_change' ? whole : step.item;
  const lines = useMemo(() => editLines(item), [item]);
  const paths =
    item.changes !== undefined && item.changes.length > 0
      ? item.changes.map(({ path, oldPath }) => ({ path, oldPath }))
      : [{ path: item.fileName, oldPath: undefined }];
  return (
    <div className="cui-log-panel">
      <ul className="cui-log-files">
        {paths.map(({ path, oldPath }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an edit's files never reorder, and one may come twice
          <li key={index}>
            <span className="cui-log-path">
              {oldPath === undefined ? null : `${shortPath(oldPath, workspaceRoot)} → `}
              {shortPath(path, workspaceRoot)}
            </span>
            {onOpenFileChange === undefined ? null : (
              <Button
                color="gray"
                onClick={() => onOpenFileChange({ ...step.source, path })}
                size="1"
                variant="soft"
              >
                Open in Changes
              </Button>
            )}
          </li>
        ))}
      </ul>
      {lines === null ? (
        <ReadingLine doing={doing} empty="No change to show." reading={reading} step={step} />
      ) : (
        <DiffText lines={lines} />
      )}
    </div>
  );
}

/** What a search that found nothing says: nothing yet, while it still looks. */
function NothingFound({
  step,
  doing,
}: {
  readonly step: WorkStep;
  readonly doing: StepDoing | null;
}) {
  if (doing === 'running') return <RunningLine step={step} />;
  if (doing === 'waiting' || neverRan(step)) return null;
  return <div className="cui-log-note">Nothing found.</div>;
}

function FileSearchBody({ step, doing }: BodyProps<'file_search'>) {
  const { item } = step;
  const { workspaceRoot } = useConversationView();
  const groups = groupFileSearchResults(item.results ?? []);
  return (
    <div className="cui-log-panel">
      {item.pattern === undefined ? null : (
        <pre className="cui-log-code" ref={cutEdges}>
          <PlainText text={item.pattern} />
        </pre>
      )}
      {groups.length === 0 ? (
        <NothingFound doing={doing} step={step} />
      ) : (
        <ul className="cui-log-results">
          {groups.map(({ fileName, results }) => {
            const matches = results.filter((result) => result.line !== undefined);
            const notes = results.flatMap(({ line, preview }) =>
              line === undefined && preview?.trim() ? [preview.trimEnd()] : [],
            );
            return (
              <li key={fileName}>
                <span className="cui-log-path">{shortPath(fileName, workspaceRoot)}</span>
                {matches.length > 1 ? (
                  <span className="cui-log-muted"> {matches.length} matches</span>
                ) : null}
                {matches.length === 0 ? null : (
                  <div className="cui-log-matches">
                    {matches.map(({ line, preview }, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: matches never reorder, and one may come twice
                      <div key={index}>
                        <span className="cui-log-line-number">{line}</span>
                        <span>{preview?.trim() ?? ''}</span>
                      </div>
                    ))}
                  </div>
                )}
                {notes.length === 0 ? null : (
                  <div className="cui-log-muted">{notes.join('\n')}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function WebSearchBody({ step, doing }: BodyProps<'web_search'>) {
  const { item } = step;
  const results = item.results ?? [];
  return (
    <div className="cui-log-panel">
      {item.patterns === undefined || item.patterns.length === 0 ? null : (
        <pre className="cui-log-code" ref={cutEdges}>
          <PlainText text={item.patterns.join('\n')} />
        </pre>
      )}
      {results.length === 0 ? (
        <NothingFound doing={doing} step={step} />
      ) : (
        <ul className="cui-log-results" data-kind="web">
          {results.map((result, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: results never reorder, and two may name one address
            <li key={index}>
              {result.url === undefined ? (
                <span>{result.title ?? 'Untitled'}</span>
              ) : (
                <ExternalLink href={result.url}>{result.title?.trim() || result.url}</ExternalLink>
              )}
              {result.snippet?.trim() ? (
                <div className="cui-log-muted">{result.snippet}</div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SubagentBody({ item }: { readonly item: ItemOf<'subagent'> }) {
  const result = item.result?.trim() ?? '';
  const progress = item.progress?.trim() ?? '';
  return (
    <div className="cui-log-prose">
      {item.prompt.trim() === '' ? null : (
        <Part title="Its task">
          <Markdown className="cui-muted" text={item.prompt} />
        </Part>
      )}
      {result === '' && progress !== '' ? <Part title="Now">{progress}</Part> : null}
      {result === '' ? null : (
        <Part title="Its answer">
          <Markdown text={result} />
        </Part>
      )}
    </div>
  );
}

function Part({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div>
      <div className="cui-log-part">{title}</div>
      {children}
    </div>
  );
}

function ApprovalBody({ item }: { readonly item: ItemOf<'approval_request'> }) {
  return (
    <div className="cui-log-panel">
      <pre className="cui-log-code" ref={cutEdges}>
        <PlainText text={item.prompt ?? ''} />
      </pre>
      {item.reason?.trim() ? <div className="cui-log-note">{item.reason}</div> : null}
    </div>
  );
}

function QuestionBody({ item }: { readonly item: ItemOf<'user_input_request'> }) {
  const answers = item.questionAnswer?.answers;
  return (
    <div className="cui-log-prose">
      {item.questions.map((question) => {
        const answer = getQuestionAnswerText(answers?.[question.id]);
        return (
          <div key={question.id}>
            <Markdown className="cui-muted" text={question.question} />
            {answer === '' ? null : <div className="cui-log-answer">{answer}</div>}
          </div>
        );
      })}
    </div>
  );
}

const isStep = <K extends OrchestrationV2TurnItem['type']>(
  step: WorkStep,
  type: K,
): step is StepOf<K> => step.item.type === type;

/** What the person was asked about a step, and what they answered. */
function RequestLine({
  step,
  doing,
}: {
  readonly step: WorkStep;
  readonly doing: StepDoing | null;
}) {
  if (doing === 'waiting') {
    return (
      <div className="cui-log-request" data-waiting="">
        <LogIcon name="waiting" />
        {waitingWords(step)}
      </div>
    );
  }
  switch (step.request?.state) {
    case 'allowed':
      return <div className="cui-log-request">You approved this</div>;
    case 'refused':
      return <div className="cui-log-request">You declined this</div>;
    default:
      return null;
  }
}

export interface StepBodyProps {
  readonly step: WorkStep;
  /** What it is doing now. */
  readonly doing?: StepDoing | null | undefined;
}

export function StepBody({ step, doing = null }: StepBodyProps) {
  return (
    <>
      <StepDetail doing={doing} step={step} />
      <RequestLine doing={doing} step={step} />
    </>
  );
}

function StepDetail({
  step,
  doing,
}: {
  readonly step: WorkStep;
  readonly doing: StepDoing | null;
}) {
  const { item } = step;
  if (isStep(step, 'command_execution')) return <CommandBody doing={doing} step={step} />;
  if (isStep(step, 'dynamic_tool')) return <ToolBody doing={doing} step={step} />;
  if (isStep(step, 'file_change')) return <EditBody doing={doing} step={step} />;
  if (isStep(step, 'file_search')) return <FileSearchBody doing={doing} step={step} />;
  if (isStep(step, 'web_search')) return <WebSearchBody doing={doing} step={step} />;
  switch (item.type) {
    case 'reasoning':
      return (
        <div className="cui-log-prose">
          <Markdown className="cui-muted" text={item.text} />
        </div>
      );
    case 'subagent':
      return <SubagentBody item={item} />;
    case 'approval_request':
      return <ApprovalBody item={item} />;
    case 'user_input_request':
      return <QuestionBody item={item} />;
    default:
      return null;
  }
}
