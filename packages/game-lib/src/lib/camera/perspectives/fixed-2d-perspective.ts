import { Vector3, Quaternion } from 'three';
import type { CameraPerspective, CameraContext, CameraPose } from '../types';
import { Vec3Input, toThreeVector3 } from '../../core/vector';

/**
 * Configuration for the fixed 2D perspective.
 */
export interface Fixed2DOptions {
	/** Fixed camera position. Default (0, 0, 10). */
	position?: Vec3Input;
	/** Orthographic zoom (frustum size). Default 10. */
	zoom?: number;
}

const DEFAULTS = {
	position: { x: 0, y: 0, z: 10 },
	zoom: 10,
} as const;

/**
 * Fixed 2D perspective.
 *
 * Returns a static orthographic pose looking down the Z-axis.
 * No target following -- the camera stays at the configured position.
 */
export class Fixed2DPerspective implements CameraPerspective {
	readonly id = 'fixed-2d';
	readonly projection = 'orthographic' as const;
	readonly defaults = { damping: 1 };

	private opts: { position: Vector3; zoom: number };
	private readonly _poses: [CameraPose, CameraPose];
	private _poseIndex: 0 | 1 = 0;

	constructor(options?: Fixed2DOptions) {
		const pos = toThreeVector3(options?.position, DEFAULTS.position);
		if (pos.z === 0) {
			pos.z = DEFAULTS.position.z;
		}
		this.opts = {
			zoom: options?.zoom ?? DEFAULTS.zoom,
			position: pos,
		};
		this._poses = [
			{
				position: new Vector3(pos.x, pos.y, pos.z),
				rotation: new Quaternion(),
				zoom: this.opts.zoom,
				near: 0.1,
				far: 1000,
				lookAt: new Vector3(pos.x, pos.y, 0),
			},
			{
				position: new Vector3(pos.x, pos.y, pos.z),
				rotation: new Quaternion(),
				zoom: this.opts.zoom,
				near: 0.1,
				far: 1000,
				lookAt: new Vector3(pos.x, pos.y, 0),
			},
		];
	}

	getBasePose(_ctx: CameraContext): CameraPose {
		this._poseIndex = this._poseIndex === 0 ? 1 : 0;
		const pose = this._poses[this._poseIndex];
		pose.position.set(this.opts.position.x, this.opts.position.y, this.opts.position.z);
		pose.rotation.identity();
		pose.zoom = this.opts.zoom;
		pose.lookAt!.set(this.opts.position.x, this.opts.position.y, 0);
		return pose;
	}
}
