import { InputProvider, InputGamepad, InputPlayer, InputPlayerNumber, Inputs } from './input';
import { KeyboardProvider } from './keyboard-provider';
import { GamepadProvider } from './gamepad-provider';
import { MouseProvider } from './mouse-provider';
import { VirtualTouchProvider } from './virtual-touch-provider';
import { GameInputConfig, GameInputPlayerConfig } from '../game/game-interfaces';
import { type MobileProfileRuntime } from '../device/mobile';
import {
	accumulateInputGamepad,
	createInputGamepadState,
	resetInputGamepadState,
} from './input-state';

interface PlayerEntry {
	player: InputPlayerNumber;
	config?: GameInputPlayerConfig;
	gamepadIndex: number;
	isP1: boolean;
}

interface InputsFrameBuffer {
	inputs: Inputs;
	pointerSlots: Array<NonNullable<InputGamepad['pointer']>>;
	wheelSlots: Array<NonNullable<InputGamepad['wheel']>>;
}

const PLAYER_KEYS: readonly InputPlayer[] = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8'];
const PLAYER_NUMBERS: readonly InputPlayerNumber[] = [1, 2, 3, 4, 5, 6, 7, 8];

function createInputsFrameBuffer(): InputsFrameBuffer {
	const inputs = {
		p1: createInputGamepadState(1),
		p2: createInputGamepadState(2),
		p3: createInputGamepadState(3),
		p4: createInputGamepadState(4),
		p5: createInputGamepadState(5),
		p6: createInputGamepadState(6),
		p7: createInputGamepadState(7),
		p8: createInputGamepadState(8),
	};
	const pointerSlots: Array<NonNullable<InputGamepad['pointer']>> = [];
	const wheelSlots: Array<NonNullable<InputGamepad['wheel']>> = [];
	for (let i = 0; i < PLAYER_KEYS.length; i++) {
		pointerSlots.push({ x: 0, y: 0, centerX: 0, centerY: 0 });
		wheelSlots.push({ x: 0, y: 0 });
	}
	return { inputs, pointerSlots, wheelSlots };
}

export class InputManager {
	private inputMap: Map<InputPlayerNumber, InputProvider[]> = new Map();
	private readonly playerProviders: InputProvider[][] = [[], [], [], [], [], [], [], []];
	private readonly frameBuffers: [InputsFrameBuffer, InputsFrameBuffer] = [
		createInputsFrameBuffer(),
		createInputsFrameBuffer(),
	];
	private activeBufferIndex: 0 | 1 = 0;
	private currentInputs: Inputs = this.frameBuffers[0].inputs;
	private previousInputs: Inputs = this.frameBuffers[1].inputs;
	private readonly targetElement?: HTMLElement;
	private readonly mouseTargetElement?: HTMLElement;
	private displayRuntime?: MobileProfileRuntime;

	constructor(
		config?: GameInputConfig,
		options?: {
			targetElement?: HTMLElement;
			mouseTargetElement?: HTMLElement;
			displayRuntime?: MobileProfileRuntime;
		},
	) {
		this.targetElement = options?.targetElement;
		this.mouseTargetElement = options?.mouseTargetElement ?? options?.targetElement;
		this.displayRuntime = options?.displayRuntime ? { ...options.displayRuntime } : undefined;
		const players = this.buildPlayerEntries(config);

		for (const { player, config: playerConfig, gamepadIndex, isP1 } of players) {
			this.addConfigurableProviders(player, playerConfig, isP1);
			this.addInputProvider(player, new GamepadProvider(gamepadIndex));
		}
	}

	setDisplayRuntime(runtime?: MobileProfileRuntime): void {
		this.displayRuntime = runtime ? { ...runtime } : undefined;
		for (let i = 0; i < this.playerProviders.length; i++) {
			const providers = this.playerProviders[i]!;
			for (let j = 0; j < providers.length; j++) {
				const provider = providers[j];
				if (provider instanceof VirtualTouchProvider) {
					provider.setDisplayRuntime(this.displayRuntime);
				}
			}
		}
	}

	/**
	 * Reconfigure keyboard and mouse providers at runtime without affecting gamepad providers.
	 * Disposes existing keyboard/mouse providers and creates new ones from the given config.
	 */
	configure(config: GameInputConfig, preserveHeldKeys = false): void {
		const players = this.buildPlayerEntries(config);

		for (const { player, config: playerConfig, isP1 } of players) {
			const providers = this.inputMap.get(player) ?? [];
			const next = this.createConfigurableProviders(playerConfig, isP1);
			if (preserveHeldKeys) {
				const keyboard = providers.find(provider => provider instanceof KeyboardProvider);
				if (keyboard) next.find(provider => provider instanceof KeyboardProvider)?.inheritHeldKeys(keyboard);
			}

			// Dispose and remove dynamic providers while preserving persistent gamepad providers.
			const remaining = providers.filter(p => {
				if (p instanceof KeyboardProvider || p instanceof MouseProvider || p instanceof VirtualTouchProvider) {
					p.dispose();
					return false;
				}
				return true;
			});

			const updated = [...next, ...remaining];
			this.inputMap.set(player, updated);
			this.playerProviders[player - 1] = updated;
		}
	}

	addInputProvider(playerNumber: InputPlayerNumber, provider: InputProvider) {
		let providers = this.inputMap.get(playerNumber);
		if (!providers) {
			providers = [];
			this.inputMap.set(playerNumber, providers);
			this.playerProviders[playerNumber - 1] = providers;
		}
		providers.push(provider);
	}

	dispose(): void {
		for (let i = 0; i < this.playerProviders.length; i++) {
			const providers = this.playerProviders[i]!;
			for (let j = 0; j < providers.length; j++) {
				providers[j]!.dispose?.();
			}
			this.playerProviders[i] = [];
		}

		this.inputMap.clear();
		for (let b = 0; b < 2; b++) {
			const buf = this.frameBuffers[b]!;
			for (let i = 0; i < PLAYER_KEYS.length; i++) {
				resetInputGamepadState(buf.inputs[PLAYER_KEYS[i]!]);
			}
		}
	}

	getInputs(delta: number): Inputs {
		// Double-buffer ping-pong: keeps the immediately preceding frame's snapshot
		// untouched while avoiding all per-frame heap allocations.
		this.activeBufferIndex = this.activeBufferIndex === 0 ? 1 : 0;
		const frameBuffer = this.frameBuffers[this.activeBufferIndex];
		const inputs = frameBuffer.inputs;

		for (let i = 0; i < PLAYER_KEYS.length; i++) {
			const playerKey = PLAYER_KEYS[i]!;
			const target = inputs[playerKey];
			resetInputGamepadState(target);

			const providers = this.playerProviders[i]!;
			const pointerSlot = frameBuffer.pointerSlots[i]!;
			const wheelSlot = frameBuffer.wheelSlots[i]!;

			for (let j = 0; j < providers.length; j++) {
				const partial = providers[j]!.getInput(delta);
				accumulateInputGamepad(target, partial, pointerSlot, wheelSlot);
			}
		}

		this.previousInputs = this.currentInputs;
		this.currentInputs = inputs;
		return inputs;
	}

	private buildPlayerEntries(config?: GameInputConfig): PlayerEntry[] {
		return [
			{ player: PLAYER_NUMBERS[0]!, config: config?.p1, gamepadIndex: 0, isP1: true },
			{ player: PLAYER_NUMBERS[1]!, config: config?.p2, gamepadIndex: 1, isP1: false },
			{ player: PLAYER_NUMBERS[2]!, config: config?.p3, gamepadIndex: 2, isP1: false },
			{ player: PLAYER_NUMBERS[3]!, config: config?.p4, gamepadIndex: 3, isP1: false },
			{ player: PLAYER_NUMBERS[4]!, config: config?.p5, gamepadIndex: 4, isP1: false },
			{ player: PLAYER_NUMBERS[5]!, config: config?.p6, gamepadIndex: 5, isP1: false },
			{ player: PLAYER_NUMBERS[6]!, config: config?.p7, gamepadIndex: 6, isP1: false },
			{ player: PLAYER_NUMBERS[7]!, config: config?.p8, gamepadIndex: 7, isP1: false },
		];
	}

	private addConfigurableProviders(
		player: InputPlayerNumber,
		playerConfig: GameInputPlayerConfig | undefined,
		isP1: boolean,
	): void {
		for (const provider of this.createConfigurableProviders(playerConfig, isP1)) {
			this.addInputProvider(player, provider);
		}
	}

	private createConfigurableProviders(
		playerConfig: GameInputPlayerConfig | undefined,
		isP1: boolean,
	): InputProvider[] {
		const providers: InputProvider[] = [];

		if (playerConfig?.key) {
			const includeDefaultBase = playerConfig.includeDefaults ?? isP1;
			providers.push(new KeyboardProvider(playerConfig.key, { includeDefaultBase }));
		} else if (isP1) {
			providers.push(new KeyboardProvider());
		}

		if (playerConfig?.mouse) {
			providers.push(new MouseProvider(playerConfig.mouse, this.mouseTargetElement));
		}

		if (playerConfig?.touch) {
			providers.push(new VirtualTouchProvider(playerConfig.touch, this.targetElement, this.displayRuntime));
		}

		return providers;
	}
}
