import type { SpriteBatchSimulation } from '@zylem/game-lib/entity';
import type {} from 'webgpu';

type Dispatch = (delta: number, width: number, height: number, count: number) => void;
interface MotionExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	experiment_init(count: number): number;
	experiment_state_ptr(): number;
	experiment_state_len(): number;
	experiment_shader_ptr(): number;
	experiment_shader_len(): number;
	experiment_cpu_step(delta: number, width: number, height: number): number;
	experiment_gpu_step(delta: number, width: number, height: number): number;
}

export function instantiateMotion(module: WebAssembly.Module, count: number, dispatch: Dispatch) {
	const instance = new WebAssembly.Instance(module, { gpu: { dispatch } });
	const wasm = instance.exports as MotionExports;
	if (!wasm.experiment_init(count)) throw new RangeError(`Unsupported agent count ${count}.`);
	const state = new Float32Array(wasm.memory.buffer, wasm.experiment_state_ptr(), wasm.experiment_state_len());
	const shader = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.experiment_shader_ptr(), wasm.experiment_shader_len()));
	return { wasm, state, shader };
}

export async function loadAgentMotion(bounds: { width: number; height: number }): Promise<SpriteBatchSimulation> {
	const response = await fetch(new URL('./simulation.wasm', import.meta.url));
	if (!response.ok) throw new Error(`Could not load the motion simulation (HTTP ${response.status}).`);
	return agentMotion(await WebAssembly.compile(await response.arrayBuffer()), bounds);
}

/** Adapt the simulation module's packed motion records and dispatch import to a Zylem sprite batch. */
export function agentMotion(module: WebAssembly.Module, bounds: { width: number; height: number }): SpriteBatchSimulation {
	return {
		stride: 8, positionOffset: 0, rotationOffset: 6,
		initialize({ device, buffer, count }) {
			const packed = new DataView(new ArrayBuffer(16));
			let group: GPUBindGroup;
			const { wasm, state, shader } = instantiateMotion(module, count, (delta, width, height, instances) => {
				packed.setFloat32(0, delta, true);
				packed.setFloat32(4, width, true);
				packed.setFloat32(8, height, true);
				packed.setUint32(12, instances, true);
				device.queue.writeBuffer(params, 0, packed);
				const encoder = device.createCommandEncoder();
				const pass = encoder.beginComputePass();
				pass.setPipeline(pipeline);
				pass.setBindGroup(0, group);
				pass.dispatchWorkgroups(Math.ceil(instances / 64));
				pass.end();
				device.queue.submit([encoder.finish()]);
			});
			const pipeline = device.createComputePipeline({
				layout: 'auto',
				compute: { module: device.createShaderModule({ code: shader }), entryPoint: 'main' },
			});
			const params = device.createBuffer({ size: packed.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
			try {
				group = device.createBindGroup({
					layout: pipeline.getBindGroupLayout(0),
					entries: [{ binding: 0, resource: { buffer } }, { binding: 1, resource: { buffer: params } }],
				});
				device.queue.writeBuffer(buffer, 0, state);
				return {
					step(delta) {
						if (!wasm.experiment_gpu_step(delta, bounds.width, bounds.height)) throw new Error('Invalid motion step.');
					},
					dispose: () => params.destroy(),
				};
			} catch (error) {
				params.destroy();
				throw error;
			}
		},
	};
}
