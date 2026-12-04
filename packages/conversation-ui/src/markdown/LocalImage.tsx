/**
 * A picture on the conversation's own computer, which an answer embeds by its absolute path. The
 * page never loads the path: the app reads the file (`loadLocalImage`) and hands its bytes, drawn
 * from a `blob:` URL this view makes and releases. One that does not come, or does not decode, is
 * said as any refused image is.
 *
 * It is drawn only once decoded, at its own size in one step, and a path drawn before holds that
 * size while it loads again: the list draws a row anew each time it scrolls into sight, and one
 * that grew each time would move what the person is reading. A tall one is drawn no taller than
 * `MAX_DRAWN_HEIGHT`.
 *
 * Pressed, it opens in the lightbox, as an attached image does (`attachments/Lightbox.tsx`); inside
 * a link the press is the link's, so there it is the picture alone.
 */
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

import { ZoomInIcon } from '../attachments/icons.tsx';
import { AttachmentLightbox } from '../attachments/Lightbox.tsx';

import { useConversationView } from '../context.ts';

/** The tallest a picture is drawn in the conversation; the lightbox shows it larger. */
const MAX_DRAWN_HEIGHT = 480;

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

/** The box a picture of `size` takes: its own size, at most `MAX_DRAWN_HEIGHT` tall, its shape kept. */
function boxOf({ width, height }: Size): CSSProperties {
  return {
    width: Math.round(width * Math.min(1, MAX_DRAWN_HEIGHT / height)),
    aspectRatio: `${width} / ${height}`,
  };
}

/** What became of the image at `path`: its bytes, their `blob:` URL and its size, or null for none. */
interface Settled {
  readonly path: string;
  readonly drawn: (Size & { readonly file: Blob; readonly url: string }) | null;
}

export interface LocalImageProps {
  readonly path: string;
  readonly alt: string;
  readonly width?: string | number | undefined;
  readonly height?: string | number | undefined;
  /** It sits inside a link, whose press is the link's. */
  readonly inLink?: boolean | undefined;
  /** What is drawn when there is no picture. */
  readonly fallback: ReactNode;
}

export function LocalImage({ path, alt, width, height, inLink, fallback }: LocalImageProps) {
  const { loadLocalImage } = useConversationView();
  const [settled, setSettled] = useState<Settled | null>(null);
  const [enlarged, setEnlarged] = useState(false);
  const picture = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (loadLocalImage === undefined) return;
    let gone = false;
    let url: string | null = null;
    const load = async (): Promise<Settled['drawn']> => {
      const file = await loadLocalImage(path);
      if (file === undefined || gone) return null;
      const size = await decodedSize(file, () => gone);
      if (size === null || gone) return null;
      rememberSize(path, size);
      url = URL.createObjectURL(file);
      return { file, url, ...size };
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
  const label = alt.trim();
  // An answer's own width or height is its author's; only a picture at its own size is held.
  const ownSize = width === undefined && height === undefined;
  if (settled?.path !== path) {
    const size = ownSize ? drawnSizes.get(path) : undefined;
    return size === undefined ? (
      <span className="cui-blocked-image" data-loading-image="">
        Loading image: {label || 'image'}
      </span>
    ) : (
      <span className="cui-local-image" data-loading-image="" style={boxOf(size)} />
    );
  }
  const { drawn } = settled;
  if (drawn === null) return fallback;
  const box = ownSize ? boxOf(drawn) : undefined;
  const image = (style: CSSProperties | undefined) => (
    <img alt={alt} decoding="async" height={height} src={drawn.url} style={style} width={width} />
  );
  if (inLink === true) return image(box);
  const name = label || path.slice(path.lastIndexOf('/') + 1);
  return (
    <>
      <button
        aria-label={`Preview ${name}`}
        className="cui-local-image"
        onClick={() => setEnlarged(true)}
        ref={picture}
        style={box}
        type="button"
      >
        {image(ownSize ? { width: '100%' } : undefined)}
        <span aria-hidden="true" className="cui-local-image-zoom">
          <ZoomInIcon />
        </span>
      </button>
      {enlarged ? (
        <AttachmentLightbox
          images={[{ key: path, name, source: { file: drawn.file } }]}
          index={0}
          onClose={() => setEnlarged(false)}
          onIndexChange={() => {}}
          returnFocus={() => picture.current?.focus()}
        />
      ) : null}
    </>
  );
}
