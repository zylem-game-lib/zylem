import { Vector3, Quaternion, MathUtils } from 'three';
import type { CameraPose, PoseDelta } from './types';

/**
 * Create a default camera pose at the origin facing forward.
 */
export function defaultPose(): CameraPose {
	return {
		position: new Vector3(0, 0, 10),
		rotation: new Quaternion(),
		fov: 75,
		zoom: 1,
		near: 0.1,
		far: 1000,
	};
}

/**
 * Deep-clone a CameraPose so mutations don't leak between pipeline stages.
 */
export function clonePose(pose: CameraPose): CameraPose {
	return {
		position: pose.position.clone(),
		rotation: pose.rotation.clone(),
		fov: pose.fov,
		zoom: pose.zoom,
		near: pose.near,
		far: pose.far,
		lookAt: pose.lookAt?.clone(),
	};
}

/**
 * Copy `source` into preallocated `target` in place (zero allocation).
 * Uses `lookAtScratch` to avoid allocating a `Vector3` when `lookAt` toggles
 * between defined and undefined.
 */
export function copyPoseInto(
	target: CameraPose,
	source: CameraPose,
	lookAtScratch: Vector3,
): CameraPose {
	target.position.copy(source.position);
	target.rotation.copy(source.rotation);
	target.fov = source.fov;
	target.zoom = source.zoom;
	target.near = source.near;
	target.far = source.far;
	if (source.lookAt) {
		lookAtScratch.copy(source.lookAt);
		target.lookAt = lookAtScratch;
	} else {
		target.lookAt = undefined;
	}
	return target;
}

/**
 * Apply an additive PoseDelta directly onto `target` in place (zero allocation).
 */
export function applyDeltaInPlace(target: CameraPose, delta: PoseDelta): CameraPose {
	if (delta.position) {
		target.position.add(delta.position);
	}
	if (delta.rotation) {
		target.rotation.multiply(delta.rotation);
	}
	if (delta.fov != null && target.fov != null) {
		target.fov += delta.fov;
	}
	if (delta.zoom != null && target.zoom != null) {
		target.zoom += delta.zoom;
	}
	return target;
}

/**
 * Smooth `current` pose toward `target` pose in place (zero allocation).
 */
export function smoothPoseInPlace(
	current: CameraPose,
	target: CameraPose,
	damping: number,
	dt: number,
	lookAtScratch: Vector3,
): CameraPose {
	const t = 1 - Math.pow(1 - MathUtils.clamp(damping, 0, 1), dt * 60);

	current.position.lerp(target.position, t);
	current.rotation.slerp(target.rotation, t);

	if (target.fov != null && current.fov != null) {
		current.fov = MathUtils.lerp(current.fov, target.fov, t);
	} else if (target.fov != null) {
		current.fov = target.fov;
	}
	if (target.zoom != null && current.zoom != null) {
		current.zoom = MathUtils.lerp(current.zoom, target.zoom, t);
	} else if (target.zoom != null) {
		current.zoom = target.zoom;
	}
	if (target.near != null) {
		current.near = target.near;
	}
	if (target.far != null) {
		current.far = target.far;
	}

	if (target.lookAt) {
		if (current.lookAt) {
			current.lookAt.lerp(target.lookAt, t);
		} else {
			lookAtScratch.copy(target.lookAt);
			current.lookAt = lookAtScratch;
		}
	} else {
		current.lookAt = undefined;
	}

	return current;
}

/**
 * Apply an additive PoseDelta on top of a CameraPose.
 * - Position: vector addition
 * - Rotation: quaternion multiplication (compose)
 * - FOV/Zoom: scalar addition
 *
 * Returns a new CameraPose (does not mutate the input).
 */
export function applyDelta(pose: CameraPose, delta: PoseDelta): CameraPose {
	const result = clonePose(pose);

	if (delta.position) {
		result.position.add(delta.position);
	}
	if (delta.rotation) {
		result.rotation.multiply(delta.rotation);
	}
	if (delta.fov != null && result.fov != null) {
		result.fov += delta.fov;
	}
	if (delta.zoom != null && result.zoom != null) {
		result.zoom += delta.zoom;
	}

	return result;
}

/**
 * Interpolate from `current` pose toward `target` pose using frame-rate-independent damping.
 *
 * Smoothing is applied symmetrically to both position and lookAt when present.
 * Smoothing lookAt at the same rate prevents the camera from "whipping" when the
 * target moves quickly vertically (e.g. jumping): without this, a damped position
 * paired with an instant lookAt would rotate the view faster than it translated.
 *
 * @param current  The current (smoothed) pose from the previous frame.
 * @param target   The desired pose for this frame.
 * @param damping  Smoothing factor in 0-1 range. 1 = instant snap, 0 = no movement.
 * @param dt       Frame delta time in seconds.
 * @returns A new CameraPose interpolated between current and target.
 */
export function smoothPose(current: CameraPose, target: CameraPose, damping: number, dt: number): CameraPose {
	const t = 1 - Math.pow(1 - MathUtils.clamp(damping, 0, 1), dt * 60);

	const result = clonePose(current);

	result.position.lerp(target.position, t);
	result.rotation.slerp(target.rotation, t);

	if (target.fov != null && result.fov != null) {
		result.fov = MathUtils.lerp(result.fov, target.fov, t);
	}
	if (target.zoom != null && result.zoom != null) {
		result.zoom = MathUtils.lerp(result.zoom, target.zoom, t);
	}
	if (target.near != null) {
		result.near = target.near;
	}
	if (target.far != null) {
		result.far = target.far;
	}

	if (target.lookAt) {
		if (result.lookAt) {
			result.lookAt.lerp(target.lookAt, t);
		} else {
			result.lookAt = target.lookAt.clone();
		}
	} else {
		result.lookAt = undefined;
	}

	return result;
}
