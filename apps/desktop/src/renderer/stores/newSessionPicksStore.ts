import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

/**
 * What the person last picked for a session, so the next one starts there: the model and its
 * options (the thinking level, speed, Ultracode) of each harness, and the harness of each
 * workspace. Kept in the renderer, on localStorage (`NEW_SESSION_PICKS_STORAGE_KEY`), as their
 * model favourites are, and read back defensively. It imports nothing of the conversation's
 * view, so the sidebar and the New session dialog can read it without loading that.
 *
 * - **The model** is a suggestion for a conversation with no messages yet: the pane sends it with
 *   the first message while the host still offers it, and a conversation under way keeps its own.
 * - **The harness** is the one last picked in the New session dialog, while the workspace's
 *   default is what it was then: a default changed since is the later choice, and wins.
 */

export const NEW_SESSION_PICKS_STORAGE_KEY = 'consola-new-session-picks';

/** An option of a model as the host's selection holds it: its thinking level, its speed. */
export interface PickedOption {
  readonly id: string;
  readonly value: string | boolean;
}

/** The model last picked on a harness, or none (its default), and the options with it. */
export interface PickedModel {
  readonly model?: string;
  readonly options: readonly PickedOption[];
}

interface PickedHarness {
  readonly harnessId: string;
  /** The workspace's default as the harness was picked. */
  readonly overDefault: string;
}

interface Picks {
  /** By harness id. */
  readonly models: Readonly<Record<string, PickedModel>>;
  /** By workspace id. */
  readonly harnesses: Readonly<Record<string, PickedHarness>>;
}

interface NewSessionPicksState extends Picks {
  /** Keeps a pick made in a conversation's model picker. */
  pickModel(
    harnessId: string,
    picked: { model: string; options?: readonly PickedOption[] | undefined },
  ): void;
  /** Keeps a model picked in the New session dialog (none: the default), its options as they were. */
  pickDialogModel(harnessId: string, model: string | undefined): void;
  pickHarness(workspaceId: string, harnessId: string, overDefault: string): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const optionsOf = (value: unknown): PickedOption[] =>
  (Array.isArray(value) ? value : []).flatMap((each: unknown) =>
    isRecord(each) &&
    typeof each.id === 'string' &&
    (typeof each.value === 'string' || typeof each.value === 'boolean')
      ? [{ id: each.id, value: each.value }]
      : [],
  );

/** Folds what storage holds into fresh state: only what is well formed, and nothing throws. */
export function mergeNewSessionPicks(
  persisted: unknown,
  current: NewSessionPicksState,
): NewSessionPicksState {
  const saved = isRecord(persisted) ? persisted : {};
  const models = Object.entries(isRecord(saved.models) ? saved.models : {}).flatMap(
    ([id, pick]): Array<[string, PickedModel]> =>
      isRecord(pick)
        ? [
            [
              id,
              {
                ...(typeof pick.model === 'string' && pick.model !== ''
                  ? { model: pick.model }
                  : {}),
                options: optionsOf(pick.options),
              },
            ],
          ]
        : [],
  );
  const harnesses = Object.entries(isRecord(saved.harnesses) ? saved.harnesses : {}).flatMap(
    ([id, pick]): Array<[string, PickedHarness]> =>
      isRecord(pick) && typeof pick.harnessId === 'string' && typeof pick.overDefault === 'string'
        ? [[id, { harnessId: pick.harnessId, overDefault: pick.overDefault }]]
        : [],
  );
  return {
    ...current,
    models: Object.fromEntries(models),
    harnesses: Object.fromEntries(harnesses),
  };
}

export const useNewSessionPicksStore = create<NewSessionPicksState>()(
  persist(
    (set) => ({
      models: {},
      harnesses: {},
      pickModel(harnessId, { model, options }) {
        set((state) => ({
          models: { ...state.models, [harnessId]: { model, options: optionsOf(options) } },
        }));
      },
      pickDialogModel(harnessId, model) {
        set((state) => ({
          models: {
            ...state.models,
            [harnessId]: {
              ...(model === undefined ? {} : { model }),
              options: state.models[harnessId]?.options ?? [],
            },
          },
        }));
      },
      pickHarness(workspaceId, harnessId, overDefault) {
        set((state) => ({
          harnesses: { ...state.harnesses, [workspaceId]: { harnessId, overDefault } },
        }));
      },
    }),
    {
      name: NEW_SESSION_PICKS_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ models, harnesses }): Picks => ({ models, harnesses }),
      merge: mergeNewSessionPicks,
    },
  ),
);

// Another window's pick is read as it lands, so no window writes an older one over it.
globalThis.window?.addEventListener?.('storage', (event) => {
  if (event.key === NEW_SESSION_PICKS_STORAGE_KEY) void useNewSessionPicksStore.persist.rehydrate();
});

/** The harness a new session starts on: the one last picked here, else the workspace's default. */
export function newSessionHarnessId(
  workspace: { readonly id: string; readonly defaultHarnessId: string },
  selectable: ReadonlyArray<{ readonly id: string }>,
): string {
  const picked = useNewSessionPicksStore.getState().harnesses[workspace.id];
  return picked !== undefined &&
    picked.overDefault === workspace.defaultHarnessId &&
    selectable.some((harness) => harness.id === picked.harnessId)
    ? picked.harnessId
    : workspace.defaultHarnessId;
}
