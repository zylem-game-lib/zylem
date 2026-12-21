/** @public */
export interface FontOptions {
  /** A single family name, without CSS quotes. */
  family: string;
  /** URL of a browser-compatible font file, for example a WOFF2 asset. */
  src: string | URL;
  weight?: number;
  style?: 'normal' | 'italic' | 'oblique';
}

/**
 * A reusable font face. Text entities and their clones share its load.
 * @public
 */
export class ZylemFont {
  readonly family: string;
  readonly src: string;
  readonly weight: number;
  readonly style: NonNullable<FontOptions['style']>;
  private loadPromise?: Promise<void>;
  private ready = false;

  constructor({ family, src, weight = 400, style = 'normal' }: FontOptions) {
    this.family = family;
    this.src = String(src);
    this.weight = weight;
    this.style = style;
  }

  get loaded(): boolean {
    return this.ready;
  }

  /** Optional preload. A failed load can be retried. */
  load(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.register().catch(error => {
        this.loadPromise = undefined;
        throw error;
      });
    }
    return this.loadPromise;
  }

  private async register(): Promise<void> {
    const face = new FontFace(
      this.family,
      `url(${JSON.stringify(this.src)})`,
      { weight: String(this.weight), style: this.style },
    );
    await face.load();
    document.fonts.add(face);
    this.ready = true;
  }

  /** Canvas font shorthand with a CSS family stack for missing glyphs. */
  css(size: number, fallback: string): string {
    return `${this.style} ${this.weight} ${size}px ${JSON.stringify(this.family)}, ${fallback}`;
  }
}

/**
 * Define once and pass to the `font` option of any number of text entities.
 * @public
 */
export function createFont(options: FontOptions): ZylemFont {
  return new ZylemFont(options);
}
