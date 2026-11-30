import * as Predicate from 'effect/Predicate';

export const MCP_APP_PROTOCOL_VERSION = '2026-01-26';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';
export const MCP_APP_EXTENSION_ID = 'io.modelcontextprotocol/ui';
export const MCP_APP_RESOURCE_SCHEME = 'ui://';
export const MCP_APP_OUTPUT_KEY = 't3McpApp';
/** Frame URL query parameter carrying the host's color scheme before `ui/initialize`. */
export const MCP_APP_COLOR_SCHEME_PARAM = 't3-color-scheme';

const MCP_APP_MIN_HEIGHT = 80;
export const MCP_APP_DEFAULT_HEIGHT = 320;
export const MCP_APP_MAX_HEIGHT = 2000;
export const MCP_APP_MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_DOMAINS = 32;
const MAX_DOMAIN_LENGTH = 256;
const MAX_NAME_LENGTH = 256;
const MAX_RESOURCE_URI_LENGTH = 4096;

export interface McpAppCsp {
  readonly connectDomains?: readonly string[];
  readonly resourceDomains?: readonly string[];
  readonly frameDomains?: readonly string[];
  readonly baseUriDomains?: readonly string[];
}

export interface McpAppPermissions {
  readonly camera?: Record<string, never>;
  readonly microphone?: Record<string, never>;
  readonly geolocation?: Record<string, never>;
  readonly clipboardWrite?: Record<string, never>;
}

export interface McpAppReference {
  readonly attachmentId: string;
  readonly server: string;
  readonly tool: string;
  readonly resourceUri: string;
  readonly csp?: McpAppCsp;
  readonly permissions?: McpAppPermissions;
  readonly prefersBorder?: boolean;
}

// Accept only scheme-qualified origins with optional subdomain wildcards to prevent policy widening.
const DOMAIN_PATTERN = /^(?:https?|wss?):\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/i;

function readDomains(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const domains = value
    .filter(
      (domain): domain is string =>
        typeof domain === 'string' &&
        domain.length <= MAX_DOMAIN_LENGTH &&
        DOMAIN_PATTERN.test(domain),
    )
    .slice(0, MAX_DOMAINS);
  return domains.length === 0 ? undefined : domains;
}

export function readMcpAppCsp(value: unknown): McpAppCsp | undefined {
  if (!Predicate.isObject(value)) return undefined;
  const csp: {
    connectDomains?: readonly string[];
    resourceDomains?: readonly string[];
    frameDomains?: readonly string[];
    baseUriDomains?: readonly string[];
  } = {};
  for (const key of [
    'connectDomains',
    'resourceDomains',
    'frameDomains',
    'baseUriDomains',
  ] as const) {
    const domains = readDomains(value[key]);
    if (domains !== undefined) csp[key] = domains;
  }
  return Object.keys(csp).length === 0 ? undefined : csp;
}

const PERMISSION_KEYS = ['camera', 'microphone', 'geolocation', 'clipboardWrite'] as const;

export function readMcpAppPermissions(value: unknown): McpAppPermissions | undefined {
  if (!Predicate.isObject(value)) return undefined;
  const permissions: Partial<Record<(typeof PERMISSION_KEYS)[number], Record<string, never>>> = {};
  for (const key of PERMISSION_KEYS) {
    if (Predicate.isObject(value[key])) permissions[key] = {};
  }
  return Object.keys(permissions).length === 0 ? undefined : permissions;
}

const boundedName = (value: unknown) =>
  typeof value === 'string' && value.trim() !== '' && value.length <= MAX_NAME_LENGTH
    ? value
    : undefined;

export function readMcpAppReference(value: unknown): McpAppReference | undefined {
  if (!Predicate.isObject(value)) return undefined;
  const attachmentId = boundedName(value.attachmentId);
  const server = boundedName(value.server);
  const tool = boundedName(value.tool);
  const resourceUri =
    typeof value.resourceUri === 'string' && value.resourceUri.length <= MAX_RESOURCE_URI_LENGTH
      ? value.resourceUri
      : undefined;
  if (
    attachmentId === undefined ||
    server === undefined ||
    tool === undefined ||
    resourceUri === undefined ||
    !resourceUri.startsWith(MCP_APP_RESOURCE_SCHEME)
  ) {
    return undefined;
  }
  const csp = readMcpAppCsp(value.csp);
  const permissions = readMcpAppPermissions(value.permissions);
  return {
    attachmentId,
    server,
    tool,
    resourceUri,
    ...(csp === undefined ? {} : { csp }),
    ...(permissions === undefined ? {} : { permissions }),
    ...(typeof value.prefersBorder === 'boolean' ? { prefersBorder: value.prefersBorder } : {}),
  };
}

export function mcpAppReferencesEqual(left: McpAppReference, right: McpAppReference): boolean {
  return (
    left.attachmentId === right.attachmentId &&
    left.server === right.server &&
    left.tool === right.tool &&
    left.resourceUri === right.resourceUri
  );
}

/** Reads a tool's `_meta.ui.resourceUri`, or the deprecated flat `ui/resourceUri`. */
export function mcpAppToolResourceUri(meta: unknown): string | undefined {
  if (!Predicate.isObject(meta)) return undefined;
  const uri =
    (Predicate.isObject(meta.ui) ? meta.ui.resourceUri : undefined) ?? meta['ui/resourceUri'];
  return typeof uri === 'string' &&
    uri.length <= MAX_RESOURCE_URI_LENGTH &&
    uri.startsWith(MCP_APP_RESOURCE_SCHEME)
    ? uri
    : undefined;
}

export const claudeMcpToolNamePart = (name: string) => name.replaceAll(/[^a-zA-Z0-9_-]/g, '_');

/** Claude Code's `mcp__<server>__` prefix; it also collapses and trims `_` in `claude.ai ` connector names. */
export function claudeMcpToolPrefix(server: string): string {
  const part = claudeMcpToolNamePart(server);
  return `mcp__${server.startsWith('claude.ai ') ? part.replaceAll(/_+/g, '_').replaceAll(/^_|_$/g, '') : part}__`;
}

/** Claude Code names MCP tools `mcp__<server>__<tool>`, replacing characters outside `[a-zA-Z0-9_-]`. */
export function claudeMcpToolName(server: string, tool: string): string {
  return `${claudeMcpToolPrefix(server)}${claudeMcpToolNamePart(tool)}`;
}

export function mcpAppToolCallableByApp(meta: unknown): boolean {
  const visibility =
    Predicate.isObject(meta) && Predicate.isObject(meta.ui) ? meta.ui.visibility : undefined;
  return !Array.isArray(visibility) || visibility.includes('app');
}

/** Block undeclared origins, including self, which would expose T3's API. */
export function mcpAppContentSecurityPolicy(csp: McpAppCsp | undefined): string {
  const resources = csp?.resourceDomains?.join(' ') ?? '';
  const list = (domains: readonly string[] | undefined, fallback: string) =>
    domains === undefined || domains.length === 0 ? fallback : domains.join(' ');
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resources}`.trim(),
    `style-src 'unsafe-inline' ${resources}`.trim(),
    `img-src data: blob: ${resources}`.trim(),
    `font-src data: ${resources}`.trim(),
    `media-src data: blob: ${resources}`.trim(),
    `connect-src ${list(csp?.connectDomains, "'none'")}`,
    // A blob: frame holds HTML the app already has and inherits its opaque
    // origin, sandbox and policy. Apps whose own embed can't load from an
    // opaque origin fall back to one.
    `frame-src blob: ${csp?.frameDomains?.join(' ') ?? ''}`.trim(),
    "object-src 'none'",
    `base-uri ${list(csp?.baseUriDomains, "'none'")}`,
    "form-action 'none'",
  ].join('; ');
}

const escapeAttribute = (value: string) =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

/** The route's sandbox header keeps origins opaque; the document CSP can only tighten it. */
export function injectMcpAppCsp(html: string, csp: McpAppCsp | undefined): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(
    mcpAppContentSecurityPolicy(csp),
  )}">`;
  // Insert after the doctype to preserve standards mode; the parser moves it into the head.
  const doctype = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(html);
  return doctype
    ? `${doctype[0]}${meta}${html.slice(doctype[0].length)}`
    : `<!doctype html>${meta}${html}`;
}

/**
 * Opaque origins require authenticating bridge messages by parent window.
 *
 * Every bootstrap script here is a constant: it names the colour scheme's parameter and the
 * document's message by their values (`MCP_APP_COLOR_SCHEME_PARAM`, `MCP_APP_DOCUMENT_MESSAGE`,
 * which `mcpApp.test.ts` holds equal), so no text, the app's or anyone else's, is ever written
 * into one, and the app's document only follows them.
 */
export function injectMcpAppThemeBootstrap(html: string): string {
  const script = `<script>
(() => {
  try {
    const initial = new URLSearchParams(location.search).get("t3-color-scheme");
    if (initial === "light" || initial === "dark") {
      // A meta tag, unlike an inline style, survives the app's own <html style> attribute.
      const meta = document.createElement("meta");
      meta.name = "color-scheme";
      meta.content = initial;
      document.head.append(meta);
    }
  } catch {}
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || message.jsonrpc !== "2.0") return;
    const theme = message.method === "ui/notifications/host-context-changed"
      ? message.params?.theme
      : message.id !== undefined && message.method === undefined
        ? message.result?.hostContext?.theme
        : undefined;
    if (theme === "light" || theme === "dark") {
      document.documentElement.style.colorScheme = theme;
    }
  });
})();
</script>`;
  const prefix =
    /^\uFEFF?\s*<!doctype[^>]*>\s*(?:<meta\s+http-equiv="Content-Security-Policy"[^>]*>)?/i.exec(
      html,
    );
  return prefix
    ? `${prefix[0]}${script}${html.slice(prefix[0].length)}`
    : `<!doctype html>${script}${html}`;
}

/** Opaque documents throw on cookie reads; analytics startup often expects an empty string instead. */
export function injectMcpAppCookieBootstrap(html: string): string {
  const bootstrap = `<script>(function(){try{void document.cookie;}catch(error){if(error&&error.name==="SecurityError"){Object.defineProperty(document,"cookie",{configurable:true,get:function(){return "";},set:function(){}});}}})();</script>`;
  // Preserve captured CSP ahead of executable code, including this bootstrap.
  const prefix =
    /^(?:\uFEFF?\s*<!doctype[^>]*>\s*)?(?:<meta http-equiv="Content-Security-Policy" content="[^"]*">)?/i.exec(
      html,
    )![0];
  return `${prefix}${bootstrap}${html.slice(prefix.length)}`;
}

/** The tag an MCP app's message is fenced in for the model (`withMessageSenderNote`). */
export const MCP_APP_MESSAGE_TAG = 'mcp_app_message';

/** A line that opens as one of the notes Consola (or t3) writes for the model. */
const SENDER_NOTE_LINE = /^([^\S\n]*)\[(?=(?:consola|t3 code)[^\S\n]*:)/gimu;

/**
 * Text with every `<` written `&lt;`, so inside a tag Consola wraps it in it can neither close
 * that tag nor open another. Escaping escaped text changes nothing.
 */
export const escapeMcpAppTags = (text: string): string => text.replaceAll('<', '&lt;');

/**
 * An MCP app's own words, made safe to put inside the block Consola wraps them in for the model
 * (its message, `withMessageSenderNote`; its context, `mcpAppModelContextText`): its tags escaped
 * (`escapeMcpAppTags`), so the words can neither close their block nor open another, and a line
 * that opens as one of Consola's notes (`[Consola:`, or t3's `[T3 Code:`) escaped with a
 * backslash, so it cannot pose as one. Quoting quoted words changes nothing.
 */
export function quoteMcpAppText(text: string): string {
  return escapeMcpAppTags(text).replaceAll(SENDER_NOTE_LINE, String.raw`$1\[`);
}

/** A server's or tool's name as a note names it: quoted, and unable to open a tag. */
export const mcpAppNoteName = (name: string): string => escapeMcpAppTags(JSON.stringify(name));

/**
 * What an MCP app keeps as context for the model (`ui/update-model-context`), as every provider
 * sends it, inside the tag it wraps an app's context in (`<external_mcp_app_…>`): a line naming
 * the app and saying the words are its own, not the person's, then its words, quoted
 * (`quoteMcpAppText`).
 */
export function mcpAppModelContextText(
  app: { readonly server: string; readonly tool: string },
  text: string,
): string {
  return `[Consola: the ${mcpAppNoteName(app.server)} MCP app, drawn by its ${mcpAppNoteName(app.tool)} tool, keeps the context below for you. The app wrote it, not the person.]\n${quoteMcpAppText(text)}`;
}

export const MCP_APP_DOCUMENT_MESSAGE = 't3-mcp-app-document';

/**
 * Binds the host bridge to this document rather than to the frame's window, which outlives it.
 * The document's first script hands the host a private port: the host answers only over it, and
 * acts on a message only once this document confirms it is alive. As the document leaves (its
 * `pagehide`, unless the browser keeps it to come back to), it says so over the port
 * (`{ left: true }`), so the host stops the app before another document can pass for it. The
 * script runs before any of the app's code: its `pagehide` listener is the first, on the capture
 * phase, so no listener of the app's runs before it or stops it, and it posts through the port's
 * own `postMessage` as it was then, so a later change to `MessagePort.prototype` cannot silence it.
 */
export function injectMcpAppDocumentBootstrap(html: string): string {
  const bootstrap = `<script>(function(){var host=window.parent,port=new MessageChannel(),own=port.port1,post=own.postMessage.bind(own);own.onmessage=function(event){var data=event.data;if(!data)return;if("alive" in data)post({alive:data.alive});else window.dispatchEvent(new MessageEvent("message",{data:data.message,origin:data.origin,source:host}));};window.addEventListener("pagehide",function(event){if(!event.persisted)post({left:true});},true);host.postMessage({t3:"t3-mcp-app-document"},"*",[port.port2]);})();</script>`;
  // Preserve captured CSP ahead of executable code, including this bootstrap.
  const prefix =
    /^(?:\uFEFF?\s*<!doctype[^>]*>\s*)?(?:<meta http-equiv="Content-Security-Policy" content="[^"]*">)?/i.exec(
      html,
    )![0];
  return `${prefix}${bootstrap}${html.slice(prefix.length)}`;
}

/**
 * An app's frame's sandbox: its scripts and forms run, at an opaque origin of their own. Never
 * `allow-same-origin` (the app would read the page's cookies, storage and DOM), and never top
 * navigation, popups, modals or downloads: a link or a file is asked of the host, which asks the
 * person.
 */
export const MCP_APP_FRAME_SANDBOX = 'allow-scripts allow-forms';

/** The most origins a document may name as the pages allowed to frame it. */
const MAX_FRAME_ANCESTORS = 8;

export interface McpAppDocumentResponse {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * What a server of saved app documents answers for one: desktop main's protocol (42.43, CON-211),
 * the session gateway's app origin (42.45, CON-213) and the tests' server. `html` is the document
 * as the orchestration saved it (`McpAppSnapshot`: the tool's policy already written in, first),
 * and `csp` the policy the tool declared (the app's reference, or the record's descriptor of it).
 *
 * The body puts the frame's bootstraps in front of the app's own code, after the saved policy: the
 * document's port to its host first (`injectMcpAppDocumentBootstrap`, which the frame's bridge
 * needs to answer anything), then the cookie stand-in and the colour scheme. The headers keep it a
 * sandboxed document of an opaque origin even opened on its own: the frame's sandbox, the tool's
 * policy (the header's and the saved `<meta>`'s both apply, so neither widens the other), only
 * `frameAncestors` may frame it when they are given (origins as `readMcpAppCsp` reads them; none
 * valid frames nowhere), no sniffing, no referrer and no caching.
 */
export function mcpAppDocumentResponse(input: {
  readonly html: string;
  readonly csp: McpAppCsp | undefined;
  readonly frameAncestors?: readonly string[];
}): McpAppDocumentResponse {
  const body = injectMcpAppDocumentBootstrap(
    injectMcpAppCookieBootstrap(injectMcpAppThemeBootstrap(input.html)),
  );
  const policy = [`sandbox ${MCP_APP_FRAME_SANDBOX}`, mcpAppContentSecurityPolicy(input.csp)];
  if (input.frameAncestors !== undefined) {
    const ancestors = (readDomains(input.frameAncestors) ?? []).slice(0, MAX_FRAME_ANCESTORS);
    policy.push(`frame-ancestors ${ancestors.length === 0 ? "'none'" : ancestors.join(' ')}`);
  }
  return {
    body,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': policy.join('; '),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    },
  };
}

export function mcpAppAllowAttribute(permissions: McpAppPermissions | undefined): string {
  const features: string[] = [];
  if (permissions?.camera) features.push('camera');
  if (permissions?.microphone) features.push('microphone');
  if (permissions?.geolocation) features.push('geolocation');
  if (permissions?.clipboardWrite) features.push('clipboard-write');
  return features.join('; ');
}

export function clampMcpAppHeight(height: number): number {
  if (!Number.isFinite(height)) return MCP_APP_DEFAULT_HEIGHT;
  return Math.round(Math.min(MCP_APP_MAX_HEIGHT, Math.max(MCP_APP_MIN_HEIGHT, height)));
}

export function mcpAppFileName(reference: McpAppReference): string {
  const name = reference.tool.replaceAll(/[^\w.-]+/g, '-').slice(0, 80) || 'app';
  return `${name}.html`;
}
