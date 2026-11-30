import { expect, it, vi } from 'vitest';
import { Sprite } from 'three/webgpu';
import { createSpriteBatch } from '../../../src/lib/entities/sprite-batch';
import type { ZylemCamera } from '../../../src/lib/camera/zylem-camera';
import type { UpdateContext } from '../../../src/lib/core/base-node-life-cycle';

function renderContext() {
	const buffer = { destroy: vi.fn() };
	const backend = {
		device: { limits: { maxStorageBufferBindingSize: 4096, maxBufferSize: 4096 } }, isWebGPUBackend: true,
		createStorageAttribute: vi.fn(), get: () => ({ buffer }),
	};
	const camera = { getRendererManager: () => ({ renderer: { backend } }) } as unknown as ZylemCamera;
	return { backend, buffer, camera };
}

it('creates, steps and releases each spawn with the supplied layout', () => {
	const { buffer, camera, backend } = renderContext();
	const initialize = vi.fn(() => ({ step: vi.fn(), dispose: vi.fn() }));
	const batch = createSpriteBatch({ count: 7, simulation: { stride: 5, positionOffset: 1, rotationOffset: 4, initialize } });
	const frame = { me: batch, camera, delta: 0.02, globals: {} } as UpdateContext<typeof batch>;
	for (let spawn = 0; spawn < 2; spawn++) {
		batch.create().nodeSetup(frame);
		expect(backend.createStorageAttribute.mock.lastCall?.[0].array).toHaveLength(35);
		expect(initialize).toHaveBeenLastCalledWith({ device: backend.device, buffer, count: 7 });
		const sprite = batch.group!.children[0] as Sprite;
		expect(sprite.count).toBe(7);
		batch.nodeUpdate(frame);
		const driver = initialize.mock.results[spawn]!.value;
		expect(driver.step).toHaveBeenCalledExactlyOnceWith(0.02);
		batch.nodeDestroy(frame);
		expect(driver.dispose).toHaveBeenCalledTimes(1);
		expect(batch.group!.children).toHaveLength(0);
	}
	expect(buffer.destroy).toHaveBeenCalledTimes(2);
});

it('releases a failed initialization and reports an unavailable backend', () => {
	const { buffer, camera, backend } = renderContext();
	const initialize = vi.fn(() => { throw new Error('Initialization failed'); });
	const onError = vi.fn();
	const batch = createSpriteBatch({ count: 3, simulation: { stride: 2, positionOffset: 0, initialize }, onError });
	const frame = { me: batch, camera, globals: {} };
	batch.nodeSetup(frame);
	expect(onError).toHaveBeenLastCalledWith(new Error('Initialization failed'));
	expect(buffer.destroy).toHaveBeenCalledOnce();
	batch.nodeDestroy(frame);
	backend.isWebGPUBackend = false;
	batch.nodeSetup(frame);
	expect(onError.mock.lastCall?.[0].message).toMatch(/requires WebGPU/);
	expect(initialize).toHaveBeenCalledOnce();
	expect(batch.group!.children).toHaveLength(0);
	batch.nodeDestroy(frame);
});

it('rejects layouts whose transform extends past the end of a record', () => {
	const simulation = { stride: 3, positionOffset: 2, initialize: vi.fn() };
	expect(() => createSpriteBatch({ count: 1, simulation })).toThrow(RangeError);
});
