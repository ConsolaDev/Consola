/**
 * How well the words of a drawn view stand out from what is behind them (WCAG's contrast ratio),
 * from the colours the page computed: each background is laid over the ones behind it, and an
 * element's opacity counts. For tests.
 */

type Rgba = readonly [red: number, green: number, blue: number, alpha: number];

const canvas = document.createElement('canvas');
canvas.width = 1;
canvas.height = 1;
const context = canvas.getContext('2d', { willReadFrequently: true });

/** A computed colour, whatever its space, in sRGB. */
function rgba(colour: string): Rgba {
  if (context === null) throw new Error('This page draws no canvas.');
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = colour;
  context.fillRect(0, 0, 1, 1);
  const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(0, 0, 1, 1).data;
  return [red, green, blue, alpha / 255];
}

const over = (front: Rgba, back: Rgba, opacity = 1): Rgba => {
  const alpha = front[3] * opacity;
  const mix = (index: 0 | 1 | 2) => front[index] * alpha + back[index] * (1 - alpha);
  return [mix(0), mix(1), mix(2), 1];
};

const luminance = ([red, green, blue]: Rgba): number => {
  const [r, g, b] = [red, green, blue].map((each) => {
    const part = each / 255;
    return part <= 0.0405 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
};

const ratio = (one: Rgba, other: Rgba): number => {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
};

/** What is behind an element's words. */
function behind(element: Element): Rgba {
  const layers: Rgba[] = [];
  for (let at: Element | null = element; at !== null; at = at.parentElement) {
    layers.push(rgba(getComputedStyle(at).backgroundColor));
  }
  return layers.reduceRight<Rgba>((back, layer) => over(layer, back), [255, 255, 255, 1]);
}

export interface Words {
  readonly words: string;
  readonly className: string;
  readonly ratio: number;
}

/** The contrast of every word drawn in `root`, the least first. */
export function contrastOf(root: Element): readonly Words[] {
  const found: Words[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const element = node.parentElement;
    const words = node.textContent?.trim() ?? '';
    if (element === null || words === '' || element.closest('.cui-visually-hidden')) continue;
    const style = getComputedStyle(element);
    const back = behind(element);
    let opacity = 1;
    for (let at: Element | null = element; at !== null && at !== root; at = at.parentElement) {
      opacity *= Number(getComputedStyle(at).opacity);
    }
    // Words that are not drawn until the pointer is on them.
    if (opacity === 0) continue;
    // A label that shimmers is drawn with its gradient: each colour of it counts.
    const colours =
      style.backgroundClip === 'text'
        ? (style.backgroundImage.match(/(?:rgba?|color|oklch)\([^()]*\)|#\w+/g) ?? [style.color])
        : [style.color];
    const least = Math.min(
      ...colours.map((colour) => ratio(over(rgba(colour), back, opacity), back)),
    );
    found.push({ words, className: element.className, ratio: least });
  }
  return found.sort((one, other) => one.ratio - other.ratio);
}
