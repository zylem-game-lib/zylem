import type { ZylemSprite } from '@zylem/game-lib/entity';
import {
	DynamicDrawUsage, Float32BufferAttribute, InstancedBufferGeometry, InstancedInterleavedBuffer,
	InterleavedBufferAttribute, Mesh, MeshBasicNodeMaterial, Sprite, SpriteNodeMaterial,
	StorageBufferAttribute, type WebGPURenderer,
} from 'three/webgpu';
import { attribute, color, cos, instanceIndex, mix, positionLocal, sin, storage, vec2, vec3 } from 'three/tsl';
import { createAgentBatch, createBehaviorKernel, loadBehaviorExperiment } from './gpu-behavior-compute.ts';

export type AgentVisual = 'markers' | 'ships';

// The experiment's compute pass uses the same device and buffer as Three's draw.
// These backend accessors are specific to the pinned Three version.
interface ComputeBackend {
	isWebGPUBackend?: boolean;
	device: GPUDevice;
	createStorageAttribute(attribute: StorageBufferAttribute): void;
	get(attribute: StorageBufferAttribute): { buffer?: GPUBuffer };
}

function createAgentField(renderer: WebGPURenderer, capacity: number, fleet: ZylemSprite) {
	const group = fleet.group;
	if (!group) throw new Error('Spawn the fleet before creating its instance buffers.');
	const ship = group.children.find(child => child instanceof Sprite);
	const geometry = new InstancedBufferGeometry();
	geometry.setAttribute('position', new Float32BufferAttribute([
		0.48, 0, 0, -0.32, 0.19, 0, -0.32, -0.19, 0,
	], 3));
	geometry.instanceCount = 0;
	// Three shares its default quad among all sprites. Only this batch gets instance attributes.
	const originalGeometry = ship?.geometry;
	const originalMaterial = ship?.material;
	const shipGeometry = originalGeometry?.clone();

	// Each Rust agent occupies two vec4s, (x, y, vx, vy) and (ax, ay, angle, spin).
	const array = new Float32Array(capacity * 8);
	const backend = renderer.backend as unknown as ComputeBackend;
	function createAttributes() {
		if (backend.isWebGPUBackend && backend.device && typeof backend.createStorageAttribute === 'function') {
			const attr = new StorageBufferAttribute(array, 4);
			backend.createStorageAttribute(attr);
			const { buffer } = backend.get(attr);
			const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
			if (buffer && (buffer.usage & usage) === usage && buffer.size >= array.byteLength) {
				const data = storage(attr, 'vec4', capacity * 2).toReadOnly();
				const index = instanceIndex.mul(2);
				return {
					motion: data.element(index),
					angle: data.element(index.add(1)).z,
					gpu: { device: backend.device, buffer },
					upload: (state: Float32Array<ArrayBuffer>) => backend.device.queue.writeBuffer(buffer, 0, state),
					dispose() {
						attr.dispose();
						buffer.destroy();
					},
				};
			}
			attr.dispose();
			buffer?.destroy();
		}

		// WebGL2 can draw the identical WASM layout as per-instance vertex attributes.
		const data = new InstancedInterleavedBuffer(array, 8).setUsage(DynamicDrawUsage);
		for (const drawable of shipGeometry ? [geometry, shipGeometry] : [geometry]) {
			drawable.setAttribute('agentMotion', new InterleavedBufferAttribute(data, 4, 0));
			drawable.setAttribute('agentAngle', new InterleavedBufferAttribute(data, 1, 6));
		}
		return {
			motion: attribute('agentMotion', 'vec4'),
			angle: attribute('agentAngle', 'float'),
			upload(state: Float32Array<ArrayBuffer>) {
				array.set(state);
				data.clearUpdateRanges();
				data.addUpdateRange(0, state.length);
				data.needsUpdate = true;
			},
		};
	}
	const attributes = createAttributes();
	const { motion, angle } = attributes;
	const material = new MeshBasicNodeMaterial();
	material.positionNode = vec3(
		positionLocal.x.mul(cos(angle)).sub(positionLocal.y.mul(sin(angle))).add(motion.x),
		positionLocal.x.mul(sin(angle)).add(positionLocal.y.mul(cos(angle))).add(motion.y),
		0,
	);
	material.colorNode = mix(color('#59dbcc'), color('#ffa466'), motion.z.add(5).div(10).clamp());
	const mesh = new Mesh(geometry, material);
	mesh.position.set(-50, -50, 0);
	mesh.frustumCulled = false;
	group.add(mesh);

	// The Zylem sprite supplies the ship texture. Three's sprite count draws the
	// fleet in one call, with the same per-agent position and angle as the markers.
	let shipMaterial: SpriteNodeMaterial | undefined;
	if (ship && originalMaterial && shipGeometry) {
		shipMaterial = new SpriteNodeMaterial({ map: originalMaterial.map, depthWrite: false, alphaTest: 0.05 });
		shipMaterial.positionNode = vec3(motion.xy.sub(50), 0);
		shipMaterial.rotationNode = angle.sub(Math.PI / 2);
		// Keep the 235 by 256 artwork's aspect ratio at six world units tall.
		shipMaterial.scaleNode = vec2(6 * 235 / 256, 6);
		Object.assign(ship, { geometry: shipGeometry, material: shipMaterial, frustumCulled: false });
	}
	return {
		gpu: attributes.gpu,
		upload: attributes.upload,
		setCount(count: number) {
			geometry.instanceCount = count;
			if (ship) ship.count = count;
		},
		setVisual(visual: AgentVisual) {
			mesh.visible = visual === 'markers';
			if (ship) ship.visible = visual === 'ships';
		},
		dispose() {
			mesh.removeFromParent();
			if (ship) Object.assign(ship, { geometry: originalGeometry, material: originalMaterial, count: 1, frustumCulled: true });
			shipGeometry?.dispose();
			shipMaterial?.dispose();
			geometry.dispose();
			material.dispose();
			attributes.dispose?.();
		},
	};
}

export async function prepareAgentFleet(
	renderer: WebGPURenderer, fleet: ZylemSprite, capacity: number, bytes: BufferSource, signal?: AbortSignal,
) {
	let kernel: Awaited<ReturnType<typeof createBehaviorKernel>> | undefined;
	const experiment = await loadBehaviorExperiment(bytes, (...args) => {
		if (!kernel) throw new Error('The compute pipeline is unavailable.');
		kernel.dispatch(...args);
	});
	signal?.throwIfAborted();
	const field = createAgentField(renderer, capacity, fleet);
	let note = '';
	if (field.gpu) {
		try {
			kernel = await createBehaviorKernel(field.gpu.device, experiment.shader, field.gpu.buffer);
		} catch (error) {
			note = `GPU compute unavailable. Using CPU simulation. ${String(error)}`;
		}
	} else {
		note = 'GPU compute is unavailable on this renderer. Running the simulation on the CPU.';
	}
	return {
		field, experiment, note, supportsGPU: !!kernel,
		simulation: createAgentBatch(experiment, capacity, field),
		dispose() {
			kernel?.dispose();
			field.dispose();
		},
	};
}
