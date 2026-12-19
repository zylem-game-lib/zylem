import { Quaternion, Vector3 } from 'three';
import type { CameraContext, CameraPerspective, CameraPose } from '../types';
import { Vec3Input, toThreeVector3 } from '../../core/vector';

/**
 * Configuration for the second-person perspective.
 *
 * The camera sits on another entity (`anchorKey`) and looks at the subject.
 * Nothing here reads player look input.
 */
export interface SecondPersonOptions {
	/** Key of the observer. Defaults to 'anchor', then the camera's second target. */
	anchorKey?: string;
	/** Key of the entity to look at. Default 'primary'. */
	subjectKey?: string;
	/** Height above the anchor's position. Default 1.7. */
	eyeHeight?: number;
	/** Perspective field of view. Default 75. */
	fov?: number;
	/** Fallback camera position when the anchor is missing. */
	initialPosition?: Vec3Input;
	/** Fallback lookAt point when the anchor is missing. */
	initialLookAt?: Vec3Input;
}

interface SecondPersonDefaults {
	anchorKey: string;
	subjectKey: string;
	eyeHeight: number;
	fov: number;
}

const DEFAULTS: SecondPersonDefaults = {
	anchorKey: 'anchor',
	subjectKey: 'primary',
	eyeHeight: 1.7,
	fov: 75,
};

const _forward = new Vector3();

/**
 * Second-person perspective.
 *
 * Position comes from an anchor entity. The subject, when present, is the
 * look-at; otherwise the camera looks along the anchor's forward (−Z).
 * The player's facing does not move this camera.
 */
export class SecondPersonPerspective implements CameraPerspective {
	readonly id = 'second-person';
	readonly projection = 'perspective' as const;
	readonly defaults = { damping: 1 };

	private opts: SecondPersonDefaults;
	private initialPosition?: Vector3;
	private initialLookAt?: Vector3;
	private readonly _poses: [CameraPose, CameraPose];
	private _poseIndex: 0 | 1 = 0;

	constructor(options?: SecondPersonOptions) {
		const { initialPosition, initialLookAt, ...rest } = options ?? {};
		this.opts = { ...DEFAULTS, ...rest };
		this.initialPosition = initialPosition ? toThreeVector3(initialPosition) : undefined;
		this.initialLookAt = initialLookAt ? toThreeVector3(initialLookAt) : undefined;
		this._poses = [
			{ position: new Vector3(), rotation: new Quaternion(), fov: this.opts.fov, near: 0.1, far: 1000, lookAt: new Vector3() },
			{ position: new Vector3(), rotation: new Quaternion(), fov: this.opts.fov, near: 0.1, far: 1000, lookAt: new Vector3() },
		];
	}

	private nextPose(): CameraPose {
		this._poseIndex = this._poseIndex === 0 ? 1 : 0;
		const pose = this._poses[this._poseIndex];
		pose.rotation.identity();
		pose.fov = this.opts.fov;
		return pose;
	}

	getBasePose(ctx: CameraContext): CameraPose {
		const anchor = ctx.targets[this.opts.anchorKey]
			?? (this.opts.anchorKey === 'anchor' ? ctx.targets.target_1 : undefined);
		if (!anchor) return this.staticPose();

		const pose = this.nextPose();
		pose.position.set(
			anchor.position.x,
			anchor.position.y + this.opts.eyeHeight,
			anchor.position.z,
		);
		const subject = ctx.targets[this.opts.subjectKey];
		if (subject) {
			pose.lookAt!.copy(subject.position);
		} else {
			_forward.set(0, 0, -1);
			if (anchor.rotation) _forward.applyQuaternion(anchor.rotation);
			pose.lookAt!.copy(pose.position).add(_forward);
		}

		return pose;
	}

	private staticPose(): CameraPose {
		const pose = this.nextPose();
		if (this.initialPosition) {
			pose.position.copy(this.initialPosition);
		} else {
			pose.position.set(0, this.opts.eyeHeight, 0);
		}
		if (this.initialLookAt) {
			pose.lookAt!.copy(this.initialLookAt);
		} else {
			pose.lookAt!.set(pose.position.x, pose.position.y, pose.position.z - 1);
		}
		return pose;
	}
}
