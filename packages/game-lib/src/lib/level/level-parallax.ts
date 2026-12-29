import { Group, NearestFilter, Sprite, SpriteMaterial, SRGBColorSpace, Texture, type OrthographicCamera } from 'three';
import type { LevelDocument, LevelParallaxLayer } from '@zylem/bridge';
import { loadImage } from '../graphics/canvas-images';
import { parallaxWrapping, projectParallax } from '../graphics/parallax';
import { visualLoads } from '../graphics/visual-readiness';
import { EMPTY_LEVEL_READY } from './level-readiness';

interface MountedLayer {
	layer: LevelParallaxLayer;
	order: number;
	ready: Promise<void>;
	sprite?: Sprite;
}

function configure(sprite: Sprite, layer: LevelParallaxLayer, order: number): void {
	sprite.name = layer.name;
	sprite.renderOrder = order;
	sprite.material.opacity = layer.opacity;
	const texture = sprite.material.map!;
	const wrapS = parallaxWrapping(layer.repeatX);
	const wrapT = parallaxWrapping(layer.repeatY);
	if (texture.wrapS !== wrapS || texture.wrapT !== wrapT) {
		texture.wrapS = wrapS;
		texture.wrapT = wrapT;
		texture.needsUpdate = true;
	}
	sprite.onBeforeRender = (_renderer, _scene, current) => {
		const camera = current as OrthographicCamera;
		// Side, top and isometric editor cameras are also orthographic. Hide the
		// sprite for this pass without disabling its callback for the next view.
		const axes = camera.matrixWorld.elements;
		if (!camera.isOrthographicCamera || axes[10] < 0.99999 || axes[5] < 0.99999) {
			sprite.material.opacity = 0;
			return;
		}
		sprite.material.opacity = layer.opacity;
		projectParallax(sprite, texture, camera, layer, Math.min(-1, order * 0.001));
	};
}

function release({ sprite }: MountedLayer): void {
	if (!sprite) return;
	sprite.removeFromParent();
	sprite.material.map?.dispose();
	sprite.material.dispose();
}

/** Backgrounds share decoded artwork but have independent wrapping and scroll offsets. */
export class LevelParallax {
	readonly root = new Group();
	private layers = new Map<string, MountedLayer>();
	private images = new Map<string, Promise<HTMLImageElement>>();

	constructor(private readonly notice: (message: string) => void) {
		this.root.name = 'level-parallax';
		this.root.renderOrder = -1;
	}

	async sync(parent: Group, document: LevelDocument): Promise<void> {
		const layers = document.parallaxLayers;
		if (!layers?.length) {
			this.clear();
			return;
		}
		if (!this.root.parent) parent.add(this.root);
		const back = document.tilemap?.layers.reduce((min, layer) => Math.min(min, layer.order), 0) ?? 0;
		const next = new Map<string, MountedLayer>();
		const images = new Map<string, Promise<HTMLImageElement>>();
		for (const [index, layer] of layers.entries()) {
			if (!layer.visible || layer.opacity <= 0 || !layer.image || next.has(layer.id)) continue;
			if (!(layer.tileWidth > 0 && layer.tileHeight > 0) ||
				![layer.tileWidth, layer.tileHeight, layer.x, layer.y, layer.factorX, layer.factorY, layer.opacity].every(Number.isFinite)) continue;
			const image = images.get(layer.image) ?? this.images.get(layer.image) ?? loadImage(layer.image);
			images.set(layer.image, image);
			const order = back - layers.length + index;
			const previous = this.layers.get(layer.id);
			if (previous?.layer.image === layer.image) {
				previous.layer = layer;
				previous.order = order;
				if (previous.sprite) configure(previous.sprite, layer, order);
				this.layers.delete(layer.id);
				next.set(layer.id, previous);
			} else {
				const entry: MountedLayer = { layer, order, ready: EMPTY_LEVEL_READY };
				next.set(layer.id, entry);
				entry.ready = this.mount(entry, image);
			}
		}
		for (const removed of this.layers.values()) release(removed);
		this.layers = next;
		this.images = images;
		// A missing image stays nonfatal for play, but cannot stand in for a saved frame.
		visualLoads.clear(this.root);
		const done = visualLoads.begin(this.root);
		const entries = [...next.values()];
		await Promise.all(entries.map(entry => entry.ready));
		done(entries.every(entry => !!entry.sprite));
	}

	private async mount(entry: MountedLayer, pending: Promise<HTMLImageElement>): Promise<void> {
		const { id } = entry.layer;
		let image: HTMLImageElement;
		try {
			image = await pending;
		} catch {
			if (this.layers.get(id) === entry) this.notice(`Could not load parallax image for “${entry.layer.name}”.`);
			return;
		}
		if (this.layers.get(id) !== entry) return;
		const texture = new Texture(image);
		texture.colorSpace = SRGBColorSpace;
		texture.minFilter = texture.magFilter = NearestFilter;
		texture.generateMipmaps = false;
		texture.needsUpdate = true;
		const sprite = entry.sprite = new Sprite(new SpriteMaterial({
			map: texture, transparent: true, depthWrite: false, toneMapped: false,
		}));
		sprite.frustumCulled = false;
		sprite.raycast = () => {};
		configure(sprite, entry.layer, entry.order);
		this.root.add(sprite);
	}

	clear(): void {
		for (const layer of this.layers.values()) release(layer);
		this.layers.clear();
		this.images.clear();
		this.root.removeFromParent();
	}
}
