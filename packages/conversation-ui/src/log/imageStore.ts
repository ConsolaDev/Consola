/**
 * The images a conversation's steps opened, as the app read them: each asked for once while a row
 * draws it, and the ones drawn last kept for a while after. Pure but for the read it is handed.
 */
import type { StepImage } from '../timeline/entries.ts';

/** Where one image stands. */
export type ImageState =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly blob: Blob }
  /** There is no image to draw: it is gone, or it is not one. */
  | { readonly state: 'none' }
  /** It could not be read, and may be read if asked again. */
  | { readonly state: 'failed' };

/** How many images no row draws any more are kept. */
export const IMAGES_KEPT = 24;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

type Read = (image: StepImage) => Promise<Blob | undefined>;

interface Kept {
  state: ImageState;
  /** How many rows draw it. */
  users: number;
}

export class ImageStore {
  /** Changes whenever an image does. */
  version = 0;
  readonly #read: Read;
  /** The least recently drawn first. */
  readonly #kept = new Map<string, Kept>();
  readonly #listeners = new Set<() => void>();

  constructor(read: Read) {
    this.#read = read;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  stateOf(key: string): ImageState | undefined {
    return this.#kept.get(key)?.state;
  }

  /** Asks for an image a row draws, unless it is here already. Answers the way to let it go. */
  hold(image: StepImage): () => void {
    const { key } = image;
    const known = this.#kept.get(key);
    const kept = known ?? { state: { state: 'loading' }, users: 0 };
    kept.users += 1;
    // Drawn now, so the most recent.
    this.#kept.delete(key);
    this.#kept.set(key, kept);
    if (known === undefined) this.#ask(image, kept);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      kept.users -= 1;
      this.#trim();
    };
  }

  /** Reads an image that could not be read once more. */
  retry(image: StepImage): void {
    const kept = this.#kept.get(image.key);
    if (kept?.state.state !== 'failed') return;
    kept.state = { state: 'loading' };
    this.#changed();
    this.#ask(image, kept);
  }

  #ask(image: StepImage, kept: Kept): void {
    const settle = (state: ImageState) => {
      kept.state = state;
      this.#trim();
      this.#changed();
    };
    this.#read(image).then(
      (blob) =>
        settle(
          blob !== undefined && blob.size > 0 && IMAGE_TYPES.has(blob.type)
            ? { state: 'ready', blob }
            : { state: 'none' },
        ),
      () => settle({ state: 'failed' }),
    );
  }

  /** Lets go of what no row draws: what is no image at once, and the oldest images past the limit. */
  #trim(): void {
    const unused = [...this.#kept].filter(([, { users }]) => users === 0);
    let ready = 0;
    for (const [key, { state }] of unused.reverse()) {
      if (state.state === 'loading') continue;
      if (state.state === 'ready') ready += 1;
      if (state.state !== 'ready' || ready > IMAGES_KEPT) this.#kept.delete(key);
    }
  }

  #changed(): void {
    this.version += 1;
    for (const listener of this.#listeners) listener();
  }
}
