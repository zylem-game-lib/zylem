import { Vector3 } from 'three';
import { UpdateFunction, SetupFunction, DestroyFunction } from './base-node-life-cycle';
import type { StageTransitionConfig } from '../graphics/stage-transition';
import type { Stage } from '../stage/stage';

export type LoadingEvent = {
	type: 'start' | 'progress' | 'complete';
	stageUuid?: string;
	stageName?: string;
	stageIndex?: number;
	message?: string;
	progress?: number; // 0 to 1
	total?: number;
	current?: number;
};

/** A stage that has successfully become the current stage of a game. @public */
export interface StageLoadedEvent {
	/** The same stage returned by `game.getCurrentStage()`. */
	readonly stage: Stage;
	/** Identity of this load. Reloading the same stage creates a new ID. */
	readonly stageId: string;
	/** Zero-based registration order, or -1 for a dynamically loaded stage outside the list. */
	readonly stageIndex: number;
}

/**
 * Options for stage navigation (`nextStage` / `previousStage` / `reset`).
 */
export interface StageNavigationOptions {
	/** Visual transition to blend from the outgoing stage to the incoming one. */
	transition?: StageTransitionConfig;
}

export interface IGame<TGlobals extends Record<string, unknown> = any> {
    start: () => Promise<this>;
    nextStage: (options?: StageNavigationOptions) => Promise<void>;
    previousStage: (options?: StageNavigationOptions) => Promise<void>;
    reset: (options?: StageNavigationOptions) => Promise<void>;
    goToStage: (target?: Stage | number, options?: StageNavigationOptions) => Promise<void>;
    isTransitioning: () => boolean;
    pause: () => Promise<void>;
    resume: () => Promise<void>;
    onLoading: (callback: (event: LoadingEvent) => void) => void;
    onStageLoaded: (callback: (event: StageLoadedEvent) => void) => () => void;
    loadStageFromId: (stageId: string) => Promise<void>;

    ////////////////////////////////////////////////////
    end: () => Promise<void>; // TODO: need implementation
    ////////////////////////////////////////////////////
}

export interface IStage {
    readonly uuid: string;
    readonly name?: string;
    onUpdate: (callback: UpdateFunction<IStage>) => void;
    onSetup: (callback: SetupFunction<IStage>) => void;
    onDestroy: (callback: DestroyFunction<IStage>) => void;
}

export interface ICamera {
    move: (position: Vector3) => void;
    rotate: (pitch: number, yaw: number, roll: number) => void;
}
