---
title: Mouse and look
description: Mouse buttons, look controls and wheel input
sidebar_position: 3
---

Mouse input is configured per player through `GameInputPlayerConfig.mouse`. The mouse provider maps movement and buttons into the shared `InputGamepad` fields so look and fire bindings look like gamepad secondary axes and triggers.

## Pointer-lock look (FPS style)

`useMouseLook(player, { sensitivity? })` enables pointer lock and maps mouse deltas to `axes.SecondaryHorizontal` and `axes.SecondaryVertical`. Left and right mouse buttons map to `shoulders.LTrigger` and `shoulders.RTrigger` by default.

Runnable sample: `website/snippets/input/mouse-and-look.ts`.

```ts
import { useMouseLook } from '@zylem/game-lib/input';

createGame(player)
	.setInputConfiguration(useMouseLook('p1', { sensitivity: 0.003 }))
	.start();
```

Sensitivity defaults to `0.002` on the provider. Tune it per game feel.

## Screen-center look (free cursor)

`useScreenCenterLook(player, { maxLookDegrees?, lookSensitivity? })` keeps the system cursor visible. Pointer offset from the **game canvas center** drives yaw/pitch up to `maxLookDegrees` (default 45°). This mode suits third-person and menu-adjacent cameras.

For manual camera math, `@zylem/game-lib/input` also exports:

- `screenCenterLookTargets(nx, ny, maxDegrees?)` — absolute yaw/pitch targets from normalized center offsets.
- `screenCenterLookDeltas(...)` — frame deltas toward those targets for WASM look pipelines.
- `shortestAngleDelta(from, to)` — utility for wrapping angles.

Read `inputs.p1.pointer.centerX` / `centerY` (−1 … 1) when you need raw cursor position.

## Basic mouse without look

`useMouse(player, { sensitivity? })` attaches the provider without pointer lock. Custom bindings go in `mouse.mapping` on `GameInputConfig` if you need non-default button or axis targets.

## Wheel and trackpad scrolling

Pass `{ wheel: true }` to any mouse preset to capture scrolling over the game canvas. Each update receives the accumulated horizontal and vertical deltas in CSS pixels. Positive values scroll right and down. An idle frame reports zero on both axes. The pointer fields give the cursor location for zooming at the pointer.

```ts
stage.setInputConfiguration(useMouse('p1', { wheel: true }));
stage.onUpdate(({ inputs }) => {
	const scroll = inputs.p1.wheel?.y ?? 0;
	if (scroll) dial.rotateZ(-scroll * 0.002);
});
```

## Sprite cursors

Set `input.cursor` once on the game. Each key names a state and each value is an image URL. When the mouse enters a Zylem hover or droppable area, the game uses `hover`. Holding the primary button selects `pressed`. A stage can replace just the states it needs.

```ts
import { createGame, createStage } from '@zylem/game-lib/core';

const harbor = createStage({ input: { cursor: { hover: '/ui/harbor-hand.png' } } });
const game = createGame({
	input: {
		cursor: {
			default: '/ui/arrow.png',
			hover: '/ui/hand.png',
			pressed: '/ui/grab.png',
			aim: { file: '/ui/reticle.png', hotspot: [12, 12] },
		},
	},
}, harbor);
await game.start();
```

Call `harbor.setCursorState('aim')` when entering aim mode and `harbor.setCursorState(null)` when leaving it. A named state takes priority over `pressed`, then `hover`, then `default`. The cursor uses the first available image in that order. The system pointer stays visible while every matching image is loading or unavailable.

The image draws at its intrinsic size. Its hotspot is the click point measured from its top-left corner in CSS pixels and defaults to `[0, 0]`. The sprite appears over the game canvas and yields to pointer lock, touch input, and the editor tools. Set `input: { cursor: false }` on a stage to use the system pointer there. Both the game and the active stage also accept this configuration through `setInputConfiguration`.

## Pitfalls

- Pointer lock is ignored while the debug overlay consumes mouse events.
- Screen-center look uses the game canvas bounding rect; embed the game in a stable-sized container for consistent aim.
- Secondary axes may still carry gamepad right-stick input; merge carefully in split-screen.

## API reference

- [useMouseLook](/docs/api/input/functions/useMouseLook)
- [useScreenCenterLook](/docs/api/input/functions/useScreenCenterLook)
- [useMouse](/docs/api/input/functions/useMouse)
- [SpriteCursorConfig](/docs/api/core/interfaces/SpriteCursorConfig)
- [screenCenterLookTargets](/docs/api/input/functions/screenCenterLookTargets)
- [screenCenterLookDeltas](/docs/api/input/functions/screenCenterLookDeltas)
