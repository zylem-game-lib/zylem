import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createSprite } from '@zylem/game-lib/entity';
import { expect, it, vi } from 'vitest';
import { AgentMotionBehavior, createAgentBatch, loadBehaviorExperiment } from '../../../experiments/gpu-behavior-compute';
import { createRealStage, FRAME_SECONDS } from '../../support/real-stage';

it('schedules the fleet on the stage and pauses, switches processor and resumes through its behavior handle', async () => {
	const bytes = await readFile(resolve(import.meta.dirname, '../../../experiments/zylem_gpu_behavior_experiment.wasm'));
	const dispatch = vi.fn();
	const field = { upload: vi.fn(), setCount: vi.fn() };
	const experiment = await loadBehaviorExperiment(bytes, dispatch);
	const batch = createAgentBatch(experiment, 4, field);
	const fleet = createSprite({ name: 'Test fleet', collision: { static: true, sensor: true } });
	const motion = fleet.use(AgentMotionBehavior);
	const stage = await createRealStage();
	try {
		await stage.delegate.spawnEntity(fleet);
		batch.reset(4);
		const initial = experiment.state().slice();
		motion.setOptions({ batch, processor: 'CPU' });
		stage.step();
		expect(batch.ticks).toBe(1);
		expect(experiment.state()[0]).not.toBe(initial[0]);
		expect(field.upload).toHaveBeenCalledTimes(2);

		motion.disable();
		stage.step(3);
		expect(batch.ticks).toBe(1);
		motion.setOptions({ processor: 'GPU' });
		batch.reset(2);
		expect(experiment.state()).toEqual(initial.subarray(0, 16));
		expect(field.setCount).toHaveBeenLastCalledWith(2);
		motion.enable();
		stage.step();
		expect(dispatch).toHaveBeenCalledExactlyOnceWith(Math.fround(FRAME_SECONDS), 100, 100, 2);
		expect(field.upload).toHaveBeenCalledTimes(3);
		expect(batch.ticks).toBe(1);
	} finally {
		stage.delegate.destroyAll();
		stage.destroy();
	}
});
