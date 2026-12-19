import { Vector3 } from 'three';
import type {
	CameraPerspective,
	CameraBehavior,
	CameraAction,
	CameraContext,
	CameraPose,
	CameraPipelineState,
} from './types';
import {
	defaultPose,
	clonePose,
	copyPoseInto,
	applyDeltaInPlace,
	smoothPoseInPlace,
} from './smoothing';
import { CameraWaypointQueue, type CameraWaypoints } from './camera-waypoints';

/**
 * CameraPipeline runs a deterministic per-frame update:
 *
 *   Perspective -> Behaviors -> Waypoints -> Actions -> Smoothing -> finalPose
 *
 * It separates "desired pose" from "final pose". Everything writes to desired;
 * only smoothing converts desired into the final committed pose.
 */
export class CameraPipeline {
	/** Active perspective (exactly one at a time). */
	perspective: CameraPerspective | null = null;

	/** Keyed behaviors, sorted by priority when modified. */
	private behaviors: Map<string, CameraBehavior> = new Map();
	private sortedBehaviorsCache: [string, CameraBehavior][] = [];
	private behaviorsDirty = false;
	private pendingAttachments = new Set<string>();
	private context?: CameraContext;
	private readonly waypoints = new CameraWaypointQueue();

	/** Active transient actions. Expired actions are auto-removed. */
	private actions: CameraAction[] = [];

	/** Reusable fallback base pose when no perspective is attached. */
	private readonly _fallbackPose: CameraPose = defaultPose();

	/** Reusable scratch pose for applying actions without mutating perspective/behavior poses. */
	private readonly _actionPose: CameraPose = defaultPose();
	private readonly _actionLookAt = new Vector3();

	/** The desired pose after perspective + behaviors + waypoints. */
	private readonly _desiredPose: CameraPose = defaultPose();
	private readonly _desiredLookAt = new Vector3();

	/** The smoothed final pose committed to the Three.js camera. */
	private readonly _finalPose: CameraPose = defaultPose();
	private readonly _finalLookAt = new Vector3();

	/** Whether the pipeline has run at least once (prevents lerp from origin on first frame). */
	private _initialized = false;

	/** Smoothing factor: 0 = no movement, 1 = instant snap. */
	damping = 0.15;

	constructor(perspective?: CameraPerspective) {
		if (perspective) {
			this.perspective = perspective;
			if (perspective.defaults?.damping != null) {
				this.damping = perspective.defaults.damping;
			}
		}
	}

	/**
	 * Run the full pipeline for one frame.
	 * Returns the final pose that should be committed to the Three.js camera.
	 */
	run(ctx: CameraContext): CameraPose {
		this.context = ctx;
		// 1. Base pose from perspective
		let pose: CameraPose;
		if (this.perspective) {
			pose = this.perspective.getBasePose(ctx);
		} else {
			pose = this._fallbackPose;
			pose.position.set(0, 0, 10);
			pose.rotation.identity();
			pose.fov = 75;
			pose.zoom = 1;
			pose.near = 0.1;
			pose.far = 1000;
			pose.lookAt = undefined;
		}

		// 2. Behaviors in priority order (low -> high)
		const sorted = this.getSortedBehaviors();
		for (let i = 0; i < sorted.length; i++) {
			const entry = sorted[i]!;
			const key = entry[0];
			const behavior = entry[1];
			if (this.pendingAttachments.size > 0 && this.pendingAttachments.delete(key)) {
				behavior.onAttach?.(ctx);
			}
			if (behavior.enabled === false) continue;
			pose = behavior.update(ctx, pose);
		}
		const waypointPose = this.waypoints.update(this._initialized ? this._finalPose : pose, ctx.dt);
		if (waypointPose) pose = waypointPose;

		// Store desired pose (before actions and smoothing)
		copyPoseInto(this._desiredPose, pose, this._desiredLookAt);

		// 3. Actions apply additive deltas; expired ones are removed
		if (this.actions.length > 0) {
			pose = copyPoseInto(this._actionPose, pose, this._actionLookAt);
			for (let i = this.actions.length - 1; i >= 0; i--) {
				const action = this.actions[i]!;
				const delta = action.update(ctx);
				applyDeltaInPlace(pose, delta);
				if (action.isDone(ctx)) {
					this.actions.splice(i, 1);
				}
			}
		}

		// 4. Smoothing: interpolate from previous final pose toward computed pose
		if (!this._initialized || waypointPose) {
			copyPoseInto(this._finalPose, pose, this._finalLookAt);
			this._initialized = true;
		} else {
			smoothPoseInPlace(this._finalPose, pose, this.damping, ctx.dt, this._finalLookAt);
		}

		return this._finalPose;
	}

	// ─── Behavior management ───────────────────────────────────────────────

	/**
	 * Add or replace a behavior by key (idempotent).
	 * Calls onDetach on the old behavior and onAttach on the new one.
	 */
	addBehavior(key: string, behavior: CameraBehavior, ctx = this.context): void {
		const existing = this.behaviors.get(key);
		if (existing === behavior) return;
		this.removeBehavior(key, ctx);
		this.behaviors.set(key, behavior);
		this.behaviorsDirty = true;
		if (ctx) {
			this.context = ctx;
			behavior.onAttach?.(ctx);
		} else this.pendingAttachments.add(key);
	}

	/**
	 * Remove a behavior by key. Calls onDetach after the behavior has attached.
	 */
	removeBehavior(key: string, ctx = this.context): boolean {
		const existing = this.behaviors.get(key);
		if (!existing) return false;
		const wasPending = this.pendingAttachments.delete(key);
		this.behaviors.delete(key);
		this.behaviorsDirty = true;
		if (!wasPending && ctx) existing.onDetach?.(ctx);
		return true;
	}

	/**
	 * Check whether a behavior with the given key exists.
	 */
	hasBehavior(key: string): boolean {
		return this.behaviors.has(key);
	}

	// ─── Action management ─────────────────────────────────────────────────

	/**
	 * Add a transient action. Actions self-expire via isDone().
	 */
	addAction(action: CameraAction): void {
		this.actions.push(action);
		this.actions.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
	}

	addWaypoints(waypoints: CameraWaypoints): void {
		this.waypoints.add(waypoints);
	}

	clearWaypoints(): void {
		this.waypoints.clear();
	}

	// ─── State inspection ──────────────────────────────────────────────────

	/**
	 * Return a debug snapshot of the pipeline state.
	 */
	getState(): CameraPipelineState {
		return {
			perspectiveId: this.perspective?.id ?? null,
			desiredPose: this._desiredPose ? clonePose(this._desiredPose) : null,
			finalPose: this._finalPose ? clonePose(this._finalPose) : null,
			activeBehaviors: Array.from(this.behaviors.keys()),
			activeActionCount: this.actions.length,
		};
	}

	/**
	 * Set a new perspective. Resets the pipeline initialization flag so the
	 * first frame with the new perspective snaps instead of lerping from the old pose.
	 */
	setPerspective(perspective: CameraPerspective): void {
		this.clearWaypoints();
		this.perspective = perspective;
		this._initialized = false;
		if (perspective.defaults?.damping != null) {
			this.damping = perspective.defaults.damping;
		}
	}

	// ─── Internal helpers ──────────────────────────────────────────────────

	private getSortedBehaviors(): [string, CameraBehavior][] {
		if (this.behaviorsDirty) {
			this.sortedBehaviorsCache = Array.from(this.behaviors.entries()).sort(
				([, a], [, b]) => (a.priority ?? 0) - (b.priority ?? 0),
			);
			this.behaviorsDirty = false;
		}
		return this.sortedBehaviorsCache;
	}
}
