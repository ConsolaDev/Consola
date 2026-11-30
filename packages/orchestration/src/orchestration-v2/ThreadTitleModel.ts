import type {
  ModelSelection,
  OrchestrationV2AppThread,
  ProviderDriverKind,
} from '@consola/conversation';
import {
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
} from '@consola/harness-core';
import * as Context from 'effect/Context';

/** What title generation knows of a thread when it asks for the thread's own title model. */
export interface ThreadTitleModelInput {
  readonly thread: OrchestrationV2AppThread;
  /**
   * The driver of the thread's provider instance (`thread.providerInstanceId`): the instance's
   * `driver` in the settings, else the kind its id names (a default instance's).
   */
  readonly driver: ProviderDriverKind;
  /** t3's title model for the thread: its project's (`projectSettingsOverrides`), else the server's. */
  readonly configured: ModelSelection;
}

/**
 * Where a thread's title is generated, which title generation (`ThreadTitleRegenerationService`)
 * asks before it takes its project's title model or the server's
 * (`textGenerationModelSelection`). t3 titles every thread of a project on one model, and keeps
 * one project per folder, so a host that runs one folder's threads on many provider instances (the
 * machine host: two sessions in a folder, on two accounts, maybe two vendors) would have one
 * thread's first message titled on another thread's instance. Such a host hands in each thread's
 * own model here.
 *
 * A thread's own model keeps to its instance: where that instance cannot title, text generation
 * may try the instance's other models, never another instance (`TextGeneration`'s
 * `instanceOnly`), and otherwise fails, so the thread keeps the title its first message seeded.
 * `undefined` leaves the thread to its project's model and the server's, as t3 has it.
 */
export interface ThreadTitleModelShape {
  readonly forThread: (input: ThreadTitleModelInput) => ModelSelection | undefined;
}

/** No thread has a title model of its own: every thread titles as t3 has it. */
export const NO_THREAD_TITLE_MODEL: ThreadTitleModelShape = {
  forThread: () => undefined,
};

/**
 * Every thread titles on its own provider instance: on the configured title model when that is on
 * the thread's instance (a choice made for it), else on the model t3 picks for the driver's text
 * generation (its per-driver text model, else the driver's default model).
 */
export const ON_THREAD_INSTANCE: ThreadTitleModelShape = {
  forThread: ({ thread, driver, configured }) =>
    configured.instanceId === thread.providerInstanceId
      ? configured
      : {
          instanceId: thread.providerInstanceId,
          model:
            DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[driver] ??
            DEFAULT_MODEL_BY_PROVIDER[driver] ??
            'default',
        },
};

export class ThreadTitleModel extends Context.Reference<ThreadTitleModelShape>(
  '@consola/orchestration/orchestration-v2/ThreadTitleModel',
  { defaultValue: () => NO_THREAD_TITLE_MODEL },
) {}
