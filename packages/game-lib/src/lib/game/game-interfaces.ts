import { UpdateFunction } from "../core/base-node-life-cycle";

export type BasicTypes = number | string | boolean;
export type BaseGlobals = Record<string, BasicTypes>;

export type KeyboardMapping = Record<string, string[]>;
export type MouseMapping = Record<string, string[]>;
export type VirtualTouchStyle = Partial<Record<string, string | number>>;

export interface VirtualTouchPosition {
	top?: string | number;
	right?: string | number;
	bottom?: string | number;
	left?: string | number;
	transform?: string;
}

export interface VirtualTouchButtonConfig {
	enabled?: boolean;
	className?: string;
	style?: VirtualTouchStyle;
	position?: VirtualTouchPosition;
	size?: number;
	label?: string;
	/** Trusted SVG markup injected into the control. */
	svg?: string;
}

export interface VirtualTouchJoystickConfig {
	enabled?: boolean;
	className?: string;
	style?: VirtualTouchStyle;
	position?: VirtualTouchPosition;
	size?: number;
	thumbSize?: number;
	maxDistance?: number;
	deadzone?: number;
	directionThreshold?: number;
	horizontalAxis?: 'Horizontal' | 'SecondaryHorizontal';
	verticalAxis?: 'Vertical' | 'SecondaryVertical';
	emitDirections?: boolean;
	svg?: {
		base?: string;
		thumb?: string;
	};
}

export type VirtualTouchButtonSlot =
	| 'A'
	| 'B'
	| 'X'
	| 'Y'
	| 'Start'
	| 'Select'
	| 'L'
	| 'R'
	| 'LTrigger'
	| 'RTrigger'
	| 'Up'
	| 'Down'
	| 'Left'
	| 'Right';

export type VirtualTouchButtonsConfig = Partial<Record<VirtualTouchButtonSlot, VirtualTouchButtonConfig | false>>;

export interface VirtualTouchJoysticksConfig {
	left?: VirtualTouchJoystickConfig | false;
	right?: VirtualTouchJoystickConfig | false;
}

export interface VirtualTouchConfig {
	enabled?: boolean | 'auto';
	className?: string;
	style?: VirtualTouchStyle;
	joysticks?: VirtualTouchJoysticksConfig | false;
	buttons?: VirtualTouchButtonsConfig | false;
}

export interface MouseConfig {
	/** Capture wheel and trackpad scrolling over the game canvas as per-frame pixel deltas. */
	wheel?: boolean;
	/** Custom mapping from mouse actions to input properties. */
	mapping?: MouseMapping;
	/** Whether to capture the cursor via Pointer Lock API. */
	pointerLock?: boolean;
	/** Sensitivity multiplier for mouse movement (default 0.002). */
	sensitivity?: number;
	/** How mouse position drives look: delta (movement) or screenCenter (cursor offset from viewport center). */
	lookMode?: 'delta' | 'screenCenter';
	/** Max yaw/pitch in degrees when `lookMode` is `screenCenter` (default 45). */
	maxLookDegrees?: number;
	/** Screen-center follow rate toward cursor-mapped target (lower = snappier; default 2). */
	lookSensitivity?: number;
}

export interface GameInputPlayerConfig {
	key?: KeyboardMapping;
	mouse?: MouseConfig;
	touch?: VirtualTouchConfig;
	includeDefaults?: boolean;
}

/** A single crop or a looping sequence from an image atlas. @public */
export interface CursorSheet {
	sheet: string;
	/** Source rectangles in playback order, measured in image pixels from the top left. */
	frames: readonly (readonly [x: number, y: number, width: number, height: number])[];
	/** Display width and height in CSS pixels. Defaults to the source frame dimensions. */
	size?: readonly [width: number, height: number];
	/** Click point from the displayed frame's top left, in CSS pixels. */
	hotspot?: readonly [x: number, y: number];
	/** Milliseconds per frame for animated cursors. Defaults to 100. */
	frameMs?: number;
}

/** A whole image or a sequence of sprite sheet frames. @public */
export type CursorSprite = string | { file: string; hotspot?: readonly [number, number] } | CursorSheet;

/** Sprites for automatic pointer states and any names passed to stage.setCursorState(). @public */
export interface SpriteCursorConfig {
	default?: CursorSprite;
	hover?: CursorSprite;
	pressed?: CursorSprite;
	/** Shown while loading a stage, including covered transitions. */
	loading?: CursorSprite;
	[state: string]: CursorSprite | undefined;
}

export interface GameInputConfig {
	/** Shared by all players. A stage can override individual states or restore the system cursor with false. */
	cursor?: SpriteCursorConfig | false;
	p1?: GameInputPlayerConfig;
	p2?: GameInputPlayerConfig;
	p3?: GameInputPlayerConfig;
	p4?: GameInputPlayerConfig;
	p5?: GameInputPlayerConfig;
	p6?: GameInputPlayerConfig;
	p7?: GameInputPlayerConfig;
	p8?: GameInputPlayerConfig;
}

export interface ZylemGameConfig<StageInterface, GameInterface, TGlobals extends BaseGlobals> {
	id: string;
	globals?: TGlobals;
	stages?: StageInterface[];
	update?: UpdateFunction<GameInterface>;
	debug?: boolean;
	time?: number;
	input?: GameInputConfig;
}
