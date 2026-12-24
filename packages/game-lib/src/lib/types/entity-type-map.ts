import { ZylemSprite, SPRITE_TYPE } from '../entities/sprite';
import { ZylemCanvasLayer, CANVAS_LAYER_TYPE } from '../entities/canvas-layer';
import { ZylemSphere, SPHERE_TYPE } from '../entities/primitives/sphere';
import { ZylemRect, RECT_TYPE } from '../entities/rect';
import { ZylemText, TEXT_TYPE } from '../entities/text';
import { ZylemBox, BOX_TYPE } from '../entities/primitives/box';
import { ZylemPlane, PLANE_TYPE } from '../entities/primitives/plane';
import { ZylemZone, ZONE_TYPE } from '../entities/zone';
import { ZylemActor, ACTOR_TYPE } from '../entities/actor';
import { ZylemDisk, DISK_TYPE } from '../entities/primitives/disk';
import { ZylemCone, CONE_TYPE } from '../entities/primitives/cone';
import { ZylemPyramid, PYRAMID_TYPE } from '../entities/primitives/pyramid';
import { ZylemCylinder, CYLINDER_TYPE } from '../entities/primitives/cylinder';
import { ZylemPill, PILL_TYPE } from '../entities/primitives/pill';
import { ZylemParticleSystem, PARTICLE_SYSTEM_TYPE } from '../entities/particle-system';
import { ZylemLight, LIGHT_TYPE } from '../entities/light';
import { ZylemFog, FOG_TYPE } from '../entities/fog';
import { ZylemLine, LINE_TYPE } from '../entities/line';
import { BaseNode } from '../core/base-node';

/**
 * Maps entity type symbols to their class types.
 * Used by getEntityByName to infer return types.
 */
export interface EntityTypeMap {
	[SPRITE_TYPE]: ZylemSprite;
	[CANVAS_LAYER_TYPE]: ZylemCanvasLayer;
	[SPHERE_TYPE]: ZylemSphere;
	[RECT_TYPE]: ZylemRect;
	[TEXT_TYPE]: ZylemText;
	[BOX_TYPE]: ZylemBox;
	[PLANE_TYPE]: ZylemPlane;
	[ZONE_TYPE]: ZylemZone;
	[ACTOR_TYPE]: ZylemActor;
	[DISK_TYPE]: ZylemDisk;
	[CONE_TYPE]: ZylemCone;
	[PYRAMID_TYPE]: ZylemPyramid;
	[CYLINDER_TYPE]: ZylemCylinder;
	[PILL_TYPE]: ZylemPill;
	[PARTICLE_SYSTEM_TYPE]: ZylemParticleSystem;
	[LIGHT_TYPE]: ZylemLight;
	[FOG_TYPE]: ZylemFog;
	[LINE_TYPE]: ZylemLine;
}

/**
 * Type helper: if T is a known type symbol, return the mapped entity type.
 * Otherwise return BaseNode.
 */
export type EntityForType<T> = T extends keyof EntityTypeMap
	? EntityTypeMap[T]
	: BaseNode;

// Re-export type symbols for convenience
export {
	SPRITE_TYPE,
	CANVAS_LAYER_TYPE,
	SPHERE_TYPE,
	RECT_TYPE,
	TEXT_TYPE,
	BOX_TYPE,
	PLANE_TYPE,
	ZONE_TYPE,
	ACTOR_TYPE,
	DISK_TYPE,
	CONE_TYPE,
	PYRAMID_TYPE,
	CYLINDER_TYPE,
	PILL_TYPE,
	PARTICLE_SYSTEM_TYPE,
	LIGHT_TYPE,
	FOG_TYPE,
	LINE_TYPE,
};
