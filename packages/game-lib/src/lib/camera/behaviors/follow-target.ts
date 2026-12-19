import { MathUtils, Vector3 } from 'three';
import type { CameraBehavior, CameraContext, CameraPose } from '../types';
import { copyPoseInto, defaultPose } from '../smoothing';
import { Vec3Input, toThreeVector3 } from '../../core/vector';

/**
 * Options for the followTarget behavior.
 */
export interface FollowTargetOptions {
	/** Key in CameraContext.targets to follow. Default 'primary'. */
	targetKey?: string;
	/** Position offset from the target. Default (0, 0, 0). */
	offset?: Vec3Input;
	/**
	 * Interpolation factor in 0..1, applied per 60Hz frame.
	 * 1 = instant snap, lower = smoother follow. The per-frame rate is scaled
	 * by dt so tracking speed is identical across refresh rates (60/120/144Hz).
	 * Default 0.1.
	 */
	lerpFactor?: number;
}

const DEFAULTS: Required<FollowTargetOptions> = {
	targetKey: 'primary',
	offset: new Vector3(0, 0, 0),
	lerpFactor: 0.1,
};

/**
 * A simple follow behavior that moves the camera pose toward a target's position + offset.
 *
 * This behavior modifies only the position (and lookAt) of the incoming pose,
 * leaving rotation/fov/zoom to the perspective or other behaviors.
 *
 * @example
 * ```ts
 * camera.addBehavior('follow', createFollowTarget({ targetKey: 'player', offset: new Vector3(0, 3, 8) }));
 * ```
 */
export function createFollowTarget(options?: FollowTargetOptions): CameraBehavior {
	const opts = {
		...DEFAULTS,
		...options,
		offset: toThreeVector3(options?.offset, DEFAULTS.offset),
	};

	// Internal state for smooth interpolation
	const currentPos = new Vector3();
	const desiredPos = new Vector3();
	let hasCurrentPos = false;
	const outPoses: [CameraPose, CameraPose] = [defaultPose(), defaultPose()];
	const outLookAts: [Vector3, Vector3] = [new Vector3(), new Vector3()];
	let outIndex: 0 | 1 = 0;

	return {
		priority: 0,
		enabled: true,

		onAttach() {
			hasCurrentPos = false;
		},

		update(ctx: CameraContext, pose: CameraPose): CameraPose {
			const target = ctx.targets[opts.targetKey];
			if (!target) return pose;

			desiredPos.copy(target.position).add(opts.offset);

			if (!hasCurrentPos) {
				currentPos.copy(desiredPos);
				hasCurrentPos = true;
			} else {
				const damping = MathUtils.clamp(opts.lerpFactor, 0, 1);
				const t = 1 - Math.pow(1 - damping, ctx.dt * 60);
				currentPos.lerp(desiredPos, t);
			}

			outIndex = outIndex === 0 ? 1 : 0;
			const lookAtSlot = outLookAts[outIndex];
			const result = copyPoseInto(outPoses[outIndex], pose, lookAtSlot);
			result.position.copy(currentPos);
			lookAtSlot.copy(target.position);
			result.lookAt = lookAtSlot;

			return result;
		},

		onDetach() {
			hasCurrentPos = false;
		},
	};
}
