/**
 * The dev page (`pnpm --filter @consola/conversation-ui dev`, http://localhost:5177): one item of
 * every kind from the fixtures, a kind the view does not know, an MCP app's placeholder, and the
 * hostile and allowed HTML the tests draw, in the timeline, light or dark. No host: the
 * projection is the fixtures'.
 */
import '@radix-ui/themes/styles.css';
import '../src/styles.css';

import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { Theme } from '@radix-ui/themes';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { ConversationTimeline } from '../src/index.ts';
import {
  ALLOWED_HTML,
  assistantMessage,
  HOSTILE_MARKDOWN,
  ITEM_FIXTURES,
  itemBase,
  MCP_APP_TOOL,
  projectionOf,
} from '../src/testing/items.ts';

const items: OrchestrationV2TurnItem[] = [
  ...Object.values(ITEM_FIXTURES),
  MCP_APP_TOOL,
  {
    ...itemBase('child-run', 27),
    type: 'child_run',
    title: 'A kind this build does not know',
  } as unknown as OrchestrationV2TurnItem,
  assistantMessage('allowed-html', 28, ALLOWED_HTML),
  assistantMessage('hostile-html', 29, HOSTILE_MARKDOWN),
  assistantMessage(
    'images',
    30,
    '![a refused image](https://images.sprocket.test/chart.png)\n\n<picture><source srcset="https://images.sprocket.test/dark.png"><img src="https://images.sprocket.test/light.png" alt="a refused picture"></picture>',
  ),
];
const projection = projectionOf(items);

function DevPage() {
  const [appearance, setAppearance] = useState<'light' | 'dark'>('light');
  return (
    <Theme appearance={appearance} hasBackground style={{ height: '100%' }}>
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: 8 }}>
          <button
            onClick={() => setAppearance(appearance === 'light' ? 'dark' : 'light')}
            type="button"
          >
            {appearance === 'light' ? 'Dark' : 'Light'}
          </button>
        </div>
        <div style={{ flex: 1, minHeight: 0 }}>
          <ConversationTimeline projection={projection} status="live" />
        </div>
      </div>
    </Theme>
  );
}

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <DevPage />
    </StrictMode>,
  );
}
