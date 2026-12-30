import {
	AmbientLight,
	DirectionalLight,
	type Material,
	type Mesh,
	type Object3D,
	OrthographicCamera,
	Scene,
	SkinnedMesh,
	Texture,
} from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { getObjectBounds } from '../debug/frame-object';
import type { DialogArt } from './dialog-definition';

interface MountedArt {
	update(time: number): void;
	dispose(): void;
}

const noop = () => {};

/** The parent positions and animates the box in unscaled design pixels. */
export function mountDialogArt(
	box: HTMLElement,
	art: DialogArt,
	resolveObject?: (src: string) => Object3D | undefined
): MountedArt {
	if (!art.src) return { update: noop, dispose: noop };
	const doc = box.ownerDocument;
	const node = doc.createElement(art.kind === 'image' ? 'img' : 'canvas');
	node.style.cssText = 'display:block;width:100%;height:100%;image-rendering:pixelated';
	node.setAttribute('aria-hidden', 'true');
	box.append(node);
	if (art.kind === 'image') {
		const image = node as HTMLImageElement;
		image.alt = '';
		image.draggable = false;
		image.style.objectFit = art.fit && art.fit !== 'stretch' ? art.fit : 'fill';
		image.src = art.src;
		return { update: noop, dispose: () => image.remove() };
	}

	const canvas = node as HTMLCanvasElement;
	// Limit allocations even when an imported document has oversized boxes.
	canvas.width = Math.max(1, Math.min(4096, Math.ceil(parseFloat(box.style.width))));
	canvas.height = Math.max(1, Math.min(4096, Math.ceil(parseFloat(box.style.height))));
	if (art.kind === 'object3d') return mountModel(canvas, art.src, resolveObject);

	const image = doc.createElement('img');
	const context = canvas.getContext('2d');
	const width = art.kind === 'sprite' ? art.frameWidth : art.tileWidth;
	const height = art.kind === 'sprite' ? art.frameHeight : art.tileHeight;
	let columns = 0;
	let elapsed = 0;
	let drawn = -1;
	const update = (time: number) => {
		elapsed = time;
		if (!context || !columns) return;
		const frame =
			art.kind === 'tile'
				? (art.index ?? 0)
				: (art.frame ?? 0) + (Math.floor(Math.max(0, time) * (art.fps ?? 0)) % (art.frames ?? 1));
		if (frame === drawn) return;
		drawn = frame;
		const x = (frame % columns) * width;
		const y = Math.floor(frame / columns) * height;
		context.imageSmoothingEnabled = false;
		context.clearRect(0, 0, canvas.width, canvas.height);
		if (art.kind === 'sprite') {
			context.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
			return;
		}
		// Crop before repeating so adjacent atlas cells never bleed into an edge.
		const tile = doc.createElement('canvas');
		tile.width = Math.min(4096, width);
		tile.height = Math.min(4096, height);
		tile.getContext('2d')?.drawImage(image, x, y, width, height, 0, 0, tile.width, tile.height);
		const pattern = context.createPattern(tile, 'repeat');
		if (!pattern) return;
		const scale = art.scale ?? 1;
		context.fillStyle = pattern;
		context.scale(scale, scale);
		context.fillRect(0, 0, canvas.width / scale, canvas.height / scale);
	};
	image.onload = () => {
		columns = Math.floor(image.naturalWidth / width);
		update(elapsed);
	};
	image.src = art.src;
	return {
		update,
		dispose() {
			image.onload = null;
			canvas.remove();
		},
	};
}

// All pieces share one offscreen renderer. Each keeps a flat snapshot, so there
// is no second render loop and no interference with the stage renderer.
// Zylem primitives use node materials, which need the same renderer as the
// stage even on devices using Three's WebGL2 fallback.
let renderer: WebGPURenderer | undefined;
let modelCount = 0;

function mountModel(
	canvas: HTMLCanvasElement,
	src: string,
	resolveObject?: (src: string) => Object3D | undefined
): MountedArt {
	let disposed = false;
	modelCount++;
	const draw = async () => {
		let object = resolveObject?.(src);
		// Creator serves GLBs at extensionless /api/.../raw endpoints.
		if (
			!object &&
			(/^(?:\.{0,2}\/|https?:|blob:|data:)/i.test(src) || /\.(glb|gltf)(?:[?#]|$)/i.test(src))
		) {
			const { assetManager } = await import('../core/asset-manager');
			if (disposed) return;
			object = (await assetManager.loadGLTF(src)).object;
		}
		if (disposed || !object) return;
		const target = (renderer ??= new WebGPURenderer({ alpha: true, antialias: true }));
		await target.init();
		if (!disposed) renderSnapshot(target, canvas, object);
	};
	void draw().catch((error) => {
		if (!disposed) console.warn('Dialog: could not render model', src, error);
	});
	return {
		update: noop,
		dispose() {
			if (disposed) return;
			disposed = true;
			canvas.remove();
			if (--modelCount === 0 && renderer) {
				void renderer.dispose();
				renderer = undefined;
			}
		},
	};
}

function renderSnapshot(renderer: WebGPURenderer, canvas: HTMLCanvasElement, source: Object3D) {
	const scene = new Scene();
	const model = clone(source);
	// Three attaches renderer-specific disposal listeners to drawn resources.
	// Isolate them from the live entity and from the asset manager's cache.
	const owned = new Set<{ dispose(): void }>();
	const copyMaterial = (material: Material) => {
		const copy = material.clone();
		owned.add(copy);
		for (const [key, value] of Object.entries(copy)) {
			if (value instanceof Texture) {
				const texture = value.clone();
				Reflect.set(copy, key, texture);
				owned.add(texture);
			}
		}
		return copy;
	};
	try {
		model.traverse((node) => {
			if (node instanceof SkinnedMesh) owned.add(node.skeleton);
			const mesh = node as Mesh;
			if (mesh.geometry) {
				mesh.geometry = mesh.geometry.clone();
				owned.add(mesh.geometry);
			}
			if (mesh.material) {
				mesh.material = Array.isArray(mesh.material)
					? mesh.material.map(copyMaterial)
					: copyMaterial(mesh.material);
			}
		});
		const light = new DirectionalLight(0xffffff, 2.5);
		light.position.set(2, 3, 4);
		scene.add(model, light, new AmbientLight(0xffffff, 1.5));
		const { width, height, center, maxDim } = getObjectBounds(model);
		const aspect = canvas.width / canvas.height;
		const halfY = Math.max(width / aspect, height) / 2;
		const halfX = halfY * aspect;
		const camera = new OrthographicCamera(-halfX, halfX, halfY, -halfY, 0, 2 * maxDim);
		camera.position.copy(center);
		camera.position.z += maxDim;
		renderer.setSize(canvas.width, canvas.height, false);
		renderer.render(scene, camera);
		canvas.getContext('2d')?.drawImage(renderer.domElement, 0, 0);
	} finally {
		for (const resource of owned) resource.dispose();
	}
}
