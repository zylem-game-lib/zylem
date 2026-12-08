/**
 * TypeBox schemas for JSON-serializable game-lib config surfaces.
 * These are the source of truth for published `dist/schema/*.schema.json` files.
 */

export {
	Vector2Schema,
	Vector3TupleSchema,
	TextEntityDataSchema,
	SpriteEntityDataSchema,
	LineEntityDataSchema,
	EntitySchema,
	StageSchema,
	EntityJsonSchema,
	StageJsonSchema,
	type EntityBlueprint,
	type StageBlueprint,
	type TextEntityData,
	type SpriteEntityData,
	type LineEntityData,
	type EntityJson,
	type StageJson,
} from './blueprints';

export {
	KeyboardMappingSchema,
	MouseMappingSchema,
	VirtualTouchStyleSchema,
	VirtualTouchPositionSchema,
	VirtualTouchButtonConfigSchema,
	VirtualTouchJoystickConfigSchema,
	VirtualTouchButtonsConfigSchema,
	VirtualTouchJoysticksConfigSchema,
	VirtualTouchConfigSchema,
	MouseConfigSchema,
	SpriteCursorConfigSchema,
	GameInputPlayerConfigSchema,
	GameInputConfigSchema,
	type GameInputConfigJson,
} from './input-config';

export {
	ColorJsonSchema,
	StageBackgroundSchema,
	Vec3ComponentsSchema,
	StageGLTFAssetLoaderConfigSchema,
	StageAssetLoaderConfigSchema,
	StageConfigJsonSchema,
	AmbientOcclusionSchema,
	type StageConfigJson,
} from './stage-config';

export {
	ResolutionInputSchema,
	GameDeviceConfigJsonSchema,
	GameConfigJsonSchema,
	type GameConfigJson,
	type GameDeviceConfigJson,
} from './game-config';
