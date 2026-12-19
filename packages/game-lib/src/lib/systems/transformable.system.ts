import { Quaternion, Vector3 } from 'three';
import { StageEntity } from '../interfaces/entity';
import {
	getBodyRenderPose,
	type PhysicsPoseReadable,
} from '../physics/physics-pose';

export type StageSystem = {
	_childrenMap: Map<string, StageEntity & { body: PhysicsPoseReadable | null }>;
	_world: { interpolationAlpha: number } | null;
};

type WriteRenderPoseBody = PhysicsPoseReadable & {
	writeRenderPose?: (
		alpha: number,
		outPosition: Vector3,
		outRotation: Quaternion,
	) => void;
};

const _tempPosition = new Vector3();
const _tempQuaternion = new Quaternion();

/**
 * Copies each entity’s physics/render-interpolated pose onto its Three.js
 * `group` or `mesh` transform. No ECS storage — the rigid body (or wasm
 * proxy) remains the source of truth.
 */
export function syncRenderPoses(stage: StageSystem): void {
	const stageEntities = stage._childrenMap;
	const alpha = stage._world?.interpolationAlpha ?? 0;

	for (const stageEntity of stageEntities.values()) {
		if (!stageEntity?.body || stageEntity.markedForRemoval) {
			continue;
		}

		// Instanced and bundled entities are synced by RenderStrategyManager / bundles.
		// Camera-parented viewmodels own their local transform.
		if (
			stageEntity.isInstanced
			|| stageEntity.isBundled
			|| stageEntity.skipRenderPoseSync
		) {
			continue;
		}

		const target = stageEntity.group ?? stageEntity.mesh;
		if (!target) {
			continue;
		}

		const body = stageEntity.body as WriteRenderPoseBody;
		if (typeof body.writeRenderPose === 'function') {
			// Zero-alloc fast path: interpolate directly from shared wasm render
			// buffers into module-level scratch vectors without heap allocations.
			body.writeRenderPose(alpha, _tempPosition, _tempQuaternion);
			target.position.copy(_tempPosition);
			if (!stageEntity.controlledRotation) {
				target.setRotationFromQuaternion(_tempQuaternion);
			}
			continue;
		}

		const renderPose = getBodyRenderPose(body, alpha);
		if (!renderPose) {
			continue;
		}

		target.position.set(
			renderPose.position.x,
			renderPose.position.y,
			renderPose.position.z,
		);

		if (stageEntity.controlledRotation) {
			continue;
		}

		_tempQuaternion.set(
			renderPose.rotation.x,
			renderPose.rotation.y,
			renderPose.rotation.z,
			renderPose.rotation.w,
		);
		target.setRotationFromQuaternion(_tempQuaternion);
	}
}
