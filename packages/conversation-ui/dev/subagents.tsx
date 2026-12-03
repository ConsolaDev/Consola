/**
 * The subagents' dev page (`/subagents.html` beside the dev page): their rows in every state, a
 * group that finishes one by one, and a subagent's own thread. Press a row to open it. `?state=`,
 * `?appearance=dark`, `?width=` and `?bare` pick what is drawn; `?place=` a moment of a subagent's
 * thread (`loading`, `working`, `done`, `failed`).
 */
import '@radix-ui/themes/styles.css';
import '../src/styles.css';

import { ProviderDriverKind } from '@consola/conversation';
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from '@consola/conversation';
import { Theme } from '@radix-ui/themes';
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';

import {
  ConversationTimeline,
  SubagentStage,
  subagentTimingOf,
  SubagentView,
} from '../src/index.ts';
import type { ConversationTimelineProps } from '../src/index.ts';
import { CLAUDE_INSTANCE, OPUS, SONNET } from '../src/testing/models.ts';
import {
  agentItem,
  agentRecord,
  agentThread,
  threadIdOf,
  withRecords,
} from '../src/testing/subagents.ts';
import type { AgentOptions } from '../src/testing/subagents.ts';
import {
  answer,
  command,
  prompt,
  readFile,
  run,
  RUN_1,
  thought,
  threadOf,
  WORKSPACE_ROOT,
} from '../src/testing/turns.ts';

const shown = new URLSearchParams(globalThis.location.search);
const ago = (seconds: number) => Date.now() - seconds * 1000;
const started = { one: ago(16), two: ago(70), three: ago(131) };

const PROGRESS = [
  'Reading turbo.json',
  `Reading ${WORKSPACE_ROOT}/apps/catalog-portal/src/search/filters/facets.test.ts`,
  'Running pnpm test',
  'Searching for “sleep(”',
  'Two suites wait on a real timer',
];

/** Every subagent the page draws, as of `second` after it loaded. */
function agentsAt(second: number): Record<string, AgentOptions> {
  const finishing = second >= 5;
  const ended = (at: number, from: number, result: string): AgentOptions =>
    second >= at
      ? { status: 'completed', from, to: started.two + 70_000 + at * 1000, result }
      : { status: 'running', from, progress: PROGRESS[(second + at) % PROGRESS.length] };
  return {
    queued: { title: 'Project overview explorer', status: 'pending', from: null },
    working: {
      title: 'Project overview explorer, code structure analyst',
      status: 'running',
      from: started.two,
      progress: PROGRESS[Math.floor(second / 2) % PROGRESS.length],
      model: 'claude-opus-5-5',
    },
    finishing: finishing
      ? {
          title: 'Find the tests that sleep',
          status: 'completed',
          from: started.one,
          to: started.one + 21_000,
          result: 'Two tests sleep: `search.test.ts` and `index.test.ts`.',
        }
      : {
          title: 'Find the tests that sleep',
          status: 'running',
          from: started.one,
          progress: 'Searching for “sleep(”',
        },
    done: {
      title: 'Map the main source modules',
      status: 'completed',
      from: started.three,
      to: started.three + 96_000,
      result: 'Entry points: `src/main.ts` and `src/worker.ts`. Six modules, two with no tests.',
      model: 'claude-sonnet-5-5',
    },
    failed: {
      title: 'Check the release notes',
      status: 'failed',
      from: started.three,
      to: started.three + 12_000,
      result: 'The connection to the registry was lost.',
    },
    stopped: {
      title: 'Rename the old helpers',
      status: 'interrupted',
      from: started.three,
      to: started.three + 44_000,
      progress: 'Edited 3 files',
    },
    long: {
      title:
        'Explore every suite in the catalogue portal and say which of them wait on a real timer, a real network or a real clock',
      status: 'running',
      from: ago(3905),
      progress: `${WORKSPACE_ROOT}/packages/catalog/src/renderer/components/native-chat/host-access/NativeChatSignInRow.browser.test.tsx`,
      driver: 'codex',
    },
    g1: { title: 'Read the search suite', ...ended(4, started.two, 'It waits on a real timer.') },
    g2: { title: 'Read the index suite', ...ended(6, started.two, 'It sleeps for a second.') },
    g3: {
      title: 'Read the filters',
      driver: 'codex',
      ...ended(8, started.two + 4000, 'Nothing waits here.'),
    },
    g4: { title: 'Read the worker', ...ended(10, started.two + 9000, 'It polls.') },
    g5: { title: 'Read the clock', ...ended(12, started.two + 9000, 'It can be moved by hand.') },
  };
}

const GROUPS: Record<string, ReadonlyArray<readonly string[]>> = {
  rows: [['queued'], ['working'], ['finishing'], ['done'], ['failed'], ['stopped'], ['long']],
  mixed: [['queued', 'working', 'done', 'failed', 'stopped']],
  finishing: [['g1', 'g2', 'g3', 'g4', 'g5']],
  turn: [['working', 'done']],
};
const NAMES = Object.keys(GROUPS);

function parentThread(name: string, second: number): OrchestrationV2ThreadProjection {
  const agents = agentsAt(second);
  const records: OrchestrationV2Subagent[] = [];
  const items = (GROUPS[name] ?? []).flatMap((group, index) => [
    ...(index === 0
      ? [
          answer('say-first', 'I’ll start subagents on the suites, and read the clock meanwhile.', {
            at: 2,
          }),
        ]
      : [
          command(`between-${index}`, 'git status', {
            at: 10 + index,
            title: 'Look at what changed',
          }),
        ]),
    ...group.map((id) => {
      const item = agentItem(id, agents[id]);
      records.push(agentRecord(item, agents[id]));
      return item;
    }),
  ]);
  return withRecords(
    threadOf(
      [
        prompt('ask', 'Do something in subagents, so I can see how it looks.'),
        ...items,
        readFile('last', `${WORKSPACE_ROOT}/src/shared/clock.ts`, { at: 90 }),
      ],
      [run(RUN_1, 'running', { from: (ago(80) - 1_795_860_000_000) / 1000 })],
    ),
    records,
  );
}

const PLACES = ['loading', 'empty', 'working', 'done', 'nested', 'failed'] as const;
type Place = (typeof PLACES)[number];

function childThread(id: string, place: Place, title: string): ConversationTimelineProps | null {
  if (place === 'loading') return null;
  if (place === 'failed') {
    return {
      projection: null,
      status: 'failed',
      error: 'This subagent’s work is not here any more.',
    };
  }
  const work = [
    thought(`${id}-why`, 'I’ll read the scripts first, then what runs the tests.', { at: 1 }),
    command(`${id}-a`, 'cat package.json', { at: 2, title: 'Read the scripts' }),
    command(`${id}-b`, 'ls apps packages', { at: 3, title: 'List the packages' }),
    answer(`${id}-say`, 'The suites run with `vitest`. Next: where they wait.', { at: 5 }),
  ];
  const nested = agentItem(`${id}-nested`, {
    title: 'Read the worker’s tests',
    from: ago(20),
    progress: 'Reading worker.test.ts',
  });
  const done = place === 'done';
  const items = {
    empty: [],
    working: [
      ...work,
      command(`${id}-c`, 'pnpm test', { at: 8, status: 'running', title: 'Run the suites once' }),
    ],
    nested: [...work, nested],
    done: [
      ...work,
      answer(
        `${id}-end`,
        'Two suites wait on a real timer:\n\n- `search.test.ts`, for a second\n- `index.test.ts`, until a poll answers',
        { at: 90 },
      ),
    ],
  }[place];
  const projection = agentThread(id, items, {
    from: started.two,
    ...(done ? { status: 'completed' as const, to: started.two + 96_000 } : {}),
  });
  return {
    'aria-label': title,
    projection: place === 'nested' ? withRecords(projection, [agentRecord(nested)]) : projection,
    status: 'live',
  };
}

const PROVIDERS = [
  {
    instanceId: CLAUDE_INSTANCE,
    driver: ProviderDriverKind.make('claudeAgent'),
    displayName: 'Claude',
    models: [OPUS, SONNET],
  },
];

function DevPage() {
  const [appearance, setAppearance] = useState<'light' | 'dark'>(
    shown.get('appearance') === 'dark' ? 'dark' : 'light',
  );
  const [name, setName] = useState(shown.get('state') ?? 'rows');
  const [place, setPlace] = useState<Place>(
    PLACES.find((each) => each === shown.get('place')) ?? 'working',
  );
  const [second, setSecond] = useState(0);
  const [path, setPath] = useState<readonly string[]>(
    shown.get('place') === null ? [] : ['working'],
  );
  const [back, setBack] = useState<ThreadId | undefined>(undefined);
  useEffect(() => {
    if (shown.get('still') !== null) return;
    const timer = setInterval(() => setSecond((each) => each + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const at = shown.get('second') === null ? second : Number(shown.get('second')) + second;
  const projection = useMemo(() => parentThread(name, at), [name, at]);
  const open = (threadId: ThreadId) => {
    setBack(undefined);
    setPath([...path, threadId.replace('thread-', '')]);
  };
  const up = () => {
    setBack(threadIdOf(path.at(-1) ?? ''));
    setPath(path.slice(0, -1));
  };
  const id = path.at(-1);
  const opensHere = shown.get('opens') !== 'here';
  const common: Partial<ConversationTimelineProps> = {
    ...(opensHere ? { onOpenSubagent: open } : {}),
    providers: PROVIDERS,
    returnToSubagent: back,
    onReturned: () => setBack(undefined),
    workspaceRoot: WORKSPACE_ROOT,
  };
  const title = id === undefined ? '' : (agentsAt(at)[id]?.title ?? 'Read the worker’s tests');
  const child = useMemo(
    () => (id === undefined ? null : childThread(id, path.length > 1 ? 'working' : place, title)),
    [id, path.length, place, title],
  );
  const bare = shown.get('bare') !== null;
  const width = shown.get('width');
  return (
    <Theme
      accentColor={(shown.get('accent') ?? 'blue') as 'blue'}
      appearance={appearance}
      hasBackground
      style={{ height: '100%' }}
    >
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
                onClick={() => setName(each)}
                type="button"
              >
                {each}
              </button>
            ))}
            {PLACES.map((each) => (
              <button
                aria-pressed={each === place}
                key={each}
                onClick={() => setPlace(each)}
                type="button"
              >
                {each}
              </button>
            ))}
            <button onClick={() => setSecond(0)} type="button">
              again
            </button>
          </div>
        )}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            ...(width === null ? {} : { width: Number(width) }),
          }}
        >
          <SubagentStage depth={path.length} viewKey={id ?? 'conversation'}>
            {id === undefined ? (
              <ConversationTimeline key={name} {...common} projection={projection} status="live" />
            ) : (
              <SubagentView
                agent={subagentTimingOf(child?.projection ?? null)}
                driver={ProviderDriverKind.make('claudeAgent')}
                effortLabel="High"
                modelLabel="Opus 5.5"
                onOpenParent={up}
                parentTitle={path.length > 1 ? 'Explore the project' : 'Unclear request'}
                providerName="Claude"
                takeFocus={back === undefined}
                threadId={threadIdOf(id)}
                timeline={child === null ? null : { ...child, ...common }}
                title={title}
              />
            )}
          </SubagentStage>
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
