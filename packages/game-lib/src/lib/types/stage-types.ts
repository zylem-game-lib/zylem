import { Color, Vector3 } from 'three';
import { BaseEntityInterface } from './entity-types';
import type { Vec3Components } from '../core/vector';

/**
 * Stage state interface - minimal to prevent circular dependencies
 */
export interface StageStateInterface {
	uuid?: string;
	name?: string;
	backgroundColor: Color;
	backgroundImage: string | null;
	inputs: {
		p1: string[];
		p2: string[];
	};
	variables: Record<string, any>;
	gravity: Vector3 | Vec3Components;
	entities: Partial<BaseEntityInterface>[];
	stageRef?: any; // Keep as any to avoid circular dependency
}

/**
 * Stage configuration interface
 */
interface StageConfigInterface {
	id?: string;
	uuid?: string;
	name?: string;
	backgroundColor?: Color;
	backgroundImage?: string;
	gravity?: Vector3 | Vec3Components;
}

/**
 * Minimal stage interface to break circular dependencies
 */
export interface StageInterface {
	readonly uuid: string;
	readonly name?: string;
	children?: any[];
	state?: StageStateInterface;
}
