import type { ChatAttachment, ThreadId } from '@consola/conversation';

/** The most images a conversation keeps at once; past it the one used least recently goes. */
export const MAX_KEPT_IMAGES = 40;

/** Reads an image's bytes from the conversation's host. */
export type ReadImage = (threadId: ThreadId, attachment: ChatAttachment) => Promise<Uint8Array>;

/**
 * The images of a conversation's messages, as the window loaded them from its host: each is read
 * once however often its message is drawn (a list draws a row again each time it scrolls into
 * sight). An attachment's bytes never change under its id, so one that came is kept; one that did
 * not is asked for again the next time its message is drawn.
 */
export class AttachmentImages {
  /** Least recently used first. */
  private readonly kept = new Map<string, Promise<Blob | undefined>>();

  constructor(private readonly read: ReadImage) {}

  /** The image's bytes, or undefined when the host has none to give. */
  load(threadId: ThreadId, attachment: ChatAttachment): Promise<Blob | undefined> {
    const { id } = attachment;
    const known = this.kept.get(id);
    const image =
      known ??
      this.read(threadId, attachment).then(
        (bytes) => new Blob([new Uint8Array(bytes)], { type: attachment.mimeType }),
        () => {
          this.kept.delete(id);
          return undefined;
        },
      );
    this.kept.delete(id);
    this.kept.set(id, image);
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= MAX_KEPT_IMAGES) break;
      this.kept.delete(oldest);
    }
    return image;
  }

  clear(): void {
    this.kept.clear();
  }
}
