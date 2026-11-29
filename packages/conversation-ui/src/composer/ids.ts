/**
 * The ids the composer names its commands and messages by. It names them itself, rather than
 * leaving the `commandId` to `conversation-client`, so the retry it offers sends the same command
 * again: the host replays a command id it already took from its receipt, so a message whose
 * confirmation was lost (the 60-second timeout, a socket the client stopped resending on) never
 * runs twice. A UUID, as t3's client makes them, so no id can take one the host keeps for its own
 * (`consola-host:`, `@consola/host`'s `commandPolicy.ts`).
 */
import { CommandId, MessageId } from '@consola/conversation';

/** A version 4 UUID from the page's random source (`getRandomValues`, in any context). */
function uuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const newCommandId = (): CommandId => CommandId.make(uuid());

export const newMessageId = (): MessageId => MessageId.make(uuid());

/** An attachment's upload: named as it is attached, so a message sent again uploads it once. */
export const newUploadId = (): string => uuid();
