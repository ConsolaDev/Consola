/**
 * What an agent does: commands, file changes, searches, tools, subagents and checkpoints. Every
 * input and output is the agent's or a program's text, drawn as text (React escapes it), never
 * as HTML; a subagent's prompt and answer are Markdown, cleaned like a message.
 */
import { commandDisplayText } from '@consola/conversation-client/work-log/command-label';
import {
  groupFileSearchResults,
  toolCallLines,
  turnItemOutputText,
} from '@consola/conversation-client/work-log/item-detail';
import { sandboxLinkPortOf } from '@consola/conversation/sandboxLink';
import { mcpAppFromToolItem } from '@consola/harness-core/shared/toolOutput';
import type { ReactNode } from 'react';
import { McpAppView } from '../apps/McpAppFrame.tsx';
import { useConversationView } from '../context.ts';
import { SandboxLinkCard } from '../links/SandboxLinkCard.tsx';

import { webAddress } from '../markdown/imagePolicy.ts';
import { linkHostHint } from '../markdown/linkHost.ts';
import { Markdown } from '../markdown/Markdown.tsx';
import type { ItemOf } from './messages.tsx';
import { count, Disclosure, ItemHeader, ItemRow, Preformatted, Tag } from './parts.tsx';
import { WorktreePreparationView } from './notices.tsx';
import { isWorktreePreparation } from './worktreePreparation.ts';

/**
 * An address an agent or a page named, as a link that says where it goes: only an address
 * written out in full (`webAddress`) is a link, and its host follows unless the text is an
 * address on that host (`linkHostHint`).
 */
function ExternalLink({ href, children }: { readonly href: string; readonly children: string }) {
  if (webAddress(href) === null) return <span>{children}</span>;
  const hint = linkHostHint(children, href);
  return (
    <a className="cui-link" href={href} rel="noopener noreferrer" target="_blank" title={href}>
      {children}
      {hint === null ? null : <span className="cui-link-host">{hint}</span>}
    </a>
  );
}

export function CommandExecutionView({ item }: { readonly item: ItemOf<'command_execution'> }) {
  // The host's wait for a worktree is recorded as a command, though none ran.
  if (isWorktreePreparation(item)) return <WorktreePreparationView item={item} />;
  const output = turnItemOutputText(item);
  const failed = item.outputIndicatesFailure === true || (item.exitCode ?? 0) !== 0;
  return (
    <ItemRow kind={item.type} status={item.status} tone={failed ? 'warning' : 'work'}>
      <ItemHeader
        detail={item.exitCode === undefined ? undefined : `exit ${item.exitCode}`}
        label={item.monitor === true ? 'Monitor' : 'Command'}
        status={item.status}
      />
      <Preformatted className="cui-command" text={`$ ${commandDisplayText(item.input)}`} />
      {output === null ? (
        item.outputOmitted === true ? (
          <div className="cui-item-detail">The output was not sent with the conversation.</div>
        ) : null
      ) : (
        <Disclosure summary="Output">
          <Preformatted text={output} />
        </Disclosure>
      )}
    </ItemRow>
  );
}

function diffLineClass(line: string): string | undefined {
  if (line.startsWith('+++') || line.startsWith('---')) return 'cui-diff-file';
  if (line.startsWith('+')) return 'cui-diff-add';
  if (line.startsWith('-')) return 'cui-diff-remove';
  if (line.startsWith('@@')) return 'cui-diff-hunk';
  return undefined;
}

function Diff({ text }: { readonly text: string }) {
  const lines = text.split('\n').slice(0, 4000);
  return (
    <pre className="cui-pre cui-diff">
      {lines.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a diff's lines never reorder; a line's place is its identity
        <span className={diffLineClass(line)} key={index}>
          {line}
          {'\n'}
        </span>
      ))}
    </pre>
  );
}

export function FileChangeView({ item }: { readonly item: ItemOf<'file_change'> }) {
  const stats = [
    item.additions === undefined ? null : `+${item.additions}`,
    item.deletions === undefined ? null : `−${item.deletions}`,
  ]
    .filter((part) => part !== null)
    .join(' ');
  const diff =
    item.diffStr ??
    (item.oldStr !== undefined || item.newStr !== undefined
      ? [
          ...(item.oldStr ?? '').split('\n').map((line) => `-${line}`),
          ...(item.newStr ?? '').split('\n').map((line) => `+${line}`),
        ].join('\n')
      : undefined);
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <ItemHeader
        detail={stats === '' ? undefined : stats}
        label={
          <>
            {item.title ?? 'Changed'} <code className="cui-path">{item.fileName}</code>
          </>
        }
        status={item.status}
      />
      {item.changes !== undefined && item.changes.length > 0 ? (
        <ul className="cui-list">
          {item.changes.map((change) => (
            <li key={`${change.operation}:${change.path}`}>
              {change.operation} <code className="cui-path">{change.path}</code>
              {change.oldPath === undefined ? null : (
                <>
                  {' '}
                  from <code className="cui-path">{change.oldPath}</code>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {diff === undefined ? null : (
        <Disclosure summary="Diff">
          <Diff text={diff} />
        </Disclosure>
      )}
    </ItemRow>
  );
}

export function FileSearchView({ item }: { readonly item: ItemOf<'file_search'> }) {
  const groups = groupFileSearchResults(item.results ?? []);
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <ItemHeader
        detail={item.results === undefined ? undefined : count(groups.length, 'file', 'files')}
        label={
          item.pattern === undefined ? (
            (item.title ?? 'Searched the files')
          ) : (
            <>
              Searched for <code className="cui-path">{item.pattern}</code>
            </>
          )
        }
        status={item.status}
      />
      {groups.length === 0 ? null : (
        <Disclosure summary="Results">
          <ul className="cui-list">
            {groups.map((group) => (
              <li key={group.fileName}>
                <code className="cui-path">{group.fileName}</code>
                {group.results.some((result) => result.line !== undefined) ? (
                  <Preformatted
                    text={group.results
                      .map((result) =>
                        result.line === undefined
                          ? (result.preview ?? '')
                          : `${result.line}${result.column === undefined ? '' : `:${result.column}`}: ${result.preview ?? ''}`,
                      )
                      .join('\n')}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </ItemRow>
  );
}

export function WebSearchView({ item }: { readonly item: ItemOf<'web_search'> }) {
  const queries = item.patterns ?? [];
  const results = item.results ?? [];
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <ItemHeader
        detail={item.results === undefined ? undefined : count(results.length, 'result', 'results')}
        label={
          queries.length === 0
            ? (item.title ?? 'Searched the web')
            : `Searched the web for ${queries.map((query) => `“${query}”`).join(', ')}`
        }
        status={item.status}
      />
      {results.length === 0 ? null : (
        <Disclosure summary="Results">
          <ul className="cui-list">
            {results.map((result, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: results never reorder, and two may name one address
              <li key={index}>
                {result.url === undefined ? (
                  <span>{result.title ?? 'Untitled'}</span>
                ) : (
                  <ExternalLink href={result.url}>
                    {result.title?.trim() || result.url}
                  </ExternalLink>
                )}
                {result.snippet?.trim() ? (
                  <div className="cui-muted cui-snippet">{result.snippet}</div>
                ) : null}
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </ItemRow>
  );
}

export function DynamicToolView({ item }: { readonly item: ItemOf<'dynamic_tool'> }) {
  const { appHost, sandboxLinks } = useConversationView();
  // Consola's sandbox link tool: its card, from what the app read of the session's links, in the
  // row's place. A failed call made no link, so its row says why.
  const linkPort = sandboxLinkPortOf(item);
  if (linkPort !== null && sandboxLinks !== undefined && item.status !== 'failed') {
    return <SandboxLinkCard item={item} port={linkPort} links={sandboxLinks} />;
  }
  const app = mcpAppFromToolItem(item);
  // An MCP app's own interface, drawn in a sandboxed frame (`apps/McpAppFrame.tsx`), when the
  // embedding app serves its document; else, or when it cannot be drawn, the plain row.
  if (app !== undefined && appHost !== undefined) {
    return (
      <McpAppView
        item={item}
        app={app}
        appHost={appHost}
        plain={(note) => <PlainDynamicToolRow item={item} note={note} />}
      />
    );
  }
  return <PlainDynamicToolRow item={item} />;
}

function PlainDynamicToolRow({
  item,
  note,
}: {
  readonly item: ItemOf<'dynamic_tool'>;
  readonly note?: ReactNode;
}) {
  const call = toolCallLines({ args: item.input });
  const output = item.outputOmitted === true ? null : turnItemOutputText(item);
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <ItemHeader label={item.title ?? item.toolName ?? 'Tool'} status={item.status} />
      {note}
      {call.args === null && call.argsText === null ? null : (
        <Disclosure summary="Input">
          {call.args === null ? (
            <Preformatted text={call.argsText ?? ''} />
          ) : (
            <dl className="cui-args">
              {call.args.map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>
                    <Preformatted text={value} />
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </Disclosure>
      )}
      {output === null ? (
        item.outputOmitted === true ? (
          <div className="cui-item-detail">The output was not sent with the conversation.</div>
        ) : null
      ) : (
        <Disclosure summary="Output">
          <Preformatted text={output} />
        </Disclosure>
      )}
    </ItemRow>
  );
}

export function SubagentView({ item }: { readonly item: ItemOf<'subagent'> }) {
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <ItemHeader label={item.title ?? 'Subagent'} status={item.status}>
        <Tag color="gray">{item.providerInstanceId}</Tag>
      </ItemHeader>
      {item.progress?.trim() ? <div className="cui-muted">{item.progress}</div> : null}
      <Disclosure summary="Its task">
        <Markdown text={item.prompt} />
      </Disclosure>
      {item.result === null || item.result.trim() === '' ? null : (
        <Disclosure summary="Its answer">
          <Markdown text={item.result} />
        </Disclosure>
      )}
    </ItemRow>
  );
}

export function CheckpointView({ item }: { readonly item: ItemOf<'checkpoint'> }) {
  const total = item.filesTotal?.count ?? item.files.length;
  return (
    <ItemRow kind={item.type} status={item.status}>
      <ItemHeader detail={count(total, 'file changed', 'files changed')} label="Checkpoint" />
      {item.files.length === 0 ? null : (
        <Disclosure summary="Files">
          <ul className="cui-list">
            {item.files.map((file) => (
              <li key={file.path}>
                <code className="cui-path">{file.path}</code>{' '}
                <span className="cui-item-detail">
                  {file.kind} +{file.additions} −{file.deletions}
                </span>
              </li>
            ))}
          </ul>
          {total > item.files.length ? (
            <div className="cui-item-detail">
              {count(total - item.files.length, 'more file', 'more files')} not sent
            </div>
          ) : null}
        </Disclosure>
      )}
    </ItemRow>
  );
}
