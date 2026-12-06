/**
 * The runner's decisions (`@consola/runner`), apart from what it touches: what it offers, what
 * each line a session's sandbox prints and each way a sandbox ends tell the cell, what a sandbox
 * is given, what is kept out of what the cell hears, and when to dial the cell again. Nothing here
 * reaches the machine; `adapters/sandboxSessions.ts` and `adapters/work.ts` act on it.
 */
import {
  AGENT_RUN_FACTORY_DIR,
  AGENT_RUN_SUMMARY_MAX,
  CONVERSATION_RECORD_LINE_MAX_BYTES,
  HARNESSES,
  isRepository,
  REDACTED,
  readSessionLine,
  readSessionTemplate,
  SANDBOX_LINKS_PER_SESSION_MAX,
  SANDBOX_PROVIDER_PORTS,
  SESSION_TEMPLATE_VARIABLE,
} from '@consola/runner-protocol';
import type {
  AgentRun,
  AgentRunReport,
  EndedSession,
  Harness,
  Repository,
  SessionStart,
  SessionUpdate,
} from '@consola/runner-protocol';
import { fixedSecrets } from './sessionSecrets.ts';
import type { SecretSource } from './sessionSecrets.ts';

export type ReadTemplate =
  | { readonly ok: true; readonly template: string }
  | { readonly ok: false; readonly problem: string };

/**
 * The template sessions start from: the one `CONSOLA_SESSION_TEMPLATE` names when it is set, else
 * `consola-session` (the protocol's `readSessionTemplate`, which the host's `template:build`
 * reads too). A name is no secret, so a refusal names the one it refuses.
 */
export function sessionTemplateFrom(
  env: Readonly<Record<string, string | undefined>>,
): ReadTemplate {
  const value = env[SESSION_TEMPLATE_VARIABLE];
  const read = readSessionTemplate(value);
  return read.ok
    ? { ok: true, template: read.value }
    : {
        ok: false,
        problem: `${SESSION_TEMPLATE_VARIABLE} holds ${JSON.stringify(value)}, which is not a template's name (lower-case letters, digits and -, 63 at most).`,
      };
}

/** Where the runner writes an agent run, whole, as JSON, in its sandbox (`CONSOLA_AGENT_RUN`). */
export const AGENT_RUN_FILE = '/workspace/.consola/agent-run.json';

/** A file the runner writes into a session's sandbox before its start script runs. */
export type SandboxFile = { readonly path: string; readonly content: string };

/**
 * What the runner writes into an agent run's sandbox before its start script runs: each of the
 * run's files under `AGENT_RUN_FACTORY_DIR` (their paths are relative, checked by
 * `readAgentRun`), then the run itself as JSON at `AGENT_RUN_FILE`, which the host reads.
 */
export function agentRunFilesFor(run: AgentRun): SandboxFile[] {
  return [
    ...run.files.map((file) => ({
      path: `${AGENT_RUN_FACTORY_DIR}/${file.path}`,
      content: file.content,
    })),
    { path: AGENT_RUN_FILE, content: `${JSON.stringify(run)}\n` },
  ];
}

/**
 * The command a session's sandbox runs: the template's start script
 * (`packages/host/sandbox-template/consola-session-start`), which runs the host.
 */
export const SESSION_START_ARGV: readonly string[] = ['consola-session-start'];

/**
 * The command that asks a session's host to finish before its sandbox is stopped: the template's
 * finish script (`packages/host/sandbox-template/consola-session-finish`), which sends the host
 * SIGTERM, so it prints its record's `record-done` as it stops, and exits 0 once it has. A template
 * made before it has no such script (exit 127), and a sandbox whose host is not running answers 1.
 */
export const SESSION_FINISH_ARGV: readonly string[] = ['consola-session-finish'];

/** The variable holding the API key each harness signs in with, and only that one. */
export const HARNESS_API_KEYS: Readonly<Record<Harness, string>> = {
  claude: 'ANTHROPIC_API_KEY',
  codex: 'OPENAI_API_KEY',
};

/**
 * Every variable of the runner's environment whose value it reads and keeps secret: its own
 * secret and the key of the E2B account its sandboxes run on. It is the one list: the runner
 * takes their values out of everything it logs or reports (`secretValuesOf`, which seeds
 * `makeSessionSecrets`), and never logs any of them. A workspace's model key and a session's git
 * tokens are not here: they come with each session's claim and are held only while it is
 * (`SessionSecrets`). A new secret the runner reads joins it (`bin.test.ts` checks the runner's
 * source for one missing).
 */
export const RUNNER_SECRET_VARIABLES = ['CONSOLA_RUNNER_SECRET', 'E2B_API_KEY'] as const;

/**
 * Variables an earlier runner read and this one does not: the pool gives each session its own
 * key and tokens with its claim. They are looked at for presence alone (`name in env`, non-empty),
 * never for their value, so the runner can say a leftover one does nothing.
 */
export const NO_LONGER_READ = [
  'CONSOLA_RUNNER_REPOSITORIES',
  'GIT_TOKEN',
  'GH_TOKEN',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
] as const;

/**
 * Which of `NO_LONGER_READ` `env` sets, even to an empty value: presence alone (`name in env`),
 * never the value. This helper is the one place those names are touched: `bin.test.ts`'s scan of
 * the source sees only literal `env.NAME` reads, so it would not notice a read of a value here.
 */
export function leftoverVariables(env: Readonly<Record<string, string | undefined>>): string[] {
  return NO_LONGER_READ.filter((name) => name in env);
}

/** The values `env` gives `RUNNER_SECRET_VARIABLES`, the empty ones left out. */
export function secretValuesOf(env: Readonly<Record<string, string | undefined>>): string[] {
  return RUNNER_SECRET_VARIABLES.flatMap((name) => {
    const value = env[name];
    return value === undefined || value === '' ? [] : [value];
  });
}

/** The harnesses a runner offers: each one whose API key its environment holds. */
export function harnessesFromEnv(env: Readonly<Record<string, string | undefined>>): Harness[] {
  return HARNESSES.filter((harness) => (env[HARNESS_API_KEYS[harness]] ?? '') !== '');
}

export type ReadRepositories =
  | { readonly ok: true; readonly repositories: Repository[] }
  | { readonly ok: false; readonly problem: string };

/**
 * The repositories a runner offers, from `CONSOLA_RUNNER_REPOSITORIES`: `owner/name`, separated by
 * commas. A repository is no secret, so a refusal names the one it refuses.
 */
export function readRepositories(value: string | undefined): ReadRepositories {
  const names = (value ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (names.length === 0) {
    return {
      ok: false,
      problem:
        'CONSOLA_RUNNER_REPOSITORIES must name the repositories the runner offers, as owner/name, separated by commas.',
    };
  }
  const refused = names.find((name) => !isRepository(name));
  if (refused !== undefined) {
    return {
      ok: false,
      problem: `CONSOLA_RUNNER_REPOSITORIES holds ${refused}, which is not a repository as owner/name.`,
    };
  }
  return { ok: true, repositories: [...new Set(names)] };
}

/** `localhost`, `[::1]` or an address in `127.0.0.0/8`, as a URL's `hostname` spells them. */
const isLoopbackHostname = (hostname: string): boolean =>
  hostname === 'localhost' ||
  hostname === '[::1]' ||
  /^127(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(hostname);

/**
 * Why `--cell-url` cannot be dialled, or null: it is the cell's runner socket over `wss:`, or
 * over `ws:` only to this machine's loopback, since the runner's secret travels in its handshake.
 * User info is refused (the secret goes in a header, and an address may be logged), and never
 * quoted.
 */
export function cellUrlProblem(cellUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(cellUrl);
  } catch {
    return "--cell-url must be the address of the cell's runner socket (wss://…/api/runner).";
  }
  if (url.username !== '' || url.password !== '') {
    return '--cell-url must not carry credentials: the runner sends its secret in a header.';
  }
  if (url.search !== '' || url.hash !== '') {
    return '--cell-url must not carry a query or a fragment: the runner logs it, and sends its secret in a header.';
  }
  if (url.protocol === 'wss:') return null;
  if (url.protocol === 'ws:') {
    return isLoopbackHostname(url.hostname)
      ? null
      : `--cell-url may use ws: only to this machine's loopback (127.0.0.1, ::1 or localhost), not ${url.hostname}; use wss:.`;
  }
  return `--cell-url must use wss: (or ws: to this machine's loopback), not ${url.protocol}`;
}

/**
 * Why `--api-url` cannot be called, or null: it is the cloud API's address over `https:`, or over
 * `http:` only to this machine's loopback; with no user info, no path but `/`, no query and no
 * fragment. The runner's secret travels in a header, and an address may be logged. A problem
 * never quotes an address that carries user info, which may hold a password.
 */
export function apiUrlProblem(apiUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    return '--api-url must be the address of the cloud API (https://…, or http://127.0.0.1:<port>).';
  }
  if (url.protocol === 'ws:' || url.protocol === 'wss:') {
    return `--api-url takes the API's address over https: (or http: to loopback): the runner no longer dials a socket, so it is not ${url.protocol}//… (this was --cell-url).`;
  }
  if (url.username !== '' || url.password !== '') {
    return '--api-url must not carry credentials: the runner sends its secret in a header.';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return `--api-url must use https: (or http: to this machine's loopback), not ${url.protocol}`;
  }
  if (url.protocol === 'http:' && !isLoopbackHostname(url.hostname)) {
    return `--api-url may use http: only to this machine's loopback (127.0.0.1, ::1 or localhost), not ${url.hostname}; use https:.`;
  }
  if (url.pathname !== '/') {
    return "--api-url must be the API's origin alone, with no path.";
  }
  if (url.search !== '' || url.hash !== '') {
    return '--api-url must not carry a query or a fragment: the runner logs it.';
  }
  return null;
}

/**
 * How many bytes `text` takes in UTF-8, as a pipe or a socket carries it. A lone surrogate counts
 * as the three bytes of U+FFFD, which an encoder writes in its place.
 */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x8_00) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * The longest record line a sandbox may print that the runner reads, in bytes of UTF-8 without its
 * newline: the protocol's (`CONVERSATION_RECORD_LINE_MAX_BYTES`, the socket's frame limit less
 * 64 KiB), since each of a record's events comes in a line of its own.
 */
export const MAX_LINE_BYTES = CONVERSATION_RECORD_LINE_MAX_BYTES;

/** The longest line of any other kind the runner reads (a title, a status, `ready`…): 64 KiB. */
export const MAX_OTHER_LINE_BYTES = 64 * 1024;

/**
 * How a record line starts, as the host writes one (`JSON.stringify` of an object whose first key
 * is `type`): only a line that starts so is read up to `MAX_LINE_BYTES`.
 */
export const RECORD_LINE_START = '{"type":"record-';

/** A record line `HostLineBuffer` dropped for its length, where it came among the lines. */
export type TooLongRecordLine = { readonly tooLong: 'record' };

/** What `HostLineBuffer.read` hands on for a record line it dropped for its length. */
export const TOO_LONG_RECORD_LINE: TooLongRecordLine = Object.freeze({ tooLong: 'record' });

/**
 * Turns a command's stdout, which arrives in chunks of any size, into its lines: a line split
 * across chunks is joined, and a chunk holding several is split. A line is handed on once its
 * newline arrives, without it (or a carriage return before it); empty lines are dropped, and so
 * is a line longer than it may be, up to its end, so a sandbox printing without newlines cannot
 * fill the runner's memory: a record line (one that starts `RECORD_LINE_START`) up to
 * `recordMaxBytes` (`MAX_LINE_BYTES`), any other up to `otherMaxBytes` (`MAX_OTHER_LINE_BYTES`). A
 * line is measured in bytes of UTF-8, as the pipe carries it and the host counts what it prints,
 * never in UTF-16 code units, which count a character of three bytes as one.
 *
 * A record line dropped so is said where it came among the lines (`read`, `TOO_LONG_RECORD_LINE`):
 * its session's copy takes nothing after it, since the lines that follow it would read as if none
 * were missing. Any other line too long is dropped with no word.
 *
 * Each chunk costs its own length, however long the line grows: the line's pieces are kept apart
 * and joined once, at its newline, and its kind is decided once, by its first
 * `RECORD_LINE_START.length` characters, and kept until then. A string grown chunk by chunk and
 * read again at each one would be copied whole every time, and a record line of megabytes read in
 * small chunks would hold the runner (and every session's pong) for seconds.
 */
export class HostLineBuffer {
  private readonly recordMaxBytes: number;
  private readonly otherMaxBytes: number;
  /** The line read so far, in the pieces it came in. */
  private pieces: string[] = [];
  /** The line's length so far, in bytes of UTF-8. */
  private partialBytes = 0;
  /** The line's first characters, until there are `RECORD_LINE_START.length` of them. */
  private start = '';
  /** The most the line may take, once its start has decided its kind; null until then. */
  private max: number | null = null;
  /** Dropping a line that grew too long, until its newline. */
  private skipping = false;

  constructor(limits: { readonly recordMaxBytes?: number; readonly otherMaxBytes?: number } = {}) {
    this.recordMaxBytes = limits.recordMaxBytes ?? MAX_LINE_BYTES;
    this.otherMaxBytes = limits.otherMaxBytes ?? MAX_OTHER_LINE_BYTES;
  }

  /**
   * The most a line that starts with `start` may take: a record line's, or any other's. A start
   * still shorter than `RECORD_LINE_START` that could become one is given the record line's, for
   * now: so short a line is far under either.
   */
  private maxFor(start: string): number {
    return HostLineBuffer.mayBeRecord(start) ? this.recordMaxBytes : this.otherMaxBytes;
  }

  /** Whether a line that starts with `start` is a record line, or may still become one. */
  private static mayBeRecord(start: string): boolean {
    return start.length < RECORD_LINE_START.length
      ? RECORD_LINE_START.startsWith(start)
      : start.startsWith(RECORD_LINE_START);
  }

  /** Adds `piece` to the line, and decides its kind once its start has come. */
  private add(piece: string): void {
    if (piece === '') return;
    this.pieces.push(piece);
    this.partialBytes += utf8Length(piece);
    if (this.max === null) {
      this.start += piece.slice(0, RECORD_LINE_START.length - this.start.length);
      if (this.start.length === RECORD_LINE_START.length) this.max = this.maxFor(this.start);
    }
  }

  private reset(): void {
    this.pieces = [];
    this.partialBytes = 0;
    this.start = '';
    this.max = null;
  }

  /** The lines `chunk` ends, in order, without a record line dropped for its length. */
  push(chunk: string): string[] {
    return this.read(chunk).filter((item): item is string => typeof item === 'string');
  }

  /**
   * The lines `chunk` ends, in order, and `TOO_LONG_RECORD_LINE` where a record line was dropped
   * for its length: once it grew past its most, or at its newline when the chunk holds its end.
   */
  read(chunk: string): Array<string | TooLongRecordLine> {
    const lines: Array<string | TooLongRecordLine> = [];
    let rest = chunk;
    let newline = rest.indexOf('\n');
    while (newline !== -1) {
      const piece = rest.slice(0, newline);
      rest = rest.slice(newline + 1);
      newline = rest.indexOf('\n');
      if (this.skipping) {
        this.skipping = false;
        continue;
      }
      this.add(piece);
      const joined = this.pieces.join('');
      const joinedBytes = this.partialBytes;
      const max = this.max ?? this.maxFor(this.start);
      const record = HostLineBuffer.mayBeRecord(this.start);
      this.reset();
      const line = joined.endsWith('\r') ? joined.slice(0, -1) : joined;
      const bytes = line === joined ? joinedBytes : joinedBytes - 1;
      if (bytes > max) {
        if (record) lines.push(TOO_LONG_RECORD_LINE);
      } else if (line.trim() !== '') {
        lines.push(line);
      }
    }
    if (!this.skipping) {
      this.add(rest);
      // One byte over: the carriage return a line may end in before its newline is not its own.
      if (this.partialBytes > (this.max ?? this.maxFor(this.start)) + 1) {
        if (HostLineBuffer.mayBeRecord(this.start)) lines.push(TOO_LONG_RECORD_LINE);
        this.reset();
        this.skipping = true;
      }
    }
    return lines;
  }
}

/** What a session's runner knows when its sandbox prints a `sandbox-link` line. */
export type SandboxLinkFacts = {
  /** The host said `ready`, and its port is exposed. */
  readonly ready: boolean;
  /** Its end was said, or its command has ended: nothing more is exposed. */
  readonly over: boolean;
  /** The port the host serves the session on, as its `ready` named it. */
  readonly hostPort: number | null;
  /** The ports asked for so far, exposed or under way. */
  readonly asked: ReadonlySet<number>;
  /**
   * The ports the sandbox provider's own services hold (`Sandboxes.reservedPorts`: E2B's daemon,
   * which runs commands and reads files for it), which no link may reach, as no port of the
   * protocol's `SANDBOX_PROVIDER_PORTS` may.
   */
  readonly reserved: readonly number[];
};

/**
 * Whether the runner exposes the port a `sandbox-link` line names (42.49, CON-217), or why not, in
 * words for its log. The line may be the agent's (any line may), so it moves nothing beyond its
 * own sandbox's ports, each once, no more than `SANDBOX_LINKS_PER_SESSION_MAX`, and never the
 * host's own port, which the cell reaches already, nor one the provider's own services hold, which
 * would hand whoever opens the link the whole sandbox. Who may open a link is the cell's to say.
 */
export function sandboxLinkRefusal(facts: SandboxLinkFacts, port: number): string | null {
  if (facts.over) return 'the session has ended';
  if (!facts.ready) return 'its host is not ready';
  if (port === facts.hostPort) return "it names the host's own port";
  if (facts.reserved.includes(port) || SANDBOX_PROVIDER_PORTS.includes(port)) {
    return "it names a port the sandbox provider's own service holds";
  }
  if (facts.asked.has(port)) return 'that port was asked for before';
  if (facts.asked.size >= SANDBOX_LINKS_PER_SESSION_MAX) {
    return `the session has ${SANDBOX_LINKS_PER_SESSION_MAX} links already`;
  }
  return null;
}

/**
 * What one stdout line tells the cell: a `title` its title, an `agent-run` the run's report, the
 * start script's `clone-failed` a failure with its message. Nothing for `status` and `dev-pass`
 * (the cell keeps neither), the host's `exit` (the end is told when the sandbox's command ends,
 * `updateForExit`), the record's lines (copied out in batches instead, `recordCopies.ts`), or a
 * line it cannot read. `ready` is answered by the runner once it has exposed the port the line
 * names.
 */
export function updateForLine(sessionId: string, text: string): SessionUpdate | null {
  const read = readSessionLine(text);
  if (read.kind === 'clone-failed') {
    return { type: 'session.update', sessionId, status: 'failed', error: read.message };
  }
  if (read.kind === 'host' && read.line.type === 'title' && read.line.title !== '') {
    return { type: 'session.update', sessionId, title: read.line.title };
  }
  if (read.kind === 'host' && read.line.type === 'agent-run') {
    const { type: _type, ...report } = read.line;
    return { type: 'session.update', sessionId, agentRun: report };
  }
  return null;
}

/** How a session's sandbox command ended, as the runner saw it. */
export type SandboxEnd = {
  /** Its exit code, or null when a signal ended it (the sandbox stopping, from anywhere). */
  readonly exitCode: number | null;
  /** Whether the host printed its `exit` line: it stopped by itself, idle. */
  readonly sawExitLine: boolean;
  /** Whether the runner stopped the sandbox: the cell's stop, a backstop, or shutting down. */
  readonly stoppedByRunner: boolean;
  /** The last line the command wrote on stderr that held text, if any. */
  readonly lastStderrLine: string | null;
  /** Whether the host said `ready`, so the cell was told the session runs. */
  readonly ready: boolean;
  /** Whether the stop was the cell's (a person's, through the work's `stop`). */
  readonly stopRequested: boolean;
};

/** A session's end when the cell's stop came before it was ready. */
export const STOPPED_BEFORE_READY = 'The session was stopped before it was ready.';

/**
 * How a session ended, for the cell. A session that ends before `ready` has `failed`, never
 * `stopped`, the cell's own stop included (`STOPPED_BEFORE_READY`): the cell keeps a starting
 * session starting on a `stopped`. After `ready`, the cell's stop, the host's own exit (its `exit`
 * line) and the runner's stop are `stopped`; a non-zero exit is `failed` with the last line on
 * stderr; a signal from elsewhere is `failed` (the sandbox ended), and so is exit 0 without an
 * `exit` line, since the host exits that way only when something in the sandbox stopped it.
 */
export function updateForExit(sessionId: string, end: SandboxEnd): SessionUpdate {
  const stopped: SessionUpdate = { type: 'session.update', sessionId, status: 'stopped' };
  const failed = (error: string): SessionUpdate => ({
    type: 'session.update',
    sessionId,
    status: 'failed',
    error,
  });
  if (end.stopRequested) return end.ready ? stopped : failed(STOPPED_BEFORE_READY);
  if (!end.ready) {
    if (end.exitCode === null) {
      return failed(
        end.stoppedByRunner
          ? 'The runner stopped the session before it was ready.'
          : "The session's sandbox ended before the session was ready.",
      );
    }
    if (end.exitCode === 0) {
      return failed("The session's start command ended before the session was ready.");
    }
    return failed(
      end.lastStderrLine ??
        `The session's start command exited with code ${end.exitCode} before the session was ready.`,
    );
  }
  if (end.sawExitLine || end.stoppedByRunner) return stopped;
  if (end.exitCode === null) return failed("The session's sandbox ended.");
  if (end.exitCode === 0) return failed("The session's host stopped without saying why.");
  return failed(end.lastStderrLine ?? `The session's host exited with code ${end.exitCode}.`);
}

/**
 * The shortest start of a secret taken out where text ends part-way through one. Shorter ones are
 * left: any text may end in a few characters a secret starts with, and they give nothing away.
 */
export const SECRET_FRAGMENT_MIN = 4;

/** Every form of the secrets that is looked for: each as it is and URL-encoded, longest first. */
const secretForms = (secrets: readonly string[]): string[] => {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (secret === '') continue;
    forms.add(secret);
    forms.add(encodeURIComponent(secret));
  }
  return [...forms].sort((a, b) => b.length - a.length);
};

const replaceForms = (text: string, forms: readonly string[]): string => {
  let scrubbed = text;
  for (const form of forms) scrubbed = scrubbed.split(form).join(REDACTED);
  return scrubbed;
};

/**
 * `text` with every secret taken out, as it is and URL-encoded (a token in an address git prints),
 * the longest first. Empty secrets are ignored. Scrub whole text, before it is cut: a cut can
 * leave a piece of a secret that no longer matches it.
 */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  return replaceForms(text, secretForms(secrets));
}

/**
 * Takes the secrets out of a JSON value a sandbox printed (a record's head, an event, an app
 * document's entry): out of every string in it, and every key, as `scrubSecrets` takes them out of
 * text, each made `REDACTED`. It works on the value, never on its JSON text, so what it gives back
 * is the same JSON with `REDACTED` where a secret was, however a string escaped the secret. Its
 * forms are worked out once, for every value it scrubs.
 */
export class JsonScrubber {
  private readonly source: SecretSource;
  private seen = -1;
  private formsNow: readonly string[] = [];
  private inJsonNow: readonly string[] = [];

  /** `secrets` is a fixed list, or the runner's `SessionSecrets`, which it follows as it changes. */
  constructor(secrets: SecretSource | readonly string[]) {
    this.source = Array.isArray(secrets) ? fixedSecrets(secrets) : (secrets as SecretSource);
  }

  /** The forms of the secrets held now, recomputed only when the set moved. */
  private get forms(): readonly string[] {
    this.refresh();
    return this.formsNow;
  }

  /** Each form as `JSON.stringify` writes it inside a string, escaped. */
  private get inJson(): readonly string[] {
    this.refresh();
    return this.inJsonNow;
  }

  private refresh(): void {
    const version = this.source.version();
    if (version === this.seen) return;
    this.seen = version;
    this.formsNow = secretForms(this.source.values());
    this.inJsonNow = this.formsNow.map((form) => JSON.stringify(form).slice(1, -1));
  }

  /**
   * How much of a text's end a secret could begin in and run past, in UTF-16 code units: its
   * longest form, as it is or escaped, less one; 0 with no secret.
   */
  get reach(): number {
    return Math.max(1, ...[...this.forms, ...this.inJson].map((form) => form.length)) - 1;
  }

  /**
   * Whether `json`, a value's JSON as `JSON.stringify` writes it, may hold a secret: a form, as it
   * is or escaped, occurs in it. One that holds none needs no scrubbing.
   */
  mayHold(json: string): boolean {
    return (
      this.forms.some((form) => json.includes(form)) ||
      this.inJson.some((form) => json.includes(form))
    );
  }

  /**
   * `value` with every secret taken out of its strings and keys; numbers, booleans and null as
   * they are. Throws on a value nested too deep to walk, as `JSON.stringify` does.
   */
  scrub(value: unknown): unknown {
    if (typeof value === 'string') return replaceForms(value, this.forms);
    if (Array.isArray(value)) return value.map((item) => this.scrub(item));
    if (value !== null && typeof value === 'object') {
      // `Object.fromEntries` makes each key an own property, `__proto__` included.
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          replaceForms(key, this.forms),
          this.scrub(item),
        ]),
      );
    }
    return value;
  }
}

/** `text` with the start of a secret it ends in (`SECRET_FRAGMENT_MIN` or more) redacted. */
const withoutTrailingSecretStart = (text: string, forms: readonly string[]): string => {
  let longest = 0;
  for (const form of forms) {
    for (let length = Math.min(form.length - 1, text.length); length > longest; length -= 1) {
      if (length >= SECRET_FRAGMENT_MIN && text.endsWith(form.slice(0, length))) {
        longest = length;
        break;
      }
    }
  }
  return longest === 0 ? text : `${text.slice(0, text.length - longest)}${REDACTED}`;
};

/** How much of a command's stderr the runner keeps, scrubbed, to say why it failed. */
export const STDERR_TAIL_LENGTH = 8 * 1024;

/**
 * The end of a command's stderr, scrubbed of `secrets` as it arrives and only then bounded, for
 * its last line. Output arrives in chunks that may split a secret, so the runner holds back,
 * unscrubbed, the last characters that could be the start of one (fewer than the longest secret's
 * length), and scrubs them with what follows: a secret is always scrubbed whole, before any cut.
 * Output that ends part-way through a secret has that start redacted too.
 */
export class StderrTail {
  private readonly source: SecretSource;
  private seen = -1;
  private forms: readonly string[] = [];
  /** How many characters at the end may still be the start of a secret. */
  private holdBack = 0;
  /** Scrubbed, at most `STDERR_TAIL_LENGTH`. */
  private tail = '';
  /** Unscrubbed: fewer characters than the longest secret, or a whole one at its end. */
  private held = '';

  /** `secrets` is a fixed list, or the runner's `SessionSecrets`, which it follows as it changes. */
  constructor(secrets: SecretSource | readonly string[] = []) {
    this.source = Array.isArray(secrets) ? fixedSecrets(secrets) : (secrets as SecretSource);
  }

  /** Works the forms out again only when the set of secrets moved. */
  private refresh(): void {
    const version = this.source.version();
    if (version === this.seen) return;
    this.seen = version;
    this.forms = secretForms(this.source.values());
    this.holdBack = Math.max(0, ...this.forms.map((form) => form.length - 1));
  }

  push(chunk: string): void {
    this.refresh();
    const raw = `${this.held}${chunk}`;
    let cut = Math.max(0, raw.length - this.holdBack);
    // A secret that is whole and crosses the cut is scrubbed with what comes before it.
    const found = this.forms.flatMap((form) => {
      const at: Array<{ start: number; end: number }> = [];
      for (let index = raw.indexOf(form); index !== -1; index = raw.indexOf(form, index + 1)) {
        at.push({ start: index, end: index + form.length });
      }
      return at;
    });
    for (let moved = true; moved; ) {
      moved = false;
      for (const { start, end } of found) {
        if (start < cut && end > cut) {
          cut = end;
          moved = true;
        }
      }
    }
    this.tail = `${this.tail}${replaceForms(raw.slice(0, cut), this.forms)}`.slice(
      -STDERR_TAIL_LENGTH,
    );
    this.held = raw.slice(cut);
  }

  /** The last line that holds text, scrubbed, then trimmed and bounded, or null when there is none. */
  lastLine(): string | null {
    this.refresh();
    const held = withoutTrailingSecretStart(replaceForms(this.held, this.forms), this.forms);
    const lines = `${this.tail}${held}`
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    const last = lines.at(-1);
    return last === undefined ? null : last.slice(0, MAX_ERROR_LENGTH);
  }
}

/** The longest error, and title, the runner sends the cell, so a frame stays within the cell's limit. */
export const MAX_ERROR_LENGTH = 1000;

const bounded = (text: string): string =>
  text.length <= MAX_ERROR_LENGTH ? text : `${text.slice(0, MAX_ERROR_LENGTH - 1)}…`;

const boundedSummary = (text: string): string =>
  text.length <= AGENT_RUN_SUMMARY_MAX ? text : `${text.slice(0, AGENT_RUN_SUMMARY_MAX - 1)}…`;

/**
 * An agent run's report as the cell may hear it: its summaries (the agents' own words) and each
 * dispatched agent's id with every secret taken out, then bounded, a summary to what the protocol
 * takes (`AGENT_RUN_SUMMARY_MAX`, so the orchestrator's last message reaches the cell whole), an
 * id like a title. A dispatched agent whose name held a secret is left out: its name could not be
 * redacted and stay a name the cell reads.
 */
export function scrubAgentRunReport(
  report: AgentRunReport,
  secrets: readonly string[],
): AgentRunReport {
  const forms = secretForms(secrets);
  const scrubbed: AgentRunReport = { state: report.state };
  if (report.summary !== undefined) {
    scrubbed.summary = boundedSummary(replaceForms(report.summary, forms));
  }
  if (report.agents !== undefined) {
    scrubbed.agents = report.agents.flatMap((agent) => {
      if (replaceForms(agent.agent, forms) !== agent.agent) return [];
      const each = {
        id: bounded(replaceForms(agent.id, forms)) || REDACTED,
        agent: agent.agent,
        status: agent.status,
      };
      return agent.summary === undefined
        ? [each]
        : [{ ...each, summary: boundedSummary(replaceForms(agent.summary, forms)) }];
    });
  }
  return scrubbed;
}

/**
 * An update as the cell may hear it. Its free texts, the error, the title (made from the
 * conversation, which may hold a token someone typed) and an agent run's report, have every
 * secret taken out first, then are bounded: bounding first could leave a piece of a secret.
 * `hostUrl` is the provider's address for a port, checked as an origin before it is sent, and the
 * status is one of three words, so neither carries the sandbox's text.
 */
export function scrubUpdate(update: SessionUpdate, secrets: readonly string[]): SessionUpdate {
  const forms = secretForms(secrets);
  const scrubbed: SessionUpdate = { ...update };
  if (update.error !== undefined) {
    scrubbed.error = bounded(replaceForms(update.error, forms)) || 'The session failed.';
  }
  if (update.title !== undefined) {
    scrubbed.title = bounded(replaceForms(update.title, forms)) || REDACTED;
  }
  if (update.agentRun !== undefined) {
    scrubbed.agentRun = scrubAgentRunReport(update.agentRun, secrets);
  }
  return scrubbed;
}

/** How a session ended, as a `hello` carries it, or null for an update that is no end. */
export function endOf(update: SessionUpdate): EndedSession | null {
  if (update.status !== 'stopped' && update.status !== 'failed') return null;
  return update.error === undefined
    ? { sessionId: update.sessionId, status: update.status }
    : { sessionId: update.sessionId, status: update.status, error: update.error };
}

/** What a runner offers on the cell's socket: the repositories and harnesses its `hello` names. */
export type RunnerOffer = {
  readonly repositories: readonly Repository[];
  readonly harnesses: readonly Harness[];
};

/**
 * Why a claimed session runs on a harness the runner does not run, or null. The cell offers only
 * the harnesses a runner's poll names, and the work fails a claim for another before it starts
 * anything; the sessions check again, and make no sandbox for it.
 */
export function harnessRefusal(harnesses: readonly Harness[], harness: Harness): string | null {
  return harnesses.includes(harness) ? null : `This runner does not run ${harness}.`;
}

/** Where a session's git token is written in its sandbox: the template reads it, renewed, here. */
export const GIT_TOKEN_FILE = '/workspace/.consola/git-token';

/**
 * Where a token is written first, whole, before it is moved over `GIT_TOKEN_FILE`
 * (`GIT_TOKEN_MOVE_ARGV`): a rename within one folder, so git's helper, which reads the file at
 * every call, never reads half a token.
 */
export const GIT_TOKEN_NEXT_FILE = `${GIT_TOKEN_FILE}.next`;

/** The command that puts a written token in place: an argument list, naming paths and no token. */
export const GIT_TOKEN_MOVE_ARGV: readonly string[] = [
  'mv',
  '-f',
  GIT_TOKEN_NEXT_FILE,
  GIT_TOKEN_FILE,
];

/**
 * The variables a session's sandbox is created with: the session, its harness and repository, the
 * key its host checks passes with, its idle minutes, and the model key of its own harness and no
 * other. Never a token: with a repository it names the file the token is written to
 * (`CONSOLA_GIT_TOKEN_FILE`, which the template's git helper reads each time, so a renewal's new
 * token reaches it), and an agent run's `gh` reads the same file (`CONSOLA_GH_TOKEN_FILE`). An
 * agent run's also gets where its run is (`CONSOLA_AGENT_RUN`, the file the runner writes,
 * `agentRunFilesFor`) and the commit to check out when it names one (`CONSOLA_CHECKOUT_REF`,
 * `CONSOLA_CHECKOUT_SHA`).
 *
 * A session with no repository gets no `CONSOLA_REPOSITORY`, so the start script clones nothing
 * and leaves its folder empty, and no token file at all: its agents can push nowhere.
 */
export function sandboxEnvFor(
  start: SessionStart,
  modelKey: string,
  idleMinutes: number,
): Record<string, string> {
  const env: Record<string, string> = {
    CONSOLA_SESSION_ID: start.sessionId,
    CONSOLA_HARNESS: start.harness,
    ...(start.repository !== undefined ? { CONSOLA_REPOSITORY: start.repository } : {}),
    CONSOLA_PASS_PUBLIC_KEY: start.passPublicKeyPem,
    CONSOLA_SESSION_IDLE_MINUTES: String(idleMinutes),
  };
  if (start.repository !== undefined) env.CONSOLA_GIT_TOKEN_FILE = GIT_TOKEN_FILE;
  if (modelKey !== '') env[HARNESS_API_KEYS[start.harness]] = modelKey;
  const run = start.agentRun;
  if (run !== undefined) {
    env.CONSOLA_AGENT_RUN = AGENT_RUN_FILE;
    if (run.checkout !== undefined) {
      env.CONSOLA_CHECKOUT_REF = run.checkout.ref;
      env.CONSOLA_CHECKOUT_SHA = run.checkout.sha;
    }
    if (start.repository !== undefined) env.CONSOLA_GH_TOKEN_FILE = GIT_TOKEN_FILE;
  }
  return env;
}

/**
 * How long a session's sandbox may outlive the runner's last word: it is created with this
 * lifetime and renewed (`keepAlive`) every `SANDBOX_LEASE_RENEW_SECONDS` while the runner holds
 * the session, so its provider stops it this long after a runner that died last renewed it.
 */
export const SANDBOX_LEASE_SECONDS = 10 * 60;
/**
 * How often the runner renews a sandbox's lease, at a fixed rate whatever each renewal takes: the
 * three after a lease's last renewal are asked before it runs out, so three can fail in a row.
 */
export const SANDBOX_LEASE_RENEW_SECONDS = 3 * 60;

/**
 * The lifetime to give a session's sandbox now, as it is made or its lease renewed, in the
 * whole seconds a provider takes: the lease, or what is left of the session's lifetime cap
 * (`remainingMs`) once that is shorter, so its provider stops it by the cap even should the
 * runner's own stop then fail (a stop is asked once). Without a lease (`null`: a provider that
 * cannot renew one) it is all that is left of the cap. A second at least, the provider's grain,
 * when the cap is under one away and its own stop is due.
 */
export function sandboxLifetimeSeconds(remainingMs: number, leaseSeconds: number | null): number {
  const remaining = Math.floor(remainingMs / 1000);
  return Math.max(1, leaseSeconds === null ? remaining : Math.min(leaseSeconds, remaining));
}

/**
 * When the runner itself stops a session's sandbox for its lifetime cap, in milliseconds from the
 * session's start (`maxLifetimeMs` being the cap): `stopTimeoutMs`, the longest its stop may take
 * with the host's finish before it (`SANDBOX_STOP_TIMEOUT` and `HOST_FINISH_GRACE`), before the
 * cap, or halfway to a cap under twice that. Its provider
 * stops the sandbox at the cap too (`sandboxLifetimeSeconds`), or up to the second a lifetime is
 * counted in before it. Were the provider first, the session's command would end before the
 * runner's stop, and the session read as a sandbox that ended by itself, `failed`; the runner
 * first, it is `stopped`, and its stop, attempts included, is over by the cap.
 */
export function lifetimeStopAfterMs(maxLifetimeMs: number, stopTimeoutMs: number): number {
  return Math.max(maxLifetimeMs - stopTimeoutMs, maxLifetimeMs / 2);
}

/** The first wait before dialling the cell again, and the longest. */
export const RECONNECT_BASE_MS = 500;
export const RECONNECT_CAP_MS = 30_000;

/**
 * How long to wait before dialling the cell again after `failures` attempts in a row that did not
 * hold: doubling from `RECONNECT_BASE_MS` up to `RECONNECT_CAP_MS`, then jittered to between half
 * of that and all of it by `random` (in [0, 1)), so runners that lost their cell together do not
 * dial it together.
 */
export function reconnectDelayMs(failures: number, random: number): number {
  const step = Math.min(RECONNECT_CAP_MS, RECONNECT_BASE_MS * 2 ** Math.min(failures, 16));
  return Math.round(step * (0.5 + 0.5 * random));
}

/** How many ends the runner holds for its next `hello`, at most. */
export const MAX_ENDED_SESSIONS = 32;

/** A ping on the cell's socket follows an end, and goes at least this often. */
export const HEARTBEAT_INTERVAL_MS = 25_000;
/** How long a ping may go unanswered before the runner drops the socket and dials again. */
export const PONG_TIMEOUT_MS = 10_000;

/** `sentOn`: the connection it went out on, or null while held for the next `hello`. */
type HeldEnd = { end: EndedSession; sentOn: number | null; ping: number };

/**
 * The sessions that ended and the cell may not have heard of, for `hello`'s `endedSessions`
 * (a runner's restart). An end is held from the moment it is known: while the socket is down it rides
 * in the next `hello`. Once it went out on a connection, a ping follows it, and the end is heard
 * when that ping's pong comes back, since the cell reads a socket's frames in order. Should the
 * connection close first, however long it was open, the end goes again in the next `hello` (an
 * end the cell already has changes nothing): a socket that died without a close stays open for
 * minutes, and everything written into it is lost. One end per session, the latest, and at most
 * `MAX_ENDED_SESSIONS`: past it the oldest end already sent goes first, else the oldest.
 */
export class EndedSessions {
  private held: HeldEnd[] = [];

  get size(): number {
    return this.held.length;
  }

  /** Holds `end`; answers the end it had to drop for room, if any. */
  add(end: EndedSession): EndedSession | null {
    this.held = this.held.filter((each) => each.end.sessionId !== end.sessionId);
    this.held.push({ end, sentOn: null, ping: 0 });
    if (this.held.length <= MAX_ENDED_SESSIONS) return null;
    const sent = this.held.findIndex((each) => each.sentOn !== null);
    const [dropped] = this.held.splice(sent === -1 ? 0 : sent, 1);
    return dropped?.end ?? null;
  }

  /** The ends the next `hello` carries: those not out on a connection now. */
  forHello(): EndedSession[] {
    return this.held.filter((each) => each.sentOn === null).map((each) => each.end);
  }

  /** The ends of `sessionIds` went out on `connection`, and its ping `ping` after them. */
  sent(sessionIds: readonly string[], connection: number, ping: number): void {
    for (const each of this.held) {
      if (sessionIds.includes(each.end.sessionId)) {
        each.sentOn = connection;
        each.ping = ping;
      }
    }
  }

  /** `connection`'s ping `ping` was answered: every end that went out on it before is heard. */
  heard(connection: number, ping: number): void {
    this.held = this.held.filter((each) => each.sentOn !== connection || each.ping > ping);
  }

  /** `connection` closed: the ends it did not confirm go again. */
  closed(connection: number): void {
    for (const each of this.held) if (each.sentOn === connection) each.sentOn = null;
  }
}

/** How often a connection pings, and how long a ping may go unanswered. */
export type HeartbeatTiming = { readonly intervalMs: number; readonly timeoutMs: number };

export const HEARTBEAT: HeartbeatTiming = {
  intervalMs: HEARTBEAT_INTERVAL_MS,
  timeoutMs: PONG_TIMEOUT_MS,
};

/** What a connection's heartbeat does now: ping, drop the socket, or wait `ms` before asking. */
export type HeartbeatStep =
  | { readonly kind: 'ping' }
  | { readonly kind: 'drop' }
  | { readonly kind: 'wait'; readonly ms: number };

/** A ping's payload: its number, in decimal, as `Pings.next` gives it. */
const PING_PAYLOAD = /^[1-9][0-9]{0,14}$/;

/**
 * One connection's pings. Each carries its number (from 1), which its pong echoes, so a pong
 * answers its ping and every ping before it. A ping goes `intervalMs` after the last one, and one
 * unanswered for `timeoutMs` means the socket is dead though still open (a NAT that forgot it, a
 * laptop that slept, a cell gone without a reset), which TCP notices only after many minutes.
 */
export class Pings {
  private readonly timing: HeartbeatTiming;
  private lastNumber = 0;
  private lastAt: number;
  /** The pings not answered yet, oldest first. */
  private waiting: Array<{ readonly number: number; readonly at: number }> = [];

  constructor(openedAtMs: number, timing: HeartbeatTiming) {
    this.timing = timing;
    this.lastAt = openedAtMs;
  }

  /** A ping goes at `nowMs`: answers the number it carries. */
  next(nowMs: number): number {
    this.lastNumber += 1;
    this.lastAt = nowMs;
    this.waiting.push({ number: this.lastNumber, at: nowMs });
    return this.lastNumber;
  }

  /** A pong came with `payload`: the ping it answers, or null for none this connection awaits. */
  answer(payload: string): number | null {
    if (!PING_PAYLOAD.test(payload)) return null;
    const answered = Number(payload);
    if (!this.waiting.some((each) => each.number === answered)) return null;
    this.waiting = this.waiting.filter((each) => each.number > answered);
    return answered;
  }

  step(nowMs: number): HeartbeatStep {
    const oldest = this.waiting[0];
    if (oldest !== undefined && nowMs - oldest.at >= this.timing.timeoutMs) return { kind: 'drop' };
    if (nowMs - this.lastAt >= this.timing.intervalMs) return { kind: 'ping' };
    const pingIn = this.lastAt + this.timing.intervalMs - nowMs;
    const dropIn = oldest === undefined ? pingIn : oldest.at + this.timing.timeoutMs - nowMs;
    return { kind: 'wait', ms: Math.min(pingIn, dropIn) };
  }
}

/** The most of a reader's reason a log line holds. */
export const SAFE_REASON_MAX = 200;

/** Control characters: C0, DEL, C1 and the Unicode line and paragraph separators. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * A reason from a reader, fit for one log line: every control character (a newline among them)
 * taken out and the rest cut to `SAFE_REASON_MAX` characters, a cut marked with `…`.
 */
export function safeReason(text: string): string {
  const clean = text.replaceAll(CONTROL_CHARACTERS, '');
  const characters = [...clean];
  if (characters.length <= SAFE_REASON_MAX) return clean;
  return `${characters.slice(0, SAFE_REASON_MAX - 1).join('')}…`;
}
