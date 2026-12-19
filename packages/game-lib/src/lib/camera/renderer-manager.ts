import { createAmbientOcclusion } from '../graphics/ambient-occlusion/ambient-occlusion';
import { resolveAmbientOcclusion, type AmbientOcclusionOptions } from '../graphics/ambient-occlusion/config';
import { Vector2, Scene, Camera, RenderTarget, HalfFloatType, type Material, type Mesh, type Object3D, type Texture } from 'three';
import { WebGPURenderer, RenderPipeline } from 'three/webgpu';
import {
	pass,
	renderOutput,
	screenCoordinate,
	vec2,
	vec4,
	fract,
	sin,
	dot,
	texture as textureNode,
	uniform as uniformNode,
} from 'three/tsl';
import type { ZylemCamera } from './zylem-camera';
import { effectsForCamera } from './camera-effects';
import { installThreeConsoleFilter } from '../graphics/three-console-filter';
import type { ResolvedStageTransition } from '../graphics/stage-transition';

/**
 * The renderer instance type. game-lib standardizes on {@link WebGPURenderer}.
 */
export type ZylemRenderer = WebGPURenderer;

/**
 * Viewport definition in normalized coordinates (0-1).
 * Represents a rectangular region of the canvas for camera rendering.
 */
export interface Viewport {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Default fullscreen viewport */
export const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, width: 1, height: 1 };

/**
 * A postprocessing effect for the render pipeline. Receives the current
 * pipeline node (initially the scene pass) and returns the transformed node.
 * `ctx.scenePass` is the original scene `PassNode` for effects that need
 * extra channels (depth, velocity, ...). `ctx.scene`/`ctx.camera` are the
 * rendered scene and camera, for effects that build their own scene pass
 * (e.g. pixelation, retro). Such pass-replacing effects should be first in
 * the effect chain — the default scene pass simply goes unused.
 *
 * Structurally compatible with `ZylemPostEffect` from `@zylem/shaders`.
 */
export type ZylemPostEffect = (
	inputNode: any,
	ctx: { scenePass: any; scene: any; camera: any },
) => any;

interface ViewPostProcessing {
	scene: Scene;
	revision: number;
	linearOutput: boolean;
	pipeline: RenderPipeline;
	resources: Set<{ dispose(): void }>;
}

/**
 * Internal state of an in-flight stage transition. The `fromNode` is a
 * display-space node for the outgoing stage's snapshot texture; progress is
 * driven by the render loop.
 */
interface ActiveStageTransition {
	resolved: ResolvedStageTransition;
	/** Float uniform node, 0..1 (eased). */
	progressUniform: { value: number };
	/** Display-space node for the outgoing frame. */
	fromNode: any;
	elapsed: number;
	snapshotTarget: RenderTarget | null;
	/**
	 * True once the transition has been composed into a pipeline via
	 * `setupPostProcessing`. Progress only advances after composition, so
	 * time spent loading the incoming stage does not eat into the blend.
	 */
	composed: boolean;
}

/**
 * Longest step (seconds) one frame may advance a transition. The first frame
 * of a freshly composed pipeline stalls on shader compilation — a second or
 * more on some machines — and without a cap that one long frame would swallow
 * the whole blend, so it read as a hard cut. Frames at 20 fps and above are
 * unaffected.
 */
const MAX_TRANSITION_STEP = 1 / 20;

/**
 * Check if WebGPU is supported in the current browser.
 *
 * Informational only — game-lib always constructs a {@link WebGPURenderer},
 * which transparently falls back to a WebGL2 backend when the WebGPU adapter
 * is unavailable. Callers can use this to surface device capabilities.
 */
export async function isWebGPUSupported(): Promise<boolean> {
	if (!('gpu' in navigator)) return false;
	try {
		const adapter = await (navigator as any).gpu.requestAdapter();
		return adapter !== null;
	} catch {
		return false;
	}
}

/**
 * RendererManager owns the shared WebGPU renderer, canvas element, the
 * optional post-processing pipeline, and the render loop. There is one
 * RendererManager per game.
 *
 * It iterates active cameras and renders each with its configured viewport.
 */
export class RendererManager {
	renderer!: ZylemRenderer;
	/**
	 * Optional TSL post-processing pipeline. Bound to a single fullscreen
	 * scene+camera via {@link setupPostProcessing}. When present and the
	 * frame is a single fullscreen viewport, the pipeline drives the final
	 * draw instead of `renderer.render(...)`.
	 */
	postProcessing: RenderPipeline | null = null;
	/**
	 * Supersampling (SSAA) multiplier for the scene pass. `1` renders at native
	 * resolution (default). Values > 1 render the scene pass larger and let the
	 * post pipeline downsample it, trading GPU cost for smoother shading/edges
	 * (this is what the legacy WebGL pipeline did implicitly). Applied on the
	 * next {@link setupPostProcessing}.
	 */
	renderScale = 1;
	screenResolution: Vector2;
	private _initialized = false;
	private _sceneRef: Scene | null = null;
	private _lastAnimationTimestamp: number | null = null;
	/** Registered postprocessing effects, applied in order over the scene pass. */
	private _postEffects: ZylemPostEffect[] = [];
	private _ambientOcclusion: AmbientOcclusionOptions = false;
	private _aoPass: ReturnType<typeof createAmbientOcclusion> = null;
	private _ownedScenePass: { dispose(): void } | null = null;
	private _ownedCameraEffectNodes = new Set<{ dispose(): void }>();
	private readonly _viewPostProcessing = new Map<Camera, ViewPostProcessing>();
	private _postEffectRevision = 0;
	/** Scene/camera the current pipeline was built for (for rebuilds). */
	private _postSceneRef: Scene | null = null;
	private _postCameraRef: Camera | null = null;
	/** In-flight stage transition, if any. */
	private _transition: ActiveStageTransition | null = null;

	constructor(screenResolution?: Vector2) {
		this.screenResolution = screenResolution || new Vector2(window.innerWidth, window.innerHeight);
	}

	/**
	 * Check if the renderer has been initialized
	 */
	get initialized(): boolean {
		return this._initialized;
	}

	/**
	 * Whether the active renderer is WebGPU. Always true; retained for
	 * backward compatibility with callers that branched on backend.
	 *
	 * @deprecated game-lib is WebGPU-only.
	 */
	get isWebGPU(): boolean {
		return true;
	}

	/**
	 * Initialize the renderer (must be called before rendering).
	 * Async because WebGPU requires async initialization.
	 *
	 * The renderer keeps Three.js's built-in WebGL2 fallback backend, so it
	 * still initializes on devices without native WebGPU.
	 */
	async initRenderer(): Promise<void> {
		if (this._initialized) return;

		// Filter the upstream per-frame "THREE.Abstract function." WebGPU
		// node-update warning before any frames render. See the helper for the
		// full rationale.
		installThreeConsoleFilter();

		this.renderer = new WebGPURenderer({ antialias: true, alpha: true });
		await this.renderer.init();

		this.renderer.setSize(this.screenResolution.x, this.screenResolution.y);
		this.renderer.shadowMap.enabled = true;

		this._initialized = true;
	}

	/**
	 * Set the current scene reference for rendering.
	 */
	setScene(scene: Scene): void {
		this._sceneRef = scene;
	}

	/**
	 * Set up the post-processing pipeline for a scene + camera.
	 *
	 * Builds a TSL `pass(scene, camera)` (HalfFloat + MSAA) and composes the
	 * final output ourselves so a display-space dither can be added: the dither
	 * breaks up 8-bit gradient banding (e.g. on terrain/sky) that the legacy
	 * WebGL pipeline hid via implicit supersampling. This is the WebGPU
	 * replacement for the old `EffectComposer` + `RenderPass`.
	 */
	setupPostProcessing(scene: Scene, camera: Camera, ambientOcclusion?: AmbientOcclusionOptions): void {
		if (ambientOcclusion !== undefined) {
			resolveAmbientOcclusion(ambientOcclusion);
			this._ambientOcclusion = ambientOcclusion ? { ...ambientOcclusion } : false;
		}
		this.disposePostProcessing();
		this._postSceneRef = scene;
		this._postCameraRef = camera;
		const cameraEffects = effectsForCamera(camera);
		this._postEffectRevision = cameraEffects?.revision ?? 0;
		const post = new RenderPipeline(this.renderer);
		const scenePass = pass(scene, camera);
		this._ownedScenePass = scenePass;
		try {
			this._aoPass = createAmbientOcclusion(scene, camera, this._ambientOcclusion, this.renderScale);
		} catch (error) {
			post.dispose();
			this.disposePostProcessing();
			throw error;
		}
		if (this._aoPass) scenePass.contextNode = this._aoPass.contextNode;
		// Opt-in supersampling: render the pass larger and let it downsample.
		// `setResolutionScale` lives on the underlying PassNode; the
		// ShaderNodeObject proxy forwards the call at runtime but doesn't
		// surface it in its type.
		if (this.renderScale !== 1) {
			(scenePass as unknown as { setResolutionScale(n: number): void }).setResolutionScale(this.renderScale);
		}
		// Fold registered postprocessing effects over the scene pass, in order.
		let pipelineNode: any = scenePass;
		for (const effect of this._postEffects) {
			try {
				pipelineNode = effect(pipelineNode, { scenePass, scene, camera });
			} catch (error) {
				console.error('RendererManager: post-processing effect failed, skipping.', error);
			}
		}
		if (cameraEffects) {
			pipelineNode = cameraEffects.compose(
				pipelineNode, { scenePass, scene, camera }, this._ownedCameraEffectNodes,
			);
		}
		// Apply the output color transform ourselves (tone map + sRGB) so the
		// dither is added in display space, where it offsets by ~1 code value.
		post.outputColorTransform = false;
		let displayNode: any = renderOutput(pipelineNode);
		// While a stage transition is active, blend the outgoing frame
		// (display-space snapshot texture) into the incoming frame before
		// the dither.
		const transition = this._transition;
		if (transition) {
			try {
				displayNode = vec4(
					transition.resolved.shader({
						fromNode: transition.fromNode,
						toNode: displayNode,
						progress: transition.progressUniform,
					}),
				);
				transition.composed = true;
			} catch (error) {
				console.error('RendererManager: stage transition shader failed, skipping.', error);
			}
		}
		post.outputNode = displayNode.add(outputDitherNode());
		this.postProcessing = post;
	}

	/**
	 * Point an already-built post-processing pass at a replacement camera.
	 * No-ops when post-processing has not been set up; the next setup call
	 * receives whatever camera the stage passes in.
	 */
	rebindPostProcessingCamera(camera: Camera, previous?: Camera): void {
		if (!this.postProcessing || !this._postSceneRef) return;
		if (previous && previous !== this._postCameraRef) return;
		this.setupPostProcessing(this._postSceneRef, camera);
	}

	private getFullscreenPostProcessing(scene: Scene, camera: Camera): RenderPipeline | null {
		const effects = effectsForCamera(camera);
		if (!this.postProcessing && !effects?.active) return null;
		if (!this.postProcessing || this._postSceneRef !== scene || this._postCameraRef !== camera
			|| this._postEffectRevision !== (effects?.revision ?? 0)) {
			this.setupPostProcessing(scene, camera);
		}
		return this.postProcessing;
	}

	/** Build the camera's own passes for a viewport or offscreen feed. */
	private getViewPostProcessing(scene: Scene, camera: Camera, linearOutput: boolean): RenderPipeline | null {
		const effects = effectsForCamera(camera);
		const cached = this._viewPostProcessing.get(camera);
		if (!effects) return null;
		if (cached?.scene === scene && cached.revision === effects.revision && cached.linearOutput === linearOutput) {
			return cached.pipeline;
		}
		this.releaseViewPostProcessing(camera);
		if (!effects.active) return null;

		const pipeline = new RenderPipeline(this.renderer);
		const scenePass = pass(scene, camera);
		const resources: ViewPostProcessing['resources'] = new Set([scenePass]);
		pipeline.outputColorTransform = !linearOutput;
		pipeline.outputNode = effects.compose(scenePass, { scenePass, scene, camera }, resources);
		this._viewPostProcessing.set(camera, { scene, revision: effects.revision, linearOutput, pipeline, resources });
		return pipeline;
	}

	/** Release compiled passes when a camera leaves this renderer or changes projection. */
	releaseViewPostProcessing(camera: Camera): void {
		const view = this._viewPostProcessing.get(camera);
		if (!view) return;
		this._viewPostProcessing.delete(camera);
		view.pipeline.dispose();
		for (const resource of view.resources) resource.dispose();
	}

	private renderViewPostProcessing(pipeline: RenderPipeline): void {
		const autoClear = this.renderer.autoClear;
		this.renderer.autoClear = false;
		try {
			pipeline.render();
		} finally {
			this.renderer.autoClear = autoClear;
		}
	}

	// ─── Stage transitions ──────────────────────────────────────────────────

	/** Whether a stage transition is currently in flight. */
	get transitionActive(): boolean {
		return this._transition !== null;
	}

	/**
	 * Arm a stage transition: renders one final frame of the outgoing scene
	 * into a texture, to be blended with the incoming stage's frames once
	 * its pipeline is set up. Call before tearing down the outgoing stage.
	 */
	beginSnapshotTransition(resolved: ResolvedStageTransition, scene: Scene, camera: Camera): void {
		this.finishTransition();
		const size = new Vector2();
		this.renderer.getDrawingBufferSize(size);
		const target = new RenderTarget(Math.max(1, size.x), Math.max(1, size.y), {
			type: HalfFloatType,
		});
		const prevTarget = this.renderer.getRenderTarget();
		try {
			this.renderer.setScissorTest(false);
			this.renderer.setRenderTarget(target);
			this.renderer.render(scene, camera);
		} catch (error) {
			console.error('RendererManager: failed to capture transition snapshot.', error);
		} finally {
			this.renderer.setRenderTarget(prevTarget);
		}
		this._transition = {
			resolved,
			progressUniform: uniformNode(0),
			// Snapshot is linear (render-target output); apply the display
			// transform so it matches the incoming `renderOutput(...)` side.
			fromNode: renderOutput(textureNode(target.texture)),
			elapsed: 0,
			snapshotTarget: target,
			composed: false,
		};
	}

	/**
	 * Blend from the current picture into the frames that follow without
	 * changing stage: snapshot the outgoing frame, then rebuild the pipeline
	 * so the blend is composed immediately. Used by cutscene scene changes
	 * and any in-stage "cut" the game wants to soften. Move the camera right
	 * after calling this so the snapshot shows the outgoing shot.
	 */
	beginInStageTransition(resolved: ResolvedStageTransition, scene: Scene, camera: Camera): void {
		if (!this._initialized) return;
		this.beginSnapshotTransition(resolved, scene, camera);
		this.setupPostProcessing(scene, camera);
	}

	/**
	 * Complete the active transition immediately: rebuild the normal
	 * pipeline, release transition resources, and fire `onComplete`.
	 * No-op when no transition is active.
	 */
	finishTransition(): void {
		const transition = this._transition;
		if (!transition) return;
		this._transition = null;
		transition.progressUniform.value = 1;
		// Rebuild the plain pipeline first so nothing references the
		// outgoing scene pass when `onComplete` tears the old stage down.
		if (this._postSceneRef && this._postCameraRef) {
			this.setupPostProcessing(this._postSceneRef, this._postCameraRef);
		}
		try {
			transition.resolved.onComplete?.();
		} catch (error) {
			console.error('RendererManager: transition onComplete failed.', error);
		}
		this.releaseTransitionResources(transition);
	}

	/**
	 * Drop the active transition without rebuilding the pipeline (renderer
	 * teardown path). Still fires `onComplete`.
	 */
	private cancelTransition(): void {
		const transition = this._transition;
		if (!transition) return;
		this._transition = null;
		try {
			transition.resolved.onComplete?.();
		} catch { /* noop */ }
		this.releaseTransitionResources(transition);
	}

	private releaseTransitionResources(transition: ActiveStageTransition): void {
		try {
			transition.snapshotTarget?.dispose();
		} catch { /* noop */ }
	}

	/** Advance transition progress; called once per render-loop frame. */
	private advanceTransition(delta: number): void {
		const transition = this._transition;
		if (!transition || !transition.composed) return;
		transition.elapsed += Math.min(delta, MAX_TRANSITION_STEP);
		const raw = Math.min(transition.elapsed / transition.resolved.duration, 1);
		transition.progressUniform.value = transition.resolved.easing(raw);
		if (raw >= 1) {
			this.finishTransition();
		}
	}

	/**
	 * Register postprocessing effects (e.g. from `@zylem/shaders`). Effects
	 * are applied in order between the scene pass and the display output
	 * transform. If a pipeline is already active it is rebuilt immediately;
	 * otherwise the effects apply on the next {@link setupPostProcessing}.
	 */
	setPostProcessingEffects(effects: ZylemPostEffect[]): void {
		this._postEffects = [...effects];
		if (this.postProcessing && this._postSceneRef && this._postCameraRef) {
			this.setupPostProcessing(this._postSceneRef, this._postCameraRef);
		}
	}

	/**
	 * Set the supersampling (SSAA) multiplier. Takes effect on the next
	 * {@link setupPostProcessing}. `1` = native resolution (default).
	 */
	setRenderScale(scale: number): void {
		this.renderScale = Math.max(1, Number.isFinite(scale) ? scale : 1);
	}

	/** Change AO on the currently rendered stage, rebuilding only its graphics graph. */
	setAmbientOcclusion(options: AmbientOcclusionOptions): void {
		resolveAmbientOcclusion(options);
		this._ambientOcclusion = options ? { ...options } : false;
		if (this.postProcessing && this._postSceneRef && this._postCameraRef) {
			this.setupPostProcessing(this._postSceneRef, this._postCameraRef);
		}
	}

	/** Dispose the pipeline and the scene/AO resources it references. */
	private disposePostProcessing(): void {
		try {
			(this.postProcessing as any)?.dispose?.();
		} catch { /* noop */ }
		this.postProcessing = null;
		for (const node of this._ownedCameraEffectNodes) node.dispose();
		this._ownedCameraEffectNodes.clear();
		this._aoPass?.dispose();
		this._aoPass = null;
		this._ownedScenePass?.dispose();
		this._ownedScenePass = null;
	}

	/**
	 * Start the render loop. Calls the provided callback each frame.
	 */
	startRenderLoop(onFrame: (delta: number) => void): void {
		this._lastAnimationTimestamp = null;
		this.renderer.setAnimationLoop((timestamp: number) => {
			const deltaSeconds = this._lastAnimationTimestamp === null
				? 0
				: Math.max(0, (timestamp - this._lastAnimationTimestamp) / 1000);
			this._lastAnimationTimestamp = timestamp;
			this.advanceTransition(deltaSeconds);
			onFrame(deltaSeconds);
		});
	}

	/**
	 * Stop the render loop.
	 */
	stopRenderLoop(): void {
		this._lastAnimationTimestamp = null;
		try {
			this.renderer.setAnimationLoop(null as any);
		} catch { /* noop */ }
	}

	/**
	 * Render a scene from a single camera's perspective.
	 * Sets the viewport/scissor based on the camera's viewport config so
	 * split-screen / picture-in-picture layouts render to their region.
	 *
	 * @param usePostProcessing When true and a pipeline is configured, the
	 * post-processing pipeline drives the draw (fullscreen only).
	 */
	renderCamera(scene: Scene, camera: ZylemCamera, usePostProcessing = false): void {
		const vp = camera.viewport;
		const w = this.screenResolution.x;
		const h = this.screenResolution.y;

		const pixelX = Math.floor(vp.x * w);
		const pixelY = Math.floor(vp.y * h);
		const pixelW = Math.floor(vp.width * w);
		const pixelH = Math.floor(vp.height * h);

		this.renderer.setViewport(pixelX, pixelY, pixelW, pixelH);
		this.renderer.setScissor(pixelX, pixelY, pixelW, pixelH);
		this.renderer.setScissorTest(true);

		if (usePostProcessing) {
			const pipeline = this.getFullscreenPostProcessing(scene, camera.camera);
			if (pipeline) {
				pipeline.render();
				return;
			}
		}
		const viewPipeline = this.getViewPostProcessing(scene, camera.camera, false);
		if (viewPipeline) this.renderViewPostProcessing(viewPipeline);
		else this.renderer.render(scene, camera.camera);
	}

	/**
	 * Render a camera to its offscreen render target.
	 * Camera effects are applied in linear color space for the in-scene
	 * material that samples this texture.
	 *
	 * The camera must have a non-null renderTarget.
	 */
	renderCameraToTarget(scene: Scene, camera: ZylemCamera): void {
		const target = camera.renderTarget;
		if (!target) return;

		// The screen that displays this texture is in the same scene. Sampling
		// it while it is the color attachment fails on WebGPU, so hide those
		// meshes for this pass.
		const hidden = hideTextureConsumers(scene, target.texture);

		const prevTarget = this.renderer.getRenderTarget();
		try {
			this.renderer.setRenderTarget(target);
			this.renderer.setScissorTest(false);
			this.renderer.clear();
			const pipeline = this.getViewPostProcessing(scene, camera.camera, true);
			if (pipeline) this.renderViewPostProcessing(pipeline);
			else this.renderer.render(scene, camera.camera);
		} finally {
			this.renderer.setRenderTarget(prevTarget);
			for (let i = 0; i < hidden.length; i++) {
				hidden[i]!.visible = true;
			}
			hidden.length = 0;
		}
	}

	/**
	 * Render a scene from multiple cameras, each with their own viewport.
	 * Cameras are rendered in order (first = bottom layer, last = top layer).
	 *
	 * The stage graph is used for a single fullscreen camera. Each viewport
	 * camera can also apply its own effects to its region.
	 */
	renderCameras(scene: Scene, cameras: ZylemCamera[]): void {
		if (!scene || cameras.length === 0) return;

		// Clear the full canvas first.
		this.renderer.setScissorTest(false);
		this.renderer.clear();

		const canPostProcess =
			cameras.length === 1 && isFullscreenViewport(cameras[0].viewport);

		for (const cam of cameras) {
			this.renderCamera(scene, cam, canPostProcess);
		}

		this.renderer.setScissorTest(false);
	}

	/**
	 * Simple single-camera render (backwards compatible).
	 * Uses post-processing when configured.
	 */
	render(scene: Scene, camera: Camera): void {
		const pipeline = this.getFullscreenPostProcessing(scene, camera);
		if (pipeline) {
			pipeline.render();
		} else {
			this.renderer.render(scene, camera);
		}
	}

	/**
	 * Resize the renderer and update resolution.
	 */
	resize(width: number, height: number): void {
		this.screenResolution.set(width, height);
		this.renderer.setSize(width, height, false);
	}

	/**
	 * Update renderer pixel ratio (DPR).
	 */
	setPixelRatio(dpr: number): void {
		const safe = Math.max(1, Number.isFinite(dpr) ? dpr : 1);
		this.renderer.setPixelRatio(safe);
	}

	/**
	 * Get the DOM element for the renderer.
	 */
	getDomElement(): HTMLCanvasElement {
		return this.renderer.domElement;
	}

	/**
	 * Dispose renderer, post-processing, and related resources.
	 */
	dispose(): void {
		this.stopRenderLoop();
		this.cancelTransition();
		this.disposePostProcessing();
		for (const camera of this._viewPostProcessing.keys()) this.releaseViewPostProcessing(camera);
		try {
			this.renderer.dispose();
		} catch { /* noop */ }
		this._sceneRef = null;
		this._postSceneRef = null;
		this._postCameraRef = null;
		this._postEffects = [];
		this._ambientOcclusion = false;
		this._initialized = false;
	}
}

const _hiddenTextureConsumers: Object3D[] = [];

/** Meshes whose material samples `texture`, hidden so a render-target pass can write it. */
function hideTextureConsumers(scene: Object3D, texture: Texture): Object3D[] {
	_hiddenTextureConsumers.length = 0;
	scene.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh || !mesh.visible) return;
		const mat = mesh.material;
		if (Array.isArray(mat)) {
			let found = false;
			for (let i = 0; i < mat.length; i++) {
				if (materialSamplesTexture(mat[i], texture)) {
					found = true;
					break;
				}
			}
			if (!found) return;
		} else if (!materialSamplesTexture(mat, texture)) {
			return;
		}
		mesh.visible = false;
		_hiddenTextureConsumers.push(mesh);
	});
	return _hiddenTextureConsumers;
}

function materialSamplesTexture(material: Material | undefined, texture: Texture): boolean {
	if (!material) return false;
	return (material as Material & { map?: Texture | null }).map === texture;
}

/** Whether a viewport covers the entire canvas. */
function isFullscreenViewport(vp: Viewport): boolean {
	return vp.x === 0 && vp.y === 0 && vp.width === 1 && vp.height === 1;
}

/**
 * Triangular-PDF (TPDF) dither of ~+/-1 code value at 8-bit, keyed off pixel
 * coordinates. Added to the display-space output to break up gradient banding
 * before the canvas quantizes to 8-bit. Coordinate-based (not time-based) so
 * it stays static and does not shimmer between frames.
 */
function outputDitherNode() {
	const p = screenCoordinate.xy;
	const r1 = fract(sin(dot(p, vec2(12.9898, 78.233))).mul(43758.5453));
	const r2 = fract(
		sin(dot(p.add(vec2(13.0, 7.0)), vec2(12.9898, 78.233))).mul(43758.5453),
	);
	const tpdf = r1.sub(r2).mul(1.0 / 255.0);
	return vec4(tpdf, tpdf, tpdf, 0.0);
}
