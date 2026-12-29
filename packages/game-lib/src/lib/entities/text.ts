import {
  Color,
  Group,
  Sprite as ThreeSprite,
  SpriteMaterial,
  CanvasTexture,
  LinearFilter,
  NoColorSpace,
  SRGBColorSpace,
  Vector2,
  PerspectiveCamera,
  OrthographicCamera,
  ClampToEdgeWrapping,
} from 'three';
import { BaseNode } from '../core/base-node';
import { GameEntityOptions, GameEntity } from './entity';
import { EntityBuilder } from './builder';
import { createEntity } from './create';
import { UpdateContext, SetupContext } from '../core/base-node-life-cycle';
import { ZylemCamera } from '../camera/zylem-camera';
import { DebugDelegate } from './delegates/debug';
import { Vec2Input, toThreeVector2 } from '../core/vector';
import { deepMergeValues } from '../core/clone-utils';
import type { ZylemFont } from '../fonts/font';
import { visualLoads } from '../graphics/visual-readiness';
import {
  animatedScreenBox,
  anchorFractions,
  anchoredPoint,
  applyViewportPlacement,
  viewportRect,
  viewportSize,
  type ScreenAnchor,
  type ScreenAnimation,
  type ScreenPoint,
  type ViewportRect,
  type ViewportSize,
} from './screen-anchor';

/** @public */
export type ZylemTextOptions = GameEntityOptions & {
  text?: string;
  /** A shared custom font, loaded automatically when this text is created. */
  font?: ZylemFont;
  /** CSS family stack, also used while a custom font loads or if it fails. */
  fontFamily?: string;
  fontSize?: number;
  fontColor?: Color | string;
  backgroundColor?: Color | string | null;
  padding?: number;
  stickToViewport?: boolean;
  /**
   * Viewport point the text is positioned from. When set, `screenPosition` is
   * a pixel offset from it (+x right, +y down) and the text aligns to the same
   * point, so `top-right` text ends at that corner. Without it,
   * `screenPosition` is the text's centre, in pixels or as 0..1 fractions of
   * the viewport.
   */
  screenAnchor?: ScreenAnchor;
  screenAnimation?: ScreenAnimation;
  screenPosition?: Vec2Input;
  zDistance?: number;
};

const textDefaults: ZylemTextOptions = {
  position: undefined,
  text: '',
  fontFamily:
    'Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  fontSize: 18,
  fontColor: '#FFFFFF',
  backgroundColor: null,
  padding: 4,
  stickToViewport: true,
  screenPosition: new Vector2(24, 24),
  zDistance: 1,
};

export class TextBuilder extends EntityBuilder<ZylemText, ZylemTextOptions> {
  protected createEntity(options: Partial<ZylemTextOptions>): ZylemText {
    return new ZylemText(options);
  }
}

export const TEXT_TYPE = Symbol('Text');

export class ZylemText extends GameEntity<ZylemTextOptions> {
  static type = TEXT_TYPE;

  private _sprite: ThreeSprite | null = null;
  private _texture: CanvasTexture | null = null;
  private _canvas: HTMLCanvasElement | null = null;
  private _ctx: CanvasRenderingContext2D | null = null;
  private _animationTime = 0;
  private _cameraRef: ZylemCamera | null = null;
  private _lastCanvasW: number = 0;
  private _lastCanvasH: number = 0;

  constructor(options?: ZylemTextOptions) {
    super();
    this.options = deepMergeValues(textDefaults, options) as ZylemTextOptions;
    this.options.screenPosition = toThreeVector2(
      this.options.screenPosition,
      textDefaults.screenPosition,
    );
    // Add text-specific lifecycle callbacks (only registered once)
    this.prependSetup(this.textSetup.bind(this) as any);
    this.prependUpdate(this.textUpdate.bind(this) as any);
    this.onUnload(this.textDestroy.bind(this) as any);
  }

  public create(): this {
    // Clear previous state to prevent issues on reload
    this._sprite = null;
    this._texture = null;
    this._canvas = null;
    this._ctx = null;
    this._lastCanvasW = 0;
    this._lastCanvasH = 0;
    this.group = new Group();

    // Recreate the sprite
    this.createSprite();

    // Call parent create
    return super.create();
  }

  private createSprite() {
    this._canvas = document.createElement('canvas');
    this._ctx = this._canvas.getContext('2d');
    const material = new SpriteMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      alphaTest: 0.5,
    });
    this._sprite = new ThreeSprite(material);
    this.group?.add(this._sprite);
    this.updateFont(this.options.font);
  }

  private measureAndResizeCanvas(
    text: string,
    fontSize: number,
    font: string,
    padding: number,
  ) {
    if (!this._canvas || !this._ctx) return { sizeChanged: false };
    this._ctx.font = font;
    const metrics = this._ctx.measureText(text);
    const textWidth = Math.ceil(metrics.width);
    const textHeight = Math.ceil(fontSize * 1.4);
    const nextW = Math.max(2, textWidth + padding * 2);
    const nextH = Math.max(2, textHeight + padding * 2);
    const sizeChanged =
      nextW !== this._lastCanvasW || nextH !== this._lastCanvasH;
    this._canvas.width = nextW;
    this._canvas.height = nextH;
    this._lastCanvasW = nextW;
    this._lastCanvasH = nextH;
    return { sizeChanged };
  }

  private drawCenteredText(text: string, font: string) {
    if (!this._canvas || !this._ctx) return;
    this._ctx.font = font;
    this._ctx.textAlign = 'center';
    this._ctx.textBaseline = 'middle';
    this._ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
    if (this.options.backgroundColor) {
      this._ctx.fillStyle = this.toCssColor(this.options.backgroundColor);
      this._ctx.fillRect(0, 0, this._canvas.width, this._canvas.height);
    }
    this._ctx.fillStyle = this.toCssColor(this.options.fontColor ?? '#FFFFFF');
    this._ctx.fillText(text, this._canvas.width / 2, this._canvas.height / 2);
  }

  private updateTexture(sizeChanged: boolean) {
    if (!this._canvas || !this._sprite) return;
    // Color fonts carry an sRGB palette. Keep legacy fontFamily labels unchanged.
    const colorSpace = this.options.font ? SRGBColorSpace : NoColorSpace;
    if (sizeChanged || this._texture?.colorSpace !== colorSpace) {
      this._texture?.dispose();
      this._texture = new CanvasTexture(this._canvas);
      this._texture.colorSpace = colorSpace;
      this._texture.minFilter = LinearFilter;
      this._texture.magFilter = LinearFilter;
      this._texture.wrapS = ClampToEdgeWrapping;
      this._texture.wrapT = ClampToEdgeWrapping;
      this._sprite.material.map = this._texture;
      this._sprite.material.needsUpdate = true;
    }
    this._texture.needsUpdate = true;
  }

  private redrawText(_text: string) {
    if (!this._canvas || !this._ctx) return;
    const fontSize = this.options.fontSize ?? 18;
    const fontFamily =
      this.options.fontFamily ?? (textDefaults.fontFamily as string);
    const font = this.options.font?.loaded
      ? this.options.font.css(fontSize, fontFamily)
      : `${fontSize}px ${fontFamily}`;
    const padding = this.options.padding ?? 4;

    const { sizeChanged } = this.measureAndResizeCanvas(
      _text,
      fontSize,
      font,
      padding,
    );
    this.drawCenteredText(_text, font);
    this.updateTexture(Boolean(sizeChanged));

    if (this.options.stickToViewport && this._cameraRef) {
      this.updateStickyTransform();
    } else {
      this.updateWorldSpriteScale();
    }
  }

  private toCssColor(color: Color | string): string {
    if (typeof color === 'string') return color;
    const c = color instanceof Color ? color : new Color(color as any);
    return `#${c.getHexString()}`;
  }

  private textSetup(params: SetupContext<ZylemTextOptions>) {
    this._animationTime = 0;
    this._cameraRef = (params.camera as unknown) as ZylemCamera | null;
    if (this.options.stickToViewport && this._cameraRef) {
      (this._cameraRef.camera as any).add(this.group);
      this.updateStickyTransform();
    }
  }

  private textUpdate(params: UpdateContext<ZylemTextOptions>) {
    if (!this._sprite) return;
    if (this.options.stickToViewport && this._cameraRef) {
      if (this.options.screenAnimation?.type) this._animationTime += params.delta;
      this.updateStickyTransform();
    }
  }

  /** Where the text's pivot goes on screen, in pixels from the top-left. */
  private screenPoint(viewport: ViewportSize): ScreenPoint {
    const position = toThreeVector2(
      this.options.screenPosition,
      textDefaults.screenPosition,
    );
    if (this.options.screenAnchor) {
      return anchoredPoint(this.options.screenAnchor, position, viewport);
    }
    const isFractionX = position.x >= 0 && position.x <= 1;
    const isFractionY = position.y >= 0 && position.y <= 1;
    return {
      x: isFractionX ? position.x * viewport.width : position.x,
      y: isFractionY ? position.y * viewport.height : position.y,
    };
  }

  private updateWorldSpriteScale() {
    if (!this._canvas || !this._sprite) return;
    const aspect = this._canvas.width / Math.max(1, this._canvas.height);
    const fontSize = Math.max(1, this.options.fontSize ?? 18);
    const scaleY = Math.max(0.25, fontSize / 32);
    const scaleX = scaleY * aspect;
    this._sprite.scale.set(scaleX, scaleY, 1);
  }

  /** Point of the text placed on its screen position, as 0..1 fractions of its box. */
  private pivot(): ScreenPoint {
    return this.options.screenAnchor
      ? anchorFractions(this.options.screenAnchor)
      : { x: 0.5, y: 0.5 };
  }

  private screenBox(viewport: ViewportSize) {
    return animatedScreenBox(
      this.screenPoint(viewport),
      { width: this._canvas!.width, height: this._canvas!.height },
      this.options.screenAnimation,
      this._animationTime,
    );
  }

  /** Where the text is drawn on the viewport, or `null` while it is not pinned to it. */
  getScreenRect(): ViewportRect | null {
    if (!this.options.stickToViewport || !this._cameraRef || !this._canvas) {
      return null;
    }
    const viewport = viewportSize(this._cameraRef);
    const { point, size } = this.screenBox(viewport);
    return viewportRect(point, this.pivot(), size, viewport);
  }

  private updateStickyTransform() {
    if (!this._sprite || !this._cameraRef || !this._canvas) return;
    const vw = Math.max(1, this._cameraRef.screenResolution?.x ?? 1);
    const vh = Math.max(1, this._cameraRef.screenResolution?.y ?? 1);

    const rawPos = this.options.screenPosition as any;
    const defPos = textDefaults.screenPosition as any;
    const defX: number = defPos?.x ?? 0;
    const defY: number = defPos?.y ?? 0;
    let posX: number = defX;
    let posY: number = defY;
    if (rawPos != null) {
      if (Array.isArray(rawPos)) {
        posX = rawPos[0] ?? defX;
        posY = rawPos[1] ?? defY;
      } else {
        posX = rawPos.x ?? defX;
        posY = rawPos.y ?? defY;
      }
    }

    let pointX: number;
    let pointY: number;
    let pivotX: number;
    let pivotY: number;
    if (this.options.screenAnchor) {
      const frac = anchorFractions(this.options.screenAnchor);
      pointX = frac.x * vw + posX;
      pointY = frac.y * vh + posY;
      pivotX = frac.x;
      pivotY = frac.y;
    } else {
      pointX = posX >= 0 && posX <= 1 ? posX * vw : posX;
      pointY = posY >= 0 && posY <= 1 ? posY * vh : posY;
      pivotX = 0.5;
      pivotY = 0.5;
    }

    applyViewportPlacement(
      this._cameraRef.camera as PerspectiveCamera | OrthographicCamera,
      vw,
      vh,
      pointX,
      pointY,
      pivotX,
      pivotY,
      this._canvas.width,
      this._canvas.height,
      this.options.zDistance ?? 1,
      this.options.screenAnimation,
      this._animationTime,
      this._sprite,
      this.group,
    );
  }

  /** Switch faces, or omit the font to restore the CSS family stack. */
  updateFont(font?: ZylemFont) {
    this.options.font = font;
    visualLoads.clear(this);
    const canvas = this._canvas;
    if (!canvas) return;
    this.redrawText(this.options.text ?? '');
    if (!font || font.loaded) return;

    const done = visualLoads.begin(this);
    void font.load().then(
      () => {
        // A reload, font switch or unload can retire this request.
        if (this._canvas === canvas && this.options.font === font) {
          this.redrawText(this.options.text ?? '');
          done(true);
        }
      },
      error => {
        done(false);
        if (this._canvas === canvas && this.options.font === font) {
          console.warn(`Could not load font "${font.family}". Using fontFamily.`, error);
        }
      },
    );
  }

  updateText(text: string) {
    this.options.text = text;
    this.redrawText(text);
  }

  buildInfo(): Record<string, any> {
    const delegate = new DebugDelegate(this as any);
    const baseInfo = delegate.buildDebugInfo();

    return {
      ...baseInfo,
      type: String(ZylemText.type),
      text: this.options.text ?? '',
      sticky: this.options.stickToViewport,
    };
  }

  /**
   * Dispose of Three.js resources when the entity is destroyed.
   */
  private textDestroy(): void {
    // Dispose texture
    this._texture?.dispose();

    // Dispose sprite material
    if (this._sprite?.material) {
      (this._sprite.material as SpriteMaterial).dispose();
    }

    // Remove sprite from group
    if (this._sprite) {
      this._sprite.removeFromParent();
    }

    // Remove group from parent (camera or scene)
    this.group?.removeFromParent();

    // Clear references
    this._sprite = null;
    this._texture = null;
    this._canvas = null;
    this._ctx = null;
    this._cameraRef = null;
  }
}

type TextOptions = BaseNode | Partial<ZylemTextOptions>;

export function createText(...args: Array<TextOptions>): ZylemText {
  return createEntity<ZylemText, ZylemTextOptions>({
    args,
    defaultConfig: { ...textDefaults },
    EntityClass: ZylemText,
    BuilderClass: TextBuilder,
    entityType: ZylemText.type,
    cloneFactory: options => createText(options ?? {}),
  });
}
