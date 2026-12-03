/**
 * An attached image, drawn from one of two places and only through `attachmentPreviewAllowed`:
 * the person's own file or an image the app loaded, as a `blob:` URL this view makes while it is
 * shown and releases as it goes, or a preview the app made of an attachment it holds
 * (`attachmentPreviewUrl`), which must be a `blob:` URL or a raster `data:` image. Neither reaches
 * the network; any other URL is never drawn.
 */
import { useLayoutEffect, useRef } from 'react';

import { attachmentPreviewAllowed } from '../markdown/imagePolicy.ts';

/** Where an attached image is drawn from: the person's own file, or the app's preview of it. */
export type AttachmentImageSource = { readonly file: Blob } | { readonly url: string };

interface ImageProps {
  readonly alt: string;
  readonly className: string;
}

/** `file` as a `blob:` URL of its own, set before the image paints and released as it goes. */
function FileImage({ file, alt, className }: ImageProps & { readonly file: Blob }) {
  const image = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const url = URL.createObjectURL(file);
    if (image.current !== null && attachmentPreviewAllowed(url)) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img alt={alt} className={className} decoding="async" draggable={false} ref={image} />;
}

/** The image `source` names, or nothing when its URL may not be drawn. */
export function AttachmentImage({
  source,
  alt,
  className,
}: ImageProps & { readonly source: AttachmentImageSource }) {
  if ('file' in source) return <FileImage alt={alt} className={className} file={source.file} />;
  if (!attachmentPreviewAllowed(source.url)) return null;
  return (
    <img alt={alt} className={className} decoding="async" draggable={false} src={source.url} />
  );
}

/** Whether `source` may be drawn at all: a file always, a URL only through the policy. */
export const attachmentImageDrawn = (source: AttachmentImageSource): boolean =>
  'file' in source || attachmentPreviewAllowed(source.url);
