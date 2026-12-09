import {
  Bot,
  Bug,
  Check,
  Copy,
  FileText,
  GitPullRequest,
  Hammer,
  LayoutTemplate,
  ListChecks,
  MessagesSquare,
  Plus,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Workflow,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, Ref } from 'react';
import { factoryHue } from '../domain/factoryNav';
import { COPY_REFUSED } from '../domain/factoryOnboardingMessages';
import { copyText } from '../services/clipboard';

/*
 * The pieces New factory's onboarding draws on several steps: a step's heading, a choice drawn as
 * a card, the check that draws itself, a copy button, and the icon each template wears.
 */

/** Each template's icon by its id; one this build does not know wears the template icon. */
const TEMPLATE_ICONS: Record<string, LucideIcon> = {
  scratch: Plus,
  described: Sparkles,
  'code-review-team': GitPullRequest,
  'codebase-qa': MessagesSquare,
  'bug-fixer': Bug,
};

/** An agent's icon by its kind. */
const AGENT_ICONS: Record<string, LucideIcon> = {
  ORCHESTRATOR: Workflow,
  TRIAGE: ListChecks,
  SPEC: FileText,
  IMPLEMENT: Hammer,
  REVIEW: ScanSearch,
  VERIFY: ShieldCheck,
  CUSTOM: Bot,
};

/** A template's tile: its icon on a square its id colours, as a factory's tile is coloured. */
export function TemplateTile({ id, size = 32 }: { id: string; size?: number }) {
  const Icon = TEMPLATE_ICONS[id] ?? LayoutTemplate;
  const style: CSSProperties & { '--factory-tile-size': string } = {
    '--factory-tile-size': `${size}px`,
  };
  return (
    <span
      className="factory-tile fo-template-tile"
      data-hue={id === 'described' ? undefined : factoryHue(id)}
      data-quiet={id === 'described' ? '' : undefined}
      style={style}
      aria-hidden="true"
    >
      <Icon size={Math.round(size * 0.5)} strokeWidth={2} />
    </span>
  );
}

export function AgentIcon({ agentType, size = 14 }: { agentType: string; size?: number }) {
  const Icon = AGENT_ICONS[agentType] ?? Bot;
  return <Icon size={size} aria-hidden="true" />;
}

/** A step's title over its lede. The title names the dialog while the step shows. */
export function StepHeading({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <>
      <h2 id={id} className="fo-title">
        {title}
      </h2>
      <p className="fo-lede">{children}</p>
    </>
  );
}

/**
 * Choices whose cards hold controls once chosen: a fieldset, which may hold them, where a
 * radiogroup may hold radios alone, under its question.
 */
export function ChoiceGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset className="fo-choices">
      <legend className="fo-group-label">{label}</legend>
      {children}
    </fieldset>
  );
}

/**
 * A choice drawn as a card, its radio unseen and still what the keyboard and a screen reader
 * work: an icon tile, a name with a badge, a line of detail, and the radio's mark. Chosen, the
 * card opens on what the choice asks for (`children`), so its action sits in the card, not beside
 * the dialog's own; `flush` draws that edge to edge, for a section with insets of its own.
 */
export function ChoiceCard({
  name,
  group,
  checked,
  disabled = false,
  icon,
  title,
  detail,
  badge,
  aside,
  onChoose,
  inputRef,
  flush = false,
  children,
}: {
  name: string;
  group: string;
  checked: boolean;
  disabled?: boolean;
  icon: ReactNode;
  title: string;
  detail: ReactNode;
  badge?: string;
  aside?: ReactNode;
  onChoose: () => void;
  inputRef?: Ref<HTMLInputElement>;
  flush?: boolean;
  children?: ReactNode;
}) {
  // A card chosen after the step showed opens below what may be in view: it scrolls into view.
  const body = useRef<HTMLDivElement>(null);
  const wasChecked = useRef(checked);
  useEffect(() => {
    if (checked && !wasChecked.current) body.current?.scrollIntoView({ block: 'nearest' });
    wasChecked.current = checked;
  }, [checked]);

  return (
    <div
      className="fo-choice"
      data-checked={checked ? '' : undefined}
      data-disabled={disabled ? '' : undefined}
    >
      <label className="fo-choice-row">
        <input
          ref={inputRef}
          type="radio"
          className="fo-choice-input"
          name={group}
          value={name}
          checked={checked}
          disabled={disabled}
          onChange={onChoose}
        />
        <span className="fo-choice-icon">{icon}</span>
        <span className="fo-choice-copy">
          <span className="fo-choice-name">
            {title}
            {badge && <span className="fo-badge">{badge}</span>}
          </span>
          <span className="fo-choice-detail">{detail}</span>
        </span>
        {aside ?? <span className="fo-choice-mark" aria-hidden="true" />}
      </label>
      {checked && children !== undefined && (
        <div ref={body} className="fo-choice-body" data-flush={flush ? '' : undefined}>
          {children}
        </div>
      )}
    </div>
  );
}

/** A check in a circle that draws itself once, as Connections' does. */
export function DrawnCheck({ size = 16, delay = 0 }: { size?: number; delay?: number }) {
  const style: CSSProperties & { '--fo-delay': string } = { '--fo-delay': `${delay}ms` };
  return (
    <svg
      className="fo-check"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      style={style}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.75" pathLength={1} />
      <path d="M5.2 8.3 7.1 10.2 10.9 6" pathLength={1} />
    </svg>
  );
}

/** How long a copy's check stays before the button offers to copy again. */
const COPIED_MS = 1800;

/**
 * Copies `text` on a press; its icon turns to a check, `copiedWords` is said, and a browser that
 * refuses is said instead.
 */
export function CopyButton({
  text,
  label,
  copiedWords,
}: {
  text: string;
  label: string;
  copiedWords: string;
}) {
  const [outcome, setOutcome] = useState<'copied' | 'refused' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    const copied = await copyText(text);
    setOutcome(copied ? 'copied' : 'refused');
    clearTimeout(timer.current);
    if (copied) timer.current = setTimeout(() => setOutcome(null), COPIED_MS);
  }

  return (
    <div className="fo-copy">
      <button type="button" className="button" onClick={() => void copy()}>
        {outcome === 'copied' ? (
          <Check size={14} aria-hidden="true" className="fo-copied-icon" />
        ) : (
          <Copy size={14} aria-hidden="true" />
        )}
        {label}
      </button>
      <span className="fo-quiet" role="status">
        {outcome === 'copied' ? copiedWords : outcome === 'refused' ? COPY_REFUSED : ''}
      </span>
    </div>
  );
}
