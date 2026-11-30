import type { ServerProvider } from '../serverProvider.ts';

export function exhaustedUsageWindow(
  provider: ServerProvider | undefined,
  now: number,
  model?: string,
) {
  const windows = provider?.usageLimits?.windows ?? [];
  const exhausted = windows.filter(
    (usageWindow) =>
      (usageWindow.usedPercent ?? 0) >= 100 &&
      (model === undefined ||
        usageWindow.modelIds === undefined ||
        usageWindow.modelIds.includes(model)) &&
      (model === undefined ||
        usageWindow.providerIds === undefined ||
        usageWindow.providerIds.includes(model.split('/')[0] ?? '')) &&
      (!usageWindow.resetsAt ||
        !Number.isFinite(Date.parse(usageWindow.resetsAt)) ||
        Date.parse(usageWindow.resetsAt) > now),
  );
  if (model === undefined) return exhausted[0];
  switch (provider?.driver) {
    case 'cursor': {
      const api = exhausted.find((usageWindow) => usageWindow.id === 'apiPercentUsed');
      const auto = exhausted.find((usageWindow) => usageWindow.id === 'autoPercentUsed');
      return /^(auto|default|grok|composer)/.test(model) ? auto && api : api;
    }
    case 'codex': {
      // Seat-based plans spend credits only past their plan windows, so the credit cap blocks only plans without them.
      const hasPlanWindows = windows.some(
        (usageWindow) => usageWindow.id === 'primary' || usageWindow.id === 'secondary',
      );
      return exhausted.find((usageWindow) => usageWindow.id !== 'individual' || !hasPlanWindows);
    }
    case 'opencode':
      return exhausted.find(
        (usageWindow) => !usageWindow.id.startsWith('go_') || model.startsWith('opencode-go/'),
      );
    default:
      return exhausted[0];
  }
}
