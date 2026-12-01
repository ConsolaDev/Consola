/**
 * The model picker's fixtures: Claude's instance as a host lists it (its models, Opus and Sonnet
 * with thinking levels, Opus with Fast mode and Ultracode too, Haiku with none, an older Opus),
 * the thread's selection on it, and Codex's instance for a test that offers a second provider.
 * The unit and browser tests and the dev page draw them.
 */
import { ProviderDriverKind, ProviderInstanceId } from '@consola/conversation';
import type { ModelSelection } from '@consola/conversation';

import type { ModelPickerModel, ModelPickerProvider } from '../modelPicker/models.ts';

/** Claude's thinking levels, as its harness lists them (`ClaudeModelCatalog`). */
const claudeEffort = (levels: readonly string[]) => ({
  optionDescriptors: [
    {
      id: 'effort',
      label: 'Reasoning',
      type: 'select' as const,
      options: [
        { id: 'default', label: 'Default', isDefault: true },
        ...levels.map((id) => ({
          id,
          label: { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra High' }[id] ?? id,
        })),
      ],
    },
  ],
});

/**
 * Claude's Opus as its catalog lists it: its levels, then Ultracode (`withUltracodeToggle` puts it
 * after the levels) and Fast mode, both toggles.
 */
const claudeOpus = () => ({
  optionDescriptors: [
    ...claudeEffort(['low', 'medium', 'high', 'xhigh']).optionDescriptors,
    { id: 'ultracode', label: 'Ultracode', type: 'boolean' as const },
    { id: 'fastMode', label: 'Fast Mode', type: 'boolean' as const },
  ],
});

export const CLAUDE_INSTANCE = ProviderInstanceId.make('claude');
export const CODEX_INSTANCE = ProviderInstanceId.make('codex');

export const OPUS: ModelPickerModel = {
  slug: 'claude-opus-5-5',
  name: 'Claude Opus 5.5',
  capabilities: claudeOpus(),
};
export const SONNET: ModelPickerModel = {
  slug: 'claude-sonnet-5-5',
  name: 'Claude Sonnet 5.5',
  capabilities: claudeEffort(['low', 'medium', 'high']),
};
export const HAIKU: ModelPickerModel = {
  slug: 'claude-haiku-5-5',
  name: 'Claude Haiku 5.5',
  capabilities: null,
};
export const OLD_OPUS: ModelPickerModel = {
  slug: 'claude-opus-4-5',
  name: 'Claude Opus 4.5',
  isLegacy: true,
  capabilities: claudeEffort(['low', 'medium', 'high']),
};

export const CLAUDE: ModelPickerProvider = {
  instanceId: CLAUDE_INSTANCE,
  driver: ProviderDriverKind.make('claudeAgent'),
  displayName: 'Claude',
  models: [OPUS, SONNET, HAIKU, OLD_OPUS],
};

export const CODEX: ModelPickerProvider = {
  instanceId: CODEX_INSTANCE,
  driver: ProviderDriverKind.make('codex'),
  displayName: 'Codex',
  models: [{ slug: 'gpt-6-astra', name: 'GPT-6 Astra', capabilities: null }],
};

/** The thread runs on Opus at a high level. */
export const OPUS_HIGH: ModelSelection = {
  instanceId: CLAUDE_INSTANCE,
  model: OPUS.slug,
  options: [{ id: 'effort', value: 'high' }],
};
