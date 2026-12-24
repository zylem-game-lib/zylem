import { BaseNode } from '../base-node';
import { Stage } from '../../stage/stage';
import { GameEntity, GameEntityLifeCycle } from '../../entities/entity';
import { BaseGlobals, ZylemGameConfig, GameInputConfig } from '../../game/game-interfaces';
import { GameConfigLike } from '~/lib/game/game-config';

// export function isStageContext(value: unknown): value is StageContext {
// 	return !!value && typeof value === 'object' && 'instance' in (value as any) && 'stageBlueprint' in (value as any);
// }

export type GameOptions<TGlobals extends BaseGlobals> = Array<
	ZylemGameConfig<Stage, any, TGlobals> |
	GameConfigLike |
	Stage |
	GameEntityLifeCycle |
	BaseNode
>;

/** 
 * TODO: need to revisit the way configurations are handled
 * 
 * - default config is applied first
 * - then only one config should be allowed. 
 * - if multiple configs are provided, the last one is used
 * - then any nodes provided are applied
 * 
 **/

export async function convertNodes<TGlobals extends BaseGlobals>(
	_options: GameOptions<TGlobals>
): Promise<{ id: string, globals: TGlobals, stages: Stage[], input?: GameInputConfig }> {
	const { getGameDefaultConfig } = await import('../../game/game-default');
	let convertedDefault = { ...getGameDefaultConfig<TGlobals>() } as { id: string, globals: TGlobals, stages: Stage[], input?: GameInputConfig };
	const configurations: ZylemGameConfig<Stage, any, TGlobals>[] = [];
	const stages: Stage[] = [];
	const entities: (BaseNode | GameEntity<any>)[] = [];

	Object.values(_options).forEach((node) => {
		if (node instanceof Stage) {
			stages.push(node);
		} else if (node instanceof GameEntity) {
			entities.push(node);
		} else if (node instanceof BaseNode) {
			entities.push(node);
		} else if ((node as any)?.constructor?.name === 'Object' && typeof node === 'object') {
			const configuration = Object.assign({ ...getGameDefaultConfig<TGlobals>() }, { ...node });
			configurations.push(configuration as ZylemGameConfig<Stage, any, TGlobals>);
		}
	});

	configurations.forEach((configuration) => {
		convertedDefault = Object.assign(convertedDefault, { ...configuration });
	});

	const converted = convertedDefault;
	converted.input = configurations[0]?.input ?? converted.input;
	
	stages.forEach((stageInstance) => {
		stageInstance.addEntities(entities as BaseNode[]);
	});
	if (stages.length) {
		converted.stages = stages;
	} else {
		converted.stages[0].addEntities(entities as BaseNode[]);
	}
	return converted as unknown as { id: string, globals: TGlobals, stages: Stage[], input?: GameInputConfig };
}

/** Positional stages take precedence over the stage list in game configuration. */
export function gameStages<TGlobals extends BaseGlobals>(options: GameOptions<TGlobals>) {
	const positional = options.filter((option): option is Stage => option instanceof Stage);
	if (positional.length) return positional;
	const config = options.findLast(option => 'stages' in option);
	return config && 'stages' in config ? config.stages ?? [] : [];
}

/**
 * Extract globals object from game options array.
 * Used to initialize globals before game starts.
 */
export function extractGlobalsFromOptions<TGlobals extends BaseGlobals>(
	_options: GameOptions<TGlobals>
): TGlobals | undefined {
	for (const option of _options) {
		if (option && typeof option === 'object' && !(option instanceof Stage) && !(option instanceof BaseNode) && !(option instanceof GameEntity)) {
			const config = option as ZylemGameConfig<Stage, any, TGlobals>;
			if (config.globals) {
				return config.globals;
			}
		}
	}
	return undefined;
}
