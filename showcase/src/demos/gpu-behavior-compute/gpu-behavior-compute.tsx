import { createCamera, createGame, createStage, Perspectives } from '@zylem/game-lib/core';
import { createSprite, type ZylemSprite } from '@zylem/game-lib/entity';
import { Button, Select } from '@zylem/ui/components';
import { createSignal, Show } from 'solid-js';
import { MathUtils, Sprite } from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { prepareAgentFleet, type AgentVisual } from '../../../../packages/game-lib/experiments/agent-field';
import { AgentMotionBehavior, type Processor } from '../../../../packages/game-lib/experiments/gpu-behavior-compute';
import wasmUrl from '../../../../packages/game-lib/experiments/zylem_gpu_behavior_experiment.wasm?url';
import { demoAsset } from '../../assets/manifest';
import type { ShowcaseDemo } from '../../demo-types';
import './controls.css';

const counts = [1, 100, 1_000, 10_000, 100_000];
const countOptions = counts.map(n => ({ value: String(n), label: n.toLocaleString() }));
const overviewHeight = 108;
const maxZoom = 8;

async function loadBatch(renderer: WebGPURenderer, fleet: ZylemSprite, signal: AbortSignal) {
	const response = await fetch(wasmUrl, { signal });
	if (!response.ok) throw new Error(`GPU behavior WASM returned HTTP ${response.status}.`);
	return prepareAgentFleet(renderer, fleet, Math.max(...counts), await response.arrayBuffer(), signal);
}

export default function createDemo(): ShowcaseDemo {
	const shipsFirst = new URLSearchParams(window.location.search).get('view') === 'ships';
	const shipEntity = createSprite({
		name: 'Ship sprite batch',
		images: [{ name: 'ship', file: demoAsset('general/zylem-ship.png') }],
		collision: { static: true, sensor: true },
	});
	const motion = shipEntity.use(AgentMotionBehavior);
	const cameraPosition = { x: 0, y: 0, z: 10 };
	const camera = createCamera({ perspective: Perspectives.Fixed2D, position: cameraPosition, zoom: overviewHeight });
	const stage = createStage(
		{ backgroundColor: '#101b26', gravity: { x: 0, y: 0, z: 0 } },
		camera,
		shipEntity,
	);
	const [mode, setMode] = createSignal<Processor>('CPU');
	const [visual, setVisual] = createSignal<AgentVisual>(shipsFirst ? 'ships' : 'markers');
	const [count, setCount] = createSignal(shipsFirst ? 100 : 10_000);
	const [paused, setPaused] = createSignal(false);
	const [ready, setReady] = createSignal(false);
	const [gpuAvailable, setGpuAvailable] = createSignal(false);
	const [note, setNote] = createSignal('Loading experiment…');
	const [tick, setTick] = createSignal(0);
	const [zoom, setZoom] = createSignal(1);
	let batch: Awaited<ReturnType<typeof loadBatch>> | undefined;
	let loading: AbortController;
	let artwork: Sprite['material'] | undefined;

	function reset() {
		batch?.simulation.reset(count());
		setTick(0);
	}

	function selectMode(next: Processor) {
		if (mode() === next) return;
		motion.setOptions({ processor: next });
		setMode(next);
		reset();
	}

	function togglePaused() {
		if (motion.enabled) motion.disable();
		else motion.enable();
		setPaused(!motion.enabled);
		setTick(batch?.simulation.ticks ?? 0);
	}

	function selectCount(value: string | null) {
		const next = Number(value);
		if (!counts.includes(next) || next === count()) return;
		setCount(next);
		reset();
	}

	function selectVisual(next: AgentVisual) {
		setVisual(next);
		batch?.field.setVisual(next);
	}

	function zoomTo(scale: number, anchorX = 0, anchorY = 0) {
		const next = MathUtils.clamp(scale, 1, maxZoom);
		if (next === zoom()) return;
		const height = overviewHeight / next;
		const heightChange = overviewHeight / zoom() - height;
		// Keep the point under the pointer in place, up to the edges of the square field.
		const limit = (overviewHeight - height) / 2;
		cameraPosition.x = MathUtils.clamp(cameraPosition.x + anchorX * heightChange, -limit, limit);
		cameraPosition.y = MathUtils.clamp(cameraPosition.y + anchorY * heightChange, -limit, limit);
		camera.setPerspective(Perspectives.Fixed2D, { position: cameraPosition, zoom: height });
		setZoom(next);
	}

	stage.onSetup(({ me }) => {
		loading = new AbortController();
		const { signal } = loading;
		const renderer = me.rendererManager!.renderer;
		const canvas = renderer.domElement;
		canvas.addEventListener('wheel', (event: WheelEvent) => {
			const { left, top, width, height } = canvas.getBoundingClientRect();
			if (!ready() || !height || !event.deltaY) return;
			event.preventDefault();
			let pixels = event.deltaY;
			if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) pixels *= 16;
			if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) pixels *= height;
			zoomTo(
				zoom() * 2 ** (-pixels / (event.ctrlKey ? 80 : 360)),
				(event.clientX - left - width / 2) / height,
				(top + height / 2 - event.clientY) / height,
			);
		}, { passive: false, signal });
		const fleet = shipEntity.group;
		const ship = fleet?.children.find(child => child instanceof Sprite);
		if (!fleet || !ship) {
			setNote('The ship sprite could not be initialized.');
			return;
		}
		artwork = ship.material;
		ship.visible = false;
		void loadBatch(renderer, shipEntity, signal).then(result => {
			if (signal.aborted) {
				result.dispose();
				return;
			}
			batch = result;
			reset();
			result.field.setVisual(visual());
			setGpuAvailable(result.supportsGPU);
			const processor = result.supportsGPU ? 'GPU' : 'CPU';
			motion.setOptions({ batch: result.simulation, processor });
			if (!paused()) motion.enable();
			setMode(processor);
			setNote(result.note);
			setReady(true);
		}).catch(error => {
			if (!signal.aborted) setNote(String(error));
		});
	});
	shipEntity.onUpdate(() => {
		const ticks = batch?.simulation.ticks;
		if (ticks !== undefined && ticks % 15 === 0) setTick(ticks);
	});
	stage.onDestroy(() => {
		loading?.abort();
		motion.disable();
		motion.setOptions({ batch: null });
		batch?.dispose();
		batch = undefined;
		artwork?.map?.dispose();
		artwork?.dispose();
		artwork = undefined;
		setReady(false);
	});

	return {
		game: createGame({ id: 'gpu-behavior-compute', debug: false }, stage),
		description: 'A Zylem sprite carries a fleet of agents. Its behavior accelerates, rotates and wraps the fleet on the CPU or GPU. Switch processors to replay the same starting positions.',
		controls: ['Scroll: Zoom at the pointer'],
		controlsPanel: () => (
			<div class="gpu-behavior-controls">
				<div class="gpu-behavior-buttons" role="group" aria-label="Simulation processor">
					{(['GPU', 'CPU'] as const).map(option => (
						<Button
							size="sm"
							aria-pressed={ready() && mode() === option}
							variant={ready() && mode() === option ? 'primary' : 'default'}
							disabled={!ready() || (option === 'GPU' && !gpuAvailable())}
							onClick={() => selectMode(option)}
						>
							{option}
						</Button>
					))}
				</div>
				<div class="gpu-behavior-buttons" role="group" aria-label="Agent appearance">
					{(['markers', 'ships'] as const).map(option => (
						<Button
							size="sm"
							aria-pressed={visual() === option}
							variant={visual() === option ? 'primary' : 'default'}
							disabled={!ready()}
							onClick={() => selectVisual(option)}
						>
							{option === 'ships' ? 'Ship sprites' : 'Markers'}
						</Button>
					))}
				</div>
				<Select label="Agents" options={countOptions} value={String(count())} disabled={!ready()} onChange={selectCount} />
				<div class="gpu-behavior-buttons gpu-behavior-zoom" role="group" aria-label="Camera zoom">
					<span class="info-description">Zoom {Math.round(zoom() * 100)}%</span>
					<Button size="sm" aria-label="Zoom out" disabled={!ready() || zoom() === 1} onClick={() => zoomTo(zoom() / 2)}>−</Button>
					<Button size="sm" aria-label="Zoom in" disabled={!ready() || zoom() === maxZoom} onClick={() => zoomTo(zoom() * 2)}>+</Button>
					<Button size="sm" aria-label="Fit field" disabled={!ready() || zoom() === 1} onClick={() => zoomTo(1)}>Fit</Button>
				</div>
				<div class="gpu-behavior-buttons">
					<Button size="sm" disabled={!ready()} onClick={togglePaused}>
						{paused() ? 'Resume' : 'Pause'}
					</Button>
					<Button size="sm" disabled={!ready()} onClick={reset}>Reset</Button>
				</div>
				<Show when={ready()}><span class="info-description">Tick {tick().toLocaleString()}</span></Show>
				<Show when={note()}><p role="status" class="info-description">{note()}</p></Show>
			</div>
		),
	};
}
