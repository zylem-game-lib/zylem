import { BoxGeometry, Group, Mesh, Texture } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountDialogArt } from '../../../src/lib/cinematics/dialog-art';

const gpu = vi.hoisted(() => ({
	render: vi.fn(),
	dispose: vi.fn(),
}));
const loadGLTF = vi.hoisted(() => vi.fn());
vi.mock('../../../src/lib/core/asset-manager', () => ({ assetManager: { loadGLTF } }));
vi.mock('three/webgpu', async (importOriginal) => ({
	...(await importOriginal<typeof import('three/webgpu')>()),
	WebGPURenderer: class {
		domElement = document.createElement('canvas');
		async init() {
			return this;
		}
		setSize() {}
		render = gpu.render;
		dispose = gpu.dispose;
	},
}));

function artBox() {
	const box = document.createElement('div');
	box.style.cssText = 'width:64px;height:32px';
	return box;
}

function atlas() {
	const ctx = {
		clearRect: vi.fn(),
		drawImage: vi.fn(),
		createPattern: vi.fn(() => ({})),
		scale: vi.fn(),
		fillRect: vi.fn(),
	};
	const canvas: { getContext(type: '2d'): CanvasRenderingContext2D | null } =
		HTMLCanvasElement.prototype;
	vi.spyOn(canvas, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
	const create = vi.spyOn(document, 'createElement');
	const decode = () => {
		const image = create.mock.results.find(({ value }) => value instanceof HTMLImageElement)?.value;
		if (!(image instanceof HTMLImageElement)) throw new Error('Atlas image was not created');
		Object.defineProperty(image, 'naturalWidth', { value: 32 });
		image.dispatchEvent(new Event('load'));
		return image;
	};
	return { ctx, decode };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

describe('dialog artwork', () => {
	it('accepts empty slots and mounts images without a canvas', () => {
		const box = artBox();
		mountDialogArt(box, { kind: 'image', src: '' });
		expect(box.childElementCount).toBe(0);
		const art = mountDialogArt(box, { kind: 'image', src: '/face.png', fit: 'contain' });
		expect(box.querySelector('img')?.style.objectFit).toBe('contain');
		art.dispose();
		expect(box.childElementCount).toBe(0);
	});

	it('seeks and loops row-major frames, even when the sheet loads after a seek', () => {
		const { ctx, decode } = atlas();
		const art = mountDialogArt(artBox(), {
			kind: 'sprite',
			src: '/face.png',
			frameWidth: 8,
			frameHeight: 12,
			frame: 3,
			frames: 3,
			fps: 5,
		});
		art.update(0.4);
		const image = decode();
		expect(ctx.drawImage).toHaveBeenLastCalledWith(image, 8, 12, 8, 12, 0, 0, 64, 32);
		art.update(0.41);
		expect(ctx.drawImage).toHaveBeenCalledTimes(1);
		art.update(0.6);
		expect(ctx.drawImage).toHaveBeenLastCalledWith(image, 24, 0, 8, 12, 0, 0, 64, 32);
		art.update(0.2);
		expect(ctx.drawImage).toHaveBeenLastCalledWith(image, 0, 12, 8, 12, 0, 0, 64, 32);
		art.dispose();
		expect(image.onload).toBeNull();
	});

	it('crops one cell before repeating the pattern at the requested scale', () => {
		const { ctx, decode } = atlas();
		const art = mountDialogArt(artBox(), {
			kind: 'tile',
			src: '/frame.png',
			tileWidth: 8,
			tileHeight: 4,
			index: 6,
			scale: 2,
		});
		const image = decode();
		art.update(1);
		expect(ctx.drawImage).toHaveBeenCalledWith(image, 16, 4, 8, 4, 0, 0, 8, 4);
		expect(ctx.createPattern).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 'repeat');
		expect(ctx.scale).toHaveBeenCalledWith(2, 2);
		expect(ctx.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 32, 16);
		art.dispose();
	});

	it('renders stage node materials without reparenting or disposing the original model', async () => {
		const parent = new Group();
		const map = new Texture();
		const mesh = new Mesh(new BoxGeometry(), new MeshStandardNodeMaterial({ map }));
		parent.add(mesh);
		const dispose = vi.fn();
		for (const resource of [mesh.geometry, mesh.material, map]) {
			resource.addEventListener('dispose', dispose);
		}
		const art = { kind: 'object3d', src: 'Hero' } as const;
		const first = mountDialogArt(artBox(), art, () => mesh);
		const second = mountDialogArt(artBox(), art, () => mesh);
		await vi.waitFor(() => expect(gpu.render).toHaveBeenCalledTimes(2));
		expect(mesh.parent).toBe(parent);
		first.dispose();
		first.dispose();
		expect(gpu.dispose).not.toHaveBeenCalled();
		second.dispose();
		expect(gpu.dispose).toHaveBeenCalledTimes(1);
		expect(dispose).not.toHaveBeenCalled();
	});

	it('skips a pending snapshot when a seek removes the dialog during renderer setup', async () => {
		const piece = mountDialogArt(artBox(), { kind: 'object3d', src: 'Relay' }, () => new Group());
		piece.dispose();
		await Promise.resolve();
		expect(gpu.render).not.toHaveBeenCalled();
		expect(gpu.dispose).toHaveBeenCalledTimes(1);
	});

	it('uses cached loading for Creator asset URLs and ignores results after disposal', async () => {
		let finish!: (result: { object: Mesh }) => void;
		const model = new Promise<{ object: Mesh }>((resolve) => {
			finish = resolve;
		});
		loadGLTF.mockReturnValueOnce(model);
		const src = '/api/projects/game/assets/hero/raw';
		const piece = mountDialogArt(artBox(), { kind: 'object3d', src });
		await vi.waitFor(() => expect(loadGLTF).toHaveBeenCalledWith(src));
		piece.dispose();
		finish({ object: new Mesh() });
		await model;
		expect(gpu.render).not.toHaveBeenCalled();
	});
});
