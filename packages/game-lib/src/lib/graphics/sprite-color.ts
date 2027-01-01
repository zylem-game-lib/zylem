import { Color } from 'three';
import type { Node } from 'three/webgpu';
import { materialColor, sRGBTransferOETF, vec3, vec4 } from 'three/tsl';

/**
 * Build a TSL expression from a sprite's sampled linear RGB. Zylem supplies
 * the current image or sheet frame and preserves the source alpha.
 * @public
 */
export type SpriteColorShader = (rgb: Node<'vec3'>) => Node<'vec3'>;

export function spriteColorNode(shader?: SpriteColorShader | null) {
	// Explicitly track the texture transform even when a frame change
	// coincides with the sprite stopping and its world matrix stays put.
	if (!shader) return materialColor;
	// Three types materialColor as RGB, but with a map it includes texture alpha.
	const sample = materialColor as unknown as Node<'vec4'>;
	return vec4(shader(sample.rgb), sample.a);
}

/**
 * Swap a small palette of #RRGGBB colors in a single sprite draw. Matches
 * the original sRGB bytes, so one replacement can never trigger another.
 * Use nearest filtering to avoid blending colors between pixels.
 * @public
 */
export function createPaletteSwap(palette: Readonly<Record<string, string>>): SpriteColorShader {
	const pairs = Object.entries(palette).map(([from, to]) => {
		const hex = /^#[0-9a-f]{6}$/i;
		if (!hex.test(from) || !hex.test(to)) {
			throw new TypeError('Sprite palettes require #RRGGBB source and destination colors.');
		}
		const bytes = parseInt(from.slice(1), 16);
		const target = new Color(to);
		return {
			source: vec3(bytes >> 16, (bytes >> 8) & 255, bytes & 255),
			replacement: vec3(target.r, target.g, target.b),
		};
	});
	return rgb => {
		// Textures are sampled in linear light. Quantize once in the artist's
		// color space so neighboring dark shades remain distinguishable.
		const sourceBytes = (sRGBTransferOETF(rgb) as Node<'vec3'>).mul(255).round();
		let result = rgb;
		for (const { source, replacement } of pairs) {
			result = sourceBytes.equal(source).all().select(replacement, result);
		}
		return result;
	};
}
