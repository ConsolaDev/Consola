/**
 * The picker's small pictures, drawn here as SVG so the view loads no icon library: a provider's
 * mark, and the glyphs of its controls (a star, a check, chevrons, a magnifier, a fast speed's
 * bolt and a steady one's ring, Ultracode's workflow, the access modes' lock, pen and shields, a
 * link's arrow out). Every one is decorative:
 * what it means is said in words beside it or in its control's label.
 */
import type { ProviderDriverKind, RuntimeMode } from '@consola/conversation';
import { getProviderClient } from '@consola/conversation-client/provider-clients';
import { useThemeContext } from '@radix-ui/themes';
import type { ReactNode } from 'react';

/** OpenAI's mark (Simple Icons, CC0), as the desktop draws Codex's harness. */
const OPENAI_MARK =
  'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z';

/** Antigravity's arch, as the desktop draws its harness. */
const ANTIGRAVITY_MARK =
  'M12 2.5C9.7 2.5 8.2 4.1 6.7 7.6L2.4 18.6C1.8 20.1 2.9 21.5 4.4 21.5C5.6 21.5 6.4 20.8 7 19.3L9.1 14.3C9.9 12.4 10.8 11.4 12 11.4C13.2 11.4 14.1 12.4 14.9 14.3L17 19.3C17.6 20.8 18.4 21.5 19.6 21.5C21.1 21.5 22.2 20.1 21.6 18.6L17.3 7.6C15.8 4.1 14.3 2.5 12 2.5Z';

function Svg({
  children,
  className,
  viewBox = '0 0 24 24',
  stroke = false,
}: {
  readonly children: ReactNode;
  readonly className?: string | undefined;
  readonly viewBox?: string;
  readonly stroke?: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill={stroke ? 'none' : 'currentColor'}
      focusable="false"
      stroke={stroke ? 'currentColor' : 'none'}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={stroke ? 2 : undefined}
      viewBox={viewBox}
    >
      {children}
    </svg>
  );
}

/**
 * A provider's mark: Claude's asterisk, OpenAI's for Codex and Antigravity's arch (the desktop's
 * harness marks), any other harness's own icon from its browser side (`client`), else the first
 * letter of its name.
 */
export function ProviderMark({
  driver,
  name,
  className,
}: {
  readonly driver: ProviderDriverKind;
  readonly name: string;
  readonly className?: string | undefined;
}) {
  const dark = useThemeContext().appearance === 'dark';
  const classes = `cui-provider-mark${className === undefined ? '' : ` ${className}`}`;
  if (driver === 'claudeAgent') {
    return (
      <span className={classes} data-driver={driver}>
        <Svg stroke viewBox="4 4 16 16">
          <path d="M12 5.5v13M6.4 8.75l11.2 6.5M6.4 15.25l11.2-6.5" />
        </Svg>
      </span>
    );
  }
  if (driver === 'codex') {
    return (
      <span className={classes} data-driver={driver}>
        <Svg>
          <path d={OPENAI_MARK} />
        </Svg>
      </span>
    );
  }
  if (driver === 'antigravity') {
    return (
      <span className={classes} data-driver={driver}>
        <Svg>
          <path d={ANTIGRAVITY_MARK} />
        </Svg>
      </span>
    );
  }
  const icon = getProviderClient(driver)?.icon;
  if (icon !== undefined) {
    const fill = dark ? icon.fill.dark : icon.fill.light;
    return (
      <span className={classes} data-driver={driver}>
        <svg aria-hidden="true" focusable="false" viewBox={icon.viewBox}>
          {icon.paths.map((path) => (
            <path
              d={path.d}
              fill={path.fill === undefined ? fill : dark ? path.fill.dark : path.fill.light}
              fillRule={path.fillRule}
              key={path.d}
            />
          ))}
        </svg>
      </span>
    );
  }
  return (
    <span className={`${classes} cui-provider-initial`} data-driver={driver}>
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}

export const StarGlyph = ({ filled = false }: { readonly filled?: boolean }) => (
  <Svg className="cui-glyph" stroke>
    <path
      d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z"
      fill={filled ? 'currentColor' : 'none'}
    />
  </Svg>
);

export const CheckGlyph = () => (
  <Svg className="cui-glyph" stroke>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </Svg>
);

export const ChevronGlyph = () => (
  <Svg className="cui-glyph cui-glyph-chevron" stroke>
    <path d="M7 10l5 5 5-5" />
  </Svg>
);

/** Points up: what it opens, opens above it. */
export const ChevronUpGlyph = () => (
  <Svg className="cui-glyph cui-glyph-chevron" stroke>
    <path d="M7 14l5-5 5 5" />
  </Svg>
);

export const SearchGlyph = () => (
  <Svg className="cui-glyph" stroke>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5" />
  </Svg>
);

const BOLT = 'M13.5 2.5L4.5 13.5h6.5l-1 8 9-11h-6.5z';

/**
 * A bolt, filled, for a fast speed, as t3 draws Fast; Ultrafast adds an outlined echo behind it,
 * as t3's does.
 */
export function BoltGlyph({ ultra = false }: { readonly ultra?: boolean }) {
  if (!ultra) {
    return (
      <Svg className="cui-glyph cui-glyph-bolt">
        <path d={BOLT} />
      </Svg>
    );
  }
  return (
    <Svg className="cui-glyph cui-glyph-bolt cui-glyph-bolt-ultra" viewBox="0 0 28 24">
      <path d={BOLT} fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth={1.6} />
      <path d={BOLT} transform="translate(5 0)" />
    </Svg>
  );
}

/** A plain ring, for a speed that is not a fast one (Standard, or a tier such as Flex). */
export const SteadyGlyph = () => (
  <Svg className="cui-glyph cui-glyph-steady" stroke>
    <circle cx="12" cy="12" r="7" />
  </Svg>
);

/** A speed's glyph: a bolt for Fast, a bolt and its echo for Ultrafast, else a ring. */
export const SpeedGlyph = ({ bolt }: { readonly bolt: 'fast' | 'ultrafast' | null }) =>
  bolt === null ? <SteadyGlyph /> : <BoltGlyph ultra={bolt === 'ultrafast'} />;

/** An arrow up and out, after a link that opens apart from the page. */
export const ExternalGlyph = () => (
  <Svg className="cui-glyph cui-glyph-external" stroke>
    <path d="M8 16L16 8M9.5 8H16v6.5" />
  </Svg>
);

/** Two steps joined, for Ultracode, which runs a turn as a workflow (t3 draws a workflow icon). */
export const WorkflowGlyph = () => (
  <Svg className="cui-glyph cui-glyph-workflow" stroke>
    <rect height="8" rx="1.5" width="8" x="3" y="3" />
    <rect height="8" rx="1.5" width="8" x="13" y="13" />
    <path d="M7 11v2.5a3.5 3.5 0 0 0 3.5 3.5H13" />
  </Svg>
);

const SHIELD = 'M12 3.5l7 2.8v5.4c0 4.4-2.9 7.6-7 8.8-4.1-1.2-7-4.4-7-8.8V6.3z';

/** Each access mode's glyph: a lock that asks, a pen for edits, a shield that checks, one open. */
export function AccessGlyph({ mode }: { readonly mode: RuntimeMode }) {
  switch (mode) {
    case 'approval-required':
      return (
        <Svg className="cui-glyph" stroke>
          <rect height="9" rx="2" width="13" x="5.5" y="10.5" />
          <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
        </Svg>
      );
    case 'auto-accept-edits':
      return (
        <Svg className="cui-glyph" stroke>
          <path d="M4.5 19.5h4l10-10-4-4-10 10z" />
          <path d="M12.5 7.5l4 4" />
        </Svg>
      );
    case 'auto':
      return (
        <Svg className="cui-glyph" stroke>
          <path d={SHIELD} />
          <path d="M9 12l2.2 2.2L15.5 10" />
        </Svg>
      );
    case 'full-access':
      return (
        <Svg className="cui-glyph" stroke>
          <path d={SHIELD} />
          <path d="M4 4l16 16" />
        </Svg>
      );
  }
}
