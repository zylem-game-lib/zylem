---
title: Sprites and text
description: Billboard sprites, sheets, animations, and canvas text
sidebar_position: 5
---

[createSprite](/docs/api/entity/functions/createSprite) renders textured billboards (single images, sprite sheets, or frame lists) with optional box colliders. [createText](/docs/api/entity/functions/createText) draws dynamic labels on a canvas-backed sprite, anchored to the camera viewport by default. Together they cover most 2D-style art and HUD strings without building custom UI meshes.

## Minimal example

`website/snippets/entities/sprites-and-text.ts`:

```typescript
import { createSprite, createText } from '@zylem/game-lib/entity';

const ship = createSprite({
  images: [{ name: 'ship', file: '/assets/sprites/ship.png' }],
  size: { x: 2, y: 2, z: 1 },
});

const scoreLabel = createText({
  name: 'score',
  text: 'Score: 0',
  stickToViewport: true,
  screenAnchor: 'top-left',
  screenPosition: { x: 16, y: 16 },
});

scoreLabel.onUpdate(({ me, globals }) => {
  const score = (globals.score as number | undefined) ?? 0;
  me.updateText(`Score: ${score}`);
});
```

## Sprites

Sprite options extend [GameEntityOptions](/docs/api/entity/type-aliases/GameEntityOptions):

| Field | Purpose |
| --- | --- |
| `images` | Named texture files ([SpriteImage](/docs/api/entity/type-aliases/SpriteImage)) |
| `sheet` | One texture divided into a grid ([SpriteSheet](/docs/api/entity/type-aliases/SpriteSheet)) |
| `animations` | Named frame sequences ([SpriteAnimation](/docs/api/entity/type-aliases/SpriteAnimation)) |
| `colorShader` | Transform the sampled RGB of every frame while preserving alpha |
| `size` | World-space billboard scale |
| `collisionSize` | Collider half-extents when different from visual size |

Prefer **sprite sheets** for characters: one texture, one draw call, UV windows shift per frame. Set `filter: 'nearest'` on the sheet for crisp pixel art.

Use [SPRITE_TYPE](/docs/api/entity/variables/SPRITE_TYPE) with `getEntityByName` on your stage handle for typed lookup ([Lookup and destroy](/docs/entities/lookup-and-destroy)).

## Recoloring sprites

Use [createPaletteSwap](/docs/api/graphics/functions/createPaletteSwap) to replace specific colors, or supply a [SpriteColorShader](/docs/api/graphics/type-aliases/SpriteColorShader) for a custom effect. Both work on single images, image lists and sprite sheets. You can change one sprite's colors without editing its texture or restarting its animation.

The example in `website/snippets/entities/sprite-colors.ts` draws a red potion and starts it with a green palette. With the default keyboard controls, press **Z** to swap the red and blue channels, **X** to restore the original red, and **A** to reapply green.

```typescript
import { createGame } from '@zylem/game-lib/core';
import { createSprite } from '@zylem/game-lib/entity';
import {
	createPaletteSwap,
	graphicsToDataURL,
	type SpriteColorShader,
} from '@zylem/game-lib/graphics';

const file = graphicsToDataURL({ width: 12, height: 12 }, [
	{ type: 'rect', x: 4, y: 1, width: 4, height: 2, fill: '#bbbbbb' },
	{ type: 'rect', x: 5, y: 3, width: 2, height: 2, fill: '#ef3848' },
	{ type: 'rect', x: 2, y: 5, width: 8, height: 6, fill: '#ef3848' },
	{ type: 'rect', x: 3, y: 6, width: 1, height: 2, fill: '#ffffff' },
]);

const green = createPaletteSwap({ '#ef3848': '#24bd74' });
const blue: SpriteColorShader = (rgb) => rgb.bgr;

const potion = createSprite({
	images: [{ name: 'potion', file, filter: 'nearest' }],
	size: [3, 3, 1],
	collision: { static: true },
	colorShader: green,
});

potion.onUpdate(({ inputs }) => {
	const { A, B, X } = inputs.p1.buttons;
	if (A.pressed) potion.setColorShader(blue);
	if (B.pressed) potion.setColorShader(null);
	if (X.pressed) potion.setColorShader(green);
});

createGame(potion).start();
```

Each call to [setColorShader](/docs/api/entity/classes/ZylemSprite#setcolorshader) replaces the previous effect. The blue shader receives the original red pixels. Pass `null` to remove the effect.

- **Exact colors** — Use six-digit sRGB hex strings (`#RRGGBB`) for both sides of each swap. All entries match the original pixel, so one replacement cannot trigger another. Unmatched colors keep their original values.
- **Filtering** — Set `filter: 'nearest'` on each image to avoid blending adjacent colors. Sheets use nearest filtering by default. Linear filtering can produce intermediate shades that miss an exact match.
- **Custom shaders** — A Three.js Shading Language (TSL) callback receives a linear RGB `Node<'vec3'>` and returns a `Node<'vec3'>`. Use node operations such as `rgb.bgr` or `rgb.mul(0.5)`. Zylem supplies the current frame and preserves its alpha.

## Text

Text entities default to **viewport-attached** sprites (`stickToViewport: true`):

- `text`, `fontFamily`, `fontSize`, `fontColor`, `backgroundColor`, `padding`
- `screenAnchor` — one of nine viewport points (`top-left` through `bottom-right`, see [Screen anchors](/docs/entities/ui-elements#screen-anchors)). The text aligns to it, so `top-right` text ends at that corner.
- `screenPosition` — with `screenAnchor`, a pixel offset from it (+y is down). Without one, the point the text centers on, in pixels or as 0–1 fractions of the viewport.
- `zDistance` — depth ordering among HUD layers

Call [updateText](/docs/api/entity/classes/ZylemText#updatetext) whenever the string changes; the entity redraws its canvas texture on the next update.

For world-space labels, set `stickToViewport: false` and position the entity like any other node.

## Variations

- Sprites support the same behavior attachments as 3D entities (boundaries, shooters, particle emitters).
- Combine sprites with [createEntityFactory](/docs/api/entity/functions/createEntityFactory) to spawn many identical enemies from one template.
- Text entities register internal cleanup to dispose canvas resources—avoid retaining DOM references outside the entity.

## Pitfalls

- **Animation names** must match `SpriteAnimation.name`; missing frames throw at runtime when the clip starts.
- **Hi-DPI** — text rerasterizes when content changes; updating every frame with long strings can cost more than a dedicated UI rect.
- **Collision** — default sprite colliders are boxes sized from `size` / `collisionSize`; rotate the entity for aiming, not for thin hitboxes without adjusting `collisionSize`.

## API reference

- [createSprite](/docs/api/entity/functions/createSprite) · [ZylemSprite](/docs/api/entity/classes/ZylemSprite) · [SPRITE_TYPE](/docs/api/entity/variables/SPRITE_TYPE)
- [createPaletteSwap](/docs/api/graphics/functions/createPaletteSwap) · [SpriteColorShader](/docs/api/graphics/type-aliases/SpriteColorShader) · [setColorShader](/docs/api/entity/classes/ZylemSprite#setcolorshader)
- [createText](/docs/api/entity/functions/createText) · [ZylemText](/docs/api/entity/classes/ZylemText) · [TEXT_TYPE](/docs/api/entity/variables/TEXT_TYPE)
- [SpriteSheet](/docs/api/entity/type-aliases/SpriteSheet) · [SpriteAnimation](/docs/api/entity/type-aliases/SpriteAnimation)
