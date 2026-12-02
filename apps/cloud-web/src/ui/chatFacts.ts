import {
  currentLevel,
  currentSpeed,
  modelModesOf,
  RUNTIME_MODE_WORDS,
  thinkingLevelsOf,
} from '@consola/conversation-ui';
import type { ChatFacts, HostModel } from '../domain/runFacts';
import type { SessionChatView } from '../services/sessionChat';

/*
 * How a run ran, as its chat tells the run's page: what its thread says, and, while its host is
 * there, the model's name, level and speed as the host lists them, read as the composer's model
 * picker reads them. Part of the chat's own chunk, since those words are conversation-ui's.
 */

/** What of the chat's view they are read from. */
type Read = Pick<SessionChatView, 'facts' | 'provider' | 'threadModel' | 'runtimeMode' | 'record'>;

/** The thread's model as its host lists it; null while either is not known. */
function hostModelOf({ provider, threadModel }: Read): HostModel | null {
  const listed = provider?.models.find((model) => model.slug === threadModel?.model);
  if (!listed || !threadModel) return null;
  const levels = thinkingLevelsOf(listed, threadModel);
  const level = levels === null ? undefined : currentLevel(levels);
  const modes = modelModesOf(listed, threadModel);
  const speed = modes?.speed ? currentSpeed(modes.speed) : undefined;
  return {
    slug: listed.slug,
    name: listed.name,
    effort:
      levels === null || level === undefined
        ? null
        : {
            label: level.label,
            chosen: threadModel.options?.some((option) => option.id === levels.id) ?? false,
          },
    speed: speed?.label ?? null,
    ultracode: modes?.ultracode?.on ?? false,
  };
}

export function chatFactsOf(view: Read): ChatFacts {
  const { facts, provider, record, runtimeMode } = view;
  return {
    thread: facts,
    version: provider?.version ?? null,
    model: hostModelOf(view),
    access: runtimeMode === null ? null : RUNTIME_MODE_WORDS[runtimeMode],
    lost: facts === null && record?.tone === 'problem',
  };
}
