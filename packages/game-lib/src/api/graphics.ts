/**
 * `@zylem/game-lib/graphics` public API.
 * @public
 */
// Default-shader sentinel (used internally to detect "no custom shader").
export { standardShader } from '../lib/graphics/shaders/standard.shader';
export { objectVertexShader } from '../lib/graphics/shaders/vertex/object.shader';

// Material types and helpers
export { loadImage, drawSpriteFrame, drawRepeatedImage } from '../lib/graphics/canvas-images';
export type { ImageRegion, ImageRepeat, SpriteFrameOptions, RepeatedImageOptions } from '../lib/graphics/canvas-images';
export { graphicsToDataURL, type GraphicsItem, type GraphicsSurfaceOptions } from '../lib/graphics/graphics-items';
export type {
	MaterialOptions,
	ZylemShaderObject,
	ZylemTSLShader,
	ZylemShader,
} from '../lib/graphics/material';
export type { EntityEnvironment } from '../lib/graphics/entity-environment';

// Postprocessing effect contract (structurally compatible with @zylem/shaders)
export type { ZylemPostEffect } from '../lib/camera/renderer-manager';

// Stage transition contract (structurally compatible with @zylem/shaders)
export type {
	StageTransitionConfig,
	StageTransitionCover,
	StageTransitionEasing,
	ZylemTransitionShader,
} from '../lib/graphics/stage-transition';
export { crossfadeTransitionShader } from '../lib/graphics/stage-transition';
export { isTSLShader, isGLSLShader, createNodeMaterialFromTSL } from '../lib/graphics/material';
export type { EntityGlowOptions } from '../lib/graphics/glow';
export { createPaletteSwap, type SpriteColorShader } from '../lib/graphics/sprite-color';
export { applyEntityGlow, createEntityGlowMaterial } from '../lib/graphics/glow';

// TSL utilities for shader authoring (WebGPU)
export { uniform, uv, time, vec3, vec4, float, Fn } from '../lib/graphics/material';

// Extended TSL utilities for skybox / background shader authoring.
// `positionWorldDirection` is the per-pixel view direction inside a
// background shader.
export {
	positionWorldDirection,
	positionWorld,
	normalize,
	mix,
	smoothstep,
	clamp,
	sin,
	cos,
	atan,
	asin,
	abs,
	exp,
	pow,
	step,
	max,
	min,
	floor,
	fract,
	dot,
	length,
	vec2,
	mod,
} from 'three/tsl';

// Background shader factory
export { createBackgroundShader } from '../lib/graphics/background-shader';

// Stage-level screen-space ambient occlusion
export { resolveAmbientOcclusion } from '../lib/graphics/ambient-occlusion/config';
export type {
	AmbientOcclusionMethod,
	AmbientOcclusionQuality,
	AmbientOcclusionSettings,
	AmbientOcclusionOptions,
	ResolvedAmbientOcclusion,
} from '../lib/graphics/ambient-occlusion/config';
export { createAmbientOcclusion } from '../lib/graphics/ambient-occlusion/ambient-occlusion';

// Stage environments and celestial bodies
export { createCelestialBody, ZylemCelestialBody } from '../lib/graphics/space/celestial-body';
export { createStageBackground } from '../lib/graphics/space/background';
export type { CelestialBodyOptions } from '../lib/graphics/space/celestial-body-config';
export type { StageBackground, StarOptions, SpaceSunOptions } from '../lib/graphics/space/background-config';
