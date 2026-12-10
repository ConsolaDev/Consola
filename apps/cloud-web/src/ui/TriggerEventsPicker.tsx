import { Check, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  GITHUB_PR_EVENT_GROUPS,
  GITHUB_PR_EVENTS,
  gitHubPrEventSpec,
} from '../domain/factoryAutomations';
import type { GitHubPrEventId } from '../domain/factoryAutomations';
import { ServiceMark } from './serviceMarks';

type EventPreset = {
  readonly id: string;
  readonly label: string;
  readonly events: readonly GitHubPrEventId[];
};

const EVENT_PRESETS: readonly EventPreset[] = [
  {
    id: 'review',
    label: 'Ready for review',
    events: ['pull_request_opened', 'pull_request_ready', 'pull_request_reopened'],
  },
  {
    id: 'open-push',
    label: 'On open & push',
    events: ['pull_request_opened', 'pull_request_synchronized'],
  },
  {
    id: 'merge',
    label: 'On merge',
    events: ['pull_request_merged'],
  },
];

function sameEventSet(a: readonly GitHubPrEventId[], b: readonly GitHubPrEventId[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}

/**
 * Unified Linear-style trigger event row (`When [ GitHub PR ] is [ chips… ] [ + Event ]`) paired
 * with a grouped multi-select popover containing one-click presets and plain-English descriptions.
 */
export function TriggerEventsPicker({
  events,
  onToggle,
  onSetEvents,
}: {
  events: readonly GitHubPrEventId[];
  onToggle: (eventId: GitHubPrEventId) => void;
  onSetEvents: (next: readonly GitHubPrEventId[]) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && anchorRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  return (
    <div className="auto-trigger-sentence">
      <span className="auto-trigger-word">When</span>
      <span className="auto-trigger-source">
        <ServiceMark service="github" size={13} />
        <span>GitHub PR</span>
      </span>
      <span className="auto-trigger-word">is</span>

      <div className="auto-trigger-events-box" ref={anchorRef}>
        {events.map((eventId) => {
          const spec = gitHubPrEventSpec(eventId);
          const label = spec?.shortLabel ?? eventId;
          return (
            <span key={eventId} className="auto-trigger-chip" title={spec?.description}>
              <span>{label}</span>
              <button
                type="button"
                className="auto-trigger-chip-remove"
                aria-label={`Remove ${label} event`}
                onClick={() => onToggle(eventId)}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          );
        })}

        {events.length === 0 && <span className="auto-trigger-empty">Choose events…</span>}

        <button
          type="button"
          className="auto-trigger-add"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <Plus size={12} aria-hidden="true" />
          <span>{events.length === 0 ? 'Select events' : 'Event'}</span>
        </button>

        {menuOpen && (
          <div className="auto-trigger-menu">
            <div className="auto-trigger-presets">
              {EVENT_PRESETS.map((preset) => {
                const active = sameEventSet(events, preset.events);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className="auto-trigger-preset"
                    aria-pressed={active}
                    onClick={() => {
                      onSetEvents(preset.events);
                      setMenuOpen(false);
                    }}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="auto-trigger-groups">
              {GITHUB_PR_EVENT_GROUPS.map((group) => {
                const groupEvents = GITHUB_PR_EVENTS.filter((event) => event.group === group.id);
                return (
                  <div key={group.id} className="auto-trigger-group">
                    <span className="auto-trigger-group-label">{group.label}</span>
                    {groupEvents.map((event) => {
                      const selected = events.includes(event.id);
                      return (
                        <button
                          key={event.id}
                          type="button"
                          className="auto-trigger-option"
                          aria-pressed={selected}
                          onClick={() => onToggle(event.id)}
                        >
                          <span className="auto-trigger-option-check" aria-hidden="true">
                            {selected && <Check size={11} />}
                          </span>
                          <span className="auto-trigger-option-copy">
                            <span className="auto-trigger-option-name">{event.shortLabel}</span>
                            <span className="auto-trigger-option-desc">{event.description}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
