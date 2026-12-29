import { Group, Mesh, Scene, Texture, TextureLoader } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetManager } from '../../../src/lib/core/asset-manager';
import { EntityAssetLoader } from '../../../src/lib/core/entity-asset-loader';
import { createActor } from '../../../src/lib/entities/actor/zylem-actor';
import { createCooldownIcon } from '../../../src/lib/entities/cooldown-icon';
import { AnimationDelegate } from '../../../src/lib/entities/delegates/animation';
import { createRect } from '../../../src/lib/entities/rect';
import { createSprite } from '../../../src/lib/entities/sprite';
import { createText } from '../../../src/lib/entities/text';
import { createFont } from '../../../src/lib/fonts/font';
import { MaterialBuilder } from '../../../src/lib/graphics/material';
import { stageVisualState } from '../../../src/lib/graphics/visual-readiness';
import { ZylemScene } from '../../../src/lib/graphics/zylem-scene';
import { LevelTextures } from '../../../src/lib/level/level-textures';
import type { ZylemStage } from '../../../src/lib/stage/zylem-stage';

function visualState(scene: Scene, ...entities: object[]) {
	const childrenMap = new Map(entities.map((entity, i) => [String(i), entity]));
	return stageVisualState({ scene: { scene }, entityDelegate: { childrenMap } } as ZylemStage);
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('stage visual readiness', () => {
	it('keeps an actor playable when a rejected animation makes its frame unusable for a preview', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(EntityAssetLoader.prototype, 'loadFile').mockResolvedValue({ object: new Group() });
		vi.spyOn(AnimationDelegate.prototype, 'loadAnimations').mockRejectedValue(new Error('missing clip'));
		const actor = createActor({ models: ['hero.glb'], animations: [{ key: 'walk', path: 'walk.glb' }] }).create();
		await vi.waitFor(() => expect(actor.getLoadState()).toBe('ready'));
		expect(visualState(new Scene(), actor)).toBe('failed');
	});

	it('includes camera-attached HUD artwork and ignores superseded images and fonts', async () => {
		const images: HTMLImageElement[] = [];
		vi.stubGlobal('Image', class {
			constructor() { images.push(this as unknown as HTMLImageElement); }
		});
		const scene = new Scene();
		const rect = createRect({ image: 'old.png' });
		const icon = createCooldownIcon({ icon: 'skill.png' });
		expect(visualState(scene, rect, icon)).toBe('pending');
		rect.updateRect({ image: 'new.png' });
		images[0].onerror!(new Event('error'));
		images[1].onload!(new Event('load'));
		expect(visualState(scene, rect, icon)).toBe('pending');
		images[2].onerror!(new Event('error'));
		expect(visualState(scene, rect, icon)).toBe('failed');
		rect.updateRect({ image: null });
		expect(visualState(scene, rect, icon)).toBe('ready');

		const font = createFont({ family: 'Stage', src: 'stage.woff2' });
		const load = Promise.withResolvers<void>();
		vi.spyOn(font, 'load').mockReturnValue(load.promise);
		const text = createText({ font, text: 'Start' }).create();
		expect(visualState(scene, text)).toBe('pending');
		text.updateFont();
		expect(visualState(scene, text)).toBe('ready');
		load.reject(new Error('obsolete font'));
		await load.promise.catch(() => {});
		expect(visualState(scene, text)).toBe('ready');
	});

	it('waits for every sprite frame and used brush texture in just the requested scene', async () => {
		const loads = new Map<string, (success: boolean) => void>();
		vi.spyOn(TextureLoader.prototype, 'load').mockImplementation((url, ready, _, failed) => {
			const texture = new Texture();
			loads.set(url, success => success ? ready?.(texture) : failed?.(new Event('error')));
			return texture;
		});
		const scene = new Scene();
		const sprite = createSprite({ images: [{ file: 'idle', name: 'idle' }, { file: 'run', name: 'run' }] }).create();
		scene.add(sprite.group!);
		const library = new LevelTextures();
		library.setLibrary([{ id: 'rock', dataUrl: 'rock.png', name: 'Rock', width: 8, height: 8 }]);
		const brush = new Mesh(undefined, [library.material(null), library.material('rock')]);
		const other = new Scene();
		other.add(brush);
		expect(visualState(other)).toBe('pending');
		loads.get('idle')!(true);
		await Promise.resolve();
		expect(visualState(scene)).toBe('pending');
		loads.get('rock.png')!(true);
		await Promise.resolve();
		expect(visualState(other)).toBe('ready');
		expect(visualState(scene)).toBe('pending');
		loads.get('run')!(false);
		await Promise.resolve();
		expect(visualState(scene)).toBe('failed');
		scene.remove(sprite.group!);
		expect(visualState(scene)).toBe('ready');
		library.dispose();
	});

	it('tracks a background image and both material maps until applied, dropping failures on material replacement', async () => {
		const background = Promise.withResolvers<Texture>();
		const color = Promise.withResolvers<Texture>();
		const normal = Promise.withResolvers<Texture>();
		vi.spyOn(assetManager, 'loadTexture')
			.mockReturnValueOnce(background.promise)
			.mockReturnValueOnce(color.promise)
			.mockReturnValueOnce(normal.promise);
		const { scene } = new ZylemScene('stage', null!, { backgroundColor: 'blue', backgroundImage: 'sky' });
		expect(visualState(scene)).toBe('pending');
		const builder = new MaterialBuilder();
		builder.build({ path: 'color', normalMap: 'normal' }, Symbol('rock'));
		const mesh = new Mesh(undefined, builder.materials);
		scene.add(mesh);
		background.resolve(new Texture());
		color.resolve(new Texture());
		await Promise.all([background.promise, color.promise]);
		expect(visualState(scene)).toBe('pending');
		normal.reject(new Error('missing normal'));
		await normal.promise.catch(() => {});
		expect(visualState(scene)).toBe('failed');
		mesh.material = [];
		expect(visualState(scene)).toBe('ready');
	});
});
