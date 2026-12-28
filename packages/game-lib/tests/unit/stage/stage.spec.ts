import { afterEach, describe, expect, it, vi } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { Color } from 'three';
import { assetManager } from '../../../src/lib/core/asset-manager';
import { StageConfigJsonSchema, StageJsonSchema, StageSchema } from '../../../src/lib/core/json-schemas';
import { createStage } from '../../../src/lib/stage/stage';
import { parseStageOptions, stageConfig } from '../../../src/lib/stage/stage-config';
import { StageFactory } from '../../../src/lib/stage/stage-factory';
import { ZylemStageConfig } from '../../../src/lib/stage/zylem-stage';

describe('create a basic stage', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('default configuration', () => {
		const result = createStage();
		result.wrappedStage = null as any;
		expect(result).toMatchSnapshot({ uuid: expect.any(String) });
	});
	it('accepts a stable UUID and name alongside separate stage arguments', () => {
		const identity = { uuid: 'f587f695-fb12-43dc-a81e-e2553a13ae53', name: 'Harbor Approach' };
		const stage = createStage(stageConfig(identity), { backgroundColor: '#336699' });
		expect(stage).toMatchObject(identity);
		expect(stage.authoredUuid).toBe(identity.uuid);
		expect(createStage({ uuid: '  ' }).authoredUuid).toBeUndefined();
		expect(stage.wrappedStage).toBeNull();
		expect(parseStageOptions(stage.options).config).toMatchObject({ ...identity, backgroundColor: '#336699' });
		expect(Value.Check(StageConfigJsonSchema, identity)).toBe(true);
		expect(Value.Check(StageConfigJsonSchema, { uuid: 123 })).toBe(false);
	});
	it('restores blueprint identity without treating a storage key as a UUID', async () => {
		const identity = { uuid: '401db6fe-658d-4712-a8f7-045e2ef31797', name: 'Pier' };
		const data = { id: 'saved-level', entities: [] };
		const authored = { ...data, ...identity };
		expect(Value.Check(StageSchema, authored)).toBe(true);
		expect(await StageFactory.createFromBlueprint(authored)).toMatchObject(identity);
		expect(Value.Check(StageSchema, data)).toBe(true);
		expect((await StageFactory.createFromBlueprint(data)).uuid).not.toBe(data.id);
	});
	it('round-trips measured positions through a previously unmeasured stage blueprint', async () => {
		const blueprint = { id: 'harbor', uuid: 'f587f695-fb12-43dc-a81e-e2553a13ae53', entities: [] };
		const stage = await StageFactory.createFromBlueprint(blueprint);
		stage.metadata.entityBounds = { min: { x: -5, y: 6, z: -7 }, max: { x: 31, y: 42, z: 53 } };
		stage.metadata.entityCount = 2;

		const saved = JSON.parse(JSON.stringify(blueprint));
		expect(Value.Check(StageSchema, saved)).toBe(true);
		expect(Value.Check(StageJsonSchema, saved)).toBe(true);
		expect(Value.Check(StageConfigJsonSchema, { metadata: saved.metadata })).toBe(true);
		const restored = await StageFactory.createFromBlueprint(saved);
		expect(restored.authoredUuid).toBe(blueprint.uuid);
		expect(restored.metadata).toEqual(stage.metadata);
	});
	it('should create a stage with a coral background', async () => {
		const coral = new Color(Color.NAMES.coral);
		const result = createStage({ backgroundColor: coral });
		const options = result.options[0] as unknown as ZylemStageConfig;

		expect(options.backgroundColor).toBeInstanceOf(Color);
		expect(options.backgroundColor).toEqual(coral);
	});

	it('primes GLTF runtime requirements when stage asset loaders include KTX2 support', () => {
		const prepareGLTFRuntimeSpy = vi
			.spyOn(assetManager, 'prepareGLTFRuntime')
			.mockImplementation(() => {});

		createStage({
			assetLoaders: {
				gltf: {
					ktx2TranscoderPath: '/three/basis/',
				},
			},
		});

		expect(prepareGLTFRuntimeSpy).toHaveBeenCalledWith({
			ktx2TranscoderPath: '/three/basis/',
		});
	});
});
