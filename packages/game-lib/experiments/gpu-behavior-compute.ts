// Bring in the WebGPU flag types for both hosts without loading the Node binding.
import type {} from 'webgpu';
import { defineBehavior, type BehaviorEntityLink } from '@zylem/game-lib/behavior';

/** Import called by the simulation WASM to submit one GPU step. */
type Dispatch = (dt: number, width: number, height: number, count: number) => void;

interface ExperimentExports extends WebAssembly.Exports {
	memory: WebAssembly.Memory;
	experiment_init(count: number): number;
	experiment_state_ptr(): number;
	experiment_state_len(): number;
	experiment_shader_ptr(): number;
	experiment_shader_len(): number;
	experiment_cpu_step(dt: number, width: number, height: number): number;
	experiment_gpu_step(dt: number, width: number, height: number): number;
}

export async function loadBehaviorExperiment(bytes: BufferSource, dispatch: Dispatch) {
	const { instance } = await WebAssembly.instantiate(bytes, { gpu: { dispatch } });
	const wasm = instance.exports as ExperimentExports;
	const shader = new TextDecoder().decode(
		new Uint8Array(wasm.memory.buffer, wasm.experiment_shader_ptr(), wasm.experiment_shader_len()),
	);
	return {
		wasm,
		shader,
		// Initializing a larger batch can grow WASM memory and invalidate old views.
		state: () => new Float32Array(wasm.memory.buffer, wasm.experiment_state_ptr(), wasm.experiment_state_len()),
	};
}

export type Processor = 'CPU' | 'GPU';
type Experiment = Awaited<ReturnType<typeof loadBehaviorExperiment>>;

/** One batch belongs to one stage entity. Its renderer and WASM instance share a lifetime. */
export function createAgentBatch(experiment: Experiment, capacity: number, field: {
	upload(state: Float32Array<ArrayBuffer>): void;
	setCount(count: number): void;
}) {
	let ticks = 0;
	return {
		get ticks() { return ticks; },
		reset(count: number) {
			if (!Number.isInteger(count) || count < 1 || count > capacity || !experiment.wasm.experiment_init(count)) {
				throw new RangeError(`Unsupported agent count ${count}.`);
			}
			field.upload(experiment.state());
			field.setCount(count);
			ticks = 0;
		},
		step(processor: Processor, delta: number) {
			const dt = Math.min(delta, 1);
			const { wasm } = experiment;
			const advanced = processor === 'GPU'
				? wasm.experiment_gpu_step(dt, 100, 100)
				: wasm.experiment_cpu_step(dt, 100, 100);
			if (!advanced) throw new Error(`The ${processor} agent simulation rejected the step.`);
			if (processor === 'CPU') field.upload(experiment.state());
			ticks++;
		},
	};
}

type AgentMotionOptions = { batch: ReturnType<typeof createAgentBatch> | null; processor: Processor };

/** The stage schedules one fused simulation step per enabled fleet. */
export const AgentMotionBehavior = defineBehavior<AgentMotionOptions>({
	name: 'experimental-agent-motion',
	defaultOptions: { batch: null, processor: 'CPU' },
	systemFactory() {
		const fleets = new Set<AgentMotionOptions>();
		return {
			tracksLinks: true,
			attach({ ref }: BehaviorEntityLink) { fleets.add(ref.options); },
			detach({ ref }: BehaviorEntityLink) { fleets.delete(ref.options); },
			update(_ecs: unknown, delta: number) {
				for (const { batch, processor } of fleets) batch?.step(processor, delta);
			},
			destroy() { fleets.clear(); },
		};
	},
});

export async function createBehaviorKernel(device: GPUDevice, shader: string, agents: GPUBuffer) {
	const module = device.createShaderModule({ code: shader });
	const { messages } = await module.getCompilationInfo();
	const errors = messages.filter(message => message.type === 'error');
	if (errors.length) throw new Error(errors.map(message => message.message).join('\n'));
	const pipeline = await device.createComputePipelineAsync({
		layout: 'auto',
		compute: { module, entryPoint: 'main' },
	});
	const packed = new DataView(new ArrayBuffer(16));
	const params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const group = device.createBindGroup({
		layout: pipeline.getBindGroupLayout(0),
		entries: [
			{ binding: 0, resource: { buffer: agents } },
			{ binding: 1, resource: { buffer: params } },
		],
	});
	return {
		dispatch(dt: number, width: number, height: number, count: number) {
			packed.setFloat32(0, dt, true);
			packed.setFloat32(4, width, true);
			packed.setFloat32(8, height, true);
			packed.setUint32(12, count, true);
			device.queue.writeBuffer(params, 0, packed);
			const encoder = device.createCommandEncoder();
			const pass = encoder.beginComputePass();
			pass.setPipeline(pipeline);
			pass.setBindGroup(0, group);
			pass.dispatchWorkgroups(Math.ceil(count / 64));
			pass.end();
			device.queue.submit([encoder.finish()]);
		},
		dispose: () => params.destroy(),
	};
}
