import { Euler, Quaternion } from 'three';
import type { EntityPlacement } from '@zylem/bridge';
import { deepMergeValues } from '../core/clone-utils';
import { GameEntity } from '../entities/entity';
import { getEntityType } from '../entities/entity-registry';
import { getSwatchSource } from '../entities/editor/swatch-registry';
import { getGlobals } from '../game/game-state';
import type { BaseNode } from '../core/base-node';
import { actorPlacements } from './actor-identity';

/** Prepare a fresh instance on every play. Factories and descriptors stay game-side. */
export async function createLevelActor(entry: EntityPlacement): Promise<BaseNode> {
	const placement = entry.catalog;
	const type = placement && getEntityType(placement.typeId);
	if (!placement || !type)
		throw new Error('Unknown catalog entity ' + (placement?.typeId ?? entry.typeId));
	const selected = (placement.behaviors ?? []).map((spec) => {
		const source = getSwatchSource('behavior', spec.source);
		if (!source) throw new Error('Unknown behavior ' + spec.source);
		return { spec, descriptor: source.descriptor };
	});
	const position = entry.pose.position ?? { x: 0, y: 0, z: 0 };
	const props = deepMergeValues(type.defaultProps ?? {}, entry.props);
	const node = await type.create({ position: { ...position }, props, levelPlacementId: entry.id });
	if (!node) throw new Error('Factory returned no instance for ' + placement.typeId);
	try {
		node.name = entry.name;
		node.options.name = entry.name;
		node.options.position = { ...position };
		if (entry.pose.rotation) node.options.rotation = { ...entry.pose.rotation };
		if (entry.pose.quaternion) {
			const { x, y, z, w } = entry.pose.quaternion;
			const euler = new Euler().setFromQuaternion(new Quaternion(x, y, z, w));
			node.options.rotation = { x: euler.x, y: euler.y, z: euler.z };
		}
		if (entry.pose.scale) node.options.scale = { ...entry.pose.scale };
		if (node instanceof GameEntity) {
			for (const { descriptor, spec } of selected) {
				const defaults =
					node.getBehaviorHandle(descriptor)?.getOptions() ?? descriptor.defaultOptions;
				const handle = node.use(descriptor, deepMergeValues(defaults, spec.props));
				if (spec.enabled === false) handle.disable();
			}
		} else if (selected.length) throw new Error('Behaviors require a GameEntity factory');
		// The stage publishes the first entity summary during attachment.
		actorPlacements.set(node, { id: entry.id, catalogTypeId: placement.typeId });
		return node;
	} catch (error) {
		const failed: BaseNode = node;
		failed.nodeDestroy({ me: failed, globals: getGlobals() });
		throw error;
	}
}
