import type { ModelSelection } from '@consola/conversation';
import {
  getModelSelectionBooleanOptionValue,
  getModelSelectionStringOptionValue,
} from '@consola/harness-core/shared/model';

export function getCodexServiceTierOptionValue(
  modelSelection: ModelSelection | null | undefined,
): string | undefined {
  return (
    getModelSelectionStringOptionValue(modelSelection, 'serviceTier') ??
    (getModelSelectionBooleanOptionValue(modelSelection, 'fastMode') === true ? 'fast' : undefined)
  );
}
