/**
 * The model a conversation runs on, said and not offered: what an app puts in the composer's
 * bottom row where the person may not pick (a factory's agent run, whose agents run on the models
 * their files set), with where it is set beside it.
 */
import type { ModelSelection } from '@consola/conversation';

import { ProviderMark } from './marks.tsx';
import { rowOf, shortNameOf } from './models.ts';
import type { ModelPickerProvider } from './models.ts';

export interface ModelLabelProps {
  /** The providers the host lists (the thread's own is enough): its mark and the model's name. */
  readonly providers: readonly ModelPickerProvider[];
  /** The model the thread runs on. */
  readonly selection: Pick<ModelSelection, 'instanceId' | 'model'>;
  /** Where the model is set, after the name ("set in agents/orchestrator/agent.md"). */
  readonly note?: string | undefined;
  /** A longer word on it, for the pointer's hover and a screen reader. */
  readonly description?: string | undefined;
}

export function ModelLabel({ providers, selection, note, description }: ModelLabelProps) {
  const row = rowOf(providers, selection);
  const provider =
    row?.provider ?? providers.find((each) => each.instanceId === selection.instanceId);
  const name = row === null ? selection.model : shortNameOf(row.model, row.provider.driver);
  return (
    <span className="cui-model-label" title={description}>
      {provider === undefined ? null : (
        <ProviderMark
          driver={provider.driver}
          name={provider.displayName ?? String(provider.driver)}
        />
      )}
      <span className="cui-model-label-name">{name}</span>
      {note === undefined ? null : <span className="cui-model-label-note">{`· ${note}`}</span>}
      {description === undefined ? null : (
        <span className="cui-visually-hidden">{`. ${description}`}</span>
      )}
    </span>
  );
}
