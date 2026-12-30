import { Type, type Static } from '@sinclair/typebox';
import { CutsceneEasingSchema } from './easing';

/** Size of the logical canvas, uniformly scaled and centered over the game. */
export const DIALOG_WIDTH = 640;
export const DIALOG_HEIGHT = 360;

const closed = { additionalProperties: false };
const positive = Type.Number({ exclusiveMinimum: 0 });
const pixels = Type.Integer({ minimum: 1 });
const index = Type.Optional(Type.Integer({ minimum: 0 }));

export const DialogTransitionSchema = Type.Object(
	{
		type: Type.Union([
			Type.Literal('fade'),
			Type.Literal('scale'),
			Type.Literal('slideLeft'),
			Type.Literal('slideRight'),
			Type.Literal('slideUp'),
			Type.Literal('slideDown'),
		]),
		duration: Type.Number({ minimum: 0 }),
		delay: Type.Optional(Type.Number({ minimum: 0 })),
		easing: Type.Optional(CutsceneEasingSchema),
	},
	{ ...closed, title: 'DialogTransition' }
);
/** Times are in seconds. Slides travel from the named edge on entry, toward it on exit. */
export type DialogTransition = Static<typeof DialogTransitionSchema>;

const motion = {
	transitionIn: Type.Optional(DialogTransitionSchema),
	transitionOut: Type.Optional(DialogTransitionSchema),
};

const box = {
	x: Type.Number(),
	y: Type.Number(),
	width: positive,
	height: positive,
	...motion,
};

export const DialogArtSchema = Type.Union(
	[
		Type.Object(
			{
				kind: Type.Literal('image'),
				src: Type.String(),
				fit: Type.Optional(
					Type.Union([Type.Literal('stretch'), Type.Literal('contain'), Type.Literal('cover')])
				),
			},
			closed
		),
		Type.Object(
			{
				kind: Type.Literal('sprite'),
				src: Type.String(),
				frameWidth: pixels,
				frameHeight: pixels,
				frame: index,
				frames: Type.Optional(pixels),
				fps: Type.Optional(positive),
			},
			closed
		),
		Type.Object(
			{
				kind: Type.Literal('tile'),
				src: Type.String(),
				tileWidth: pixels,
				tileHeight: pixels,
				index,
				scale: Type.Optional(positive),
			},
			closed
		),
		Type.Object({ kind: Type.Literal('object3d'), src: Type.String() }, closed),
	],
	{ title: 'DialogArt' }
);
/**
 * Sprite frames and tile indices start at zero, in row-major order. Sprites
 * loop over `frames` cells starting at `frame` when given an `fps`. A 3D
 * source names an object supplied by the host or points to a GLB/glTF file.
 */
export type DialogArt = Static<typeof DialogArtSchema>;

export const DialogSurfaceSchema = Type.Object(
	{ art: DialogArtSchema, ...motion },
	{
		...closed,
		title: 'DialogSurface',
	}
);
export type DialogSurface = Static<typeof DialogSurfaceSchema>;

const element = { id: Type.String({ minLength: 1 }), ...box };
const font = {
	color: Type.Optional(Type.String()),
	fontSize: Type.Optional(positive),
	fontFamily: Type.Optional(Type.String()),
};
const graphic = { ...element, art: DialogArtSchema, alt: Type.Optional(Type.String()) };

export const DialogElementSchema = Type.Union(
	[
		Type.Object(
			{
				kind: Type.Literal('text'),
				...element,
				...font,
				text: Type.String(),
				align: Type.Optional(
					Type.Union([Type.Literal('left'), Type.Literal('center'), Type.Literal('right')])
				),
				charactersPerSecond: Type.Optional(Type.Number({ minimum: 0 })),
			},
			closed
		),
		Type.Object(
			{
				kind: Type.Literal('button'),
				...element,
				...font,
				label: Type.String(),
				action: Type.String(),
				fill: Type.Optional(Type.String()),
				/** Replaces the visible label with artwork. The label remains the accessible name. */
				art: Type.Optional(DialogArtSchema),
			},
			closed
		),
		Type.Object({ kind: Type.Literal('image'), ...graphic }, closed),
		Type.Object({ kind: Type.Literal('icon'), ...graphic }, closed),
	],
	{ title: 'DialogElement' }
);
/** Positions are relative to the top left of the dialog, including its frame. */
export type DialogElement = Static<typeof DialogElementSchema>;

const surface = Type.Optional(DialogSurfaceSchema);
export const DialogDefinitionSchema = Type.Object(
	{
		...box,
		fill: Type.Optional(Type.String()),
		frameSize: Type.Optional(Type.Number({ minimum: 0 })),
		background: surface,
		borders: Type.Optional(
			Type.Object({ top: surface, right: surface, bottom: surface, left: surface }, closed)
		),
		corners: Type.Optional(
			Type.Object(
				{
					topLeft: surface,
					topRight: surface,
					bottomLeft: surface,
					bottomRight: surface,
				},
				closed
			)
		),
		elements: Type.Array(DialogElementSchema),
	},
	{ ...closed, title: 'DialogDefinition' }
);
/** The same serializable panel works alone and inside a timed cutscene clip. */
export type DialogDefinition = Static<typeof DialogDefinitionSchema>;

export const DialogItemSchema = Type.Object(
	{
		id: Type.String(),
		start: Type.Number({ minimum: 0 }),
		end: Type.Number({ minimum: 0 }),
		dialog: DialogDefinitionSchema,
	},
	{ ...closed, title: 'DialogItem' }
);
export type DialogItem = Static<typeof DialogItemSchema>;

export const DialogTrackSchema = Type.Object(
	{
		kind: Type.Literal('dialog'),
		id: Type.String(),
		name: Type.String(),
		items: Type.Array(DialogItemSchema),
	},
	{ ...closed, title: 'DialogTrack' }
);
export type DialogTrack = Static<typeof DialogTrackSchema>;
