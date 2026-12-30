---
title: Dialogs
description: Build a dialog in Director or open the same panel directly in a game
sidebar_position: 5
---

Use a dialog clip in Director when a conversation follows a shot. Use `createDialogTrigger` to start a conversation from a zone or another gameplay event, or `createDialog` to manage one panel yourself. All three use the same serializable `DialogDefinition`.

## Open a dialog

Pass a positioned HTML container that covers the game. If the canvas is letterboxed, also pass its element as `viewport` so the panel lines up with the picture.

```typescript
import { createDialog, type DialogDefinition } from '@zylem/game-lib/cinematics';

const radio: DialogDefinition = {
	x: 32, y: 224, width: 576, height: 112,
	fill: '#11203c',
	transitionIn: { type: 'slideDown', duration: 0.2, easing: 'easeOut' },
	transitionOut: { type: 'fade', duration: 0.15 },
	elements: [
		{
			id: 'line', kind: 'text', text: 'Can you hear me?', charactersPerSecond: 24,
			x: 20, y: 18, width: 520, height: 40,
		},
		{
			id: 'reply', kind: 'button', label: 'Loud and clear', action: 'answer',
			x: 380, y: 62, width: 176, height: 32,
			transitionIn: { type: 'fade', duration: 0.2, delay: 0.6 },
			transitionOut: { type: 'slideRight', duration: 0.1 },
		},
	],
};

export function openRadio(container: HTMLElement) {
	const dialog = createDialog(radio, {
		container,
		onAction(action) {
			if (action === 'answer') void dialog.close();
		},
	});
	return dialog;
}
```

Use `dialog.typing` and `dialog.reveal()` to let a player finish reading early. Await `dialog.close()` before opening the next page. Call `dialog.dispose()` to remove the panel immediately when leaving the game.

## Start a conversation from a zone

Create the trigger once when configuring the stage. Pass a single panel for a short message, or a `DialogTree` for linked pages and choices. In this example, the player sphere falls through a [zone](/docs/entities/zones-and-triggers) at the origin and opens the radio.

```typescript
import { createDialogTrigger, type DialogDefinition, type DialogElement } from '@zylem/game-lib/cinematics';
import { createGame, createStage } from '@zylem/game-lib/core';
import { createSphere, createZone } from '@zylem/game-lib/entity';

function page(text: string, ...buttons: DialogElement[]): DialogDefinition {
	return {
		x: 80, y: 240, width: 480, height: 96,
		elements: [
			{ id: 'line', kind: 'text', text, charactersPerSecond: 24, x: 16, y: 14, width: 440, height: 30 },
			...buttons,
		],
	};
}

const stage = createStage({ gravity: { x: 0, y: -9.8, z: 0 } });
const trigger = createDialogTrigger(stage, {
	start: 'call',
	nodes: {
		call: { dialog: page('Incoming transmission.'), next: 'offer' },
		offer: {
			dialog: page('Do you need directions?',
				{ id: 'yes', kind: 'button', label: 'Yes', action: 'guide', x: 16, y: 50, width: 96, height: 32 },
				{ id: 'no', kind: 'button', label: 'No', action: 'hangUp', x: 124, y: 50, width: 96, height: 32 },
			),
			choices: { guide: 'route', hangUp: null },
		},
		route: { dialog: page('Follow the lights to the pier.') },
	},
});

const zone = createZone({ position: [0, 0, 0], size: [2, 2, 2] });
zone.onEnter(({ visitor }) => {
	if (visitor.options.name === 'player') trigger.open();
});
stage.add(zone, createSphere({ name: 'player', position: [0, 4, 0] }));
stage.onUpdate(({ inputs }) => {
	if (inputs.p1.buttons.A.pressed) trigger.advance();
});
void createGame(stage).start();
```

Click the chevron or press the mapped **A** button to reveal the rest of a typing line. Once the text is visible, `advance()` follows `next`. On the last page the indicator becomes a check mark and advancing closes the dialog.

The offer has `choices` and no `next`, so it waits for a button instead of showing an indicator. Each choice maps a button's `action` to a node ID or `null` to close. Unmapped actions dispatch stage events. Reserve `advance` for navigation.

- **Button art** — Pass `{ indicator: { kind: 'image', src: '/next.png' } }` as the third argument to `createDialogTrigger` to replace the default symbols. For custom positioning, add a button with `action: 'advance'` and its own `art`. Its `label` remains the accessible name. Use `indicator: false` to hide the automatic button.
- **Repeat visits** — By default, `open()` succeeds once per stage visit. Destroying the stage removes the panel and resets the trigger. Call `reset()` to do both immediately, or pass `{ once: false }` to allow another opening after the dialog closes.
- **Input** — `advance()` returns `true` while a dialog is active, including while waiting for a choice. Use that result to avoid handling the same press as a gameplay action.

## Author a timed clip

1. In Director, place the playhead inside a cutscene and click **+ Dialog**. This adds a track if needed. Drag the clip to move it or drag either end to trim it.
2. Use **Elements** to add text, buttons, images or icons. Select **Arrange dialog** to drag and resize them over the game. **Layout** sets the whole panel's position and transitions.
3. Use **Frame** to choose the fill, thickness, background, four edges and four corners. Each slot can use different art and motion.
4. Scrub to check the transitions. **Focus** moves the playhead to the middle of the selected clip.
5. Save the cutscene, then use **File → Export TypeScript module** to write the definition and playback helper to the project's generated code.

A dialog track contains items with `id`, `start`, `end` and `dialog`. The clip is visible from its start until just before its end. Clicking a button dispatches the event named by `action` with `{ dialogId, elementId }`, where `dialogId` is the clip ID. Use the stage event or the host's `onEvent` handler to respond. The timeline keeps moving unless your handler pauses or seeks the player.

## Layout and art

The logical canvas measures 640 × 360 and scales uniformly to fit the viewport. Positions start at the top left. The dialog uses canvas coordinates and its elements use coordinates within the dialog. Elements draw in array order. The default frame thickness is 8 logical pixels.

Use the same `art` property on an image, icon, button, background, border or corner. This fragment sets one repeating edge and a corner from a model.

```typescript
radio.frameSize = 16;
radio.borders = {
	top: {
		art: { kind: 'tile', src: '/frame.png', tileWidth: 8, tileHeight: 8, index: 1, scale: 2 },
		transitionIn: { type: 'fade', duration: 0.2 },
	},
};
radio.corners = {
	topLeft: { art: { kind: 'object3d', src: '/badge.glb' } },
};
```

| Art kind | How to configure it |
| --- | --- |
| `image` | Give a URL in `src`. Choose `stretch` (default), `contain` or `cover` for `fit`. |
| `sprite` | Set `frameWidth`, `frameHeight` and the first `frame`. Add `frames` and `fps` to loop that many frames. |
| `tile` | Set `tileWidth`, `tileHeight`, `index` and optional `scale`. The selected tile repeats across the box. |
| `object3d` | Use a GLB or glTF URL, a named stage entity, or supply a Three.js object using `resolveObject(src)`. The dialog renders a fitted still of the model when it opens. |

## Timing

Set `transitionIn` and `transitionOut` on the panel, any frame slot, or any element. Choose `fade`, `scale`, `slideLeft`, `slideRight`, `slideUp` or `slideDown`. A slide starts on the named side when entering and moves toward it when exiting. Each transition takes a `duration` in seconds and optional `delay` and `easing`. The easing options are `linear`, `easeIn`, `easeOut` and `easeInOut`.

The longest exit, including its delay, sets the exit window. Child exits start at the beginning of that window plus their individual delays. The panel finishes last. During cutscene playback the window ends at the clip boundary. For a standalone dialog it begins when you call `close()`.

## Pitfalls

- Sprite and tile indices start at zero and run left to right, then top to bottom.
- Give typewriter text enough time to finish before the exit. A speed of zero or omitted `charactersPerSecond` shows the full line.
- A custom cutscene host needs `dialogTarget()` to provide a container. `createStageCutsceneHost` supplies one automatically.

## API reference

- [`createDialog`](/docs/api/cinematics/functions/createDialog)
- [`createDialogTrigger`](/docs/api/cinematics/functions/createDialogTrigger)
- [`DialogTree`](/docs/api/cinematics/interfaces/DialogTree)
- [`DialogDefinition`](/docs/api/cinematics/type-aliases/DialogDefinition)
- [`DialogTrack`](/docs/api/cinematics/type-aliases/DialogTrack)
- [`createStageCutsceneHost`](/docs/api/cinematics/functions/createStageCutsceneHost)
