/** The relay's two doors (`AGENTS.md`, "Two doors"), as its lines name them. */
export type DoorName = 'run door' | 'internal door';

/** Where a door listens, as an address is written: an IPv6 host goes in brackets. */
export const addressOf = (host: string, port: number): string =>
  `${host.includes(':') ? `[${host}]` : host}:${port}`;

/**
 * A door that could not listen: which one, the host and port it was given, and the failure's code
 * (`EADDRINUSE`…). Its message holds those alone, nothing else of the configuration, so it can be
 * printed as it is.
 */
export class CannotListen extends Error {
  readonly door: DoorName;
  readonly host: string;
  readonly port: number;
  readonly code: string | null;

  constructor(door: DoorName, host: string, port: number, code: string | null) {
    super(
      `The ${door} could not listen on ${addressOf(host, port)}${code === null ? '' : ` (${code})`}.`,
    );
    this.name = 'CannotListen';
    this.door = door;
    this.host = host;
    this.port = port;
    this.code = code;
  }
}

/** What the relay prints as it starts: the address each door really listens on, and its API. */
export const startedWords = (
  running: { runHost: string; runPort: number; internalHost: string; internalPort: number },
  config: { apiUrl: string; allowLoopback: boolean },
): string =>
  `Consola relay: the run door on http://${addressOf(running.runHost, running.runPort)}, the internal door on http://${addressOf(running.internalHost, running.internalPort)}, for the API at ${config.apiUrl}${config.allowLoopback ? ' (loopback allowed)' : ''}`;
