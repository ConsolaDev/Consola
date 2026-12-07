/**
 * What an agent does: commands, file changes, searches, tools, subagents and checkpoints. Each is a
 * line of the work log (`log/`), which the timeline groups with its neighbours; here it stands
 * alone. A tool with an MCP app, or Consola's sandbox link tool, is a card in the line's place.
 */
import { shortPath } from '@consola/conversation-client/work-log/command-summary';
import { sandboxLinkPortOf } from '@consola/conversation/sandboxLink';
import { mcpAppFromToolItem } from '@consola/harness-core/shared/toolOutput';
import { useId } from 'react';

import { McpAppView } from '../apps/McpAppFrame.tsx';
import { useConversationView } from '../context.ts';
import { SandboxLinkCard } from '../links/SandboxLinkCard.tsx';
import { useDisclosure } from '../log/context.ts';
import { LogLine } from '../log/LogLine.tsx';
import { isSubagentStep } from '../subagents/agents.ts';
import { SubagentRow } from '../subagents/SubagentRow.tsx';
import { stepOf } from '../timeline/nodes.ts';
import type { ItemOf } from './messages.tsx';
import { WorktreePreparationView } from './notices.tsx';
import { count, ItemRow } from './parts.tsx';
import { StepItem } from './StepItem.tsx';
import { isWorktreePreparation } from './worktreePreparation.ts';

export function CommandExecutionView({ item }: { readonly item: ItemOf<'command_execution'> }) {
  // The host's wait for a worktree is recorded as a command, though none ran: never a step.
  if (isWorktreePreparation(item)) return <WorktreePreparationView item={item} />;
  return <StepItem item={item} />;
}

export function FileChangeView({ item }: { readonly item: ItemOf<'file_change'> }) {
  return <StepItem item={item} />;
}

export function FileSearchView({ item }: { readonly item: ItemOf<'file_search'> }) {
  return <StepItem item={item} />;
}

export function WebSearchView({ item }: { readonly item: ItemOf<'web_search'> }) {
  return <StepItem item={item} />;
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
        plain={(note) => <StepItem item={item}>{note}</StepItem>}
      />
    );
  }
  return <StepItem item={item} />;
}

export function SubagentItemView({ item }: { readonly item: ItemOf<'subagent'> }) {
  const step = stepOf(item);
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      {isSubagentStep(step) ? <SubagentRow step={step} /> : null}
    </ItemRow>
  );
}

/** What a turn changed, on one line that stays after its answer. */
export function CheckpointView({ item }: { readonly item: ItemOf<'checkpoint'> }) {
  const { workspaceRoot } = useConversationView();
  const [opened, toggle] = useDisclosure(`${item.threadId}/${item.id}`);
  const id = useId();
  const total = item.filesTotal?.count ?? item.files.length;
  const opens = item.files.length > 0;
  return (
    <ItemRow kind={item.type} status={item.status}>
      <LogLine
        controls={id}
        icon="pen"
        label={count(total, 'file changed', 'files changed')}
        onToggle={opens ? toggle : undefined}
        opened={opened && opens}
      />
      {opened && opens ? (
        <div className="cui-log-body" id={id}>
          <div className="cui-log-panel">
            <ul className="cui-log-files">
              {item.files.map((file) => (
                <li key={file.path}>
                  <span className="cui-log-path">{shortPath(file.path, workspaceRoot)}</span>
                  <span className="cui-log-counts">
                    <span data-kind="add">+{file.additions}</span>
                    <span data-kind="remove">−{file.deletions}</span>
                  </span>
                </li>
              ))}
            </ul>
            {total > item.files.length ? (
              <div className="cui-log-note">
                {count(total - item.files.length, 'more file', 'more files')} not sent
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </ItemRow>
  );
}
