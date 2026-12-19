import { Vector3, Quaternion } from 'three';
import type { CameraPerspective, CameraContext, CameraPose } from '../types';
import { Vec3Input, VEC3_ZERO, toThreeVector3 } from '../../core/vector';

/**
 * Configuration for the third-person perspective.
 */
export interface ThirdPersonOptions {
	/** Distance behind the target. Default 8. */
	distance?: number;
	/** Height above the target. Default 5. */
	height?: number;
	/** Lateral offset from the target (shoulder cam). Default 0. */
	shoulderOffset?: number;
	/** Key in CameraContext.targets to follow. Default 'primary'. */
	targetKey?: string;
	/** Perspective field of view. Default 75. */
	fov?: number;
	/** Padding multiplier when framing multiple targets. Default 1.5. */
	paddingFactor?: number;
	/** Minimum camera distance when multi-framing. Default 5. */
	minDistance?: number;
	/** Fallback camera position when no targets exist (e.g. the user-specified initial position). */
	initialPosition?: Vec3Input;
	/** Fallback lookAt point when no targets exist. */
	initialLookAt?: Vec3Input;
	/**
	 * Seconds the camera lags behind the target's actual position. The camera
	 * samples target moves from `now - trailDelay` so brief, fast Y motion
	 * (jump apex / fall start) doesn't get tracked 1:1 — eliminates the
	 * shimmer-on-fall effect at high refresh rates. 0 disables the trail and
	 * restores instantaneous tracking. Default 0.1 (100 ms).
	 */
	trailDelay?: number;
	/**
	 * Maximum number of samples to keep in the trailing ring buffer.
	 * Sized to cover ~1 s at 120 Hz; larger only matters if `trailDelay` is
	 * raised significantly. Default 120.
	 */
	trailBufferSize?: number;
}

interface ThirdPersonBaseDefaults {
	distance: number;
	height: number;
	shoulderOffset: number;
	targetKey: string;
	fov: number;
	paddingFactor: number;
	minDistance: number;
	trailDelay: number;
	trailBufferSize: number;
}

const DEFAULTS: ThirdPersonBaseDefaults = {
	distance: 8,
	height: 5,
	shoulderOffset: 0,
	targetKey: 'primary',
	fov: 75,
	paddingFactor: 1.5,
	minDistance: 5,
	trailDelay: 0.1,
	trailBufferSize: 120,
};

/**
 * Fixed-capacity circular buffer of `(time, x, y, z)` samples for zero-allocation
 * trailing-delay interpolation.
 */
class TrailRingBuffer {
	readonly capacity: number;
	readonly times: Float64Array;
	readonly xs: Float32Array;
	readonly ys: Float32Array;
	readonly zs: Float32Array;
	head = 0;
	count = 0;

	constructor(capacity: number) {
		this.capacity = Math.max(2, capacity);
		this.times = new Float64Array(this.capacity);
		this.xs = new Float32Array(this.capacity);
		this.ys = new Float32Array(this.capacity);
		this.zs = new Float32Array(this.capacity);
	}

	push(time: number, x: number, y: number, z: number): void {
		const idx = (this.head + this.count) % this.capacity;
		this.times[idx] = time;
		this.xs[idx] = x;
		this.ys[idx] = y;
		this.zs[idx] = z;
		if (this.count < this.capacity) {
			this.count++;
		} else {
			this.head = (this.head + 1) % this.capacity;
		}
	}

	trimBefore(minTime: number): void {
		while (this.count > 1 && this.times[this.head]! < minTime) {
			this.head = (this.head + 1) % this.capacity;
			this.count--;
		}
	}

	sampleInto(sampleTime: number, out: Vector3): Vector3 {
		const headIdx = this.head;
		if (this.times[headIdx]! >= sampleTime) {
			return out.set(this.xs[headIdx]!, this.ys[headIdx]!, this.zs[headIdx]!);
		}

		const cap = this.capacity;
		let prevIdx = headIdx;
		for (let i = 1; i < this.count; i++) {
			const currIdx = (headIdx + i) % cap;
			const tA = this.times[prevIdx]!;
			const tB = this.times[currIdx]!;
			if (tA <= sampleTime && sampleTime <= tB) {
				const span = tB - tA;
				const t = span > 1e-6 ? (sampleTime - tA) / span : 0;
				return out.set(
					this.xs[prevIdx]! + (this.xs[currIdx]! - this.xs[prevIdx]!) * t,
					this.ys[prevIdx]! + (this.ys[currIdx]! - this.ys[prevIdx]!) * t,
					this.zs[prevIdx]! + (this.zs[currIdx]! - this.zs[prevIdx]!) * t,
				);
			}
			prevIdx = currIdx;
		}

		const lastIdx = (headIdx + this.count - 1) % cap;
		return out.set(this.xs[lastIdx]!, this.ys[lastIdx]!, this.zs[lastIdx]!);
	}
}

function createReusablePose(fov: number): CameraPose {
	return {
		position: new Vector3(),
		rotation: new Quaternion(),
		fov,
		zoom: 1,
		near: 0.1,
		far: 1000,
		lookAt: new Vector3(),
	};
}

/**
 * Third-person 3D perspective.
 *
 * - 0 targets: returns a static pose behind the origin.
 * - 1 target: camera positioned behind and above the target, looking at it.
 * - 2+ targets: weighted-centroid framing with dynamic distance.
 */
export class ThirdPersonPerspective implements CameraPerspective {
	readonly id = 'third-person';
	readonly projection = 'perspective' as const;
	/**
	 * Slightly looser than the previous 0.15 to compose better with the
	 * trailing-delay follow: the trail absorbs short, fast moves and the
	 * damping smooths the rest.
	 */
	readonly defaults = { damping: 0.12 };

	private opts: ThirdPersonBaseDefaults;
	private initialPosition?: Vector3;
	private initialLookAt?: Vector3;

	/** Per-target circular ring buffers for trailing-delay sampling, keyed by target key. */
	private _trailBuffers = new Map<string, TrailRingBuffer>();
	private readonly _poses: [CameraPose, CameraPose];
	private _poseIndex: 0 | 1 = 0;
	private readonly _trailedScratch = new Vector3();
	private readonly _multiTrailedScratch: Vector3[] = [];
	private readonly _centroidScratch = new Vector3();
	private readonly _baseOffsetScratch = new Vector3();
	private readonly _dirScratch = new Vector3();

	constructor(options?: ThirdPersonOptions) {
		const { initialPosition, initialLookAt, ...rest } = options ?? {};
		this.opts = { ...DEFAULTS, ...rest };
		this.initialPosition = initialPosition
			? toThreeVector3(initialPosition, VEC3_ZERO)
			: undefined;
		this.initialLookAt = initialLookAt
			? toThreeVector3(initialLookAt, VEC3_ZERO)
			: undefined;
		this._poses = [
			createReusablePose(this.opts.fov),
			createReusablePose(this.opts.fov),
		];
	}

	private nextPose(): CameraPose {
		this._poseIndex = this._poseIndex === 0 ? 1 : 0;
		const pose = this._poses[this._poseIndex];
		pose.rotation.identity();
		pose.fov = this.opts.fov;
		pose.zoom = 1;
		pose.near = 0.1;
		pose.far = 1000;
		return pose;
	}

	getBasePose(ctx: CameraContext): CameraPose {
		const primary = ctx.targets[this.opts.targetKey];
		let targetCount = 0;
		for (const _ in ctx.targets) {
			targetCount++;
		}

		if (targetCount === 0 || !primary) {
			return this.staticPose();
		}

		if (targetCount === 1) {
			return this.singleTargetPose(primary.position, ctx, this.opts.targetKey);
		}

		return this.multiTargetPose(ctx);
	}

	/**
	 * No targets: use the user-specified initial position if available,
	 * otherwise fall back to a default pose behind the origin.
	 */
	private staticPose(): CameraPose {
		const pose = this.nextPose();
		if (this.initialPosition) {
			pose.position.copy(this.initialPosition);
			if (this.initialLookAt) {
				pose.lookAt!.copy(this.initialLookAt);
			} else {
				pose.lookAt!.set(0, 0, 0);
			}
			return pose;
		}

		pose.position.set(
			this.opts.shoulderOffset,
			this.opts.height,
			this.opts.distance,
		);
		pose.lookAt!.set(0, 0, 0);
		return pose;
	}

	/**
	 * Single target: position = trailedTarget + offset, lookAt = trailedTarget.
	 */
	private singleTargetPose(targetPos: Vector3, ctx: CameraContext, targetKey: string): CameraPose {
		const trailed = this.sampleTrailedPositionInto(
			targetKey,
			targetPos,
			ctx.time,
			this._trailedScratch,
		);
		const pose = this.nextPose();
		pose.position.set(
			trailed.x + this.opts.shoulderOffset,
			trailed.y + this.opts.height,
			trailed.z + this.opts.distance,
		);
		pose.lookAt!.copy(trailed);
		return pose;
	}

	/**
	 * Multi-target: compute centroid (using trailed positions) and adjust
	 * distance to frame all targets.
	 */
	private multiTargetPose(ctx: CameraContext): CameraPose {
		const scratchList = this._multiTrailedScratch;
		const centroid = this._centroidScratch.set(0, 0, 0);
		let count = 0;

		for (const key in ctx.targets) {
			const t = ctx.targets[key];
			if (!t) continue;
			let slot = scratchList[count];
			if (!slot) {
				slot = new Vector3();
				scratchList[count] = slot;
			}
			this.sampleTrailedPositionInto(key, t.position, ctx.time, slot);
			centroid.add(slot);
			count++;
		}
		if (count === 0) return this.staticPose();
		centroid.divideScalar(count);

		let maxDist = 0;
		for (let i = 0; i < count; i++) {
			const d = centroid.distanceTo(scratchList[i]!);
			if (d > maxDist) maxDist = d;
		}

		const dynamicDistance = Math.max(
			maxDist * this.opts.paddingFactor,
			this.opts.minDistance,
		);

		const baseOffset = this._baseOffsetScratch.set(
			this.opts.shoulderOffset,
			this.opts.height,
			this.opts.distance,
		);
		const baseLen = baseOffset.length();
		const dir = baseLen > 0
			? this._dirScratch.copy(baseOffset).divideScalar(baseLen)
			: this._dirScratch.set(0, 0.5, 1).normalize();

		const pose = this.nextPose();
		pose.position.copy(centroid).addScaledVector(dir, dynamicDistance);
		if (baseLen > 0) {
			const heightRatio = this.opts.height / baseLen;
			pose.position.y = centroid.y + dynamicDistance * heightRatio;
		}
		pose.lookAt!.copy(centroid);
		return pose;
	}

	private sampleTrailedPositionInto(
		targetKey: string,
		targetPos: Vector3,
		now: number,
		out: Vector3,
	): Vector3 {
		const delay = this.opts.trailDelay;
		if (delay <= 0) {
			return out.copy(targetPos);
		}

		let buffer = this._trailBuffers.get(targetKey);
		if (!buffer) {
			buffer = new TrailRingBuffer(this.opts.trailBufferSize);
			this._trailBuffers.set(targetKey, buffer);
		}

		buffer.push(now, targetPos.x, targetPos.y, targetPos.z);
		buffer.trimBefore(now - delay - 0.05);
		return buffer.sampleInto(now - delay, out);
	}
}
