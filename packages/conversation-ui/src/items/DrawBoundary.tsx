import { Component } from 'react';
import type { ReactNode } from 'react';

import { Preformatted } from './parts.tsx';

/** What stands over a text that is shown as it was written. */
export const PLAIN_TEXT_NOTE =
  'This has too much formatting or nesting to draw, so it is shown as plain text.';

/** A text as it was written: one that is not drawn with its formatting. */
export function PlainText({ text }: { readonly text: string }) {
  return (
    <div className="cui-msg-plain">
      <div className="cui-item-detail">{PLAIN_TEXT_NOTE}</div>
      <Preformatted text={text} />
    </div>
  );
}

interface DrawBoundaryProps {
  /** What is drawn: something else is tried afresh. */
  readonly of: unknown;
  readonly fallback: ReactNode;
  readonly children: ReactNode;
}

interface DrawBoundaryState {
  readonly failed: boolean;
  readonly of: unknown;
}

/** What cannot be drawn is its fallback, and nothing around it goes. */
export class DrawBoundary extends Component<DrawBoundaryProps, DrawBoundaryState> {
  override state: DrawBoundaryState = { failed: false, of: this.props.of };

  static getDerivedStateFromError(): Partial<DrawBoundaryState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: DrawBoundaryProps,
    state: DrawBoundaryState,
  ): DrawBoundaryState | null {
    return props.of === state.of ? null : { failed: false, of: props.of };
  }

  override render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
