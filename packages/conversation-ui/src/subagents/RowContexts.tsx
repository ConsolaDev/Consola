import type { ReactNode } from 'react';

import { LogContext } from '../log/context.ts';
import type { LogContextValue } from '../log/context.ts';
import { SubagentsContext } from './context.ts';
import type { SubagentsContextValue } from './context.ts';

/** What a timeline hands the rows of its work log and of its subagents. */
export function RowContexts({
  log,
  subagents,
  children,
}: {
  readonly log: LogContextValue;
  readonly subagents: SubagentsContextValue;
  readonly children: ReactNode;
}) {
  return (
    <LogContext.Provider value={log}>
      <SubagentsContext.Provider value={subagents}>{children}</SubagentsContext.Provider>
    </LogContext.Provider>
  );
}
