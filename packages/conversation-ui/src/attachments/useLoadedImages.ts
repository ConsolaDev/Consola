/**
 * The images of a message as the app loads them (`loadAttachmentImage`): each one's bytes once
 * they have come, `'loading'` until then, and `'none'` for one that did not load or is not a plain
 * picture. An image the app already has a preview of is not asked for, and neither is a file.
 */
import type { ChatAttachment } from '@consola/conversation';
import { isProviderSendTurnSupportedImageMimeType } from '@consola/conversation';
import { useEffect, useState } from 'react';

import { useConversationView } from '../context.ts';

export type LoadedImage = Blob | 'loading' | 'none';

const NOTHING_LOADED: ReadonlyMap<string, Blob | 'none'> = new Map();

export function useLoadedImages(
  attachments: readonly ChatAttachment[],
): (attachment: ChatAttachment) => LoadedImage {
  const { attachmentPreviewUrl, loadAttachmentImage } = useConversationView();
  const [loaded, setLoaded] = useState(NOTHING_LOADED);

  useEffect(() => {
    if (loadAttachmentImage === undefined) return;
    let gone = false;
    const settle = (id: string, image: Blob | undefined) => {
      if (gone) return;
      const drawn =
        image !== undefined && isProviderSendTurnSupportedImageMimeType(image.type)
          ? image
          : 'none';
      setLoaded((before) => new Map(before).set(id, drawn));
    };
    for (const attachment of attachments) {
      if (attachment.type !== 'image') continue;
      if (attachmentPreviewUrl?.(attachment) !== undefined) continue;
      loadAttachmentImage(attachment).then(
        (image) => settle(attachment.id, image),
        () => settle(attachment.id, undefined),
      );
    }
    return () => {
      gone = true;
    };
  }, [attachments, attachmentPreviewUrl, loadAttachmentImage]);

  return (attachment) =>
    attachment.type !== 'image' || loadAttachmentImage === undefined
      ? 'none'
      : (loaded.get(attachment.id) ?? 'loading');
}
