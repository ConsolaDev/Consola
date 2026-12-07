/**
 * The dev page (`pnpm --filter @consola/conversation-ui dev`, http://localhost:5177): one item of
 * every kind from the fixtures, a kind the view does not know, an MCP app's placeholder, and the
 * hostile and allowed HTML the tests draw, in the timeline, light or dark, with the composer
 * below it: a turn running with a message queued and the fixtures' approval and questions
 * waiting, a fuller question alone (two with `questions=two`), a turn running alone, or no turn. No host: the projection is the fixtures', and the
 * composer's runner takes every command after a moment, or refuses it when its text says
 * `refuse`. In the composer's bottom row, the model picker over the fixtures' Claude instance, its
 * favourites kept in the page's memory, and in its foot the permissions switcher, whose change is
 * taken after a moment, or refused while a turn runs, as a Claude session's host refuses it; a
 * second composer below shows an agent run's read-only label. The timeline and the first composer
 * sit in a `ConversationDropArea`, so files dragged anywhere over them attach; the composer starts
 * with two images and a file attached, and the last message sent carries two images and a file,
 * each image a screenshot drawn on a canvas as the page loads, opening the lightbox. The page's
 * address can pick the first view (`?appearance=dark&turn=idle&mode=full-access`), and
 * `?items=text` draws a conversation of text alone: code, tables, long messages, plans, to-do
 * lists and the lines between them.
 * `?view=failures` draws the notices and failures instead (`failures.tsx`), and `?view=loading`
 * a conversation that is still loading, its shape of messages in its place.
 */
import '@radix-ui/themes/styles.css';
import '../src/styles.css';

import type {
  ChatAttachment,
  ModelSelection,
  OrchestrationV2TurnItem,
  RuntimeMode,
} from '@consola/conversation';
import { Theme } from '@radix-ui/themes';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import {
  composerAttachmentOf,
  ConversationComposer,
  ConversationDropArea,
  ConversationTimeline,
  EMPTY_DRAFT,
  ModelLabel,
  ModelPicker,
  RUNTIME_MODES,
} from '../src/index.ts';
import type { ComposerCommandRunner, ComposerDraft, ModelFavourite } from '../src/index.ts';
import { FailuresPage } from './failures.tsx';
import { CLAUDE, OPUS_HIGH } from '../src/testing/models.ts';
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
  userMessage,
} from '../src/testing/items.ts';
import { TEXT_ITEMS } from '../src/testing/textItems.ts';

/**
 * A screenshot of a made-up app, drawn on a canvas: a sidebar, a header and a few cards in
 * `accent`, so each image tells itself apart in the lightbox.
 */
function screenshot(width: number, height: number, accent: string, dark: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const pen = canvas.getContext('2d');
  if (pen !== null) {
    pen.fillStyle = dark ? '#18181b' : '#f8fafc';
    pen.fillRect(0, 0, width, height);
    pen.fillStyle = dark ? '#27272a' : '#e2e8f0';
    pen.fillRect(0, 0, width * 0.2, height);
    pen.fillStyle = accent;
    pen.fillRect(width * 0.2, 0, width * 0.8, height * 0.12);
    for (let row = 0; row < 3; row += 1) {
      for (let column = 0; column < 3; column += 1) {
        pen.fillStyle = dark ? '#3f3f46' : '#ffffff';
        pen.fillRect(
          width * (0.24 + column * 0.25),
          height * (0.18 + row * 0.27),
          width * 0.22,
          height * 0.23,
        );
        pen.fillStyle = accent;
        pen.fillRect(
          width * (0.26 + column * 0.25),
          height * (0.21 + row * 0.27),
          width * 0.12,
          height * 0.03,
        );
      }
    }
  }
  const url = canvas.toDataURL('image/png');
  const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (char) =>
    char.charCodeAt(0),
  );
  return { url, bytes };
}

const SEARCH = screenshot(1440, 900, '#6e56cf', false);
const FILTERS = screenshot(1280, 960, '#0d9488', true);
const BOARD = screenshot(1600, 900, '#e5484d', false);
const DIALOG = screenshot(900, 1200, '#3b82f6', true);

/** The previews the app made of the sent message's images, by attachment id. */
const PREVIEWS = new Map([
  ['sent-search', SEARCH.url],
  ['sent-filters', FILTERS.url],
]);
const previewOf = (attachment: ChatAttachment) => PREVIEWS.get(attachment.id);

/** What the composer starts with attached: two screenshots and a log. */
const FIRST_DRAFT: ComposerDraft = {
  ...EMPTY_DRAFT,
  attachments: [
    new File([BOARD.bytes], 'Screenshot 2026-11-30 at 13.56.31.png', { type: 'image/png' }),
    new File([DIALOG.bytes], 'Screenshot 2026-11-30 at 13.58.02.png', { type: 'image/png' }),
    new File(['FAIL src/catalog/search.test.ts\n'], 'vitest-output.log', { type: 'text/plain' }),
  ].map(composerAttachmentOf),
};

/** A message sent with two images and a file. */
const SENT_IMAGES: OrchestrationV2TurnItem = {
  ...userMessage(
    'sent-images',
    31,
    'The search page and its filters look off. Here is what I see:',
  ),
  attachments: [
    {
      type: 'image',
      id: 'sent-search',
      name: 'search page.png',
      mimeType: 'image/png',
      sizeBytes: SEARCH.bytes.length,
    },
    {
      type: 'image',
      id: 'sent-filters',
      name: 'filters, dark.png',
      mimeType: 'image/png',
      sizeBytes: FILTERS.bytes.length,
    },
    {
      type: 'file',
      id: 'sent-trace',
      name: 'network-trace.har',
      mimeType: 'application/json',
      sizeBytes: 48_213,
    },
  ],
};

const FIXTURES: OrchestrationV2TurnItem[] = [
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
  SENT_IMAGES,
];
const shown = new URLSearchParams(globalThis.location.search);
/** Every kind, or a conversation of text alone (`?items=text`). */
const items = shown.get('items') === 'text' ? TEXT_ITEMS : FIXTURES;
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
/** A long single choice and a multiple choice, alone, to see the questions' card at its fullest. */
const questions = {
  ...projectionOf(
    ITEM_FIXTURES.user_input_request === undefined
      ? []
      : [
          {
            ...ITEM_FIXTURES.user_input_request,
            questions: [
              {
                id: 'merge',
                header: 'What to merge',
                question:
                  'The search filters are built on two branches that are not in `main` yet, and checks only run on pull requests into `main`. What should I merge?',
                options: [
                  {
                    label: 'Helpers, then filters (Recommended)',
                    description:
                      'I fix the failing checks and merge the helpers, then open the filters as a pull request of their own.',
                  },
                  {
                    label: 'All in one pull request',
                    description: 'Fastest, but harder to review or undo one piece later.',
                  },
                  {
                    label: 'Only open the pull request',
                    description: 'The checks run and nothing merges. You decide the order later.',
                  },
                ],
              },
              ...(shown.get('questions') === 'two'
                ? [
                    {
                      id: 'checks',
                      header: 'Checks',
                      question: 'Which checks should I run first?',
                      multiSelect: true,
                      options: [
                        { label: 'Types', description: 'About a minute' },
                        { label: 'Unit tests', description: 'About three minutes' },
                        { label: 'Browser tests', description: 'About ten minutes' },
                      ],
                    },
                  ]
                : []),
            ],
          },
        ],
  ),
  runs: [runOf('running')],
};
const TURNS = {
  asking,
  questions,
  running: { ...answered, runs: [runOf('running')] },
  idle: { ...answered, runs: [runOf('completed')] },
} as const;
type Turn = keyof typeof TURNS;
const TURN_NAMES: readonly Turn[] = ['asking', 'questions', 'running', 'idle'];
const isTurn = (name: string | null): name is Turn => name !== null && Object.hasOwn(TURNS, name);

const named = shown.get('turn');
const firstTurn: Turn = isTurn(named) ? named : 'asking';
const firstMode: RuntimeMode =
  RUNTIME_MODES.find((mode) => mode === shown.get('mode')) ?? 'approval-required';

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
  const [selection, setSelection] = useState<ModelSelection>(OPUS_HIGH);
  const [favourites, setFavourites] = useState<readonly ModelFavourite[]>([]);
  const [draft, setDraft] = useState<ComposerDraft>(FIRST_DRAFT);
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(firstMode);
  /** Taken after a moment, as a host takes it; refused while a turn runs, as Claude's host does. */
  const changeRuntimeMode = async (mode: RuntimeMode) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (turn !== 'idle') {
      throw new Error(
        'This harness restarts its session to change the access mode, which would end the turn under way. Change it once the turn ends, or stop the turn first.',
      );
    }
    setRuntimeMode(mode);
  };
  return (
    <Theme
      accentColor="cyan"
      appearance={appearance}
      grayColor="slate"
      hasBackground
      style={{ height: '100%' }}
    >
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
        <ConversationDropArea style={{ flex: 1, minHeight: 0, height: 'auto' }}>
          <div style={{ flex: 1, minHeight: 0 }}>
            <ConversationTimeline
              attachmentPreviewUrl={previewOf}
              projection={projection}
              status="live"
            />
          </div>
          <ConversationComposer
            allowAttachments
            draft={draft}
            onDraftChange={setDraft}
            controls={
              <ModelPicker
                favourites={favourites}
                onFavouritesChange={setFavourites}
                onRuntimeModeChange={changeRuntimeMode}
                onSelectionChange={setSelection}
                providers={[CLAUDE]}
                runtimeMode={runtimeMode}
                selection={selection}
              />
            }
            modelSelection={selection}
            projection={projection}
            runCommand={runCommand}
            status="live"
            threadId={FIXTURE_THREAD}
          />
        </ConversationDropArea>
        <ConversationComposer
          controls={
            <ModelLabel
              description="An agent run's model is its agent file's, part of the factory people approved."
              note="set in agents/orchestrator/agent.md"
              providers={[CLAUDE]}
              selection={OPUS_HIGH}
            />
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
      {shown.get('view') === 'loading' ? (
        <Theme
          accentColor="cyan"
          appearance={shown.get('appearance') === 'dark' ? 'dark' : 'light'}
          grayColor="slate"
          hasBackground
          style={{ height: '100%' }}
        >
          <ConversationTimeline projection={null} status="loading" />
        </Theme>
      ) : shown.get('view') === 'failures' ? (
        <Theme
          accentColor="cyan"
          appearance={shown.get('appearance') === 'dark' ? 'dark' : 'light'}
          grayColor="slate"
          hasBackground
          style={{ height: '100%' }}
        >
          <FailuresPage />
        </Theme>
      ) : (
        <DevPage />
      )}
    </StrictMode>,
  );
}
