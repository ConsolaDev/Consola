/**
 * A block of code as t3's chat draws one: a frame with its language or file at the top left, and
 * a wrap switch and a copy button at the top right. Not wrapped, it scrolls sideways. The copy
 * button copies the code exactly.
 */
import { useState } from 'react';

import { CopyAction, IconAction } from '../copy/IconAction.tsx';
import { WrapIcon } from '../copy/icons.tsx';
import { CodeTokens } from './CodeTokens.tsx';
import { languageOfPath } from './languages.ts';

/**
 * Characters that draw nothing, or turn the text around them: what is drawn is then not what is
 * copied. Control characters, zero-width ones, text-direction marks and tags. An emoji's own
 * joiner is not one.
 */
const HIDDEN =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/u;

export interface CodeBlockProps {
  /** The code, drawn and copied exactly as it is. */
  readonly code: string;
  /** Its language as it was written (`ts`), or the file's when there is none. */
  readonly language?: string | null | undefined;
  /** The file it is from, shown in the language's place. */
  readonly title?: string | null | undefined;
  /** Whether long lines wrap at first, as t3's do. */
  readonly wrapped?: boolean | undefined;
}

export function CodeBlock({
  code,
  language,
  title,
  wrapped: wrappedAtFirst = true,
}: CodeBlockProps) {
  const [wrapped, setWrapped] = useState(wrappedAtFirst);
  return (
    <div className="cui-code-block" data-wrapped={wrapped} dir="ltr">
      <div className="cui-code-header">
        <span className="cui-code-title" data-file={title != null || undefined}>
          {title ?? language ?? 'text'}
        </span>
        {HIDDEN.test(code) ? (
          <span className="cui-code-hidden">Holds hidden characters</span>
        ) : null}
        <span className="cui-code-actions">
          <IconAction
            label="Wrap lines"
            onPress={() => setWrapped(!wrapped)}
            pressed={wrapped}
            tooltip={wrapped ? 'Do not wrap lines' : undefined}
          >
            <WrapIcon />
          </IconAction>
          <CopyAction label="Copy code" text={() => code} />
        </span>
      </div>
      <pre className="cui-code-pre">
        <code>
          <CodeTokens
            code={code}
            language={language ?? (title == null ? null : languageOfPath(title))}
          />
        </code>
      </pre>
    </div>
  );
}
