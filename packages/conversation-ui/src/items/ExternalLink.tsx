import { useLinkClick } from '../links/linkClick.ts';
import { WithLinkMenu } from '../links/linkMenu.tsx';
import { webAddress } from '../markdown/imagePolicy.ts';
import { linkHostHint } from '../markdown/linkHost.ts';

/**
 * An address an agent or a page named, as a link that says where it goes: only an address
 * written out in full (`webAddress`) is a link, and its host follows unless the text is an
 * address on that host (`linkHostHint`). The app may take a click on it (`onOpenLink`), and give it
 * a menu (`linkMenu`).
 */
export function ExternalLink({
  href,
  children,
}: {
  readonly href: string;
  readonly children: string;
}) {
  const onClick = useLinkClick(href);
  if (webAddress(href) === null) return <span>{children}</span>;
  const hint = linkHostHint(children, href);
  return (
    <WithLinkMenu href={href}>
      <a
        className="cui-link"
        href={href}
        onClick={onClick}
        rel="noopener noreferrer"
        target="_blank"
        title={href}
      >
        {children}
        {hint === null ? null : <span className="cui-link-host">{hint}</span>}
      </a>
    </WithLinkMenu>
  );
}
