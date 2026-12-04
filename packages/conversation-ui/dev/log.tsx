/**
 * The work log's dev page (`/log.html` beside the dev page): one state of a conversation at a time,
 * from the fixtures, over an item source that answers from memory after a moment, as an app's
 * would. `?state=` and `?appearance=dark` pick what is drawn first.
 */
import '@radix-ui/themes/styles.css';
import '../src/styles.css';

import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import {
  applyCommandOutputFrame,
  EMPTY_COMMAND_OUTPUT,
} from '@consola/conversation-client/state/command-output';
import type { ToolCallVisibility } from '@consola/conversation-client/work-log/presentation';
import { Theme } from '@radix-ui/themes';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { ConversationTimeline } from '../src/index.ts';
import type { ConversationItemSource } from '../src/index.ts';
import { STATES, WHOLE_ITEMS, WHOLE_OUTPUTS } from '../src/testing/workLog.ts';
import type { StateName } from '../src/testing/workLog.ts';
import { WORKSPACE_ROOT } from '../src/testing/turns.ts';

/** A picture of a made-up app, so each image tells itself apart. */
function picture(accent: string, dark: boolean): Promise<Blob | undefined> {
  const canvas = document.createElement('canvas');
  canvas.width = 780;
  canvas.height = 520;
  const pen = canvas.getContext('2d');
  if (pen !== null) {
    pen.fillStyle = dark ? '#18181b' : '#f8fafc';
    pen.fillRect(0, 0, 780, 520);
    pen.fillStyle = accent;
    pen.fillRect(0, 0, 780, 60);
    for (let row = 0; row < 3; row += 1) {
      pen.fillStyle = dark ? '#3f3f46' : '#e2e8f0';
      pen.fillRect(40, 100 + row * 130, 700, 100);
    }
  }
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? undefined), 'image/png'));
}

const later = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const source: ConversationItemSource = {
  item: async ({ itemId }) => {
    await later(150);
    if (itemId === 'gone') return null;
    if (itemId === 'unreadable') throw new Error('The host is restarting.');
    return WHOLE_ITEMS.get(itemId) ?? null;
  },
  commandOutput: ({ itemId }, onChange) => {
    let view = EMPTY_COMMAND_OUTPUT;
    let line = 0;
    if (itemId === 'cannot-load') {
      const timer = setTimeout(() => onChange({ error: 'the host is restarting.' }), 100);
      return () => clearTimeout(timer);
    }
    if (itemId === 'loading') return () => {};
    if (itemId.startsWith('quiet')) {
      const timer = setTimeout(() =>
        onChange({ view: { ...EMPTY_COMMAND_OUTPUT, running: true } }),
      );
      return () => clearTimeout(timer);
    }
    const whole = WHOLE_OUTPUTS.get(itemId);
    if (whole !== undefined) {
      const timer = setTimeout(() => {
        view = applyCommandOutputFrame(view, {
          kind: 'replace',
          text: whole,
          truncated: false,
          running: false,
        });
        onChange({ view });
      }, 100);
      return () => clearTimeout(timer);
    }
    // A command that still runs: a line every second.
    const timer = setInterval(() => {
      line += 1;
      view = applyCommandOutputFrame(view, {
        kind: 'append',
        text: `\u001B[32m✓\u001B[0m src/catalog/part-${line}.test.ts \u001B[2m(${line} tests)\u001B[0m\n`,
        truncated: false,
        running: true,
      });
      onChange({ view });
    }, 400);
    return () => clearInterval(timer);
  },
  image: async ({ itemId }) => {
    await later(itemId === 'image-slow' ? 3_600_000 : 200);
    if (itemId === 'image-broken') return undefined;
    return picture(itemId === 'image-dark' ? '#6e56cf' : '#0d9488', itemId === 'image-dark');
  },
};

const NAMES = Object.keys(STATES) as StateName[];
const VISIBILITIES: readonly ToolCallVisibility[] = ['showAll', 'hideSuccessful', 'hideAll', 'zen'];
const shown = new URLSearchParams(globalThis.location.search);

function DevPage() {
  const [appearance, setAppearance] = useState<'light' | 'dark'>(
    shown.get('appearance') === 'dark' ? 'dark' : 'light',
  );
  const [name, setName] = useState<StateName>(
    NAMES.find((each) => each === shown.get('state')) ?? 'live',
  );
  const [visibility, setVisibility] = useState<ToolCallVisibility>('showAll');
  const [kept, setKept] = useState(shown.get('kept') !== 'no');
  const state: (typeof STATES)[StateName] & {
    readonly next?: ReadonlyArray<() => OrchestrationV2ThreadProjection>;
  } = STATES[name];
  const { make, live, next = [] } = state;
  const [stage, setStage] = useState(0);
  const makeNow = stage === 0 ? make : (next[stage - 1] ?? make);
  const projection: OrchestrationV2ThreadProjection = useMemo(() => makeNow(), [makeNow]);
  const bare = shown.get('bare') !== null;
  return (
    <Theme appearance={appearance} hasBackground style={{ height: '100%' }}>
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        {bare ? null : (
          <div style={{ padding: 8, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              onClick={() => setAppearance(appearance === 'light' ? 'dark' : 'light')}
              type="button"
            >
              {appearance === 'light' ? 'Dark' : 'Light'}
            </button>
            {NAMES.map((each) => (
              <button
                aria-pressed={each === name}
                key={each}
                onClick={() => {
                  setName(each);
                  setStage(0);
                }}
                type="button"
              >
                {each}
              </button>
            ))}
            {VISIBILITIES.map((each) => (
              <button
                aria-pressed={each === visibility}
                key={each}
                onClick={() => setVisibility(each)}
                type="button"
              >
                {each}
              </button>
            ))}
            <button aria-pressed={kept} onClick={() => setKept(!kept)} type="button">
              output kept
            </button>
          </div>
        )}
        {next.length === 0 ? null : (
          <button
            data-next=""
            onClick={() => setStage((stage + 1) % (next.length + 1))}
            style={bare ? { position: 'fixed', right: 0, bottom: 0, zIndex: 1 } : { margin: 8 }}
            type="button"
          >
            What comes next ({stage} of {next.length})
          </button>
        )}
        <div style={{ flex: 1, minHeight: 0 }}>
          <ConversationTimeline
            itemSource={kept ? source : undefined}
            key={name}
            onOpenFileChange={kept ? (change) => console.info('open', change) : undefined}
            projection={projection}
            status={live ? 'live' : undefined}
            toolCallVisibility={visibility}
            workspaceRoot={WORKSPACE_ROOT}
          />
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
