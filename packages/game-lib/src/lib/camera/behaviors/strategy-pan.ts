import { MathUtils, Vector3 } from 'three';
import type { CameraBehavior, CameraContext, CameraPose } from '../types';
import { copyPoseInto, defaultPose } from '../smoothing';

const EMPTY_PAN_INPUT: StrategyPanInput = Object.freeze({});

/**
 * Pointer for edge scrolling.
 * `x`/`y` are 0..1 from the top-left, unless `centered` is set, in which case
 * they are −1..1 with −1 at the left and top (the shape of `inputs.p1.pointer.centerX/Y`).
 */
export interface StrategyPointer {
	x: number;
	y: number;
	centered?: boolean;
}

/** What {@link StrategyPanOptions.sampleInput} returns each frame. */
export interface StrategyPanInput {
	pointer?: StrategyPointer;
	/** Stick or arrow intent, −1..1. +x is screen right, +y is screen up. */
	pan?: { x: number; y: number };
}

export interface StrategyPanOptions {
	/**
	 * Read pointer and pan intent. Kept as a closure so the behavior does not
	 * import InputManager. Typical source: `inputs.p1.pointer` and directions.
	 */
	sampleInput?: () => StrategyPanInput;
	/** Fraction of the viewport that counts as an edge. Default 0.08. */
	edgeMargin?: number;
	/** World units per second at a flush edge. Default 12. */
	edgeSpeed?: number;
	/** World units per second at full stick deflection. Default 16. */
	panSpeed?: number;
	/** Target key to ease toward. Null follows nothing. */
	followKey?: string | null;
	/** Interpolation factor while following, per 60Hz frame. Default 0.12. */
	followLerp?: number;
	/**
	 * A manual pan or edge scroll drops follow until {@link StrategyPanBehavior.setFollowKey}.
	 * Default true.
	 */
	breakFollowOnPan?: boolean;
}

export interface StrategyPanBehavior extends CameraBehavior {
	/** Follow `key`, or pass null to pan freely. Clears a manual-pan suspension. */
	setFollowKey(key: string | null): void;
}

/**
 * StarCraft-style pan on the XZ plane.
 *
 * The perspective (top-down or isometric) owns the angle. This behavior only
 * slides the framed point: edge scroll, arrow or stick pan, and an optional
 * follow target. Screen up maps to world −Z, which matches a top-down camera
 * whose up vector is −Z.
 */
export function createStrategyPan(options?: StrategyPanOptions): StrategyPanBehavior {
	const sampleInput = options?.sampleInput ?? (() => EMPTY_PAN_INPUT);
	const edgeMargin = MathUtils.clamp(options?.edgeMargin ?? 0.08, 0, 0.5);
	const edgeSpeed = options?.edgeSpeed ?? 12;
	const panSpeed = options?.panSpeed ?? 16;
	const followLerp = options?.followLerp ?? 0.12;
	const breakFollowOnPan = options?.breakFollowOnPan ?? true;

	let followKey: string | null = options?.followKey ?? null;
	let followSuspended = false;
	const focusPoint = new Vector3();
	let hasFocus = false;
	const outPoses: [CameraPose, CameraPose] = [defaultPose(), defaultPose()];
	const outLookAts: [Vector3, Vector3] = [new Vector3(), new Vector3()];
	let outIndex: 0 | 1 = 0;

	const reset = () => {
		hasFocus = false;
		followSuspended = false;
	};

	return {
		priority: 0,
		enabled: true,
		onAttach: reset,
		onDetach: reset,

		setFollowKey(key: string | null) {
			followKey = key;
			followSuspended = false;
		},

		update(ctx: CameraContext, pose: CameraPose): CameraPose {
			const framed = pose.lookAt ?? pose.position;
			if (!hasFocus) {
				focusPoint.copy(framed);
				hasFocus = true;
			}

			const input = sampleInput() ?? EMPTY_PAN_INPUT;
			const panX = input.pan?.x ?? 0;
			const panY = input.pan?.y ?? 0;
			const ptr = input.pointer;
			let edgeX = 0;
			let edgeY = 0;
			if (ptr && edgeMargin > 0) {
				const ux = ptr.centered ? (ptr.x + 1) / 2 : ptr.x;
				const uy = ptr.centered ? (ptr.y + 1) / 2 : ptr.y;
				edgeX = edgeAxis(ux, edgeMargin);
				edgeY = edgeAxis(uy, edgeMargin);
			}
			const manual = Math.abs(panX) > 0.01
				|| Math.abs(panY) > 0.01
				|| edgeX !== 0
				|| edgeY !== 0;

			if (manual && breakFollowOnPan) followSuspended = true;

			const follow = !followSuspended && followKey ? ctx.targets[followKey] : undefined;
			if (follow) {
				const t = frameLerp(followLerp, ctx.dt);
				focusPoint.x = MathUtils.lerp(focusPoint.x, follow.position.x, t);
				focusPoint.z = MathUtils.lerp(focusPoint.z, follow.position.z, t);
			} else {
				// +pan.y is screen up, which is world −Z for a top-down camera.
				focusPoint.x += (panX * panSpeed + edgeX * edgeSpeed) * ctx.dt;
				focusPoint.z += (-panY * panSpeed + edgeY * edgeSpeed) * ctx.dt;
			}

			outIndex = outIndex === 0 ? 1 : 0;
			const result = copyPoseInto(outPoses[outIndex], pose, outLookAts[outIndex]);
			const dx = focusPoint.x - framed.x;
			const dz = focusPoint.z - framed.z;
			result.position.x += dx;
			result.position.z += dz;
			if (result.lookAt) {
				result.lookAt.x += dx;
				result.lookAt.z += dz;
			}
			return result;
		},
	};
}

/** −1 at the low edge, +1 at the high edge, 0 in the middle. */
function edgeAxis(unit: number, margin: number): number {
	if (unit < margin) return -((margin - unit) / margin);
	if (unit > 1 - margin) return (unit - (1 - margin)) / margin;
	return 0;
}

function frameLerp(factor: number, dt: number): number {
	const damping = MathUtils.clamp(factor, 0, 1);
	return 1 - Math.pow(1 - damping, dt * 60);
}
