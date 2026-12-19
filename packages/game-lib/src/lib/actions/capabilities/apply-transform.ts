import { TransformState } from '@zylem/behaviors/core';

/**
 * Structural slice of the simulation body facade used to flush transform
 * intents. `SimulationBody` satisfies this shape.
 */
export interface TransformableBodyLike {
	linvel(): { x: number; y: number; z: number };
	translation(): { x: number; y: number; z: number };
	setLinvel(velocity: { x: number; y: number; z: number }, wakeUp: boolean): void;
	setTranslation(translation: { x: number; y: number; z: number }, wakeUp: boolean): void;
	setRotation(rotation: { x: number; y: number; z: number; w: number }, wakeUp: boolean): void;
	setAngvel(velocity: { x: number; y: number; z: number }, wakeUp: boolean): void;
	readLinvel?(out: { x: number; y: number; z: number }): { x: number; y: number; z: number };
	readTranslation?(out: { x: number; y: number; z: number }): { x: number; y: number; z: number };
	setLinvelXYZ?(x: number, y: number, z: number): void;
	setTranslationXYZ?(x: number, y: number, z: number): void;
}

interface ComposedAxis {
	value: number;
	touched: boolean;
}

interface ComposedVelocity {
	x: ComposedAxis;
	y: ComposedAxis;
	z: ComposedAxis;
}

interface ResolvedIntent {
	sourceId: string;
	mode: 'replace' | 'add';
	priority: number;
	x?: number;
	y?: number;
	z?: number;
}

const _intentPool: ResolvedIntent[] = [];
const _activeIntents: ResolvedIntent[] = [];
const _composedVelocity: ComposedVelocity = {
	x: { value: 0, touched: false },
	y: { value: 0, touched: false },
	z: { value: 0, touched: false },
};
const _scratchCurrentVec = { x: 0, y: 0, z: 0 };
const _scratchVelTuple: [number, number, number] = [0, 0, 0];
const _scratchPose: {
	position: [number, number, number];
	rotation: [number, number, number, number];
} = {
	position: [0, 0, 0],
	rotation: [0, 0, 0, 1],
};

function sortIntents(a: ResolvedIntent, b: ResolvedIntent): number {
	if (a.priority !== b.priority) return a.priority - b.priority;
	return a.sourceId.localeCompare(b.sourceId);
}

function composeAxisInto(
	out: ComposedAxis,
	current: number,
	intents: ResolvedIntent[],
	axis: 'x' | 'y' | 'z',
): void {
	let touched = false;
	let addSum = 0;
	let hasReplace = false;
	let replaceValue = current;
	let replacePriority = Number.NEGATIVE_INFINITY;

	for (let i = 0; i < intents.length; i++) {
		const intent = intents[i]!;
		const axisValue = intent[axis];
		if (axisValue == null) continue;
		touched = true;

		if (intent.mode === 'add') {
			addSum += axisValue;
			continue;
		}

		if (!hasReplace || intent.priority >= replacePriority) {
			hasReplace = true;
			replacePriority = intent.priority;
			replaceValue = axisValue;
		}
	}

	out.touched = touched;
	out.value = (hasReplace ? replaceValue : 0) + addSum;
}

function composeVelocityInto(
	currentX: number,
	currentY: number,
	currentZ: number,
	intents: ResolvedIntent[],
): ComposedVelocity {
	composeAxisInto(_composedVelocity.x, currentX, intents, 'x');
	composeAxisInto(_composedVelocity.y, currentY, intents, 'y');
	composeAxisInto(_composedVelocity.z, currentZ, intents, 'z');
	return _composedVelocity;
}

function clearVelocityChannels(store: TransformState): void {
	for (const sourceId in store.velocityChannels) {
		delete store.velocityChannels[sourceId];
	}
	store.dirty.velocityChannels = false;
}

function acquireIntent(
	sourceId: string,
	mode: 'replace' | 'add',
	priority: number,
	x: number | undefined,
	y: number | undefined,
	z: number | undefined,
): ResolvedIntent {
	let entry = _intentPool.pop();
	if (!entry) {
		entry = { sourceId, mode, priority, x, y, z };
	} else {
		entry.sourceId = sourceId;
		entry.mode = mode;
		entry.priority = priority;
		entry.x = x;
		entry.y = y;
		entry.z = z;
	}
	return entry;
}

function releaseActiveIntents(): void {
	for (let i = _activeIntents.length - 1; i >= 0; i--) {
		_intentPool.push(_activeIntents[i]!);
	}
	_activeIntents.length = 0;
}

/**
 * Collect per-source velocity intents from the store (channels + per-axis
 * fallbacks) into the shared scratch list. Caller MUST call `releaseActiveIntents()`.
 */
function collectVelocityIntents(store: TransformState): ResolvedIntent[] {
	_activeIntents.length = 0;
	if (store.dirty.velocityChannels) {
		for (const sourceId in store.velocityChannels) {
			const intent = store.velocityChannels[sourceId];
			_activeIntents.push(
				acquireIntent(
					sourceId,
					intent.mode ?? 'replace',
					intent.priority ?? 0,
					intent.x,
					intent.y,
					intent.z,
				),
			);
		}
	}

	if (store.dirty.velocityX || store.dirty.velocityY || store.dirty.velocityZ) {
		_activeIntents.push(
			acquireIntent(
				'__legacy_per_axis__',
				'replace',
				-100,
				store.dirty.velocityX ? store.velocity.x : undefined,
				store.dirty.velocityY ? store.velocity.y : undefined,
				store.dirty.velocityZ ? store.velocity.z : undefined,
			),
		);
	}

	return _activeIntents;
}

function resetTransformDirty(store: TransformState): void {
	store.dirty.position = false;
	store.dirty.rotation = false;
	store.dirty.velocityX = false;
	store.dirty.velocityY = false;
	store.dirty.velocityZ = false;
	clearVelocityChannels(store);
	store.dirty.angularVelocity = false;
}

/**
 * Apply accumulated transform intents through the WASM runtime's FFI setters.
 * Mirrors the Rapier branch of {@link applyTransformChanges}: velocity is
 * composed from intents, rotation/angular-velocity are absolute, and position
 * is treated as a delta against the current runtime pose.
 */
function applyTransformChangesViaWasm(
	runtime: RuntimeTransformTarget,
	slot: number,
	store: TransformState,
): void {
	const hasPosition = store.dirty.position;
	const hasRotation = store.dirty.rotation;
	const hasAngularVelocity = store.dirty.angularVelocity;
	const hasPerAxis = store.dirty.velocityX || store.dirty.velocityY || store.dirty.velocityZ;
	const hasChannels = store.dirty.velocityChannels;

	if (!hasPosition && !hasRotation && !hasAngularVelocity && !hasPerAxis && !hasChannels) {
		return;
	}

	const intents = collectVelocityIntents(store);
	if (intents.length > 0) {
		const currentVel = runtime.getLinearVelocity(slot, _scratchVelTuple);
		const cx = currentVel ? currentVel[0] : 0;
		const cy = currentVel ? currentVel[1] : 0;
		const cz = currentVel ? currentVel[2] : 0;
		if (intents.length > 1) {
			intents.sort(sortIntents);
		}
		const composed = composeVelocityInto(cx, cy, cz, intents);
		runtime.setLinearVelocity(
			slot,
			composed.x.touched ? composed.x.value : cx,
			composed.y.touched ? composed.y.value : cy,
			composed.z.touched ? composed.z.value : cz,
		);
		releaseActiveIntents();
	}

	if (hasRotation) {
		const r = store.rotation as { x: number; y: number; z: number; w: number };
		runtime.setRotation(slot, r.x, r.y, r.z, r.w);
	}

	if (hasAngularVelocity) {
		const a = store.angularVelocity as { x: number; y: number; z: number };
		runtime.setAngularVelocity(slot, a.x, a.y, a.z);
	}

	if (hasPosition) {
		const pose = runtime.getPose(slot, _scratchPose);
		if (pose) {
			runtime.setPosition(
				slot,
				pose.position[0] + store.position.x,
				pose.position[1] + store.position.y,
				pose.position[2] + store.position.z,
			);
		}
	}

	resetTransformDirty(store);
}

/**
 * Minimal slice of the WASM stage runtime used to apply transform intents via
 * FFI. Kept structural so this module need not import the full runtime type.
 */
export interface RuntimeTransformTarget {
	getLinearVelocity(slot: number, out?: [number, number, number]): [number, number, number] | null;
	setLinearVelocity(slot: number, x: number, y: number, z: number): boolean;
	setAngularVelocity(slot: number, x: number, y: number, z: number): boolean;
	setRotation(slot: number, x: number, y: number, z: number, w: number): boolean;
	setPosition(slot: number, x: number, y: number, z: number): boolean;
	getPose(
		slot: number,
		out?: { position: [number, number, number]; rotation: [number, number, number, number] },
	): { position: [number, number, number]; rotation: [number, number, number, number] } | null;
}

/**
 * Entity that can have transformations applied from a store.
 *
 * When `body` (the simulation body facade) is present the intents flush
 * through it; otherwise, if the entity carries a live WASM slot
 * (`runtimeHandle` >= 0 + `wasmStageRef`), they flush through the runtime's
 * FFI setters directly.
 */
export interface TransformableEntity {
	body: TransformableBodyLike | null;
	transformStore?: TransformState;
	/** Live WASM slot handle, or -1 when not runtime-attached. */
	runtimeHandle?: number;
	/** Runtime adapter the entity is attached to, if any. */
	wasmStageRef?: RuntimeTransformTarget | null;
}

/**
 * Apply accumulated transformations from the store to the physics body.
 * 
 * This is called automatically after onUpdate() callbacks complete,
 * flushing all pending transformations to the physics engine in a single batch.
 * 
 * Flow:
 * 1. Check dirty flags to see what changed
 * 2. Apply changes to RigidBody
 * 3. Reset store for next frame
 * 
 * @param entity Entity with physics body and transform store
 * @param store Transform store containing pending changes
 */
export function applyTransformChanges(
	entity: TransformableEntity,
	store: TransformState
): void {
	const body = entity.body;
	if (!body) {
		// No body facade — route through the WASM runtime directly when the
		// entity carries a live slot. Falls through to a no-op otherwise.
		if (entity.wasmStageRef && (entity.runtimeHandle ?? -1) >= 0) {
			applyTransformChangesViaWasm(entity.wasmStageRef, entity.runtimeHandle!, store);
		}
		return;
	}

	const hasPosition = store.dirty.position;
	const hasRotation = store.dirty.rotation;
	const hasAngularVelocity = store.dirty.angularVelocity;
	const hasPerAxis = store.dirty.velocityX || store.dirty.velocityY || store.dirty.velocityZ;
	const hasChannels = store.dirty.velocityChannels;

	if (!hasPosition && !hasRotation && !hasAngularVelocity && !hasPerAxis && !hasChannels) {
		return;
	}

	const intents = collectVelocityIntents(store);

	if (intents.length > 0) {
		const current = body.readLinvel ? body.readLinvel(_scratchCurrentVec) : body.linvel();
		if (intents.length > 1) {
			intents.sort(sortIntents);
		}
		const composed = composeVelocityInto(current.x, current.y, current.z, intents);
		const vx = composed.x.touched ? composed.x.value : current.x;
		const vy = composed.y.touched ? composed.y.value : current.y;
		const vz = composed.z.touched ? composed.z.value : current.z;
		releaseActiveIntents();

		if (body.setLinvelXYZ) {
			body.setLinvelXYZ(vx, vy, vz);
		} else {
			body.setLinvel({ x: vx, y: vy, z: vz }, true);
		}
	}

	if (hasRotation) {
		body.setRotation(store.rotation, true);
	}

	if (hasAngularVelocity) {
		body.setAngvel(store.angularVelocity, true);
	}

	if (hasPosition) {
		const current = body.readTranslation
			? body.readTranslation(_scratchCurrentVec)
			: body.translation();
		const px = current.x + store.position.x;
		const py = current.y + store.position.y;
		const pz = current.z + store.position.z;
		if (body.setTranslationXYZ) {
			body.setTranslationXYZ(px, py, pz);
		} else {
			body.setTranslation({ x: px, y: py, z: pz }, true);
		}
	}

	resetTransformDirty(store);
}
