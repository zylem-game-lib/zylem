/**
 * Viewport placement shared by the camera-attached HUD entities.
 *
 * Text, rects, and cooldown icons all pin a canvas-drawn sprite to a point on
 * screen by parenting it to the camera and placing it on a plane `zDistance`
 * in front of the lens. This module holds what they share: the named viewport
 * anchors, the viewport size layouts resolve against, and the camera-local
 * transform for a box of a given pixel size pinned to a point on screen.
 */
import type { OrthographicCamera, PerspectiveCamera } from 'three';
import type { ZylemCamera } from '../camera/zylem-camera';
import type { ViewportSize } from '../device/mobile';

export type { ViewportSize };

/**
 * Reference point on the viewport for positioning UI elements.
 * The offset in `screenPosition` is applied relative to this anchor.
 */
export type ScreenAnchor =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'center-left'
  | 'center'
  | 'center-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';

/** Fractional viewport coordinates for each anchor point. */
const ANCHOR_FRACTIONS: Record<ScreenAnchor, { x: number; y: number }> = {
  'top-left': { x: 0, y: 0 },
  'top-center': { x: 0.5, y: 0 },
  'top-right': { x: 1, y: 0 },
  'center-left': { x: 0, y: 0.5 },
  center: { x: 0.5, y: 0.5 },
  'center-right': { x: 1, y: 0.5 },
  'bottom-left': { x: 0, y: 1 },
  'bottom-center': { x: 0.5, y: 1 },
  'bottom-right': { x: 1, y: 1 },
};

export interface ScreenPoint {
  x: number;
  y: number;
}

/** Loop around an element's authored position, driven by game time. */
export interface ScreenAnimation {
  type?: 'none' | 'float' | 'sway' | 'pulse';
  /** Seconds per cycle. */
  duration?: number;
  /** Peak displacement in pixels, or percent for pulse. */
  amount?: number;
}

/** Keep the rendered box and the editor's hit target on the same frame. */
export function animatedScreenBox(
  point: ScreenPoint,
  size: ViewportSize,
  animation: ScreenAnimation | undefined,
  elapsed: number,
) {
  if (!animation?.type || animation.type === 'none') return { point, size };
  const period = Math.max(0.1, animation.duration ?? 2);
  const offset = Math.sin(elapsed * 2 * Math.PI / period) * (animation.amount ?? 6);
  if (animation.type === 'pulse') {
    const scale = Math.max(0.01, 1 + offset / 100);
    return { point, size: { width: size.width * scale, height: size.height * scale } };
  }
  if (animation.type === 'float') point = { ...point, y: point.y - offset };
  if (animation.type === 'sway') point = { ...point, x: point.x + offset };
  return { point, size };
}

/**
 * Where an anchor sits on the viewport, as 0..1 fractions from the top-left.
 * Unknown values fall back to `top-left`, since options can come from
 * untyped scene data.
 */
export function anchorFractions(anchor: ScreenAnchor): ScreenPoint {
  return ANCHOR_FRACTIONS[anchor] ?? ANCHOR_FRACTIONS['top-left'];
}

/**
 * The point `offset` pixels from `anchor`, in pixels from the viewport's
 * top-left. Positive x is right, positive y is down.
 */
export function anchoredPoint(
  anchor: ScreenAnchor,
  offset: ScreenPoint,
  viewport: ViewportSize,
): ScreenPoint {
  const fraction = anchorFractions(anchor);
  return {
    x: fraction.x * viewport.width + offset.x,
    y: fraction.y * viewport.height + offset.y,
  };
}

/**
 * The size HUD layouts resolve against: the camera's render resolution, which
 * its projection is built from. A game with a fixed internal resolution
 * renders at that size and scales the canvas, so the HUD scales with it.
 */
export function viewportSize(
  camera: Pick<ZylemCamera, 'screenResolution'> | null | undefined,
): ViewportSize {
  return {
    width: Math.max(1, camera?.screenResolution?.x ?? 1),
    height: Math.max(1, camera?.screenResolution?.y ?? 1),
  };
}

/**
 * Half the width and height of the visible plane `zDistance` in front of the
 * camera, in camera-local units.
 */
export function viewPlaneHalfExtents(
  camera: PerspectiveCamera | OrthographicCamera,
  zDistance: number,
): { halfWidth: number; halfHeight: number } {
  const zoom = camera.zoom || 1;
  if ((camera as PerspectiveCamera).isPerspectiveCamera) {
    const perspective = camera as PerspectiveCamera;
    const halfHeight =
      (Math.tan((perspective.fov * Math.PI) / 180 / 2) * zDistance) / zoom;
    return { halfWidth: halfHeight * perspective.aspect, halfHeight };
  }
  if ((camera as OrthographicCamera).isOrthographicCamera) {
    const orthographic = camera as OrthographicCamera;
    return {
      halfWidth: (orthographic.right - orthographic.left) / 2 / zoom,
      halfHeight: (orthographic.top - orthographic.bottom) / 2 / zoom,
    };
  }
  return { halfWidth: 1, halfHeight: 1 };
}

/** A box on the viewport, as 0..1 fractions of its size from the top-left. */
export interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The box {@link placeOnViewport} draws for the same `point`, `pivot`, and
 * `size`, as fractions of the viewport. Fractions hold whether the canvas is
 * shown at its render resolution or scaled.
 */
export function viewportRect(
  point: ScreenPoint,
  pivot: ScreenPoint,
  size: ViewportSize,
  viewport: ViewportSize,
): ViewportRect {
  return {
    left: (point.x - pivot.x * size.width) / viewport.width,
    top: (point.y - pivot.y * size.height) / viewport.height,
    width: size.width / viewport.width,
    height: size.height / viewport.height,
  };
}

/**
 * Implemented by entities that can be pinned to the viewport. The editor's
 * Select tool tests the pointer against this box, since a HUD element has no
 * collider for the physics raycast to find.
 */
export interface ScreenRectProvider {
  /** Where the entity is drawn on screen, or `null` while it is not pinned to the viewport. */
  getScreenRect(): ViewportRect | null;
}

export function hasScreenRect(obj: unknown): obj is ScreenRectProvider {
  return (
    Boolean(obj) &&
    typeof (obj as ScreenRectProvider).getScreenRect === 'function'
  );
}

/** Whether an entity is a HUD element: one built to be pinned to the viewport, with that turned on. */
export function isHudEntity(entity: unknown): entity is ScreenRectProvider {
  if (!hasScreenRect(entity)) return false;
  const options = (entity as { options?: { stickToViewport?: boolean } })
    .options;
  return options?.stickToViewport === true;
}

export interface ViewportPlacementInput {
  camera: PerspectiveCamera | OrthographicCamera;
  viewport: ViewportSize;
  /** Where the pivot goes, in pixels from the viewport's top-left. */
  point: ScreenPoint;
  /** Point of the element placed on `point`, as 0..1 fractions of its box from the top-left. */
  pivot: ScreenPoint;
  /** Element size in pixels. */
  size: ViewportSize;
  zDistance: number;
}

export interface ViewportPlacement {
  /** Camera-local position of the element's centre. */
  position: { x: number; y: number; z: number };
  /** Scale that draws a unit sprite at the element's pixel size. */
  scale: { x: number; y: number };
}

/**
 * Camera-local transform that draws a box `size` pixels big with its `pivot`
 * on `point`, on the plane `zDistance` in front of the lens.
 */
export function placeOnViewport(input: ViewportPlacementInput): ViewportPlacement {
  const zDistance = Math.max(0.001, input.zDistance);
  const { halfWidth, halfHeight } = viewPlaneHalfExtents(input.camera, zDistance);
  const unitsPerPixel = (halfHeight * 2) / input.viewport.height;
  const scaleX = Math.max(0.0001, input.size.width * unitsPerPixel);
  const scaleY = Math.max(0.0001, input.size.height * unitsPerPixel);
  const ndcX = (input.point.x / input.viewport.width) * 2 - 1;
  const ndcY = 1 - (input.point.y / input.viewport.height) * 2;
  return {
    position: {
      x: ndcX * halfWidth + (0.5 - input.pivot.x) * scaleX,
      y: ndcY * halfHeight + (input.pivot.y - 0.5) * scaleY,
      z: -zDistance,
    },
    scale: { x: scaleX, y: scaleY },
  };
}

/**
 * Zero-allocation variant of {@link placeOnViewport} + {@link animatedScreenBox}
 * for steady-state HUD updates. Computes camera-local position and scale directly
 * with scalar math and writes straight to the target Three.js objects.
 */
export function applyViewportPlacement(
  camera: PerspectiveCamera | OrthographicCamera,
  viewportWidth: number,
  viewportHeight: number,
  pointX: number,
  pointY: number,
  pivotX: number,
  pivotY: number,
  sizeWidth: number,
  sizeHeight: number,
  rawZDistance: number,
  animation: ScreenAnimation | undefined,
  elapsed: number,
  sprite: { scale: { set(x: number, y: number, z: number): unknown } },
  group: { position: { set(x: number, y: number, z: number): unknown } } | null | undefined,
  mesh?: { scale: { set(x: number, y: number, z: number): unknown } } | null,
): void {
  let px = pointX;
  let py = pointY;
  let sw = sizeWidth;
  let sh = sizeHeight;

  const animType = animation?.type;
  if (animType && animType !== 'none') {
    const period = Math.max(0.1, animation!.duration ?? 2);
    const offset = Math.sin((elapsed * 2 * Math.PI) / period) * (animation!.amount ?? 6);
    if (animType === 'pulse') {
      const scale = Math.max(0.01, 1 + offset / 100);
      sw *= scale;
      sh *= scale;
    } else if (animType === 'float') {
      py -= offset;
    } else if (animType === 'sway') {
      px += offset;
    }
  }

  const zDistance = Math.max(0.001, rawZDistance);
  const zoom = camera.zoom || 1;
  let halfWidth = 1;
  let halfHeight = 1;
  if ((camera as PerspectiveCamera).isPerspectiveCamera) {
    const perspective = camera as PerspectiveCamera;
    halfHeight = (Math.tan((perspective.fov * Math.PI) / 180 / 2) * zDistance) / zoom;
    halfWidth = halfHeight * perspective.aspect;
  } else if ((camera as OrthographicCamera).isOrthographicCamera) {
    const orthographic = camera as OrthographicCamera;
    halfWidth = (orthographic.right - orthographic.left) / 2 / zoom;
    halfHeight = (orthographic.top - orthographic.bottom) / 2 / zoom;
  }

  const unitsPerPixel = (halfHeight * 2) / viewportHeight;
  const scaleX = Math.max(0.0001, sw * unitsPerPixel);
  const scaleY = Math.max(0.0001, sh * unitsPerPixel);
  const ndcX = (px / viewportWidth) * 2 - 1;
  const ndcY = 1 - (py / viewportHeight) * 2;

  sprite.scale.set(scaleX, scaleY, 1);
  if (mesh) mesh.scale.set(scaleX, scaleY, 1);
  group?.position.set(
    ndcX * halfWidth + (0.5 - pivotX) * scaleX,
    ndcY * halfHeight + (pivotY - 0.5) * scaleY,
    -zDistance,
  );
}
