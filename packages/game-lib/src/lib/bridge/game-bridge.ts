/**
 * Game-side adapter for the shared editor ↔ game bridge.
 *
 * Owns the editor→game command subscriptions (debug/tool/playback, entity
 * select/focus/transform, stage variables) and exposes typed publish helpers
 * the running game uses to stream config, stage snapshots, entity upserts,
 * and thumbnails to the editor. High-frequency publishes go through the
 * channel's `queue`, which coalesces to at most one message per animation
 * frame.
 */

import type { NavigationSession } from '../navigation/navigation-session';

import { subscribe } from 'valtio/vanilla';
import {
	announceBridgeReady,
	getZylemBridge,
	type BridgeChannel,
	type BridgePose,
	type BridgeQuat,
	type BridgeVec3,
	type EntitySummaryPayload,
	type EntityThumbnailPayload,
	type EntityTypeDescriptor,
	type GameConfigPayload,
	type GameLoadingPayload,
	type GameNoticePayload,
	type GameVariablePayload,
	type SceneOperationEntry,
	type SceneOperationPayload,
	type SnapSettingsPayload,
	type StageSnapshotPayload,
	type BridgeNdc,
	type EntityApplySwatchPayload,
	type EntitySelectMode,
	type SwatchApplyResult,
	type CameraPosePayload,
	type CutsceneLoadPayload,
	type CutsceneStatusPayload,
	type CutsceneViewPayload,
	type LevelBuffer,
	type LevelDocument,
	type LevelSyncPayload,
} from '@zylem/bridge';

import {
	addSelectedEntityIds,
	debugState,
	removeSelectedEntityIds,
	setAddType,
	setDebugTool,
	setGridVisible,
	setPaused,
	setPickMode,
	setSelectedEntityId,
	setSelectedEntityIds,
	setSnapSettings,
	toggleSelectedEntityId,
} from '../debug/debug-state';
import { activateAttachedCamera, setEditorCamerasAttached } from '../camera/editor-camera-session';
import { focusEntity } from '../debug/entity-focus';
import { actorPlacements } from '../level/actor-identity';
import { streamLevel } from '../level/stream-level';
import { eulerToQuaternion, quaternionToEuler } from '../core/transform-math';
import { commitColliderScale } from '../entities/entity-scale';
import type { GameEntity } from '../entities/entity';

/** A THREE `Vector3`-shaped value, as carried by a render object. */
type ScaleVector = BridgeVec3 & {
	set?: (x: number, y: number, z: number) => void;
};

/** The THREE object carrying an entity's render transform. */
function renderScaleOf(entity: any): ScaleVector | undefined {
	const object = entity?.group ?? entity?.mesh;
	return object?.scale;
}

/** Read an entity's scale, defaulting to unit scale. */
export function readEntityScale(entity: any): BridgeVec3 {
	const stored = typeof entity?.getScale === 'function' ? entity.getScale() : undefined;
	const scale: Partial<BridgeVec3> = stored ?? entity?.scale ?? renderScaleOf(entity) ?? {};
	return {
		x: scale.x ?? 1,
		y: scale.y ?? 1,
		z: scale.z ?? 1,
	};
}

/** A pose as `GameEntity.getPose()` reports it. */
interface LivePose {
	position: BridgeVec3;
	rotation: BridgeQuat;
}

const ORIGIN_POSE: LivePose = {
	position: { x: 0, y: 0, z: 0 },
	rotation: { x: 0, y: 0, z: 0, w: 1 },
};

/**
 * An entity's full current transform, for scene-operation before/after records.
 *
 * Every component is filled in, defaulted where the entity has no live pose,
 * so callers building a complete payload do not have to re-default them.
 */
export function readEntityPose(entity: any): Required<BridgePose> {
	return readLiveEntityPose(entity) ?? toBridgePose(entity, ORIGIN_POSE);
}

/**
 * {@link readEntityPose}, or `null` for an entity not spawned yet, which has no
 * live pose to read.
 */
export function readLiveEntityPose(entity: any): Required<BridgePose> | null {
	const pose: LivePose | null = typeof entity?.getPose === 'function' ? entity.getPose() : null;
	return pose ? toBridgePose(entity, pose) : null;
}

function toBridgePose(entity: any, pose: LivePose): Required<BridgePose> {
	const { position, rotation: quaternion } = pose;
	return {
		position: { x: position.x, y: position.y, z: position.z },
		rotation: quaternionToEuler(quaternion),
		quaternion: {
			x: quaternion.x,
			y: quaternion.y,
			z: quaternion.z,
			w: quaternion.w,
		},
		scale: readEntityScale(entity),
	};
}

/**
 * Write an entity's scale to its render object.
 *
 * Deliberately render-only: colliders are baked in the wasm simulation and
 * rebuilding them means respawning the body, so that is deferred to
 * {@link commitEntityScale} when the gesture commits.
 */
export function applyEntityScale(entity: any, scale: BridgeVec3): void {
	if (typeof entity?.setScale === 'function') {
		entity.setScale(scale.x, scale.y, scale.z);
		return;
	}
	renderScaleOf(entity)?.set?.(scale.x, scale.y, scale.z);
}

/** Rebuild an entity's colliders to match a scale change already applied. */
export function commitEntityScale(entity: any): void {
	if (!entity || typeof entity.getScale !== 'function') return;
	commitColliderScale(entity);
}

/**
 * Apply an absolute pose to an entity.
 *
 * Routed through `setPose`, which teleports the body, rather than the
 * velocity-style `setPosition` mutators — those accumulate a *delta* into the
 * transform store, so feeding them an absolute target would send the entity
 * flying off by its own coordinates every write.
 */
export function applyEntityPose(entity: any, pose: BridgePose): boolean {
	if (!entity) return false;

	const rotation = pose.quaternion
		?? (pose.rotation ? eulerToQuaternion(pose.rotation) : undefined);

	let applied = false;
	if ((pose.position || rotation) && typeof entity.setPose === 'function') {
		applied = entity.setPose({ position: pose.position, rotation });
	}

	if (pose.scale) {
		applyEntityScale(entity, pose.scale);
		applied = true;
	}

	return applied;
}

/**
 * The entity's registered type symbol as the plain string the editor list shows.
 */
export function entityTypeName(entity: unknown): string {
	const type = (entity as { constructor?: { type?: unknown } } | null)
		?.constructor?.type;
	return type
		? String(type).replace('Symbol(', '').replace(')', '')
		: 'Unknown';
}

/**
 * Echo one entity's live transform to the editor.
 *
 * `entity:upsert` is otherwise published only when an entity is added, so the
 * editor's list and inspector would keep showing the pose the entity spawned
 * with. Sending the pose the game actually settled on — rather than trusting
 * the editor's own optimistic write — also corrects the editor when the two
 * disagree.
 *
 * Thumbnail and bounds are left off: the editor merges an upsert field by
 * field and skips absent ones, so a transform echo cannot clobber them.
 *
 * @param knownPose The entity's pose, when the caller has already read it.
 */
export function publishEntityTransform(
	entity: unknown,
	knownPose?: Required<BridgePose>,
): void {
	const target = entity as { uuid?: string; name?: string } | null;
	if (!target?.uuid) return;

	const channel = getZylemBridge().channel;
	if (!channel.hasSubscribers('entity:upsert')) return;

	const pose = knownPose ?? readEntityPose(entity);
	const levelPlacement = actorPlacements.get(target);
	channel.queue('entity:upsert', [{
		uuid: target.uuid,
		...(levelPlacement && { levelPlacement }),
		name: target.name || 'Unnamed',
		type: entityTypeName(entity),
		position: pose.position,
		rotation: pose.rotation,
		scale: pose.scale,
		quaternion: pose.quaternion,
	}]);
}

/**
 * Send a one-off diagnostic to the editor console without needing a
 * `GameBridge` instance. No-ops harmlessly when no editor is listening.
 */
export function publishGameNotice(
	level: GameNoticePayload['level'],
	message: string,
): void {
	getZylemBridge().channel.send('game:notice', { level, message });
}

/**
 * Host context supplied by the running game so bridge commands can act on
 * live stage state without the bridge importing game internals.
 */
export interface GameBridgeHost {
	navigation?(): NavigationSession | null;
	/** Resolve a live entity by UUID from the current stage. */
	resolveEntity(uuid: string): GameEntity<any> | null;
	/** Write a stage variable (editor `stage:variable:set`). */
	setStageVariable?(key: string, value: unknown): void;
	/** Spawn a catalog entity into the current stage (editor `entity:create`). */
	createEntity?(
		typeId: string,
		props: Record<string, unknown> | undefined,
		pose: BridgePose | undefined,
	): void;
	/** Undo or redo a committed scene operation (`scene:operation:apply`). */
	applySceneOperation?(op: SceneOperationPayload, direction: 'undo' | 'redo'): void;
	/**
	 * Raycast at normalized device coordinates and describe the entity hit
	 * (`entity:pick`). Hover should follow the pick only while pick mode is on.
	 */
	pickEntity?(ndc: BridgeNdc): EntitySummaryPayload | null;
	/**
	 * Apply every swatch to every uuid (`entity:apply-swatch`). Must report one
	 * result per uuid × swatch pair and return a `scene:operation` entry for
	 * each success so the batch is undoable as a single step.
	 */
	applySwatches?(payload: EntityApplySwatchPayload & { opId: string }): SwatchApplyOutcome;
	/** Cutscene preview hooks (`cutscene:*`); publish progress via `publishCutsceneStatus`. */
	cutscene?: {
		load(payload: CutsceneLoadPayload): void;
		play(from?: number): void;
		pause(): void;
		stop(): void;
		seek(time: number): void;
		unload(): void;
	};
	/** Describe the live camera (`camera:pose:get`), for capturing framing into a cutscene. */
	cameraPose?(): Omit<CameraPosePayload, 'requestId'> | null;
	/** Draw the level document as an edit preview (`level:sync`). */
	levelSync?(payload: LevelSyncPayload): void;
	/** Spawn collision, doodads, and triggers for play (`level:play`). */
	levelPlay?(document: LevelDocument): void;
	/** Remove the level preview (`level:close`). */
	levelClose?(): void;
}

/** What a host reports back from a swatch batch. */
export interface SwatchApplyOutcome {
	results: SwatchApplyResult[];
	entries: SceneOperationEntry[];
}

/** Human-readable label for a swatch operation, e.g. `Apply createLava to Box`. */
export function swatchOperationLabel(
	payload: EntityApplySwatchPayload,
	entries: SceneOperationEntry[],
	resolveName: (uuid: string) => string | undefined,
): string {
	const sources = [...new Set(payload.swatches.map((swatch) => swatch.source))];
	const uuids = [...new Set(entries.map((entry) => entry.uuid))];
	const target =
		uuids.length === 1
			? resolveName(uuids[0]!) || 'entity'
			: `${uuids.length} entities`;
	return `Apply ${sources.join(', ')} to ${target}`;
}

/** Smaller changes than this are float noise from the simulation, not motion. */
const POSE_EPSILON = 1e-5;

function nearlyEqual(a: BridgeVec3, b: BridgeVec3): boolean {
	return (
		Math.abs(a.x - b.x) <= POSE_EPSILON
		&& Math.abs(a.y - b.y) <= POSE_EPSILON
		&& Math.abs(a.z - b.z) <= POSE_EPSILON
	);
}

/**
 * Whether two poses match to within float noise.
 *
 * Quaternions are compared component by component rather than by dot product:
 * a dot-product tolerance this small still lets about half a degree through,
 * which the inspector's rotation fields would show as visible steps.
 */
function samePose(a: Required<BridgePose>, b: Required<BridgePose>): boolean {
	return (
		nearlyEqual(a.position, b.position)
		&& nearlyEqual(a.scale, b.scale)
		&& nearlyEqual(a.quaternion, b.quaternion)
		&& Math.abs(a.quaternion.w - b.quaternion.w) <= POSE_EPSILON
	);
}

function sameUuidList(a: readonly string[], b: readonly string[] | undefined): boolean {
	if (!b) return false;
	if (a.length !== b.length) return false;
	return a.every((uuid, index) => uuid === b[index]);
}

/** Apply a multi-entity `entity:select` against the current selection. */
function applySelectionCommand(uuids: string[], mode: EntitySelectMode): void {
	switch (mode) {
		case 'add':
			addSelectedEntityIds(uuids);
			break;
		case 'subtract':
			removeSelectedEntityIds(uuids);
			break;
		case 'toggle':
			for (const uuid of uuids) toggleSelectedEntityId(uuid);
			break;
		default:
			setSelectedEntityIds(uuids);
			break;
	}
}

/**
 * Listen for `camera:activate`.
 *
 * The message is part of the bridge protocol. The cast keeps game-lib compiling
 * against a published `@zylem/bridge` that has not been rebuilt with it yet.
 */
function onCameraActivate(
	channel: BridgeChannel,
	apply: (id: string) => void,
): () => void {
	const listen = channel.on.bind(channel) as (
		type: 'camera:activate',
		handler: (payload: { id: string }) => void,
	) => () => void;
	return listen('camera:activate', ({ id }) => apply(id));
}

export class GameBridge {
	private channel: BridgeChannel;
	private unsubscribes: (() => void)[] = [];
	private host: GameBridgeHost | null = null;

	/**
	 * Values the editor is already known to hold, either because it commanded
	 * them or because we published them. Anything matching here is skipped, so
	 * an editor command can never echo back as a game update.
	 */
	private editorKnown: {
		paused?: boolean;
		debug?: boolean;
		selectedUuid?: string | null;
		selectedUuids?: string[];
		hoveredUuid?: string | null;
	} = {};

	/**
	 * True while an undo/redo is being applied, so the writes it performs are
	 * not themselves recorded as new operations.
	 */
	private applyingSceneOperation = false;

	/** Frame watch used when the channel cannot report subscriber removal. */
	private editorCameraFrame = 0;

	/** Last pose published for each selected entity, so one at rest sends nothing. */
	private publishedPoses = new Map<string, Required<BridgePose>>();

	constructor() {
		this.channel = getZylemBridge().channel;
	}

	/**
	 * Subscribe to editor commands and announce the game side as ready.
	 * @param host Live-game context for entity/stage lookups
	 * @param announceTarget DOM node the `zylem:bridge:ready` event bubbles from
	 */
	connect(host: GameBridgeHost, announceTarget?: EventTarget): void {
		this.disconnect();
		this.host = host;

		this.unsubscribes.push(
			this.channel.on('debug:set', ({ enabled }) => {
				this.editorKnown.debug = enabled;
				debugState.enabled = enabled;
			}),
			this.channel.on('tool:set', ({ tool }) => {
				this.host?.navigation?.()?.setTool({ tool: 'none' });
				setDebugTool(tool);
			}),
			this.channel.on('playback:set', ({ paused }) => {
				this.editorKnown.paused = paused;
				setPaused(paused);
			}),
			this.channel.on('entity:select', ({ uuid, uuids, mode }) => {
				if (uuids) {
					applySelectionCommand(uuids, mode ?? 'replace');
				} else {
					setSelectedEntityId(uuid);
				}
				// Recorded after the write, since add/subtract/toggle derive the
				// final list from what was already selected.
				this.editorKnown.selectedUuid = debugState.selectedEntityId;
				this.editorKnown.selectedUuids = [...debugState.selectedEntityIds];
			}),
			this.channel.on('entity:focus', ({ uuid }) => {
				focusEntity(uuid);
			}),
			this.channel.on('entity:transform', ({ uuid, position, rotation, quaternion, scale }) => {
				const entity = this.host?.resolveEntity(uuid) as any;
				if (!entity) return;

				const before = readEntityPose(entity);
				applyEntityPose(entity, { position, rotation, quaternion, scale });
				// A numeric-field write is already a committed change, so unlike a
				// gizmo drag it rebuilds colliders immediately.
				if (scale) commitEntityScale(entity);

				publishEntityTransform(entity);

				// Echoed as an operation so inspector edits are undoable on the
				// same stack as gizmo drags. Suppressed while a `scene:operation:
				// apply` is running, or undoing would push its own inverse and the
				// stack would never make progress.
				if (this.applyingSceneOperation) return;
				const after = readEntityPose(entity);
				this.channel.send('scene:operation', {
					opId: `tx-${uuid}-${Date.now().toString(36)}`,
					kind: 'transform',
					label: `Set ${entity.name || 'entity'} transform`,
					entries: [{ uuid, before, after }],
				});
			}),
			this.channel.on('entity:create', ({ typeId, props, pose }) => {
				this.host?.createEntity?.(typeId, props, pose);
			}),
			this.channel.on('level:load', ({ buffer }) => {
				void this.loadLevel(buffer);
			}),
			this.channel.on('navigation:bake', ({ requestId }) => {
				const navigation = this.host?.navigation?.();
				if (navigation) void navigation.bake(requestId);
				else this.channel.send('navigation:status', { stageId: '', state: 'error', sourceHash: '', requestId, message: 'No stage is loaded.' });
			}),
			this.channel.on('navigation:preview', ({ visible }) => this.host?.navigation?.()?.setPreview(visible)),
			this.channel.on('navigation:tool', payload => this.host?.navigation?.()?.setTool(payload)),
			this.channel.on('navigation:query', ({ requestId, start, end }) => this.host?.navigation?.()?.query(start, end, requestId)),
			this.channel.on('level:sync', (payload) => {
				this.host?.levelSync?.(payload);
			}),
			this.channel.on('level:play', ({ document }) => {
				this.host?.levelPlay?.(document);
			}),
			this.channel.on('level:close', () => {
				this.host?.levelClose?.();
			}),
			this.channel.on('scene:operation:apply', ({ op, direction }) => {
				this.applyingSceneOperation = true;
				try {
					this.host?.applySceneOperation?.(op, direction);
				} finally {
					this.applyingSceneOperation = false;
				}
			}),
			this.channel.on('add:type:set', ({ typeId, props }) => {
				setAddType(typeId, props ?? null);
			}),
			this.channel.on('snap:set', (snap) => {
				setSnapSettings(snap);
			}),
			this.channel.on('grid:set', ({ visible }) => {
				setGridVisible(visible);
			}),
			this.channel.on('stage:variable:set', ({ key, value }) => {
				this.host?.setStageVariable?.(key, value);
			}),
			this.channel.on('pick:mode:set', ({ enabled }) => {
				setPickMode(enabled);
			}),
			this.channel.on('entity:pick', ({ requestId, ndc }) => {
				const hit = this.host?.pickEntity?.(ndc) ?? null;
				this.channel.send('entity:pick:result', { requestId, hit });
			}),
			this.channel.on('entity:apply-swatch', (payload) => {
				this.handleApplySwatch(payload);
			}),
			this.channel.on('cutscene:load', (payload) => this.host?.cutscene?.load(payload)),
			this.channel.on('cutscene:play', ({ from }) => this.host?.cutscene?.play(from)),
			this.channel.on('cutscene:pause', () => this.host?.cutscene?.pause()),
			this.channel.on('cutscene:stop', () => this.host?.cutscene?.stop()),
			this.channel.on('cutscene:seek', ({ time }) => this.host?.cutscene?.seek(time)),
			this.channel.on('cutscene:unload', () => this.host?.cutscene?.unload()),
			this.channel.on('camera:pose:get', ({ requestId }) => {
				const pose = this.host?.cameraPose?.();
				if (pose) this.channel.send('camera:pose', { requestId, ...pose });
			}),
			onCameraActivate(this.channel, activateAttachedCamera),
			this.onEditorAttached(() => {
				this.attachEditorCameras();
			}),
			this.onEditorDetached(() => {
				this.detachEditorCameras();
			}),
			// Mirror game-owned debug state back to the editor so in-scene
			// selections and game-side debug toggles stay in sync.
			subscribe(debugState, () => this.publishDebugStateChanges()),
		);

		this.publishDebugStateChanges();
		if (this.editorIsAttached()) {
			this.attachEditorCameras();
		}
		announceBridgeReady(announceTarget);
	}

	/** Cutscene playback progress for Director mode's transport. */
	publishCutsceneStatus(status: CutsceneStatusPayload): void {
		this.channel.queue('cutscene:status', status);
	}

	/** The previewing camera's projection, for Director mode's viewport overlays. */
	publishCutsceneView(view: CutsceneViewPayload): void {
		this.channel.queue('cutscene:view', view);
	}

	disconnect(): void {
		for (const unsubscribe of this.unsubscribes) unsubscribe();
		this.unsubscribes = [];
		this.host = null;
		this.editorKnown = {};
		this.publishedPoses.clear();
		this.detachEditorCameras();
	}

	/**
	 * Echo the live pose of each selected entity that moved since its pose was
	 * last published. The game loop calls this every frame.
	 *
	 * One watcher covers every mover — gizmo drags, undo/redo, physics, scripts —
	 * so the editor's transform fields follow the selection without each of them
	 * publishing for itself. Only the selection is watched: it is all the
	 * inspector shows, and watching the whole stage would cost a pose read per
	 * entity per frame.
	 */
	publishSelectedPoses(): void {
		// Forgotten while no editor listens, so one that attaches later is sent
		// the current poses instead of nothing.
		if (!this.host || !this.channel.hasSubscribers('entity:upsert')) {
			this.publishedPoses.clear();
			return;
		}

		const selected = debugState.selectedEntityIds;
		for (const uuid of this.publishedPoses.keys()) {
			if (!selected.includes(uuid)) this.publishedPoses.delete(uuid);
		}

		for (const uuid of selected) {
			const entity = this.host.resolveEntity(uuid);
			// Null until the entity spawns, when there would only be defaults to report.
			const pose = readLiveEntityPose(entity);
			if (!pose) continue;
			const published = this.publishedPoses.get(uuid);
			if (published && samePose(published, pose)) continue;
			this.publishedPoses.set(uuid, pose);
			publishEntityTransform(entity, pose);
		}
	}

	/**
	 * Run a swatch batch and report back.
	 *
	 * Order matters for the consumer: selection changes first (so a following
	 * `entity:selection` describes the new targets), then the undo record, then
	 * the ack — a consumer that persists on `ok` sees the operation already on
	 * the stack.
	 */
	private handleApplySwatch(payload: EntityApplySwatchPayload): void {
		const opId = payload.opId ?? `swatch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
		const outcome: SwatchApplyOutcome = this.host?.applySwatches
			? this.host.applySwatches({ ...payload, opId })
			: {
					results: payload.uuids.flatMap((uuid) =>
						payload.swatches.map((swatch) => ({
							uuid,
							kind: swatch.kind,
							source: swatch.source,
							ok: false,
							reason: 'entity-not-found' as const,
						})),
					),
					entries: [],
				};

		const appliedUuids = [...new Set(outcome.entries.map((entry) => entry.uuid))];

		if (payload.select && appliedUuids.length > 0) {
			setSelectedEntityIds(appliedUuids);
		}

		if (outcome.entries.length > 0 && !this.applyingSceneOperation) {
			this.channel.send('scene:operation', {
				opId,
				kind: 'swatch',
				label: swatchOperationLabel(payload, outcome.entries, (uuid) =>
					this.host?.resolveEntity(uuid)?.name,
				),
				entries: outcome.entries,
			});
		}

		this.channel.send('entity:swatch-applied', { opId, results: outcome.results });
	}

	/**
	 * Publish only the parts of `debugState` the editor does not already know.
	 * Values that arrived as editor commands are recorded on `editorKnown`
	 * first, so they are never echoed back.
	 */
	private publishDebugStateChanges(): void {
		const status: { paused?: boolean; debug?: boolean } = {};
		if (debugState.paused !== this.editorKnown.paused) {
			this.editorKnown.paused = debugState.paused;
			status.paused = debugState.paused;
		}
		if (debugState.enabled !== this.editorKnown.debug) {
			this.editorKnown.debug = debugState.enabled;
			status.debug = debugState.enabled;
		}
		if (status.paused !== undefined || status.debug !== undefined) {
			this.publishStatus(status);
		}

		// The list is compared too: a marquee that grows `[A]` into `[A, B]`
		// leaves `selectedEntityId` alone, and would otherwise never publish.
		const selectionChanged =
			debugState.selectedEntityId !== this.editorKnown.selectedUuid
			|| debugState.hoveredEntityId !== this.editorKnown.hoveredUuid
			|| !sameUuidList(debugState.selectedEntityIds, this.editorKnown.selectedUuids);
		if (selectionChanged) {
			this.editorKnown.selectedUuid = debugState.selectedEntityId;
			this.editorKnown.selectedUuids = [...debugState.selectedEntityIds];
			this.editorKnown.hoveredUuid = debugState.hoveredEntityId;
			this.channel.queue('entity:selection', {
				selectedUuid: debugState.selectedEntityId,
				hoveredUuid: debugState.hoveredEntityId,
				selectedUuids: [...debugState.selectedEntityIds],
			});
		}
	}

	// ── Demand gating ───────────────────────────────────────────────────────

	/**
	 * Whether anything is listening for entity list updates. Building entity
	 * summaries is pure editor overhead, so publishers skip it when no editor
	 * is attached.
	 */
	wantsEntityUpdates(): boolean {
		return (
			this.channel.hasSubscribers('entity:upsert')
			|| this.channel.hasSubscribers('stage:snapshot')
		);
	}

	/**
	 * Whether anything is listening for thumbnails. Each thumbnail costs an
	 * offscreen render plus a pixel readback on the renderer the game draws
	 * with, so this gate matters far more than the others.
	 */
	wantsThumbnails(): boolean {
		return this.channel.hasSubscribers('entity:thumbnail');
	}

	/**
	 * Run a callback when an editor first subscribes to entity data, so the
	 * game can backfill state produced while nothing was listening.
	 *
	 * An editor takes out both entity subscriptions as it mounts, and each is
	 * a first-subscriber transition. Backfilling on both would republish the
	 * config, the whole stage snapshot, and every thumbnail twice per mount,
	 * so a signal is ignored while the other entity type still has a
	 * listener — that is the same editor finishing its setup, not a new one.
	 *
	 * @returns An unsubscribe function.
	 */
	onEditorAttached(callback: () => void): () => void {
		return this.channel.onSubscriberAdded((type) => {
			if (type !== 'entity:upsert' && type !== 'entity:thumbnail') return;
			const other = type === 'entity:upsert'
				? 'entity:thumbnail'
				: 'entity:upsert';
			if (this.channel.subscriberCount(other) > 0) return;
			callback();
		});
	}

	/**
	 * Run a callback when the editor drops both entity subscriptions.
	 *
	 * Mirrors {@link onEditorAttached}: the first of the pair to unsubscribe
	 * is the same editor finishing teardown, so the callback waits until the
	 * other type is already at zero.
	 *
	 * @returns An unsubscribe function.
	 */
	onEditorDetached(callback: () => void): () => void {
		const channel = this.channel as BridgeChannel & {
			onSubscriberRemoved?: (
				listener: (type: 'entity:upsert' | 'entity:thumbnail') => void,
			) => () => void;
		};
		if (typeof channel.onSubscriberRemoved !== 'function') return () => {};
		return channel.onSubscriberRemoved((type) => {
			if (type !== 'entity:upsert' && type !== 'entity:thumbnail') return;
			const other = type === 'entity:upsert'
				? 'entity:thumbnail'
				: 'entity:upsert';
			if (this.channel.subscriberCount(other) > 0) return;
			callback();
		});
	}

	/** True when an editor is listening for entity data. */
	private editorIsAttached(): boolean {
		return (
			this.channel.hasSubscribers('entity:upsert')
			|| this.channel.hasSubscribers('entity:thumbnail')
		);
	}

	/** Create the view cameras and, if needed, watch for the editor leaving. */
	private attachEditorCameras(): void {
		void setEditorCamerasAttached(true);
		this.watchEditorDetached();
	}

	/** Destroy the view cameras and stop watching for editor removal. */
	private detachEditorCameras(): void {
		this.stopWatchingEditorDetached();
		void setEditorCamerasAttached(false);
	}

	/**
	 * Published bridge builds do not report the last subscriber leaving.
	 * While the editor is attached, look again each frame and tear the view
	 * cameras down once both entity subscriptions are gone.
	 */
	private watchEditorDetached(): void {
		const channel = this.channel as { onSubscriberRemoved?: unknown };
		if (typeof channel.onSubscriberRemoved === 'function') return;
		if (this.editorCameraFrame) return;
		const tick = () => {
			if (!this.editorIsAttached()) {
				this.editorCameraFrame = 0;
				void setEditorCamerasAttached(false);
				return;
			}
			this.editorCameraFrame = requestAnimationFrame(tick);
		};
		this.editorCameraFrame = requestAnimationFrame(tick);
	}

	private stopWatchingEditorDetached(): void {
		if (!this.editorCameraFrame) return;
		cancelAnimationFrame(this.editorCameraFrame);
		this.editorCameraFrame = 0;
	}

	// ── Publish helpers (game → editor) ─────────────────────────────────────

	publishConfig(config: GameConfigPayload): void {
		this.channel.send('game:config', config);
	}

	publishLoading(payload: GameLoadingPayload): void {
		this.channel.send('game:loading', payload);
	}

	publishStatus(status: { paused?: boolean; debug?: boolean }): void {
		this.channel.queue('game:status', status);
	}

	/**
	 * Publish a global's new value.
	 *
	 * Sent rather than queued: a queued payload is merged into the pending one
	 * for its type, and since each message names a single `path`, two globals
	 * changing in the same frame would collapse into one and the first
	 * variable's update would never reach the editor.
	 */
	publishVariable(payload: GameVariablePayload): void {
		this.channel.send('game:variable', payload);
	}

	/**
	 * Stream a level buffer through the host's catalog spawn.
	 *
	 * Each entry is handed to `createEntity`, which no-ops for an unknown
	 * type. The notice counts entries handed off, not bodies that appeared.
	 */
	private async loadLevel(buffer: LevelBuffer): Promise<void> {
		const { spawned } = await streamLevel(buffer, (entry) => {
			this.host?.createEntity?.(entry.typeId, undefined, entry.pose);
		});
		this.publishNotice('info', `Streamed ${spawned} level entries`);
	}

	/** Surface a diagnostic message in the editor console. */
	publishNotice(level: GameNoticePayload['level'], message: string): void {
		this.channel.send('game:notice', { level, message });
	}

	publishStageSnapshot(snapshot: StageSnapshotPayload): void {
		this.channel.send('stage:snapshot', snapshot);
	}

	publishLevelSource(stageId: string, document: LevelDocument | null): void {
		this.channel.send('level:source', { stageId, document });
	}

	/** RAF-coalesced entity add/update stream; merged by uuid per frame. */
	queueEntityUpsert(entities: EntitySummaryPayload[]): void {
		if (!entities.length) return;
		this.channel.queue('entity:upsert', entities);
	}

	/** RAF-coalesced entity removal stream. */
	queueEntityRemoved(uuids: string[]): void {
		if (!uuids.length) return;
		this.channel.queue('entity:removed', { uuids });
	}

	/** RAF-coalesced thumbnail stream; merged by uuid per frame. */
	queueThumbnails(thumbnails: EntityThumbnailPayload[]): void {
		if (!thumbnails.length) return;
		this.channel.queue('entity:thumbnail', thumbnails);
	}

	/** Publish the placeable entity types the editor's Add palette offers. */
	publishCatalog(entities: EntityTypeDescriptor[]): void {
		this.channel.send('catalog:snapshot', { entities });
	}

	/**
	 * Publish a committed, invertible change for the editor's undo stack.
	 *
	 * Sent rather than queued: coalescing merges same-type payloads within a
	 * frame, which would fuse two operations into one and lose an undo step.
	 */
	publishSceneOperation(op: SceneOperationPayload): void {
		this.channel.send('scene:operation', op);
	}

	/** Whether an editor is tracking scene operations for undo. */
	wantsSceneOperations(): boolean {
		return this.channel.hasSubscribers('scene:operation');
	}
}

/**
 * Publish a scene operation without a `GameBridge` instance, so the stage's
 * debug delegate can report committed gestures where they happen.
 */
export function publishSceneOperation(op: SceneOperationPayload): void {
	getZylemBridge().channel.send('scene:operation', op);
}

/** Publish the entity catalog without a `GameBridge` instance. */
export function publishEntityCatalog(entities: EntityTypeDescriptor[]): void {
	getZylemBridge().channel.send('catalog:snapshot', { entities });
}

/** Snap settings the editor last pushed, for gizmo drag math. */
export type { SnapSettingsPayload };
