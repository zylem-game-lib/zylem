import { Quaternion, Vector3 } from 'three';
import type { CameraContext, CameraPerspective, CameraPose } from '../types';
import { Vec3Input, toThreeVector3 } from '../../core/vector';

/**
 * Configuration for the top-down perspective.
 * The camera sits above the target and looks straight down at the XZ plane.
 */
export interface TopDownOptions {
	/** Height above the target, in world units. Default 10. */
	height?: number;
	/** Orthographic frustum size. Default 10. */
	zoom?: number;
	/** Key in CameraContext.targets to frame. Default 'primary'. */
	targetKey?: string;
	/** Fallback camera position when no target exists. */
	initialPosition?: Vec3Input;
	/** Fallback lookAt point when no target exists. */
	initialLookAt?: Vec3Input;
}

interface TopDownDefaults {
	height: number;
	zoom: number;
	targetKey: string;
}

const DEFAULTS: TopDownDefaults = {
	height: 10,
	zoom: 10,
	targetKey: 'primary',
};

/**
 * Orthographic top-down perspective.
 *
 * Rotation is locked to world -Y. The camera follows the target's XZ and
 * stays `height` above it. Player look input is not accepted.
 */
export class TopDownPerspective implements CameraPerspective {
	readonly id = 'top-down';
	readonly projection = 'orthographic' as const;
	readonly defaults = { damping: 1 };

	private opts: TopDownDefaults;
	private initialPosition?: Vector3;
	private initialLookAt?: Vector3;
	private readonly _poses: [CameraPose, CameraPose];
	private _poseIndex: 0 | 1 = 0;

	constructor(options?: TopDownOptions) {
		const { initialPosition, initialLookAt, ...rest } = options ?? {};
		this.opts = { ...DEFAULTS, ...rest };
		this.initialPosition = initialPosition ? toThreeVector3(initialPosition) : undefined;
		this.initialLookAt = initialLookAt ? toThreeVector3(initialLookAt) : undefined;
		this._poses = [
			{ position: new Vector3(), rotation: new Quaternion(), zoom: this.opts.zoom, near: 1, far: 1000, lookAt: new Vector3() },
			{ position: new Vector3(), rotation: new Quaternion(), zoom: this.opts.zoom, near: 1, far: 1000, lookAt: new Vector3() },
		];
	}

	private nextPose(): CameraPose {
		this._poseIndex = this._poseIndex === 0 ? 1 : 0;
		const pose = this._poses[this._poseIndex];
		pose.rotation.identity();
		pose.zoom = this.opts.zoom;
		return pose;
	}

	getBasePose(ctx: CameraContext): CameraPose {
		const target = ctx.targets[this.opts.targetKey];
		if (!target) return this.staticPose();

		const pose = this.nextPose();
		pose.lookAt!.copy(target.position);
		pose.position.set(target.position.x, target.position.y + this.opts.height, target.position.z);
		return pose;
	}

	private staticPose(): CameraPose {
		const pose = this.nextPose();
		if (this.initialPosition) {
			pose.position.copy(this.initialPosition);
			if (this.initialLookAt) {
				pose.lookAt!.copy(this.initialLookAt);
			} else {
				pose.lookAt!.set(
					this.initialPosition.x,
					this.initialPosition.y - this.opts.height,
					this.initialPosition.z,
				);
			}
			return pose;
		}
		pose.position.set(0, this.opts.height, 0);
		pose.lookAt!.set(0, 0, 0);
		return pose;
	}
}
