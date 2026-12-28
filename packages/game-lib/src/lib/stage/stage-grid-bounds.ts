import {
	type BridgeVec3,
	brushBounds,
	getZylemBridge,
	type LevelDocument,
	type StageEntityBounds,
	type StageMetadata,
	tilePixelToWorld,
} from '@zylem/bridge';
import { Box3, Object3D, Vector3 } from 'three';
import { normalizeVec3 } from '../core/vector';
import type { GameEntity, GameEntityOptions } from '../entities/entity';
import { isHudEntity } from '../entities/screen-anchor';
import { applyLevelPose } from '../level/level-geometry';
import type { ZylemStage } from './zylem-stage';

/** Measure entity origins, including instanced objects omitted from the editor's entity list. */
function measureEntities(stage: ZylemStage, level: LevelDocument | null): StageEntityBounds | null {
	const box = new Box3();
	const point = new Vector3();
	const include = (position?: BridgeVec3) => {
		if (position && finite(position)) box.expandByPoint(point.copy(position));
	};
	for (const node of stage.entityDelegate.childrenMap.values()) {
		const entity = node as GameEntity<GameEntityOptions>;
		if (isHudEntity(entity) || entity.options?.editorOwned) continue;
		const position =
			entity.getPose?.()?.position ??
			(entity.options?.position
				? normalizeVec3(entity.options.position)
				: (entity.group?.position ?? entity.mesh?.position));
		include(position);
	}
	if (level) {
		for (const marker of level.entities) include(marker.pose.position);
		for (const doodad of level.doodads) include(doodad.pose.position);
	}
	if (box.isEmpty()) return null;
	const { min, max } = box;
	return { min: { x: min.x, y: min.y, z: min.z }, max: { x: max.x, y: max.y, z: max.z } };
}

/** The edge of a map can be far beyond its last entity. Keep this out of the persisted positions. */
function includeLevelGeometry(box: Box3, level: LevelDocument): void {
	const point = new Vector3();
	for (const solid of level.solids) {
		const bounds = brushBounds(solid.planes);
		if (!bounds) continue;
		box.expandByPoint(point.copy(bounds.min));
		box.expandByPoint(point.copy(bounds.max));
	}
	for (const plane of level.terrain ?? []) {
		const frame = new Object3D();
		applyLevelPose(frame, plane.pose);
		frame.updateMatrix();
		const half = plane.cells / 2;
		const local = new Box3(
			new Vector3(-half, Math.min(...plane.heights), -half),
			new Vector3(half, Math.max(...plane.heights), half)
		);
		box.union(local.applyMatrix4(frame.matrix));
	}
	const map = level.tilemap;
	if (map && map.pixelsPerUnit > 0) {
		for (const { offset, width, height } of map.layers) {
			box.expandByPoint(point.copy(tilePixelToWorld(map, offset)));
			box.expandByPoint(
				point.copy(
					tilePixelToWorld(map, {
						x: offset.x + width * map.tileWidth,
						y: offset.y + height * map.tileHeight,
					})
				)
			);
		}
	}
}

function finite(point: BridgeVec3): boolean {
	return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

function savedBounds(metadata: StageMetadata | null, count: number): StageEntityBounds | null {
	const bounds = metadata?.entityBounds;
	if (!bounds?.min || !bounds.max || !finite(bounds.min) || !finite(bounds.max)) return null;
	if (metadata?.entityCount !== undefined && metadata.entityCount !== count) return null;
	const { min, max } = bounds;
	return min.x <= max.x && min.y <= max.y && min.z <= max.z ? bounds : null;
}

function readCache(key: string): StageMetadata | null {
	try {
		const data = localStorage.getItem(key);
		return data ? JSON.parse(data) : null;
	} catch {
		return null;
	}
}

/** The Stage wrapper survives runtime reloads. An authored UUID also survives preview restarts. */
export class StageGridBounds {
	private measuredVersion = -1;
	private edited = false;
	private level: LevelDocument | null = null;
	private readonly geometry = new Box3();
	private readonly coverage = new Box3();

	constructor(private readonly stage: ZylemStage) {}

	get(level: LevelDocument | null, edited = false): Box3 | null {
		const { metadata, uuid } = this.stage.state;
		const { membershipVersion, childrenMap } = this.stage.entityDelegate;
		if (!edited && this.measuredVersion === membershipVersion && this.level === level) {
			return this.coverage.isEmpty() ? null : this.coverage;
		}
		const count = childrenMap.size + (level ? level.entities.length + level.doodads.length : 0);

		const stableId = this.stage.wrapperRef ? this.stage.wrapperRef.authoredUuid : uuid;
		const key = stableId && `zylem:stage:${stableId}:metadata`;
		this.edited ||= edited;
		const restore = !this.edited && this.measuredVersion === -1;
		const cache = restore && metadata.entityBounds === undefined && key ? readCache(key) : null;
		const cached = restore ? savedBounds(cache ?? metadata, count) : null;
		const bounds = cached ?? measureEntities(this.stage, level);
		metadata.entityBounds = bounds;
		metadata.entityCount = count;
		this.measuredVersion = membershipVersion;
		if (this.level !== level) {
			this.level = level;
			this.geometry.makeEmpty();
			if (level) includeLevelGeometry(this.geometry, level);
		}
		this.coverage.copy(this.geometry);
		if (bounds) {
			this.coverage.min.min(bounds.min);
			this.coverage.max.max(bounds.max);
		}
		getZylemBridge().channel.send('stage:metadata', {
			stageId: this.stage.uuid,
			metadata: { ...metadata },
		});
		// Cache the loaded layout only. A discarded move must not survive in a
		// fresh preview. The host persists edited metadata with the actual save.
		if (key && !this.edited && !(cache && cached)) {
			try {
				localStorage.setItem(key, JSON.stringify({ entityBounds: bounds, entityCount: count }));
			} catch {
				// Storage may be disabled in a sandboxed preview. Stage metadata still works.
			}
		}
		return this.coverage.isEmpty() ? null : this.coverage;
	}
}
