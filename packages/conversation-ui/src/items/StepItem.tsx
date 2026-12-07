import type { OrchestrationV2TurnItem } from '@consola/conversation';
import type { ReactNode } from 'react';

import { StepRow } from '../log/StepRow.tsx';
import { stepOf } from '../timeline/nodes.ts';
import { ItemRow } from './parts.tsx';

/** A step alone, outside a timeline's groups: its row of the work log. */
export function StepItem({
  item,
  children,
}: {
  readonly item: OrchestrationV2TurnItem;
  readonly children?: ReactNode;
}) {
  return (
    <ItemRow kind={item.type} status={item.status} tone="work">
      <StepRow step={stepOf(item)} />
      {children}
    </ItemRow>
  );
}
