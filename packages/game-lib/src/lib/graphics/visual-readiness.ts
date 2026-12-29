import type { Material, Texture, TextureLoader } from 'three';
import { LoadTracker, type LoadState } from '../core/load-tracker';
import type { ZylemStage } from '../stage/zylem-stage';

// A load belongs to the object that will display it. Detached objects, other
// stages and catalog previews cannot hold up a capture of the current scene.
export const visualLoads = new LoadTracker();

/** Three returns a texture synchronously, before it has image data. */
export function loadVisualTexture(loader: TextureLoader, file: string) {
	let finish!: (success: boolean) => void;
	const ready = new Promise<boolean>(resolve => { finish = resolve; });
	const texture = loader.load(file, () => finish(true), undefined, () => finish(false));
	void ready.then(visualLoads.begin(texture));
	return { texture, ready };
}

/** Only queried for a requested frame, after the stage's normal loading work. */
export function stageVisualState(stage: ZylemStage): LoadState {
	let status: LoadState = 'ready';
	function check(owner: object) {
		const state = visualLoads.state(owner);
		if (state === 'failed' || status === 'ready') status = state;
	}
	function checkMaterial(material: Material & { map?: Texture | null }) {
		check(material);
		if (material.map) check(material.map);
	}
	// Check all animation frames, including those not currently visible.
	stage.scene?.scene.traverse(object => {
		check(object);
		const { material } = object as { material?: Material | Material[] };
		if (Array.isArray(material)) material.forEach(checkMaterial);
		else if (material) checkMaterial(material);
	});
	// Entity-local failures and HUD items parented to a camera outside the scene.
	for (const entity of stage.entityDelegate.childrenMap.values()) check(entity);
	return status;
}
