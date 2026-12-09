import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export const REQUEST_ID_HEADER = 'x-request-id';

const CALLER_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

const requests = new AsyncLocalStorage<string>();

/** Runs `run` as the request `requestId`: every line logged inside it carries that id. */
export function inRequest<T>(requestId: string, run: () => T): T {
  return requests.run(requestId, run);
}

export function currentRequestId(): string | undefined {
  return requests.getStore();
}

/** The caller's request id when it is a plain token of at most 128 characters, else a new one. */
export function requestIdFrom(header: string | null | undefined): string {
  return header && CALLER_REQUEST_ID.test(header) ? header : randomUUID();
}
