import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { mcpDialogClosed, openMcpDialog } from '../domain/mcpConnections';
import { CLOSE } from '../domain/pluginMessages';
import { useHeldEscape } from './useHeldEscape';
import './DetailDrawer.css';

/** The longest line the head holds; a longer one is whole at the body's top instead. */
const LINE_SHOWN = 110;

/**
 * One thing in full, in a drawer at the window's right (the whole window where it is narrow), over
 * the list it came from: its tile, its name and one line, how it stands and its main action, then
 * `children`.
 *
 * It is a native modal dialog, so the page under it is out of reach, Tab stays in it, and a dialog
 * opened over it is above it. Escape, its button and a press beside it ask to close it
 * (`onClose`): whoever opened it takes it out of the page, and the keyboard goes back to what
 * opened it. Where it is in the address is the page's own (`PluginsPage`'s routes), so a link opens
 * it. A Radix overlay inside it needs the dialog as its `container`.
 */
export function DetailDrawer({
  tile,
  title,
  line,
  state,
  actions,
  onEscape,
  busy = false,
  onClose,
  children,
}: {
  tile: ReactNode;
  title: string;
  line?: string;
  /** How it stands, as `StateDot`. */
  state?: ReactNode;
  actions?: ReactNode;
  /** What Escape answers in place of closing it: a question open in it, wherever the keyboard is. */
  onEscape?: () => void;
  /** Something in it has still to say how it ended: until then nothing closes it, or answers in it. */
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const said = line === undefined || line === '' ? null : line;
  const isLong = said !== null && said.length > LINE_SHOWN;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useHeldEscape(busy);
  // Closed in a layout effect's cleanup, while it is still in the page, so it hands the keyboard
  // back to what opened it (as the MCP dialog does).
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element) return openMcpDialog(element, heading.current);
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape, which the dialog hears itself, is the keyboard's way to close it.
    <dialog
      ref={dialog}
      className="detail-drawer"
      aria-labelledby={id}
      onCancel={(event) => {
        // One of a dialog inside it is that dialog's.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        event.stopPropagation();
        if (!busy) (onEscape ?? onClose)();
      }}
      onClose={(event) => {
        if (event.target !== event.currentTarget || !mcpDialogClosed(event.currentTarget)) return;
        // Closed by the browser all the same (a phone's back gesture, twice).
        if (busy) event.currentTarget.showModal();
        else onClose();
      }}
      onClick={(event) => {
        // What is in it covers all of it, so only a press beside it is on the dialog itself.
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div className="detail-drawer-panel">
        <button
          type="button"
          className="detail-drawer-close"
          aria-label={CLOSE}
          disabled={busy}
          onClick={onClose}
        >
          <X size={16} aria-hidden="true" />
        </button>
        <header className="detail-drawer-head">
          {tile}
          <div className="detail-drawer-text">
            <h2 ref={heading} id={id} tabIndex={-1} className="detail-drawer-title">
              {title}
            </h2>
            {said !== null && !isLong && <p className="detail-drawer-line">{said}</p>}
            {state}
          </div>
          {actions !== undefined && <div className="detail-drawer-actions">{actions}</div>}
        </header>
        <div className="detail-drawer-body">
          {isLong && <p className="detail-drawer-about">{said}</p>}
          {children}
        </div>
      </div>
    </dialog>
  );
}

/** A part of a drawer: a small heading, then what it holds. */
export function DrawerSection({
  title,
  count,
  note,
  children,
}: {
  title: string;
  count?: number;
  /** A line under the heading. */
  note?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="detail-drawer-section" aria-labelledby={id}>
      <h3 id={id} className="detail-drawer-subtitle">
        {title}
        {count !== undefined && <span className="item-group-count">{count}</span>}
      </h3>
      {note !== undefined && <p className="detail-drawer-note">{note}</p>}
      {children}
    </section>
  );
}
