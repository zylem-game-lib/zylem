import { Mesh, Material, ShaderMaterial, Group, Color, Vector3 } from 'three';
import type {
	BehaviorRuntime,
	SimulationBodyDefinition,
	SimulationColliderDefinition,
} from '@zylem/behaviors/core';
import type { SimulationBody } from '../collision/simulation-body';
import type { Vector } from '@zylem/behaviors/core';
import { Vec3, Vec3Input, VEC3_ZERO, normalizeVec3 } from '../core/vector';
import { MaterialBuilder, MaterialOptions } from '../graphics/material';
import { releaseBatchForEnvironment } from '../graphics/render-strategy-manager';
import { CollisionOptions } from '../collision/collision-builder';
import { BaseNode } from '../core/base-node';
import {
	DestroyContext,
	SetupContext,
	UpdateContext,
	LoadedContext,
	UnloadContext,
} from '../core/base-node-life-cycle';
import type { EntityMeshBuilder, EntityCollisionBuilder } from './builder';
import {
	EventEmitterDelegate,
	zylemEventBus,
	type EntityEvents,
} from '../events';
import type {
	BehaviorDescriptor,
	BehaviorRef,
	BehaviorHandle,
} from '@zylem/behaviors/core';
import type { TransformState } from '@zylem/behaviors/core';
import { createTransformStore } from '@zylem/behaviors/core';
import { makeTransformable } from '../actions/capabilities/transformable';
import { clearVelocityIntent } from '@zylem/behaviors/core';
import type { MoveableEntity } from '@zylem/behaviors/core';
import type { RotatableEntityAPI } from '../actions/capabilities/rotatable';
import {
	cloneCollisionComponent,
	isCollisionComponent,
	type CollisionComponent,
} from './primitives/parts/collision-factories';
import type { NodeInterface } from '../core/node-interface';
import { commonDefaults } from './common';
import type { Action } from '../actions/action';
import { deepCloneValue, deepMergeValues } from '../core/clone-utils';
import {
	BehaviorSlotTable,
	popSlotAliases,
	pushSlotAliases,
	withSlotAliases,
	type BehaviorHost,
	type BehaviorSlot,
} from './behavior-slots';
import {
	confirmSpawnPlacement,
	markSpawnPlacementReady,
	revealSpawnPlacement,
	syncRenderPositionFromBody,
	syncRenderRotationFromBody,
} from './spawn-placement';
import {
	attachDroppableArea,
	attachHoverArea,
	copyPointerAttachment,
	type DroppableAreaOptions,
	type HoverAreaOptions,
} from '../stage/pointer-target';

export interface CollisionContext<
	T,
	O extends GameEntityOptions,
	TGlobals extends Record<string, unknown> = any,
> {
	entity: T;
	// Use 'any' for other's options type to break recursive type variance issues
	other: GameEntity<O | any>;
	globals: TGlobals;
}

export type CollisionPhase = 'enter' | 'stay';

export interface CollisionRegistrationOptions {
	phase?: CollisionPhase;
	cooldownMs?: number;
}

interface NormalizedCollisionRegistrationOptions {
	phase: CollisionPhase;
	cooldownMs?: number;
}

export interface CollisionRegistration<T, O extends GameEntityOptions> {
	id: number;
	callback: (params: CollisionContext<T, O>) => void;
	options: NormalizedCollisionRegistrationOptions;
}

export interface CollisionDispatchMetadata {
	phase: CollisionPhase;
	nowMs: number;
}

export interface CollisionDelegate<T, O extends GameEntityOptions> {
	// Use 'any' for entity and options types to avoid contravariance issues
	// with function parameters. Type safety is still enforced at the call site via onCollision()
	collision?: CollisionRegistration<any, any>[];
	cooldowns?: Map<string, number>;
	nextId?: number;
}

export type IBuilder<BuilderOptions = any> = {
	preBuild: (options: BuilderOptions) => BuilderOptions;
	build: (options: BuilderOptions) => BuilderOptions;
	postBuild: (options: BuilderOptions) => BuilderOptions;
};

export type GameEntitySimulationMode = 'ts' | 'runtime';
/** Scene-direct, WebGPU bundle (static), or instanced pack. Default `none`. */
export type RenderCategory = 'none' | 'environment' | 'pack';
export type RuntimeEntityBodyMode = 'dynamic' | 'static' | 'none';
export type RuntimeEntityColorMode = 'base' | 'heatTint';

export interface RuntimeEntityOptions {
	simulation?: GameEntitySimulationMode;
	packKeyOverride?: string;
	body?: RuntimeEntityBodyMode;
	colorMode?: RuntimeEntityColorMode;
}

export type GameEntityOptions = {
	name?: string;
	color?: Color;
	size?: Vec3Input;
	position?: Vec3Input;
	/** Spawn orientation as Euler angles in radians, applied in XYZ order. */
	rotation?: Vec3Input;
	/**
	 * Spawn scale. Colliders are scaled with the render object. An actor
	 * sizes its model from this instead.
	 */
	scale?: Vec3Input;
	/**
	 * Spawn visibility behavior:
	 * - `undefined` (default): hidden while `spawnEntity` runs, revealed once
	 *   the spawn finalizes — even if no position was assigned.
	 * - `true` (strict): stays hidden until the first `setPosition`/`setPose`,
	 *   for spawner patterns that place the entity frames after spawn.
	 * - `false`: never hidden during spawn.
	 */
	hideUntilPositioned?: boolean;
	/** Explicit render visibility. When false, entity stays hidden until {@link GameEntity.reveal}. */
	visible?: boolean;
	/**
	 * Level-mode object. Stays out of the entity list so the live stage cannot
	 * be written back over the level document.
	 */
	editorOwned?: boolean;
	/** Render path: `environment` (bundle), `pack` (instanced), or `none` (default). */
	category?: RenderCategory;
	runtime?: RuntimeEntityOptions;
	collision?: Partial<CollisionOptions>;
	material?: Partial<MaterialOptions>;
	custom?: { [key: string]: any };
	collisionType?: string;
	collisionGroup?: string;
	collisionFilter?: string[];
	_builders?: {
		meshBuilder?: IBuilder | EntityMeshBuilder | null;
		collisionBuilder?: IBuilder | EntityCollisionBuilder | null;
		materialBuilder?: MaterialBuilder | null;
	};
};

/** Shared results for an entity with no behaviors, so asking allocates nothing. */
const NO_BEHAVIOR_REFS = Object.freeze([]) as unknown as BehaviorRef[];
const NO_BEHAVIOR_SLOTS: readonly BehaviorSlot[] = Object.freeze([]);
const NO_SLOT_ALIASES: Map<BehaviorSlot, BehaviorSlot> = new Map();

export abstract class GameEntityLifeCycle {
	abstract _setup(params: SetupContext<this>): void;
	abstract _update(params: UpdateContext<this>): void;
	abstract _destroy(params: DestroyContext<this>): void;
}

export interface EntityDebugInfo {
	buildInfo: () => Record<string, string>;
}

type EntityCloneFactory<O extends GameEntityOptions, E extends GameEntity<O>> = (
	options?: Partial<O>,
) => E;

type TrackedEntityComponent =
	| { kind: 'mesh'; component: Mesh }
	| { kind: 'collision'; component: CollisionComponent };

function isCollisionRegistrationOptions(
	value: unknown,
): value is CollisionRegistrationOptions {
	return value != null && typeof value === 'object';
}

function normalizeCollisionRegistrationOptions(
	options?: CollisionRegistrationOptions,
): NormalizedCollisionRegistrationOptions {
	return {
		phase: options?.phase ?? 'stay',
		cooldownMs: options?.cooldownMs,
	};
}

function getCollisionNowMs(): number {
	if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
		return performance.now();
	}
	return Date.now();
}

export class GameEntity<O extends GameEntityOptions>
	extends BaseNode<O>
	implements GameEntityLifeCycle, EntityDebugInfo, MoveableEntity, RotatableEntityAPI {
	public group: Group | undefined;
	public mesh: Mesh | undefined;
	public materials: Material[] | undefined;
	public bodyDesc: SimulationBodyDefinition | null = null;
	public body: SimulationBody | null = null;
	public physicsAttached = false;
	/**
	 * The physics world that currently owns this entity's body/colliders.
	 * Tagged on registration and checked on teardown so a stale world never
	 * frees handles another world now owns (which would poison the wasm
	 * simulation). Untyped to avoid a circular import.
	 */
	public physicsWorldRef: unknown = null;
	public colliderDesc: SimulationColliderDefinition | undefined;
	public custom: Record<string, any> = {};

	/**
	 * Pristine collider definitions captured before the first scale change, so
	 * scaling stays absolute rather than compounding. See
	 * {@link ensureColliderBaseline}.
	 */
	public colliderBaseline: SimulationColliderDefinition[] | null = null;
	/**
	 * Set when {@link GameEntity.setScale} has scaled the render object but the
	 * colliders have not been rebuilt yet. Cleared by
	 * {@link commitColliderScale}.
	 */
	public colliderScaleDirty = false;

	// Compound entity support: multiple colliders and meshes
	/** All collider descriptions for this entity (including primary) */
	public colliderDescs: SimulationColliderDefinition[] = [];
	/** Additional meshes for compound visual entities (added via add()) */
	public compoundMeshes: Mesh[] = [];

	public debugInfo: Record<string, any> = {};
	public debugMaterial: ShaderMaterial | undefined;

	public collisionDelegate: CollisionDelegate<this, O> = {
		collision: [],
		cooldowns: new Map(),
		nextId: 0,
	};
	public collisionType?: string;

	// Managed render paths (instancing / bundles)
	/** Pack key for instanced rendering (null if not instanced) */
	public packKey: string | null = null;
	/** Bundle key for WebGPU bundle rendering (null if not bundled) */
	public bundleKey: string | null = null;
	/** Index within the instanced mesh pack */
	public instanceId: number = -1;
	/** Whether this entity uses instanced rendering */
	public isInstanced: boolean = false;
	/** Whether this entity is drawn via a WebGPU render bundle */
	public isBundled: boolean = false;
	/**
	 * Raw wasm slot index for this entity in the stage's `Simulation`; -1 when
	 * not attached. Behavior systems address the runtime's slot-indexed buffers by
	 * this slot.
	 */
	public runtimeHandle: number = -1;
	/** True once the entity has been spawned into the wasm simulation. */
	public runtimeAttached = false;
	/**
	 * The stage simulation's low-level runtime adapter. Set by
	 * `ZylemWorld.addEntity()` so {@link GameEntity.getPose} /
	 * {@link GameEntity.setPose} and behavior descriptors can route through
	 * the runtime without threading the handle around.
	 */
	public wasmStageRef: BehaviorRuntime | null = null;

	// Event delegate for dispatch/listen API
	protected eventDelegate = new EventEmitterDelegate<EntityEvents>();

	/** Behaviors declared with {@link use}. Created by the first one. */
	private behaviorSlots: BehaviorSlotTable | null = null;
	private cloneFactory: EntityCloneFactory<O, this> | null = null;
	private trackAddedComponents: boolean = false;
	private trackedComponents: TrackedEntityComponent[] = [];

	// Transform store for physics intent accumulation (auto-created in create())
	public transformStore: TransformState;

	/** Absolute scale, authored by the editor. Unit scale until changed. */
	private _scale: Vec3 = { x: 1, y: 1, z: 1 };

	/** Hide render target until spawn placement is confirmed. */
	public _spawnPlacementPending = false;
	/** Author passed `position` in create options. */
	public _spawnPositionExplicit = false;
	/** setPosition / setPose assigned a spawn placement during this spawn. */
	public _spawnPlacementReady = false;
	/** True while {@link StageEntityDelegate.spawnEntity} is running for this entity. */
	public _spawnInProgress = false;

	// Movement & rotation methods are assigned at runtime by makeTransformable.
	// The `implements` clause above ensures the type contract; declarations below
	// satisfy the compiler while the constructor fills them in.
	moveX!: (delta: number) => void;
	moveY!: (delta: number) => void;
	moveZ!: (delta: number) => void;
	moveXY!: (deltaX: number, deltaY: number) => void;
	moveXZ!: (deltaX: number, deltaZ: number) => void;
	move!: (vector: Vector3) => void;
	resetVelocity!: () => void;
	moveForwardXY!: (delta: number, rotation2DAngle: number) => void;
	getPosition!: () => Vector | null;
	getVelocity!: () => Vector | null;
	setPosition!: (x: number, y: number, z: number) => void;
	setPositionX!: (x: number) => void;
	setPositionY!: (y: number) => void;
	setPositionZ!: (z: number) => void;
	wrapAroundXY!: (boundsX: number, boundsY: number) => void;
	wrapAround3D!: (boundsX: number, boundsY: number, boundsZ: number) => void;
	rotateInDirection!: (moveVector: Vector3) => void;
	rotateYEuler!: (amount: number) => void;
	rotateEuler!: (eulerRotation: Vector3) => void;
	rotateX!: (delta: number) => void;
	rotateY!: (delta: number) => void;
	rotateZ!: (delta: number) => void;
	setRotationY!: (y: number) => void;
	setRotationX!: (x: number) => void;
	setRotationZ!: (z: number) => void;
	setRotationDegrees!: (x: number, y: number, z: number) => void;
	setRotationDegreesY!: (y: number) => void;
	setRotationDegreesX!: (x: number) => void;
	setRotationDegreesZ!: (z: number) => void;
	setRotation!: (x: number, y: number, z: number) => void;
	getRotation!: () => any;

	constructor() {
		super();
		this.transformStore = createTransformStore();
		makeTransformable(this);
		this.wrapSpawnPlacementMutators();
	}

	private wrapSpawnPlacementMutators(): void {
		const afterPositionMutation = () => {
			markSpawnPlacementReady(this);
			if (this._spawnInProgress) {
				return;
			}
			syncRenderPositionFromBody(this);
			confirmSpawnPlacement(this);
		};

		const wrapPositionMutator = (
			method: (x: number, y: number, z: number) => void,
		) => {
			return (x: number, y: number, z: number) => {
				if (!this.body && !(this.wasmStageRef && this.runtimeHandle >= 0)) {
					return;
				}
				method(x, y, z);
				afterPositionMutation();
			};
		};

		const wrapAxisMutator = (method: (value: number) => void) => {
			return (value: number) => {
				if (!this.body && !(this.wasmStageRef && this.runtimeHandle >= 0)) {
					return;
				}
				method(value);
				afterPositionMutation();
			};
		};

		this.setPosition = wrapPositionMutator(this.setPosition.bind(this));
		this.setPositionX = wrapAxisMutator(this.setPositionX.bind(this));
		this.setPositionY = wrapAxisMutator(this.setPositionY.bind(this));
		this.setPositionZ = wrapAxisMutator(this.setPositionZ.bind(this));

		/**
		 * Rotation needs its own push to the render object, because the
		 * per-frame {@link syncRenderPoses} only runs while the stage is
		 * stepping. Without this, turning a paused entity from the editor
		 * showed nothing until playback resumed.
		 */
		const afterRotationMutation = () => {
			if (this._spawnInProgress) {
				return;
			}
			syncRenderRotationFromBody(this);
		};

		const originalSetPose = this.setPose.bind(this);
		this.setPose = (input) => {
			const ok = originalSetPose(input);
			if (!ok) {
				return ok;
			}
			if (input.position != null) {
				afterPositionMutation();
			}
			if (input.rotation != null) {
				afterRotationMutation();
			}
			return ok;
		};
	}

	/** Make the entity visible, clearing spawn placement pending state. */
	public reveal(): void {
		this.options.visible = true;
		revealSpawnPlacement(this);
	}

	/**
	 * Read the entity's pose from the wasm simulation. Returns `null` when
	 * the entity has not been spawned into the runtime yet.
	 */
	public getPose(): { position: Vec3; rotation: { x: number; y: number; z: number; w: number } } | null {
		if (this.wasmStageRef && this.runtimeHandle >= 0) {
			const pose = this.wasmStageRef.getPose(this.runtimeHandle);
			if (pose) {
				return {
					position: { x: pose.position[0], y: pose.position[1], z: pose.position[2] },
					rotation: { x: pose.rotation[0], y: pose.rotation[1], z: pose.rotation[2], w: pose.rotation[3] },
				};
			}
		}
		const body = this.body;
		if (!body) return null;
		const t = body.translation();
		const r = body.rotation();
		return {
			position: { x: t.x, y: t.y, z: t.z },
			rotation: { x: r.x, y: r.y, z: r.z, w: r.w },
		};
	}

	/**
	 * Write the entity's pose into the wasm simulation.
	 *
	 * Either or both of `position` and `rotation` may be omitted to leave
	 * that component unchanged.
	 */
	public setPose(input: {
		position?: Vec3Input;
		rotation?: { x: number; y: number; z: number; w: number };
	}): boolean {
		if (this.wasmStageRef && this.runtimeHandle >= 0) {
			let ok = true;
			if (input.position) {
				const p = normalizeVec3(input.position);
				ok = this.wasmStageRef.setPosition(this.runtimeHandle, p.x, p.y, p.z) && ok;
			}
			if (input.rotation) {
				const { x, y, z, w } = input.rotation;
				ok = this.wasmStageRef.setRotation(this.runtimeHandle, x, y, z, w) && ok;
			}
			// The runtime is written directly here rather than through
			// `SimulationBody`'s setters, so the discontinuity they would have
			// marked has to be marked by hand. Without it the render buffers
			// straddle the teleport and the entity is drawn sweeping into its
			// new pose instead of arriving there.
			if (ok) {
				this.body?.markPoseDiscontinuity();
			}
			return ok;
		}
		const body = this.body;
		if (!body) return false;
		if (input.position) {
			const p = normalizeVec3(input.position);
			body.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
		}
		if (input.rotation) {
			body.setRotation(input.rotation, true);
		}
		return true;
	}

	/** Current absolute scale. */
	public getScale(): Vec3 {
		return { ...this._scale };
	}

	/**
	 * Set absolute scale on the render object.
	 *
	 * Colliders are *not* resized here — they are baked into the wasm
	 * simulation and can only be replaced by respawning the body, which is far
	 * too costly to do per drag frame. The entity is flagged instead, and
	 * {@link commitColliderScale} rebuilds them once the gesture commits.
	 */
	public setScale(x: number, y: number, z: number): void {
		this._scale = { x, y, z };
		const target = this.group ?? this.mesh;
		target?.scale.set(x, y, z);
		this.colliderScaleDirty = true;
	}

	// ─────────────────────────────────────────────────────────────────────────────
	// Composable add() - accepts Mesh, CollisionComponent, or child entities
	// ─────────────────────────────────────────────────────────────────────────────

	/**
	 * Add meshes, collision components, or child entities to this entity.
	 * Supports fluent chaining: `entity.add(boxMesh()).add(boxCollision())`.
	 *
	 * - `Mesh`: First mesh becomes the primary mesh; subsequent meshes are
	 *   compound meshes grouped together.
	 * - `CollisionComponent`: First sets bodyDesc + colliderDesc; subsequent
	 *   add extra colliders to the same rigid body.
	 * - `NodeInterface`: Added as a child entity (delegates to BaseNode.add).
	 */
	public add(...components: Array<NodeInterface | Mesh | CollisionComponent>): this {
		for (const component of components) {
			if (component instanceof Mesh) {
				this.addMeshComponent(component);
				this.trackComponent(component);
			} else if (isCollisionComponent(component)) {
				this.addCollisionComponent(component);
				this.trackComponent(component);
			} else {
				super.add(component as NodeInterface);
			}
		}
		return this;
	}

	private addMeshComponent(mesh: Mesh): void {
		if (!this.mesh) {
			// First mesh becomes the primary mesh
			this.mesh = mesh;
			if (!this.materials) {
				this.materials = [];
			}
			if (mesh.material) {
				const mat = mesh.material;
				if (Array.isArray(mat)) {
					this.materials.push(...mat);
				} else {
					this.materials.push(mat);
				}
			}
		} else {
			// Subsequent meshes are compound meshes
			this.compoundMeshes.push(mesh);
			// Ensure the entity has a group so all meshes are parented together
			if (!this.group) {
				this.group = new Group();
				this.group.add(this.mesh);
			}
			this.group.add(mesh);
		}
	}

	private addCollisionComponent(collision: CollisionComponent): void {
		if (!this.bodyDesc) {
			// First collision sets the body description and primary collider
			this.bodyDesc = collision.bodyDesc;
			this.colliderDesc = collision.colliderDesc;
			this.colliderDescs.push(collision.colliderDesc);
			// Apply entity position to the body
				const pos = normalizeVec3(this.options?.position, VEC3_ZERO);
				this.bodyDesc.position = [pos.x, pos.y, pos.z];
			} else {
			// Subsequent collisions add extra colliders to the same body
			this.colliderDescs.push(collision.colliderDesc);
		}
	}

	private trackComponent(component: Mesh | CollisionComponent): void {
		if (!this.trackAddedComponents) {
			return;
		}

		if (component instanceof Mesh) {
			this.trackedComponents.push({
				kind: 'mesh',
				component: cloneMeshComponent(component),
			});
			return;
		}

		this.trackedComponents.push({
			kind: 'collision',
			component: cloneCollisionComponent(component),
		});
	}

	// ─────────────────────────────────────────────────────────────────────────────
	// Actions API -- entity-scoped, self-contained stateful actions
	// ─────────────────────────────────────────────────────────────────────────────

	private _actions: Action[] = [];

	/**
	 * Run a fire-and-forget action. Auto-removed when done.
	 * @example `me.runAction(moveBy({ x: 10, duration: 0.3 }))`
	 */
	public runAction<A extends Action>(action: A): A {
		this._actions.push(action);
		return action;
	}

	/**
	 * Register a persistent action (throttle, onPress). Not removed when done.
	 * @example `const press = entity.action(onPress())`
	 */
	public action<A extends Action>(action: A): A {
		action.persistent = true;
		this._actions.push(action);
		return action;
	}

	/** Remove all registered actions (fire-and-forget and persistent). */
	public clearActions(): void {
		this._actions.length = 0;
	}

	/**
	 * Tick all registered actions. Called automatically before user onUpdate callbacks.
	 *
	 * Resets velocity/angularVelocity accumulation before ticking so that
	 * actions can compose via `+=` without cross-frame build-up.
	 * (The existing move helpers like `moveXY` use `=` which doesn't accumulate,
	 * but action composition needs additive writes on a clean slate each frame.)
	 */
	public _tickActions(delta: number): void {
		if (this._actions.length === 0) return;

		// Clear accumulation from the previous frame so that
		// actions can compose via `+=` on a clean slate each frame.
		const store = this.transformStore;
		store.velocity.x = 0;
		store.velocity.y = 0;
		store.velocity.z = 0;
		clearVelocityIntent(store, 'actions');
		store.angularVelocity.x = 0;
		store.angularVelocity.y = 0;
		store.angularVelocity.z = 0;
		store.dirty.angularVelocity = false;

		for (let i = this._actions.length - 1; i >= 0; i--) {
			const act = this._actions[i];
			act.tick(this, delta);
			if (act.done && !act.persistent) {
				this._actions.splice(i, 1);
			}
		}

		if (this._actions.length === 0) {
			store.velocity.x = 0;
			store.velocity.y = 0;
			store.velocity.z = 0;
			clearVelocityIntent(store, 'actions');
			store.angularVelocity.x = 0;
			store.angularVelocity.y = 0;
			store.angularVelocity.z = 0;
			store.dirty.angularVelocity = false;
		}
	}

	public create(): this {
		this.name = this.options.name || '';
		return this;
	}

	public clone(overrides?: Partial<O>): this {
		if (!this.cloneFactory) {
			throw new Error(
				`Cannot clone ${this.constructor.name}: clone() is only supported for entities created by official factory helpers.`,
			);
		}

		const clone = this.cloneFactory(
			deepMergeValues(this.options, overrides),
		) as this;

		const behaviorAliases = this.copyBehaviorSlotsTo(clone);
		const wrapCallback = <T extends Function>(callback: T): T =>
			wrapBehaviorCallback(callback, behaviorAliases);

		this.replayUserLifecycleRegistrationsTo(clone, wrapCallback);

		const collisionRegistrations = this.getCollisionRegistrations();
		if (collisionRegistrations.length > 0) {
			for (const registration of collisionRegistrations) {
				clone.onCollision(
					wrapCallback(registration.callback),
					registration.options,
				);
			}
		}

		for (const trackedComponent of this.trackedComponents) {
			if (trackedComponent.kind === 'mesh') {
				clone.add(cloneMeshComponent(trackedComponent.component));
				continue;
			}
			clone.add(cloneCollisionComponent(trackedComponent.component));
		}

		this.cloneChildrenInto(clone);
		copyPointerAttachment(this, clone);

		return clone;
	}

	public finalizeCloneSupport(factory: (options?: Partial<O>) => GameEntity<O>): this {
		this.cloneFactory = factory as EntityCloneFactory<O, this>;
		this.enableUserLifecycleTracking();
		this.trackAddedComponents = true;
		return this;
	}

	/**
	 * Add collision callbacks
	 */
	public onCollision(
		callback: (params: CollisionContext<this, O>) => void,
		options?: CollisionRegistrationOptions,
	): this;
	public onCollision(
		...callbacks: ((params: CollisionContext<this, O>) => void)[]
	): this;
	public onCollision(
		...args: Array<((params: CollisionContext<this, O>) => void) | CollisionRegistrationOptions | undefined>
	): this {
		const existing = [...(this.collisionDelegate.collision ?? [])];
		let nextId = this.collisionDelegate.nextId ?? 0;

		if (
			args.length === 1
			|| (
				args.length === 2
				&& (
					args[1] == null
					|| isCollisionRegistrationOptions(args[1])
				)
			)
		) {
			const callback = args[0] as ((params: CollisionContext<this, O>) => void) | undefined;
			if (!callback) {
				return this;
			}

			const options = args[1] as CollisionRegistrationOptions | undefined;
			existing.push({
				id: nextId,
				callback,
				options: normalizeCollisionRegistrationOptions(options),
			});
			nextId += 1;
			this.collisionDelegate.collision = existing;
			this.collisionDelegate.nextId = nextId;
			return this;
		}

		for (const callback of args as Array<(params: CollisionContext<this, O>) => void>) {
			existing.push({
				id: nextId,
				callback,
				options: normalizeCollisionRegistrationOptions(),
			});
			nextId += 1;
		}

		this.collisionDelegate.collision = existing;
		this.collisionDelegate.nextId = nextId;
		return this;
	}

	/**
	 * This entity is a pointer hotspot. The stage reports enter, leave, move,
	 * and click while the cursor ray is over its bounds. One pointer role per
	 * entity; a later {@link droppableArea} replaces this one.
	 */
	public hoverArea(options?: HoverAreaOptions): this {
		attachHoverArea(this, options);
		return this;
	}

	/**
	 * This entity accepts a placement drop. Includes the hover callbacks.
	 * `accepts` defaults to every payload. `onDrop` runs after a commit and
	 * does not spawn a second entity.
	 */
	public droppableArea(options?: DroppableAreaOptions): this {
		attachDroppableArea(this, options);
		return this;
	}

	/**
	 * Declare a behavior on this entity and switch it on.
	 *
	 * An entity holds one of each behavior. The first call creates it; a later
	 * call for the same descriptor merges `options` into the existing ones,
	 * enables the behavior, and returns the same handle. On a spawned entity
	 * the behavior starts at once.
	 *
	 * @param descriptor The behavior descriptor (import from behaviors module)
	 * @param options Optional overrides for the behavior's default options
	 * @returns The behavior's handle: its own methods plus `enable()`,
	 * `disable()` and `setOptions()`.
	 */
	public use<
		O extends Record<string, any>,
		H extends Record<string, any> = Record<string, never>,
	>(
		descriptor: BehaviorDescriptor<O, H>,
		options?: Partial<O>,
	): BehaviorHandle<O, H> {
		this.behaviorSlots ??= new BehaviorSlotTable(this);
		return this.behaviorSlots.use(descriptor, options);
	}

	/**
	 * Remove a behavior from this entity for good. Its handle stops working
	 * and a later {@link use} starts from the default options.
	 *
	 * To switch a behavior off and on again, call `disable()` and `enable()`
	 * on its handle instead: they keep the behavior's memory for reuse.
	 *
	 * @returns False when the entity does not have the behavior.
	 * @throws On a spawned entity when the behavior is enabled and cannot be
	 * removed at runtime.
	 */
	public unuse(descriptor: BehaviorDescriptor<any, any>): boolean {
		return this.behaviorSlots?.unuse(descriptor) ?? false;
	}

	/**
	 * Refs of the behaviors that are enabled on this entity, in the order they
	 * were declared. A disabled behavior is left out.
	 */
	public getBehaviorRefs(): BehaviorRef[] {
		return this.behaviorSlots?.getEnabledRefs() ?? NO_BEHAVIOR_REFS;
	}

	/**
	 * The ref for a behavior that is enabled on this entity, matched by
	 * descriptor key so a re-imported copy of the same descriptor still
	 * resolves. Null when the behavior is absent or disabled.
	 */
	public getBehaviorRef<O extends Record<string, any>>(
		descriptor: BehaviorDescriptor<O, any>,
	): BehaviorRef<O> | null {
		return this.behaviorSlots?.enabledRef(descriptor) ?? null;
	}

	/** Whether the behavior is enabled on this entity. */
	public hasBehavior(descriptor: BehaviorDescriptor<any, any>): boolean {
		return this.getBehaviorRef(descriptor) !== null;
	}

	/**
	 * The handle `use()` returned for a behavior, whether it is enabled or
	 * not. Null when the entity does not have the behavior.
	 */
	public getBehaviorHandle<
		O extends Record<string, any>,
		H extends Record<string, any> = Record<string, never>,
	>(descriptor: BehaviorDescriptor<O, H>): BehaviorHandle<O, H> | null {
		return this.behaviorSlots?.handleFor(descriptor) ?? null;
	}

	/** Every behavior declared on this entity, enabled or not. For the stage. */
	public getBehaviorSlots(): readonly BehaviorSlot[] {
		return this.behaviorSlots?.getSlots() ?? NO_BEHAVIOR_SLOTS;
	}

	/**
	 * The stage running this entity's behaviors. The stage sets it when the
	 * entity spawns and clears it when the entity leaves.
	 */
	public get behaviorHost(): BehaviorHost | null {
		return this.behaviorSlots?.host ?? null;
	}

	public set behaviorHost(host: BehaviorHost | null) {
		if (!this.behaviorSlots) {
			if (!host) return;
			this.behaviorSlots = new BehaviorSlotTable(this);
		}
		this.behaviorSlots.host = host;
	}

	public getCollisionCallbacks(): Array<(params: CollisionContext<this, O>) => void> {
		return this.getCollisionRegistrations().map((registration) => registration.callback);
	}

	public getCollisionRegistrations(): Array<CollisionRegistration<this, O>> {
		return (this.collisionDelegate.collision ?? []).map((registration) => ({
			id: registration.id,
			callback: registration.callback,
			options: { ...registration.options },
		}));
	}

	/** Give `target` this entity's behaviors: copied options, same enabled state. */
	private copyBehaviorSlotsTo(target: GameEntity<any>): Map<BehaviorSlot, BehaviorSlot> {
		if (!this.behaviorSlots) return NO_SLOT_ALIASES;
		target.behaviorSlots ??= new BehaviorSlotTable(target);
		return this.behaviorSlots.copyTo(target.behaviorSlots, deepCloneValue);
	}

	/**
	 * Entity-specific setup - resets actions for a fresh stage session.
	 * (User callbacks are handled by BaseNode's lifecycleCallbacks.setup)
	 */
	public _setup(params: SetupContext<this>): void {
		// Reset actions for the new stage session.
		// Remove completed fire-and-forget actions; reset all others
		// so they replay from the beginning.
		for (let i = this._actions.length - 1; i >= 0; i--) {
			const act = this._actions[i];
			if (act.done && !act.persistent) {
				this._actions.splice(i, 1);
			} else {
				act.reset();
			}
		}
	}

	protected _loaded(_params: LoadedContext<this>): void { }

	/**
	 * Whether this entity's assets are ready. The stage runs the loaded
	 * callbacks once this reads `'ready'`; an entity with nothing to load is
	 * always ready, and one whose load `'failed'` never runs them.
	 */
	public getLoadState(): 'ready' | 'pending' | 'failed' {
		return 'ready';
	}

	/**
	 * Entity-specific update - updates materials.
	 * Transform changes are applied by the stage after all update callbacks complete.
	 * (User callbacks are handled by BaseNode's lifecycleCallbacks.update)
	 */
	public _update(params: UpdateContext<this>): void {
		this.updateMaterials(params);
	}

	/** As {@link BaseNode.nodeUpdate}, with actions ticked before the user callbacks so their state is fresh. */
	public override nodeUpdate(params: UpdateContext<this>): void {
		if (this.markedForRemoval) {
			return;
		}
		this._update(params);
		this._tickActions(params.delta);
		this.runUpdateCallbacks(params);
	}

	/**
	 * Entity-specific destroy -- reserved for consumer game logic.
	 * Engine-internal resource disposal runs in _unload() instead.
	 */
	public _destroy(params: DestroyContext<this>): void { }

	/**
	 * Engine-internal resource unload -- runs automatically after destroy.
	 * Disposes GPU/DOM resources (meshes, materials, debug material).
	 *
	 * Note: actions, collision callbacks, and behavior refs are intentionally
	 * NOT cleared here -- they are registered by consumer code at module level
	 * and must persist across stage reloads. Actions are reset in _setup().
	 */
	protected _unload(_params: UnloadContext<this>): void {
		// Dispose entity event emitter & subscriptions
		this.disposeEvents();

		// Dispose compound meshes
		for (const m of this.compoundMeshes) {
			m.geometry?.dispose();
			if (Array.isArray(m.material)) {
				m.material.forEach(mat => mat.dispose());
			} else {
				m.material?.dispose();
			}
		}
		this.compoundMeshes.length = 0;

		// Dispose debug material
		this.debugMaterial?.dispose();
		this.debugMaterial = undefined;

		// Remove group from parent (camera or scene)
		this.group?.removeFromParent();

		// Note: physics references (body, collider, colliders) are intentionally
		// NOT nulled here. They are needed by removeEntityByUuid() → world.destroyEntity()
		// which runs later when the stage processes markedForRemoval entities.
	}

	public _collision(
		other: GameEntity<O>,
		globals?: any,
		dispatch: CollisionDispatchMetadata = {
			phase: 'stay',
			nowMs: getCollisionNowMs(),
		},
	): void {
		if (!this.collisionDelegate.collision?.length) {
			return;
		}

		const cooldowns = this.collisionDelegate.cooldowns ?? new Map<string, number>();
		this.collisionDelegate.cooldowns = cooldowns;

		for (const registration of this.collisionDelegate.collision) {
			if (registration.options.phase !== dispatch.phase) {
				continue;
			}

			const cooldownMs = registration.options.cooldownMs;
			if (cooldownMs != null) {
				const cooldownKey = `${registration.id}:${other.uuid}`;
				const lastTriggeredAt = cooldowns.get(cooldownKey);
				if (
					lastTriggeredAt != null
					&& (dispatch.nowMs - lastTriggeredAt) < cooldownMs
				) {
					continue;
				}
				cooldowns.set(cooldownKey, dispatch.nowMs);
			}

			registration.callback({ entity: this, other, globals });
		}
	}

	// ─────────────────────────────────────────────────────────────────────────────
	// Materials API
	// ─────────────────────────────────────────────────────────────────────────────

	/**
	 * Whether this entity renders a mesh that a material can be assigned to.
	 * Lights, zones, and other mesh-less entities return `false`.
	 */
	public hasMaterial(): boolean {
		return this.materialMeshes().length > 0;
	}

	protected materialMeshes(): Mesh[] {
		return this.mesh ? [this.mesh, ...this.compoundMeshes] : this.compoundMeshes;
	}

	/** The materials currently driving this entity's meshes. */
	public getMaterials(): Material[] {
		return this.materials ? [...this.materials] : [];
	}

	/**
	 * Rebuild this entity's material from creation-style options and swap it in
	 * on the live mesh, so a runtime change (an editor applying a shader swatch)
	 * renders exactly like a restart with `material: options` would.
	 *
	 * @param options Same shape as `GameEntityOptions.material`.
	 * @param settings `disposePrevious` (default `true`) frees the replaced
	 *   materials; pass `false` when keeping them for undo.
	 * @returns The replaced materials, or `null` when the entity has no mesh.
	 */
	public setMaterial(
		options: Partial<MaterialOptions>,
		settings: { disposePrevious?: boolean } = {},
	): Material[] | null {
		if (!this.hasMaterial()) return null;
		const builder = new MaterialBuilder();
		const entityType =
			(this.constructor as { type?: symbol }).type ?? Symbol.for('zylem:entity');
		builder.build(options, entityType);
		return this.replaceMaterials(builder.materials, settings);
	}

	/**
	 * Assign already-built materials to every mesh this entity renders. Meshes
	 * that carried a material array keep the array shape, cycling through the
	 * supplied list so multi-material geometry stays fully covered.
	 *
	 * @returns The replaced materials, or `null` when the entity has no mesh.
	 */
	public replaceMaterials(
		materials: Material[],
		settings: { disposePrevious?: boolean } = {},
	): Material[] | null {
		const meshes = this.materialMeshes();
		if (meshes.length === 0 || materials.length === 0) return null;
		const { disposePrevious = true } = settings;
		const previous = meshes.flatMap(mesh => mesh.material);
		const packMaterial = releaseBatchForEnvironment(this, materials);

		// A complete slot list (e.g. editor undo on a model) restores each slot.
		// A shorter palette repeats from the first slot of each mesh.
		let offset = 0;
		for (const mesh of meshes) {
			const start = materials.length === previous.length ? offset : 0;
			if (Array.isArray(mesh.material)) {
				mesh.material = mesh.material.map(
					(_slot, index) => materials[(start + index) % materials.length]!,
				);
				offset += mesh.material.length;
			} else {
				mesh.material = materials[start]!;
				offset++;
			}
		}

		this.materials = [...materials];

		if (disposePrevious) {
			for (const material of new Set(previous)) {
				if (material !== packMaterial && !materials.includes(material)) material.dispose();
			}
		}
		return previous;
	}

	protected updateMaterials(params: any) {
		if (!this.materials?.length) {
			return;
		}
		for (const material of this.materials) {
			if (material instanceof ShaderMaterial) {
				if (material.uniforms) {
					material.uniforms.iTime &&
						(material.uniforms.iTime.value += params.delta);
				}
			}
		}
	}

	public buildInfo(): Record<string, string> {
		const info: Record<string, string> = {};
		info.name = this.name;
		info.uuid = this.uuid;
		return info;
	}

	// ─────────────────────────────────────────────────────────────────────────────
	// Events API
	// ─────────────────────────────────────────────────────────────────────────────

	/**
	 * Dispatch an event from this entity.
	 * Events are emitted both locally and to the global event bus.
	 */
	dispatch<K extends keyof EntityEvents>(
		event: K,
		payload: EntityEvents[K],
	): void {
		this.eventDelegate.dispatch(event, payload);
		(zylemEventBus as any).emit(event, payload);
	}

	/**
	 * Listen for events on this entity instance.
	 * @returns Unsubscribe function
	 */
	listen<K extends keyof EntityEvents>(
		event: K,
		handler: (payload: EntityEvents[K]) => void,
	): () => void {
		return this.eventDelegate.listen(event, handler);
	}

	/**
	 * Clean up entity event subscriptions.
	 */
	disposeEvents(): void {
		this.eventDelegate.dispose();
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Bare entity factory
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Create a bare entity with no mesh or collision.
 * Use `.add(boxMesh(), boxCollision())` to compose its shape.
 *
 * @example
 * ```ts
 * const box = create({ position: { x: 0, y: 5, z: 0 } })
 *   .add(boxMesh({ size: { x: 2, y: 2, z: 2 } }))
 *   .add(boxCollision({ size: { x: 2, y: 2, z: 2 } }));
 * ```
 */
export function create(options?: Partial<GameEntityOptions>): GameEntity<GameEntityOptions> {
	const entity = new (GameEntity as any)() as GameEntity<GameEntityOptions>;
	entity.options = { ...commonDefaults, ...options } as GameEntityOptions;
	return finalizeEntityCloneSupport(
		entity,
		(cloneOptions) => create(cloneOptions ?? {}),
	);
}

function cloneMeshComponent(mesh: Mesh): Mesh {
	const clonedMesh = mesh.clone(true);
	const originalNodes: any[] = [];
	const clonedNodes: any[] = [];

	mesh.traverse((node) => originalNodes.push(node));
	clonedMesh.traverse((node) => clonedNodes.push(node));

	for (let i = 0; i < originalNodes.length; i++) {
		const originalNode = originalNodes[i];
		const clonedNode = clonedNodes[i];

		if (originalNode?.geometry?.clone) {
			clonedNode.geometry = originalNode.geometry.clone();
		}

		if (originalNode?.material) {
			clonedNode.material = Array.isArray(originalNode.material)
				? originalNode.material.map((material: Material) => material.clone())
				: originalNode.material.clone();
		}
	}

	return clonedMesh;
}

/**
 * Make a source entity's callback act on its clone's behaviors.
 *
 * The callback closed over the source's handles. While it runs, each source
 * ref borrows the clone's options and FSM, and the handles' `enable`,
 * `disable`, `setOptions` and `enabled` resolve to the clone's slots.
 */
function wrapBehaviorCallback<T extends Function>(
	callback: T,
	aliases: Map<BehaviorSlot, BehaviorSlot>,
): T {
	if (aliases.size === 0) {
		return callback;
	}

	// Pre-bake alias pairs once at clone time so steady-state frame callbacks
	// allocate zero arrays, snapshots, or inner closures.
	const pairs: Array<{
		sourceRef: BehaviorRef;
		targetRef: BehaviorRef;
		savedOptions: any;
		savedFsm: any;
		savedHasFsm: boolean;
	}> = [];
	for (const [source, target] of aliases.entries()) {
		pairs.push({
			sourceRef: source.ref,
			targetRef: target.ref,
			savedOptions: undefined,
			savedFsm: undefined,
			savedHasFsm: false,
		});
	}
	let depth = 0;

	return function (this: unknown, ...args: any[]) {
		const isReEntrant = depth > 0;
		const saved = isReEntrant
			? pairs.map((p) => ({
				sourceRef: p.sourceRef,
				options: p.sourceRef.options,
				fsm: p.sourceRef.fsm,
				hasFSM: Object.prototype.hasOwnProperty.call(p.sourceRef, 'fsm'),
			}))
			: null;

		for (let i = 0; i < pairs.length; i++) {
			const entry = pairs[i]!;
			const sourceRef = entry.sourceRef;
			if (!isReEntrant) {
				entry.savedOptions = sourceRef.options;
				entry.savedFsm = sourceRef.fsm;
				entry.savedHasFsm = Object.prototype.hasOwnProperty.call(sourceRef, 'fsm');
			}
			sourceRef.options = entry.targetRef.options;
			if (entry.targetRef.fsm === undefined) {
				delete sourceRef.fsm;
			} else {
				sourceRef.fsm = entry.targetRef.fsm;
			}
		}

		depth++;
		pushSlotAliases(aliases);
		try {
			return callback.apply(this, args);
		} finally {
			popSlotAliases();
			depth--;
			if (saved) {
				for (let i = saved.length - 1; i >= 0; i--) {
					const entry = saved[i]!;
					entry.sourceRef.options = entry.options;
					if (!entry.hasFSM) {
						delete entry.sourceRef.fsm;
					} else {
						entry.sourceRef.fsm = entry.fsm;
					}
				}
			} else {
				for (let i = pairs.length - 1; i >= 0; i--) {
					const entry = pairs[i]!;
					entry.sourceRef.options = entry.savedOptions;
					if (!entry.savedHasFsm) {
						delete entry.sourceRef.fsm;
					} else {
						entry.sourceRef.fsm = entry.savedFsm;
					}
				}
			}
		}
	} as unknown as T;
}

export function finalizeEntityCloneSupport<E extends GameEntity<any>>(
	entity: E,
	factory: (options?: Partial<E['options']>) => E,
): E {
	entity.finalizeCloneSupport(factory as any);
	return entity;
}
