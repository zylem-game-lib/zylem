import { Vector3 } from 'three';
import type { Vec3Input } from '../core/vector';
import { toThreeVector3 } from '../core/vector';
import type { CutsceneEasing } from '../cinematics/cutscene-definition';
import { easeValue } from '../cinematics/cutscene-math';
import { copyPoseInto, defaultPose } from './smoothing';
import type { CameraPose } from './types';

/** A timed move to a camera position, with an optional point to look at. */
export interface CameraWaypoint {
	position: Vec3Input;
	/** Keeps the previous aim when omitted. */
	lookAt?: Vec3Input;
	/** Seconds to reach this waypoint. Zero makes an immediate cut. Defaults to one. */
	duration?: number;
	/** Defaults to easeInOut. */
	easing?: CutsceneEasing;
}

export type CameraWaypoints = readonly CameraWaypoint[];

interface ResolvedWaypoint {
	position: Vector3;
	lookAt?: Vector3;
	duration: number;
	easing: CutsceneEasing;
}

/** Advances waypoint moves using the camera's simulation clock. */
export class CameraWaypointQueue {
	private readonly pending: ResolvedWaypoint[] = [];
	private readonly fromPose: CameraPose = defaultPose();
	private readonly fromLookAt = new Vector3();
	private readonly interpPose: CameraPose = defaultPose();
	private readonly interpLookAt = new Vector3();
	private hasFrom = false;
	private elapsed = 0;

	add(waypoints: CameraWaypoints): void {
		const resolved = waypoints.map(({ position, lookAt, duration = 1, easing = 'easeInOut' }) => {
			if (!Number.isFinite(duration) || duration < 0) {
				throw new RangeError('Camera waypoint duration must be finite and nonnegative.');
			}
			return {
				position: toThreeVector3(position),
				lookAt: lookAt === undefined ? undefined : toThreeVector3(lookAt),
				duration,
				easing,
			};
		});
		this.pending.push(...resolved);
	}

	clear(): void {
		this.pending.length = 0;
		this.hasFrom = false;
		this.elapsed = 0;
	}

	update(pose: CameraPose, dt: number): CameraPose | null {
		if (!this.pending.length) return this.hasFrom ? this.fromPose : null;
		if (!this.hasFrom) {
			copyPoseInto(this.fromPose, pose, this.fromLookAt);
			this.hasFrom = true;
		}
		this.elapsed += Math.max(0, dt);
		while (this.pending.length && this.elapsed >= this.pending[0]!.duration) {
			const waypoint = this.pending.shift()!;
			this.elapsed -= waypoint.duration;
			this.interpolateInto(this.interpPose, this.interpLookAt, this.fromPose, waypoint, 1);
			copyPoseInto(this.fromPose, this.interpPose, this.fromLookAt);
		}
		const waypoint = this.pending[0];
		if (waypoint) {
			return this.interpolateInto(
				this.interpPose,
				this.interpLookAt,
				this.fromPose,
				waypoint,
				easeValue(waypoint.easing, this.elapsed / waypoint.duration),
			);
		}
		this.elapsed = 0;
		return this.fromPose;
	}

	private interpolateInto(
		out: CameraPose,
		outLookAt: Vector3,
		from: CameraPose,
		to: ResolvedWaypoint,
		progress: number,
	): CameraPose {
		copyPoseInto(out, from, outLookAt);
		out.position.lerp(to.position, progress);
		if (to.lookAt) {
			if (from.lookAt) {
				outLookAt.copy(from.lookAt);
			} else {
				outLookAt.set(0, 0, -1).applyQuaternion(from.rotation).add(from.position);
			}
			outLookAt.lerp(to.lookAt, progress);
			out.lookAt = outLookAt;
		}
		return out;
	}
}
