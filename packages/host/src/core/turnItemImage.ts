/**
 * Which image of an item a client may read (`@consola/conversation/turnItemImage`), with no I/O.
 * Both answers come from the item as the thread's record holds it, never from the client: the path
 * of the file its tool opened, or the data of one of its result's images.
 *
 * The agent chose that path, so an agent can name any file in an item of its own. What it cannot
 * do is learn anything by it. The image goes to the person's client and nowhere else: no tool, no
 * model and no other thread sees the answer. And it gets the person no file they could not open:
 * the host runs as the same user as the agent (the person, on their own Mac; the sandbox's user,
 * in a cloud session, whose files are all the agent's to read anyway). The rules below keep the
 * read to what the row shows. Only a tool call that finished counts: one the person refused, or
 * that failed, opened nothing, so its path is not read for it.
 */
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from '@consola/conversation';
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import {
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
  toolOutputImages,
} from '@consola/harness-core/shared/toolOutput';

/** The longest path an item may name, as the harnesses cap it. */
const MAX_PATH_LENGTH = 4096;

/** The path of the image an item's tool opened, or null for an item that opened none. */
export function viewedImagePathOf(item: OrchestrationV2TurnItem): string | null {
  if (item.type !== 'dynamic_tool' || item.status !== 'completed') return null;
  const path = item.viewedImagePath;
  return path === undefined || path.length > MAX_PATH_LENGTH || path.includes('\0') ? null : path;
}

/** The base64 of one of the images an item's result holds, by its place among them, or null. */
export function outputImageDataOf(item: OrchestrationV2TurnItem, index: number): string | null {
  if (item.type !== 'dynamic_tool') return null;
  const data = toolOutputImages(item.output)[index]?.data;
  return data === undefined || data.length > MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH ? null : data;
}

/** Whether `offset` is inside an image of `sizeBytes`, which must have bytes and be small enough. */
export const readsInside = (sizeBytes: number, offset: number): boolean =>
  sizeBytes > 0 && sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES && offset < sizeBytes;
