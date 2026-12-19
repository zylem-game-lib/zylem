import { Vector2, Camera, PerspectiveCamera, Vector3, Quaternion, Object3D, OrthographicCamera, Scene, RenderTarget, Texture, LinearFilter } from 'three';
import { PerspectiveType, Perspectives, perspectiveProjection } from './perspective';
import { CameraOrbitController, CameraDebugDelegate } from './camera-debug-delegate';
import { RendererManager, DEFAULT_VIEWPORT } from './renderer-manager';
import type { ZylemRenderer, Viewport } from './renderer-manager';
import { CameraPipeline } from './camera-pipeline';
import { CameraEffects } from './camera-effects';
import { createPerspective } from './perspectives';
import type { CameraContext, CameraPerspective, CameraPose, CameraProjection, CameraTarget, TransformLike } from './types';

// Re-export for backwards compatibility
export type { CameraDebugState, CameraDebugDelegate } from './camera-debug-delegate';
export type { ZylemRenderer } from './renderer-manager';
export { isWebGPUSupported } from './renderer-manager';

/**
 * ZylemCamera is a lightweight camera wrapper that manages the Three.js camera,
 * the camera pose pipeline, and viewport configuration. Rendering is handled
 * by RendererManager.
 *
 * The pipeline runs: Perspective -> Behaviors -> Waypoints -> Actions -> Smoothing -> Commit.
 * When orbit/debug controls are active, the pipeline is bypassed.
 */
export class ZylemCamera {
	/**
	 * @deprecated No longer used. Kept as null for backward compatibility
	 * with code that checks `camera.cameraRig` (e.g. scene graph insertion).
	 */
	cameraRig: Object3D | null = null;

	camera: Camera;
	screenResolution: Vector2;
	_perspective: PerspectiveType;
	frustumSize = 10;
	sceneRef: Scene | null = null;

	/** Name for camera manager lookup. */
	name: string = '';

	/**
	 * Viewport in normalized coordinates (0-1).
	 * Default is fullscreen: { x: 0, y: 0, width: 1, height: 1 }
	 */
	viewport: Viewport = { ...DEFAULT_VIEWPORT };

	/**
	 * Multiple targets for the camera to follow/frame.
	 */
	targets: CameraTarget[] = [];

	/**
	 * The camera pose pipeline.
	 * Exposed so CameraWrapper can delegate addBehavior/addAction/getState.
	 */
	pipeline: CameraPipeline;
	readonly effects = new CameraEffects();

	/**
	 * Offscreen render target for render-to-texture (RTT) cameras.
	 * When set, the camera renders to this target instead of the screen viewport.
	 * Created via createRenderTarget() or automatically by setCameraFeed().
	 *
	 * Uses the backend-agnostic {@link RenderTarget} so it works with the
	 * WebGPU renderer (and Three's internal WebGL2 fallback).
	 */
	renderTarget: RenderTarget | null = null;

	/**
	 * @deprecated Use `targets` array instead. Kept for backward compatibility.
	 */
	get target(): CameraTarget | null {
		return this.targets.length > 0 ? this.targets[0] : null;
	}

	set target(entity: CameraTarget | null) {
		if (entity) {
			if (this.targets.length === 0) {
				this.targets.push(entity);
			} else {
				this.targets[0] = entity;
			}
		} else {
			this.targets = [];
		}
	}

	// Orbit controls
	private orbitController: CameraOrbitController | null = null;
	private _useOrbitalControls = false;

	/** When true, debug-mode orbital controls are not attached to this camera. */
	_skipDebugOrbit = false;

	/** Dedicated debug-view camera (e.g. `__debug__`); uses simplified orbit path. */
	isDebugViewCamera = false;

	/** Reference to the shared renderer manager (set during setup). */
	private _rendererManager: RendererManager | null = null;

	// Reusable per-frame CameraContext scratch to avoid steady-state allocations
	private readonly _contextViewport = { width: 0, height: 0, aspect: 1 };
	private readonly _contextTargets: Record<string, TransformLike> = {};
	private readonly _contextTargetSlots: Array<{ position: Vector3; rotation: Quaternion }> = [];
	private readonly _contextTargetKeys: string[] = [];
	private readonly _context: CameraContext = {
		dt: 0,
		time: 0,
		viewport: this._contextViewport,
		targets: this._contextTargets,
	};

	/** Elapsed time tracker for CameraContext. */
	private _elapsedTime = 0;

	constructor(perspective: PerspectiveType, screenResolution: Vector2, frustumSize: number = 10) {
		this._perspective = perspective;
		this.screenResolution = screenResolution;
		this.frustumSize = frustumSize;

		// Create Three.js camera based on perspective
		const aspectRatio = screenResolution.x / screenResolution.y;
		this.camera = this.createCameraForPerspective(aspectRatio);
		this.effects.bind(this.camera);

		// Position camera directly (no rig)
		this.camera.position.set(0, 0, 10);
		this.camera.lookAt(new Vector3(0, 0, 0));

		// Create pipeline with the appropriate perspective implementation
		const perspectiveImpl = createPerspective(perspective);
		this.pipeline = new CameraPipeline(perspectiveImpl);
	}

	/**
	 * Setup the camera with a scene and renderer manager.
	 */
	async setup(scene: Scene, rendererManager?: RendererManager): Promise<void> {
		this.sceneRef = scene;

		if (rendererManager) {
			this._rendererManager = rendererManager;
		}

		// Ensure renderer manager is initialized
		if (this._rendererManager && !this._rendererManager.initialized) {
			await this._rendererManager.initRenderer();
		}

		// Initialize orbit controller if renderer is available
		if (this._rendererManager) {
			this.orbitController = new CameraOrbitController(
				this.camera,
				this._rendererManager.renderer.domElement,
				null // no camera rig
			);
			this.orbitController.setScene(scene);

			if (this.isDebugViewCamera) {
				this.orbitController.setDebugViewCamera(true);
			}

			// If orbital controls were requested, enable them
			if (this._useOrbitalControls) {
				this.orbitController.enableUserOrbitControls();
			}
		}
	}

	/**
	 * Legacy setup method for backward compatibility.
	 * Creates a temporary RendererManager internally.
	 * @deprecated Use setup(scene, rendererManager) instead.
	 */
	async setupLegacy(scene: Scene): Promise<void> {
		if (!this._rendererManager) {
			this._rendererManager = new RendererManager(this.screenResolution);
			await this._rendererManager.initRenderer();

			// Setup the WebGPU post-processing pipeline for this scene/camera
			this._rendererManager.setupPostProcessing(scene, this.camera);

			// Start render loop — render-only for the camera pipeline (`update(delta)`
			// stays in `ZylemStage._update`). Orbit damping runs here via
			// `updateOrbitControls()` so it keeps up with display frames while paused.
			this._rendererManager.startRenderLoop(() => {
				if (this._rendererManager && this.sceneRef) {
					if (this.isOrbitActive) {
						this.updateOrbitControls();
					}
					this._rendererManager.render(this.sceneRef, this.camera);
				}
			});
		}

		await this.setup(scene, this._rendererManager);
	}

	/**
	 * Update the camera each frame.
	 *
	 * When orbit/debug controls are active, the pipeline is skipped and
	 * orbit controls manage the camera directly. Otherwise, the pipeline
	 * runs: Perspective -> Behaviors -> Waypoints -> Actions -> Smoothing -> Commit.
	 */
	update(delta: number): void {
		// Orbit damping / target tracking: `updateOrbitControls()` (called from the
		// renderer loop / CameraManager.render) so paused games still animate orbit.

		// Skip pipeline when orbit controls are active
		if (this.isDebugModeActive() || this._useOrbitalControls) {
			return;
		}

		// Accumulate elapsed time
		this._elapsedTime += delta;

		// Build context from current state
		const ctx = this.buildContext(delta);

		// Run the pipeline
		const finalPose = this.pipeline.run(ctx);

		// Commit the result to the Three.js camera
		this.commitPose(finalPose);
	}

	/**
	 * Check if debug mode is active (orbit controls taking over camera).
	 */
	isDebugModeActive(): boolean {
		return this.orbitController?.isActive ?? false;
	}

	/**
	 * True when debug orbit or user orbital controls are enabled (orbit controller is driving the camera).
	 */
	get isOrbitActive(): boolean {
		return this.orbitController?.isOrbitActive ?? false;
	}

	/**
	 * Advance OrbitControls (damping, pointer release) and follow the debug-selection orbit target.
	 * Intended to run once per render frame — see `CameraManager.render` and legacy `setupLegacy` render loop.
	 */
	updateOrbitControls(): void {
		this.orbitController?.update();
	}

	/**
	 * Enable user-configured orbital controls (not debug mode).
	 */
	enableOrbitalControls(): void {
		this._useOrbitalControls = true;
		this.orbitController?.enableUserOrbitControls();
	}

	/**
	 * Disable user-configured orbital controls.
	 */
	disableOrbitalControls(): void {
		this._useOrbitalControls = false;
		this.orbitController?.disableUserOrbitControls();
	}

	/**
	 * Turn on orbit for an editor view camera.
	 *
	 * Locked views keep pan and zoom and freeze the seeded angle. Screen-space
	 * pan keeps those drags on the view plane: side moves on Y and Z, top on
	 * X and Z. The free view can rotate. Controls stay allocated after this so
	 * a later visit keeps the panned pose; use {@link setOrbitInteractionEnabled}
	 * to ignore pointer input while another camera is showing.
	 */
	armEditorOrbit(lockRotation: boolean, screenSpacePan = false): void {
		this._skipDebugOrbit = true;
		this.orbitController?.setScreenSpacePanning(screenSpacePan);
		this.orbitController?.setRotationLocked(lockRotation);
		this.enableOrbitalControls();
		this.setOrbitInteractionEnabled(true);
	}

	/** Let this camera orbit below the horizon. Set before controls are created. */
	allowFullOrbit(): void {
		this.orbitController?.setFullPolarRange(true);
	}

	/** Ignore pointer input without disposing orbit controls or their pose. */
	disarmEditorOrbit(): void {
		this.setOrbitInteractionEnabled(false);
	}

	/**
	 * Whether user orbital controls are enabled.
	 */
	get useOrbitalControls(): boolean {
		return this._useOrbitalControls;
	}

	// ─── Target management ──────────────────────────────────────────────────

	/**
	 * Add a target entity for the camera to follow/frame.
	 */
	addTarget(entity: CameraTarget): void {
		if (!this.targets.includes(entity)) {
			this.targets.push(entity);
		}
	}

	/**
	 * Remove a target entity.
	 */
	removeTarget(entity: CameraTarget): void {
		const index = this.targets.indexOf(entity);
		if (index !== -1) {
			this.targets.splice(index, 1);
		}
	}

	/**
	 * Clear all targets.
	 */
	clearTargets(): void {
		this.targets = [];
	}

	// ─── Viewport & resize ──────────────────────────────────────────────────

	/**
	 * Set the viewport for this camera (normalized 0-1 coordinates).
	 */
	setViewport(x: number, y: number, width: number, height: number): void {
		this.viewport = { x, y, width, height };
	}

	/**
	 * Resize camera projection.
	 */
	resize(width: number, height: number): void {
		this.screenResolution.set(width, height);

		if (this.camera instanceof PerspectiveCamera) {
			this.camera.aspect = width / height;
			this.camera.updateProjectionMatrix();
		}

		if (this.camera instanceof OrthographicCamera) {
			const aspect = width / height;
			this.camera.left = this.frustumSize * aspect / -2;
			this.camera.right = this.frustumSize * aspect / 2;
			this.camera.top = this.frustumSize / 2;
			this.camera.bottom = this.frustumSize / -2;
			this.camera.updateProjectionMatrix();
		}
	}

	// ─── Render-to-texture ─────────────────────────────────────────────────

	/**
	 * Create an offscreen render target for this camera.
	 * When a render target is present, CameraManager renders this camera
	 * to the target instead of the screen viewport.
	 *
	 * @param width  Texture width in pixels (default 512)
	 * @param height Texture height in pixels (default 512)
	 */
	createRenderTarget(width: number = 512, height: number = 512): RenderTarget {
		if (this.renderTarget) {
			this.renderTarget.dispose();
		}
		this.renderTarget = new RenderTarget(width, height, {
			minFilter: LinearFilter,
			magFilter: LinearFilter,
		});
		return this.renderTarget;
	}

	/**
	 * Get the texture from the render target (for applying to a mesh material).
	 * Returns null if no render target has been created.
	 */
	getRenderTexture(): Texture | null {
		return this.renderTarget?.texture ?? null;
	}

	// ─── Lifecycle ──────────────────────────────────────────────────────────

	/**
	 * Dispose camera resources.
	 */
	destroy(): void {
		if (this.effects.revision > 0) this._rendererManager?.releaseViewPostProcessing(this.camera);
		try {
			this.orbitController?.dispose();
		} catch { /* noop */ }
		try {
			this.renderTarget?.dispose();
		} catch { /* noop */ }
		this.renderTarget = null;
		this.sceneRef = null;
		this.targets = [];
		this._rendererManager = null;
	}

	// ─── Debug delegate ─────────────────────────────────────────────────────

	/**
	 * Set the default orbit target for debug mode (e.g. origin anchor).
	 */
	setDefaultOrbitTarget(target: Object3D): void {
		this.orbitController?.setDefaultOrbitTarget(target);
	}

	/**
	 * Seed the debug orbit camera to an initial pose.
	 */
	seedDebugOrbitPose(position: Vector3, lookAt: Vector3): void {
		if (this.isDebugViewCamera && this.isDebugOrbitPoseSeeded()) {
			return;
		}
		this.orbitController?.seedOrbitPose(position, lookAt);
	}

	/** Write an orbit pose even when one was already seeded. */
	replaceOrbitPose(position: Vector3, lookAt: Vector3): void {
		if (this.orbitController) {
			this.orbitController.seedOrbitPose(position, lookAt);
			return;
		}
		this.camera.position.copy(position);
		this.camera.lookAt(lookAt);
	}

	/**
	 * Resize an orthographic editor view. `frustumSize` is the visible height;
	 * width follows the screen aspect, matching {@link resize}.
	 */
	applyOrthographicFrame(frustumSize: number, near: number, far: number): void {
		const camera = this.camera;
		if (!(camera instanceof OrthographicCamera)) return;
		this.frustumSize = frustumSize;
		const aspect = this.screenResolution.x / Math.max(this.screenResolution.y, 1);
		camera.zoom = 1;
		camera.left = frustumSize * aspect / -2;
		camera.right = frustumSize * aspect / 2;
		camera.top = frustumSize / 2;
		camera.bottom = frustumSize / -2;
		camera.near = near;
		camera.far = far;
		camera.updateProjectionMatrix();
	}

	/** Whether the debug orbit camera has received its initial pose. */
	isDebugOrbitPoseSeeded(): boolean {
		return this.orbitController?.isDebugOrbitPoseSeeded ?? false;
	}

	/**
	 * Attach a delegate to react to debug state changes.
	 * Skipped when _skipDebugOrbit is true so the pipeline always runs.
	 */
	setDebugDelegate(delegate: CameraDebugDelegate | null): void {
		if (this._skipDebugOrbit) return;
		this.orbitController?.setDebugDelegate(delegate);
	}

	/**
	 * Frame the debug orbit camera on an Object3D (AABB fit).
	 */
	frameObject(object: Object3D): void {
		this.orbitController?.frameTarget(object);
	}

	/**
	 * Suspend or resume orbit input. Used by the debug transform tools so a
	 * gizmo drag does not also swing the camera.
	 */
	setOrbitInteractionEnabled(enabled: boolean): void {
		this.orbitController?.setInteractionEnabled(enabled);
	}

	/**
	 * Stop or resume tracking the debug selection with the orbit target. Used by
	 * the transform tools, which cannot be dragged accurately while the camera
	 * re-aims at the entity being moved.
	 */
	setOrbitFollowEnabled(enabled: boolean): void {
		this.orbitController?.setFollowSelectionEnabled(enabled);
	}

	// ─── Movement helpers (backward compat) ─────────────────────────────────

	/**
	 * Directly set the camera position.
	 */
	move(position: Vector3): void {
		if (
			(this._perspective === Perspectives.Flat2D || this._perspective === Perspectives.Fixed2D) &&
			position.z > 0
		) {
			this.frustumSize = position.z;
		}
		this.camera.position.set(position.x, position.y, position.z);
	}

	/**
	 * Apply incremental rotation to the camera.
	 */
	rotate(pitch: number, yaw: number, roll: number): void {
		(this.camera as Object3D).rotateX(pitch);
		(this.camera as Object3D).rotateY(yaw);
		(this.camera as Object3D).rotateZ(roll);
	}

	// ─── Renderer manager access ────────────────────────────────────────────

	/**
	 * Get the DOM element for the renderer.
	 * @deprecated Access via RendererManager instead.
	 */
	getDomElement(): HTMLCanvasElement {
		if (this._rendererManager) {
			return this._rendererManager.getDomElement();
		}
		throw new Error('ZylemCamera: No renderer manager available. Call setup() first.');
	}

	/**
	 * Get the renderer manager reference.
	 */
	getRendererManager(): RendererManager | null {
		return this._rendererManager;
	}

	/**
	 * Set the renderer manager reference (used by CameraManager during setup).
	 */
	setRendererManager(manager: RendererManager): void {
		this._rendererManager = manager;
	}

	// ─── Legacy compatibility methods ────────────────────────────────────────

	/** @deprecated Renderer is now owned by RendererManager */
	get renderer(): any {
		return this._rendererManager?.renderer;
	}

	/** @deprecated Post-processing is now owned by RendererManager */
	get composer(): any {
		return this._rendererManager?.postProcessing;
	}

	/** @deprecated Use RendererManager.setPixelRatio() instead */
	setPixelRatio(dpr: number): void {
		this._rendererManager?.setPixelRatio(dpr);
	}

	// ─── Private helpers ────────────────────────────────────────────────────

	/**
	 * Build a CameraContext from current ZylemCamera state.
	 * Converts the targets into named transforms for the pipeline.
	 */
	private buildContext(delta: number): CameraContext {
		const targets = this._contextTargets;
		const slots = this._contextTargetSlots;
		const keys = this._contextTargetKeys;
		const count = this.targets.length;

		// Remove stale keys if target count decreased or an earlier target lost its transform
		for (let i = count; i < keys.length; i++) {
			delete targets[keys[i]!];
		}

		for (let i = 0; i < count; i++) {
			const entity = this.targets[i]!;
			const transform = entity.group ?? entity.mesh;
			let key = keys[i];
			if (key === undefined) {
				key = i === 0 ? 'primary' : `target_${i}`;
				keys[i] = key;
			}
			if (transform) {
				let slot = slots[i];
				if (!slot) {
					slot = { position: new Vector3(), rotation: new Quaternion() };
					slots[i] = slot;
				}
				transform.getWorldPosition(slot.position);
				transform.getWorldQuaternion(slot.rotation);
				targets[key] = slot;
			} else if (key in targets) {
				delete targets[key];
			}
		}

		const vp = this._contextViewport;
		vp.width = this.screenResolution.x;
		vp.height = this.screenResolution.y;
		vp.aspect = this.screenResolution.x / this.screenResolution.y;

		const ctx = this._context;
		ctx.dt = delta;
		ctx.time = this._elapsedTime;
		return ctx;
	}

	/**
	 * Apply the final pipeline pose to the Three.js camera.
	 */
	private commitPose(pose: CameraPose): void {
		this.camera.position.copy(pose.position);

		if (pose.lookAt) {
			// Looking straight along Y is parallel to the default up vector, so
			// top-down views use -Z as screen-up. Other views restore +Y.
			const dirX = pose.lookAt.x - pose.position.x;
			const dirY = pose.lookAt.y - pose.position.y;
			const dirZ = pose.lookAt.z - pose.position.z;
			const len = Math.hypot(dirX, dirY, dirZ);
			if (len > 1e-8 && Math.abs(dirY) / len > 0.999) {
				this.camera.up.set(0, 0, -1);
			} else {
				this.camera.up.set(0, 1, 0);
			}
			this.camera.lookAt(pose.lookAt);
		} else {
			this.camera.quaternion.copy(pose.rotation);
		}

		if (this.camera instanceof PerspectiveCamera) {
			if (pose.fov != null) this.camera.fov = pose.fov;
			if (pose.near != null) this.camera.near = pose.near;
			if (pose.far != null) this.camera.far = pose.far;
			this.camera.updateProjectionMatrix();
		}

		if (this.camera instanceof OrthographicCamera) {
			if (pose.zoom != null) {
				const aspect = this.screenResolution.x / this.screenResolution.y;
				const size = pose.zoom;
				this.frustumSize = size;
				this.camera.left = -size * aspect / 2;
				this.camera.right = size * aspect / 2;
				this.camera.top = size / 2;
				this.camera.bottom = -size / 2;
			}
			if (pose.near != null) this.camera.near = pose.near;
			if (pose.far != null) this.camera.far = pose.far;
			this.camera.updateProjectionMatrix();
		}
	}

	/**
	 * Install a perspective and replace the Three.js camera when its projection
	 * kind differs from the live one. Pose is copied across; orbit controls and
	 * post-processing are rebound to the new instance.
	 */
	applyPerspective(type: PerspectiveType, perspective: CameraPerspective): void {
		this._perspective = type;
		this.pipeline.setPerspective(perspective);
		this.ensureProjection(perspective.projection ?? perspectiveProjection(type));
	}

	private ensureProjection(kind: CameraProjection): void {
		const current: CameraProjection = this.camera instanceof OrthographicCamera
			? 'orthographic'
			: 'perspective';
		if (current === kind) return;

		const previous = this.camera;
		const aspect = this.screenResolution.x / Math.max(this.screenResolution.y, 1);
		const next = kind === 'orthographic'
			? this.createOrthographicCamera(aspect)
			: this.createPerspectiveCamera(aspect);

		next.position.copy(this.camera.position);
		next.quaternion.copy(this.camera.quaternion);
		next.up.copy(this.camera.up);
		next.layers.mask = this.camera.layers.mask;
		next.name = this.camera.name;
		if ('near' in this.camera && 'near' in next) {
			const source = this.camera as PerspectiveCamera;
			const dest = next as PerspectiveCamera;
			dest.near = source.near;
			dest.far = source.far;
			dest.zoom = source.zoom;
			dest.updateProjectionMatrix();
		}

		const parent = this.camera.parent;
		if (parent) {
			parent.add(next);
			parent.remove(this.camera);
		}

		this.camera = next;
		this.effects.bind(next);
		this.orbitController?.rebindCamera(next);
		if (this.effects.revision > 0) this._rendererManager?.releaseViewPostProcessing(previous);
		this._rendererManager?.rebindPostProcessingCamera(next, previous);
	}

	/**
	 * Create a Three.js camera based on perspective type.
	 */
	private createCameraForPerspective(aspectRatio: number): Camera {
		if (perspectiveProjection(this._perspective) === 'orthographic') {
			return this.createOrthographicCamera(aspectRatio);
		}
		return this.createPerspectiveCamera(aspectRatio);
	}

	private createPerspectiveCamera(aspectRatio: number): PerspectiveCamera {
		return new PerspectiveCamera(75, aspectRatio, 0.1, 1000);
	}

	private createOrthographicCamera(aspectRatio: number): OrthographicCamera {
		return new OrthographicCamera(
			this.frustumSize * aspectRatio / -2,
			this.frustumSize * aspectRatio / 2,
			this.frustumSize / 2,
			this.frustumSize / -2,
			0.1, 1000
		);
	}
}
