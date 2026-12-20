import { Type, type Static } from '@sinclair/typebox';
import type { InputPlayer } from '../../input/input';

/** Keyboard action → key-code list mapping. */
export const KeyboardMappingSchema = Type.Record(Type.String(), Type.Array(Type.String()), {
	title: 'KeyboardMapping',
});

/** Mouse action → input-property list mapping. */
export const MouseMappingSchema = Type.Record(Type.String(), Type.Array(Type.String()), {
	title: 'MouseMapping',
});

/** CSS-like style bag for virtual touch controls. */
export const VirtualTouchStyleSchema = Type.Record(
	Type.String(),
	Type.Union([Type.String(), Type.Number()]),
	{ title: 'VirtualTouchStyle' },
);

/** Absolute/relative position for a virtual touch control. */
export const VirtualTouchPositionSchema = Type.Object(
	{
		top: Type.Optional(Type.Union([Type.String(), Type.Number()])),
		right: Type.Optional(Type.Union([Type.String(), Type.Number()])),
		bottom: Type.Optional(Type.Union([Type.String(), Type.Number()])),
		left: Type.Optional(Type.Union([Type.String(), Type.Number()])),
		transform: Type.Optional(Type.String()),
	},
	{ title: 'VirtualTouchPosition', additionalProperties: false },
);

/** Virtual touch button configuration. */
export const VirtualTouchButtonConfigSchema = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean()),
		className: Type.Optional(Type.String()),
		style: Type.Optional(VirtualTouchStyleSchema),
		position: Type.Optional(VirtualTouchPositionSchema),
		size: Type.Optional(Type.Number()),
		label: Type.Optional(Type.String()),
		svg: Type.Optional(Type.String()),
	},
	{ title: 'VirtualTouchButtonConfig', additionalProperties: false },
);

/** Virtual touch joystick configuration. */
export const VirtualTouchJoystickConfigSchema = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean()),
		className: Type.Optional(Type.String()),
		style: Type.Optional(VirtualTouchStyleSchema),
		position: Type.Optional(VirtualTouchPositionSchema),
		size: Type.Optional(Type.Number()),
		thumbSize: Type.Optional(Type.Number()),
		maxDistance: Type.Optional(Type.Number()),
		deadzone: Type.Optional(Type.Number()),
		directionThreshold: Type.Optional(Type.Number()),
		horizontalAxis: Type.Optional(
			Type.Union([Type.Literal('Horizontal'), Type.Literal('SecondaryHorizontal')]),
		),
		verticalAxis: Type.Optional(
			Type.Union([Type.Literal('Vertical'), Type.Literal('SecondaryVertical')]),
		),
		emitDirections: Type.Optional(Type.Boolean()),
		svg: Type.Optional(
			Type.Object({
				base: Type.Optional(Type.String()),
				thumb: Type.Optional(Type.String()),
			}),
		),
	},
	{ title: 'VirtualTouchJoystickConfig', additionalProperties: false },
);

const touchButtonOrFalse = Type.Union([VirtualTouchButtonConfigSchema, Type.Literal(false)]);

/**
 * Virtual touch buttons map (slot → config or `false` to disable).
 * Uses a string-keyed record so published JSON Schema stays compact
 * (explicit per-slot properties would inline the button schema 14×).
 */
export const VirtualTouchButtonsConfigSchema = Type.Record(Type.String(), touchButtonOrFalse, {
	title: 'VirtualTouchButtonsConfig',
	description:
		'Keys are touch button slots: A, B, X, Y, Start, Select, L, R, LTrigger, RTrigger, Up, Down, Left, Right.',
});

/** Virtual touch joysticks map. */
export const VirtualTouchJoysticksConfigSchema = Type.Object(
	{
		left: Type.Optional(Type.Union([VirtualTouchJoystickConfigSchema, Type.Literal(false)])),
		right: Type.Optional(Type.Union([VirtualTouchJoystickConfigSchema, Type.Literal(false)])),
	},
	{ title: 'VirtualTouchJoysticksConfig', additionalProperties: false },
);

/** Virtual touch input configuration. */
export const VirtualTouchConfigSchema = Type.Object(
	{
		enabled: Type.Optional(Type.Union([Type.Boolean(), Type.Literal('auto')])),
		className: Type.Optional(Type.String()),
		style: Type.Optional(VirtualTouchStyleSchema),
		joysticks: Type.Optional(Type.Union([VirtualTouchJoysticksConfigSchema, Type.Literal(false)])),
		buttons: Type.Optional(Type.Union([VirtualTouchButtonsConfigSchema, Type.Literal(false)])),
	},
	{ title: 'VirtualTouchConfig', additionalProperties: false },
);

/** Mouse input configuration. */
export const MouseConfigSchema = Type.Object(
	{
		wheel: Type.Optional(Type.Boolean()),
		mapping: Type.Optional(MouseMappingSchema),
		pointerLock: Type.Optional(Type.Boolean()),
		sensitivity: Type.Optional(Type.Number()),
		lookMode: Type.Optional(Type.Union([Type.Literal('delta'), Type.Literal('screenCenter')])),
		maxLookDegrees: Type.Optional(Type.Number()),
		lookSensitivity: Type.Optional(Type.Number()),
	},
	{ title: 'MouseConfig', additionalProperties: false },
);

/** Per-player input configuration. */
export const GameInputPlayerConfigSchema = Type.Object(
	{
		key: Type.Optional(KeyboardMappingSchema),
		mouse: Type.Optional(MouseConfigSchema),
		touch: Type.Optional(VirtualTouchConfigSchema),
		includeDefaults: Type.Optional(Type.Boolean()),
	},
	{ title: 'GameInputPlayerConfig', additionalProperties: false },
);

const cursorOffset = Type.Integer({ minimum: 0 });
const cursorDimension = Type.Integer({ minimum: 1 });

/** A state maps to a whole image or a sequence of source rectangles. @public */
export const SpriteCursorConfigSchema = Type.Record(Type.String(), Type.Union([
	Type.String({ minLength: 1 }),
	Type.Object({
		file: Type.String({ minLength: 1 }),
		hotspot: Type.Optional(Type.Tuple([Type.Number(), Type.Number()])),
	}, { additionalProperties: false }),
	Type.Object({
		sheet: Type.String({ minLength: 1 }),
		frames: Type.Array(Type.Tuple([cursorOffset, cursorOffset, cursorDimension, cursorDimension]), { minItems: 1 }),
		size: Type.Optional(Type.Tuple([cursorDimension, cursorDimension])),
		hotspot: Type.Optional(Type.Tuple([Type.Number(), Type.Number()])),
		frameMs: Type.Optional(Type.Number({ minimum: 1 })),
	}, { additionalProperties: false }),
]), { title: 'SpriteCursorConfig' });

/** The shared cursor has its own shape. All other entries retain per-player validation. */
const inputFields = Type.Object({
	cursor: Type.Optional(Type.Union([SpriteCursorConfigSchema, Type.Literal(false)])),
}, {
	$id: 'GameInputConfig',
	title: 'GameInputConfig',
	description: 'Shared sprite cursor and player slots p1 through p8.',
	additionalProperties: GameInputPlayerConfigSchema,
});

// TypeBox infers declared properties only. Include the slots covered by additionalProperties.
export type GameInputConfigJson = Static<typeof inputFields> &
	Partial<Record<InputPlayer, Static<typeof GameInputPlayerConfigSchema>>>;
export const GameInputConfigSchema = Type.Unsafe<GameInputConfigJson>(inputFields);
