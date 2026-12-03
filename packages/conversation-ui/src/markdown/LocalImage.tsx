/**
 * A picture on the conversation's own computer, which an answer embeds by its absolute path. The
 * page never loads the path: the app reads the file (`loadLocalImage`) and hands its bytes, drawn
 * from a `blob:` URL this view makes and releases. One that does not come, or does not decode, is
 * said as any refused image is.
 *
 * It is drawn only once decoded, at its own size in one step, and a path drawn before holds that
 * size while it loads again: the list draws a row anew each time it scrolls into sight, and one
 * that grew each time would move what the person is reading.
 */
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import { useConversationView } from '../context.ts';

interface Size {
  readonly width: number;
  readonly height: number;
}

/** The sizes of the pictures drawn last, by path, the oldest first. */
const drawnSizes = new Map<string, Size>();
const MAX_DRAWN_SIZES = 500;

function rememberSize(path: string, size: Size): void {
  drawnSizes.delete(path);
  drawnSizes.set(path, size);
  for (const oldest of drawnSizes.keys()) {
    if (drawnSizes.size <= MAX_DRAWN_SIZES) break;
    drawnSizes.delete(oldest);
  }
}

/** The picture being measured, which the next one waits for. */
let measuring: Promise<unknown> = Promise.resolve();

/**
 * The picture's own size, once decoded from its bytes; rejects when they are no picture. One at a
 * time, so an answer that embeds many never holds them all decoded; none for a view that is `gone`
 * by its turn.
 */
function decodedSize(image: Blob, gone: () => boolean): Promise<Size | null> {
  const size = measuring.then(async () => {
    if (gone()) return null;
    const bitmap = await createImageBitmap(image);
    const { width, height } = bitmap;
    bitmap.close();
    return { width, height };
  });
  measuring = size.catch(() => null);
  return size;
}

/** What became of the image at `path`: its `blob:` URL and size, or null when there is none. */
interface Settled {
  readonly path: string;
  readonly drawn: (Size & { readonly url: string }) | null;
}

export interface LocalImageProps {
  readonly path: string;
  readonly alt: string;
  readonly width?: string | number | undefined;
  readonly height?: string | number | undefined;
  /** What is drawn when there is no picture. */
  readonly fallback: ReactNode;
}

export function LocalImage({ path, alt, width, height, fallback }: LocalImageProps) {
  const { loadLocalImage } = useConversationView();
  const [settled, setSettled] = useState<Settled | null>(null);

  useEffect(() => {
    if (loadLocalImage === undefined) return;
    let gone = false;
    let url: string | null = null;
    const load = async (): Promise<Settled['drawn']> => {
      const image = await loadLocalImage(path);
      if (image === undefined || gone) return null;
      const size = await decodedSize(image, () => gone);
      if (size === null || gone) return null;
      rememberSize(path, size);
      url = URL.createObjectURL(image);
      return { url, ...size };
    };
    void load()
      .catch(() => null)
      .then((drawn) => {
        if (!gone) setSettled({ path, drawn });
      });
    return () => {
      gone = true;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [loadLocalImage, path]);

  if (loadLocalImage === undefined) return fallback;
  if (settled?.path === path) {
    if (settled.drawn === null) return fallback;
    return (
      <img
        alt={alt}
        decoding="async"
        height={height ?? settled.drawn.height}
        src={settled.drawn.url}
        width={width ?? settled.drawn.width}
      />
    );
  }
  // An answer's own width or height is its author's; only a picture at its own size is held.
  const size = width === undefined && height === undefined ? drawnSizes.get(path) : undefined;
  if (size !== undefined) {
    return (
      <span
        className="cui-image-loading"
        data-loading-image=""
        style={{ width: size.width, aspectRatio: `${size.width} / ${size.height}` }}
      />
    );
  }
  return (
    <span className="cui-blocked-image" data-loading-image="">
      Loading image: {alt.trim() || 'image'}
    </span>
  );
}
