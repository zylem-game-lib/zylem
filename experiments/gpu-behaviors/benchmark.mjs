/** Synchronized frame latency for the fleet used by the game-lib showcase. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { createSpriteBatch } from '@zylem/game-lib/entity';
import { create, globals } from 'webgpu';
import * as THREE from 'three/webgpu';
import { agentMotion, instantiateMotion } from './motion.ts';

const source = process.argv[2] ?? new URL('./simulation.wasm', import.meta.url);
const module = await WebAssembly.compile(await readFile(source));
Object.assign(globalThis, globals);
globalThis.self = { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
const gpu = create(process.env.GPU_BACKEND ? [`backend=${process.env.GPU_BACKEND}`] : []);
Object.defineProperty(globalThis, 'navigator', { value: { gpu } });
const adapter = await gpu.requestAdapter();
assert.ok(adapter, 'WebGPU adapter required');
const device = await adapter.requestDevice();
const errors = [];
device.addEventListener('uncapturederror', event => errors.push(event.error.message));
const canvas = { width: 512, height: 512, style: {}, addEventListener() {}, removeEventListener() {}, setAttribute() {} };
const surface = device.createTexture({
	size: [512, 512], format: 'bgra8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
});
const context = { configure() {}, getCurrentTexture: () => surface };
const renderer = new THREE.WebGPURenderer({ device, canvas, context, antialias: false });
renderer.setSize(512, 512, false);
await renderer.init();
const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 100);
camera.position.z = 10;
const target = new THREE.RenderTarget(512, 512);
renderer.setRenderTarget(target);

const counts = [1_000, 10_000, 100_000];
const warmup = 30;
const samples = 120;
const dt = 1 / 60;
const bounds = { width: 100, height: 100 };

async function verifyGpuState(buffer, expected, count) {
	const readback = device.createBuffer({ size: expected.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	try {
		const encoder = device.createCommandEncoder();
		encoder.copyBufferToBuffer(buffer, 0, readback, 0, expected.byteLength);
		device.queue.submit([encoder.finish()]);
		await readback.mapAsync(GPUMapMode.READ);
		const actual = new Float32Array(readback.getMappedRange());
		assert.equal(actual.length, count * 8);
		for (let i = 0; i < actual.length; i++) {
			let delta = Math.abs(actual[i] - expected[i]);
			if (i % 8 < 2) delta = Math.min(delta, Math.abs(100 - delta));
			assert.ok(Number.isFinite(actual[i]) && delta < 0.025, `CPU/GPU mismatch at ${i}: ${delta}`);
		}
		readback.unmap();
	} finally {
		readback.destroy();
	}
}

async function run(count, mode) {
	const reference = instantiateMotion(module, count, () => assert.fail('Scalar reference dispatched GPU work'));
	const stepReference = () => assert.equal(reference.wasm.experiment_cpu_step(dt, bounds.width, bounds.height), 1);
	const motion = agentMotion(module, bounds);
	let buffer;
	const fleet = createSpriteBatch({
		count, position: { x: -50, y: -50 }, size: { x: 0.55, y: 0.2 },
		simulation: {
			...motion,
			initialize(context) {
				buffer = context.buffer;
				if (mode === 'GPU') return motion.initialize(context);
				device.queue.writeBuffer(buffer, 0, reference.state);
				return {
					step() {
						stepReference();
						device.queue.writeBuffer(buffer, 0, reference.state);
					},
					dispose() {},
				};
			},
		},
	}).create();
	const scene = new THREE.Scene();
	scene.add(fleet.group);
	const context = { me: fleet, camera: { getRendererManager: () => ({ renderer }) }, delta: dt, inputs: {}, globals: {} };
	try {
		fleet.nodeSetup(context);
		const timings = [];
		for (let frame = 0; frame < warmup + samples; frame++) {
			const start = performance.now();
			fleet.nodeUpdate(context);
			renderer._nodes.nodeFrame.update();
			renderer.render(scene, camera);
			await device.queue.onSubmittedWorkDone();
			if (frame >= warmup) timings.push(performance.now() - start);
		}
		const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height);
		assert.ok(pixels.some((value, i) => i % 4 === 1 && value > 0), 'The batch rendered no sprites');
		if (mode === 'GPU') {
			for (let frame = 0; frame < warmup + samples; frame++) stepReference();
			await verifyGpuState(buffer, reference.state, count);
		}
		timings.sort((a, b) => a - b);
		return {
			mode: mode.toLowerCase(), count,
			medianMs: timings[Math.floor(samples / 2)], p95Ms: timings[Math.ceil(samples * 0.95) - 1],
		};
	} finally {
		fleet.nodeDestroy(context);
	}
}

try {
	const results = [];
	for (const count of counts) {
		for (const mode of ['CPU', 'GPU']) results.push(await run(count, mode));
	}
	assert.deepEqual(errors, []);
	console.log(JSON.stringify({ adapter: adapter.info, three: THREE.REVISION, warmup, samples, results }, null, 2));
} finally {
	target.dispose();
	renderer.dispose();
	surface.destroy();
	device.destroy();
}
