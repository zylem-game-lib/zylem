import type { Object3D, Sprite, Texture, TextureLoader } from 'three';
import { loadVisualTexture } from '../graphics/visual-readiness';

const loads = new WeakMap<Texture, Promise<boolean>>();

/** Keep sprite creation synchronous while allowing previews to wait for the image. */
export function loadSpriteTexture(loader: TextureLoader, file: string): Texture {
	const { texture, ready } = loadVisualTexture(loader, file);
	loads.set(texture, ready);
	return texture;
}

/** A sprite uses one visible frame, either a single image or a window into a sheet. */
export function pendingSpriteTexture(group: Object3D): Promise<boolean> | undefined {
	const sprite = group.children.find((child): child is Sprite => child.visible && (child as Sprite).isSprite);
	const map = sprite?.material.map;
	return map && !map.image ? loads.get(map) : undefined;
}
