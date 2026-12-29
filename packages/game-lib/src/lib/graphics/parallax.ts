import { ClampToEdgeWrapping, MirroredRepeatWrapping, RepeatWrapping } from 'three';
import type { OrthographicCamera, Sprite, Texture } from 'three';
import type { ImageRepeat } from './canvas-images';

interface ParallaxMotion {
	x: number;
	y: number;
	tileWidth: number;
	tileHeight: number;
	repeatX: ImageRepeat;
	repeatY: ImageRepeat;
	factorX: number;
	factorY: number;
	pixelSnap?: boolean;
}

export function parallaxWrapping(mode: ImageRepeat) {
	return mode === 'none' ? ClampToEdgeWrapping : mode === 'mirror' ? MirroredRepeatWrapping : RepeatWrapping;
}

/** Use the committed projection for each render pass, after camera movement and zoom. */
export function projectParallax(
	sprite: Sprite, texture: Texture, camera: OrthographicCamera, motion: ParallaxMotion, z: number
): void {
	const { x, y, tileWidth, tileHeight, repeatX, repeatY, factorX, factorY, pixelSnap } = motion;
	const cx = camera.position.x + (camera.left + camera.right) / 2;
	const cy = camera.position.y + (camera.top + camera.bottom) / 2;
	const w = (camera.right - camera.left) / camera.zoom;
	const h = (camera.top - camera.bottom) / camera.zoom;
	const left = cx - w / 2;
	const top = cy + h / 2;
	let originX = x + left * (1 - factorX);
	let originY = y + top * (1 - factorY);
	if (pixelSnap) {
		originX = Math.round(originX);
		originY = Math.round(originY);
	}
	const tileX = repeatX !== 'none';
	const tileY = repeatY !== 'none';
	sprite.position.set(tileX ? cx : originX + tileWidth / 2, tileY ? cy : originY - tileHeight / 2, z);
	sprite.scale.set(tileX ? w : tileWidth, tileY ? h : tileHeight, 1);
	texture.repeat.set(tileX ? w / tileWidth : 1, tileY ? h / tileHeight : 1);
	// UVs start at the bottom left. Two tiles preserve mirror parity.
	texture.offset.set(tileX ? ((left - originX) / tileWidth) % 2 : 0,
		tileY ? (1 + (top - h - originY) / tileHeight) % 2 : 0);
	sprite.updateMatrixWorld();
}
