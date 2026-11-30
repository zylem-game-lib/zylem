import '@webgpu/types';
import type { GameEntityOptions } from './entity';

/** WebGPU resources for one sprite batch. @public */
export interface SpriteBatchContext {
	device: GPUDevice;
	/** Shared between the simulation's compute pass and the sprite draw. Owned by the entity. */
	buffer: GPUBuffer;
	count: number;
}

/** Layout and update function for a batch of 2D sprite transforms. @public */
export interface SpriteBatchSimulation {
	/** Number of floats per instance. Offsets below are measured in floats from each record's start. */
	stride: number;
	/** Two consecutive floats giving the sprite's local X and Y. */
	positionOffset: number;
	/** Optional rotation in radians. */
	rotationOffset?: number;
	/** Seed the buffer and return the operations for this particular spawn. */
	initialize(context: SpriteBatchContext): { step(delta: number): void; dispose(): void };
}

/** Configuration for a GPU-backed sprite entity. @public */
export interface SpriteBatchOptions extends Pick<GameEntityOptions, 'name' | 'position' | 'size'> {
	count: number;
	image?: string;
	simulation: SpriteBatchSimulation;
	/** Called if the renderer or simulation cannot initialize this batch. */
	onError?: (error: Error) => void;
}
