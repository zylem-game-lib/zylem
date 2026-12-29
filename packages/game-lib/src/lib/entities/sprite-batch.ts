import { Group, SRGBColorSpace, TextureLoader } from 'three';
import { instanceIndex, storage, vec2, vec3 } from 'three/tsl';
import { Sprite, SpriteNodeMaterial, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';
import type { ZylemCamera } from '../camera/zylem-camera';
import { DEFAULT_TEXTURE_ANISOTROPY } from '../core/loaders/texture-loader';
import { toThreeVector3, VEC3_ONE, VEC3_ZERO } from '../core/vector';
import { loadVisualTexture, visualLoads } from '../graphics/visual-readiness';
import { GameEntity } from './entity';
import type { SpriteBatchOptions, SpriteBatchSimulation } from './sprite-batch-types';

// Three's WebGPU backend owns the storage attribute that its sprite material reads.
interface StorageBackend {
	isWebGPUBackend?: boolean;
	device: GPUDevice;
	createStorageAttribute(attribute: StorageBufferAttribute): void;
	get(attribute: StorageBufferAttribute): { buffer?: GPUBuffer };
}

function validateLayout({ count, simulation }: SpriteBatchOptions): void {
	const { stride, positionOffset, rotationOffset } = simulation;
	if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('Sprite count must be a positive integer.');
	if (!Number.isSafeInteger(stride) || stride < 2) throw new RangeError('A sprite record needs at least two floats.');
	if (!Number.isInteger(positionOffset) || positionOffset < 0 || positionOffset + 2 > stride) {
		throw new RangeError('The sprite position exceeds the record layout.');
	}
	if (rotationOffset !== undefined && (!Number.isInteger(rotationOffset) || rotationOffset < 0 || rotationOffset >= stride)) {
		throw new RangeError('The sprite rotation exceeds the record layout.');
	}
}

function mountSprites(group: Group, renderer: WebGPURenderer | undefined, options: SpriteBatchOptions) {
	const backend = renderer?.backend as unknown as StorageBackend | undefined;
	if (!backend?.isWebGPUBackend) throw new Error('This sprite simulation requires WebGPU.');
	const { count, simulation } = options;
	const { stride, positionOffset, rotationOffset } = simulation;
	const length = count * stride;
	const maxBytes = Math.min(backend.device.limits.maxStorageBufferBindingSize, backend.device.limits.maxBufferSize);
	if (length * Float32Array.BYTES_PER_ELEMENT > maxBytes) {
		throw new RangeError("The sprite batch exceeds this device's storage buffer limit.");
	}
	const attribute = new StorageBufferAttribute(new Float32Array(length), 1);
	backend.createStorageAttribute(attribute);
	const { buffer } = backend.get(attribute);
	if (!buffer) throw new Error('Could not allocate the sprite batch storage buffer.');

	const material = new SpriteNodeMaterial({ depthWrite: false, transparent: true });
	const sprite = new Sprite(material);
	let driver: ReturnType<SpriteBatchSimulation['initialize']> | undefined;
	function dispose() {
		try {
			driver?.dispose();
		} finally {
			sprite.removeFromParent();
			material.map?.dispose();
			material.dispose();
			attribute.dispose();
			// Also covers unloading before Three registered its first draw.
			buffer?.destroy();
		}
	}
	try {
		const data = storage(attribute, 'float').toReadOnly();
		const start = instanceIndex.mul(stride);
		material.positionNode = vec3(
			data.element(start.add(positionOffset)),
			data.element(start.add(positionOffset + 1)),
			0,
		);
		if (rotationOffset !== undefined) material.rotationNode = data.element(start.add(rotationOffset));
		const size = toThreeVector3(options.size, VEC3_ONE);
		material.scaleNode = vec2(size.x, size.y);
		if (options.image) {
			material.map = loadVisualTexture(new TextureLoader(), options.image).texture;
			material.map.colorSpace = SRGBColorSpace;
			material.map.anisotropy = DEFAULT_TEXTURE_ANISOTROPY;
		}
		driver = simulation.initialize({ device: backend.device, buffer, count });
		sprite.count = count;
		sprite.frustumCulled = false;
		group.add(sprite);
		return { step: driver.step.bind(driver), dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}

/** Draw a batch of 2D sprites directly from a simulation's WebGPU storage buffer. @public */
export function createSpriteBatch(options: SpriteBatchOptions): GameEntity<SpriteBatchOptions> {
	validateLayout(options);
	const entity = new GameEntity<SpriteBatchOptions>();
	entity.options = { ...options };
	const group = new Group();
	group.position.copy(toThreeVector3(options.position, VEC3_ZERO));
	entity.group = group;
	entity._spawnPositionExplicit = options.position !== undefined;
	let batch: ReturnType<typeof mountSprites> | undefined;

	entity.onSetup(({ camera }) => {
		visualLoads.clear(entity);
		try {
			const renderer = (camera as ZylemCamera | undefined)?.getRendererManager?.()?.renderer;
			validateLayout(entity.options);
			batch = mountSprites(group, renderer, entity.options);
		} catch (cause) {
			visualLoads.fail(entity);
			if (!entity.options.onError) throw cause;
			entity.options.onError(cause instanceof Error ? cause : new Error(String(cause)));
		}
	});
	entity.onUpdate(({ delta }) => batch?.step(delta));
	entity.onUnload(() => {
		batch?.dispose();
		batch = undefined;
	});
	return entity.finalizeCloneSupport(overrides => createSpriteBatch({ ...options, ...overrides }));
}
