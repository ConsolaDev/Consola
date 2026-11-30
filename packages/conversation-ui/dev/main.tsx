/**
 * The dev page (`pnpm --filter @consola/conversation-ui dev`, http://localhost:5177): one item of
 * every kind from the fixtures, a kind the view does not know, an MCP app's placeholder, and the
 * hostile and allowed HTML the tests draw, in the timeline, light or dark, with the composer
 * below it: a turn running with a message queued and the fixtures' approval and questions
 * waiting, a turn running alone, or no turn. No host: the projection is the fixtures', and the
 * composer's runner takes every command after a moment, or refuses it when its text says
 * `refuse`. The page's address can pick the first view (`?appearance=dark&turn=idle`).
 */
import '@radix-ui/themes/styles.css';
import '../src/styles.css';

import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { Button, Theme } from '@radix-ui/themes';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { ConversationComposer, ConversationTimeline } from '../src/index.ts';
import type { ComposerCommandRunner } from '../src/index.ts';
import { queuedMessage, runOf } from '../src/testing/composer.ts';
import {
  ALLOWED_HTML,
  assistantMessage,
  HOSTILE_MARKDOWN,
  ITEM_FIXTURES,
  itemBase,
  MCP_APP_TOOL,
  FIXTURE_THREAD,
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
const queued = queuedMessage('run-sprocket-2', 2, 'Then open a pull request for it');
/** Everything of the fixtures': a turn running, a message queued, an approval and questions. */
const asking = {
  ...projectionOf(items),
  runs: [runOf('running'), queued.run],
  messages: [queued.message],
};
/** The fixtures' items less what waits on the person, so nothing but the message box shows. */
const answered = projectionOf(
  items.filter((item) => item.type !== 'approval_request' && item.type !== 'user_input_request'),
);
const TURNS = {
  asking,
  running: { ...answered, runs: [runOf('running')] },
  idle: { ...answered, runs: [runOf('completed')] },
} as const;
type Turn = keyof typeof TURNS;
const TURN_NAMES: readonly Turn[] = ['asking', 'running', 'idle'];
const isTurn = (name: string | null): name is Turn => name !== null && Object.hasOwn(TURNS, name);

const shown = new URLSearchParams(globalThis.location.search);
const named = shown.get('turn');
const firstTurn: Turn = isTurn(named) ? named : 'asking';

/** Takes every command after a moment, as a host would, or refuses one whose text says so. */
const runCommand: ComposerCommandRunner = async (command) => {
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (command.type === 'send-message' && command.input.message.text.includes('refuse')) {
    throw new Error('This host does not offer that command.');
  }
  return { sequence: 1 };
};

function DevPage() {
  const [appearance, setAppearance] = useState<'light' | 'dark'>(
    shown.get('appearance') === 'dark' ? 'dark' : 'light',
  );
  const [turn, setTurn] = useState<Turn>(firstTurn);
  const projection = TURNS[turn];
  return (
    <Theme appearance={appearance} hasBackground style={{ height: '100%' }}>
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: 8, display: 'flex', gap: 8 }}>
          <button
            onClick={() => setAppearance(appearance === 'light' ? 'dark' : 'light')}
            type="button"
          >
            {appearance === 'light' ? 'Dark' : 'Light'}
          </button>
          {TURN_NAMES.map((name) => (
            <button
              aria-pressed={turn === name}
              key={name}
              onClick={() => setTurn(name)}
              type="button"
            >
              {name}
            </button>
          ))}
        </div>
        <div style={{ flex: 1, minHeight: 0 }}>
          <ConversationTimeline projection={projection} status="live" />
        </div>
        <ConversationComposer
          allowAttachments
          controls={
            // Where an app's model picker goes: a stand-in, since the dev page has none.
            <Button color="gray" size="1" type="button" variant="ghost">
              Opus 4.5 · High
            </Button>
          }
          projection={projection}
          runCommand={runCommand}
          status="live"
          threadId={FIXTURE_THREAD}
        />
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
