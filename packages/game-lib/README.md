# Zylem Game Library

A powerful and easy-to-use framework for creating simple 3D digital interactive applications using TypeScript.

**Why Zylem?**

I wanted to build something easy to jump into and deploy while still only writing code (no complex game IDEs).

**Who should use Zylem?**

This library is intended for hobbyist developers who want to play with 3D web technologies to build a game.

**What does Zylem do?**

The goal is to give you tools to build simple 3D games. It's basically comprised of:

- Rendering via ThreeJS with some capability to handle postprocessing built-in. [ThreeJS](https://threejs.org/)
- Collision handling, triggers, and rigid body physics simulated in WebAssembly (Rapier compiled to WASM via [@zylem/runtime](https://www.npmjs.com/package/@zylem/runtime), driven through [@zylem/behaviors](https://www.npmjs.com/package/@zylem/behaviors))
- Game state management with Valtio [Valtio](https://valtio.dev/)
- Simplified input handling (gamepad, keyboard, mouse)

**Architecture layers**

Zylem is split into three packages, each a strict layer over the one below:

| Layer | Package | Owns |
| --- | --- | --- |
| Game framework | `@zylem/game-lib` | Three.js rendering, input, assets, stages, game state |
| Simulation | `@zylem/behaviors` | `createSimulation()`, entity registry, behavior FSMs, event translation, runtime ownership |
| Runtime | `@zylem/runtime` | WASM module: ECS + Rapier physics, slot-indexed input/render/snapshot/event buffers |

Each frame, game-lib forwards behavior inputs into the simulation, calls `simulation.update(delta)` (fixed-timestep physics inside WASM), then syncs interpolated render poses onto Three.js objects. Disposal follows the same chain: `Game.dispose()` → `Simulation.dispose()` → WASM stage destroy.

Games normally never touch the runtime directly; for debug tooling there is an escape hatch: `game.experimental.getRuntime()` returns the underlying `Simulation`.

> Note: This project is still in alpha. There are unfinished features and some APIs that may change.

**Docs:** [https://zylem-game-lib.github.io/zylem/](https://zylem-game-lib.github.io/zylem/)

## Installation

```bash
npm install @zylem/game-lib
```

## Getting started with a basic game

[Basic example](https://github.com/zylem-game-lib/zylem-basic)

```typescript
/**
 * @author: Tim Cool
 *
 * @description: basic ball movement
 * the ball can be controlled with the arrow keys or gamepad
 * the ball cannot go outside the boundaries
 */
import { createGame } from '@zylem/game-lib/core';
import { createSphere } from '@zylem/game-lib/entity';
import { WorldBoundary2DBehavior } from '@zylem/game-lib/behavior';

// Creates a sphere (movement capabilities are built-in)
const ball = createSphere();

// attach boundary behavior
ball.use(WorldBoundary2DBehavior, {
  boundaries: { top: 3, bottom: -3, left: -6, right: 6 },
});

// when the ball is updated, move it based on the inputs
ball.onUpdate(({ me, inputs, delta }) => {
  // get the horizontal and vertical inputs from player one's controller
  const { Horizontal, Vertical } = inputs.p1.axes;
  // set the speed of the ball based on the delta time for smoother movement
  const speed = 600 * delta;
  // move the ball based on the inputs and the speed
  me.moveXY(Horizontal.value * speed, -Vertical.value * speed);
});

// start the game with the ball
createGame(ball).start();
```

## Listening for stage changes

Subscribe before `start()` to receive the initial stage. Each successful navigation or reset sends one `StageLoadedEvent` to that game's listeners. A later subscription receives future loads only. Use `game.getCurrentStage()` to read the current selection immediately.

```ts
import { createGame, createStage, type StageLoadedEvent } from '@zylem/game-lib/core';

const game = createGame(createStage({ name: 'Title' }), createStage({ name: 'Harbor' }));
const unsubscribe = game.onStageLoaded(({ stage, stageId, stageIndex }: StageLoadedEvent) => {
  console.log(stage.name, stageIndex, stageId);
});
await game.start();
await game.nextStage();
unsubscribe();
```

`stageIndex` is the zero-based registration index, or `-1` for a stage outside the registered list. `stageId` changes on every load. Use `stage.authoredUuid` to identify a stage across sessions when its source specifies a UUID.

Failed or canceled transitions send no notification. Disposing the game removes all listeners. For loading progress use `game.onLoading()`. For screenshots, wait for a rendered frame with `game.experimental.onStageFrameReady()`.

## Drawing layers and scrolling backgrounds

Use a canvas layer when the game needs a custom drawing. Its pixel resolution is independent
of its size in the world. A parallax layer copies its image crop once and scrolls it with the
current 2D camera. The stage manages both layers and releases their textures on unload.
Neither layer creates a physics body.

This example uses an atlas with a 256 × 64 mountain strip and a row of 16 × 16 ground tiles,
plus a four-column sprite sheet with 24 × 24 frames.

```ts
import { createCamera, createStage, Perspectives } from '@zylem/game-lib/core';
import { createCanvasLayer, createParallaxLayer, createSprite } from '@zylem/game-lib/entity';
import { loadImage, type GraphicsItem } from '@zylem/game-lib/graphics';

const [landscape, gems] = await Promise.all([loadImage('/landscape.png'), loadImage('/gems.png')]);
const camera = createCamera({ perspective: Perspectives.Fixed2D, position: [160, 90, 12], zoom: 180 });
const stage = createStage({ defaultLighting: false }, camera);
const mountains = createParallaxLayer({
  image: landscape, source: [0, 0, 256, 64], x: 0, y: 110, z: -2,
  tileWidth: 512, tileHeight: 128, repeatX: 'mirror', factor: [0.35, 1],
  pixelArt: true, pixelSnap: true, renderOrder: -2,
});
const ground = createCanvasLayer({
  width: 320, height: 32, position: [160, 16, -1], pixelArt: true, renderOrder: -1,
});
const tiles: readonly GraphicsItem[] = [
  {
    type: 'repeat', image: landscape,
    source: [0, 64, 16, 16], x: 0, y: 16, width: 320, height: 16,
  },
  { type: 'frame', image: gems, frame: 2, columns: 4, width: 24, height: 24, x: 160, y: 12 },
];
ground.onSetup(() => ground.setContent(tiles));
const hero = createSprite({
  images: [{ name: 'hero', file: '/hero.png' }], position: [80, 32, 0],
  size: [32, 32, 1], renderOrder: 1, depthWrite: false,
});
stage.add(mountains, ground, hero);
```

The parallax origin is the tile's top left in world coordinates, with Y increasing upward.
Each factor controls apparent scrolling relative to the viewport's top left. Use 0 to follow
the screen, 1 for normal world movement, or a fraction to suggest distance. Use `repeatX` and
`repeatY` to choose `'none'`, `'repeat'`, or `'mirror'` independently. A single horizontal strip
is the default. Pixel snapping assumes one world unit per logical pixel.

Canvas layers use raster pixels with Y increasing downwards. `setContent(items)` clears the whole
layer, draws the items in order and requests one texture update. An empty list clears the layer.
Items use the top left as their anchor, except frames and ellipses use their centre, polygons
use their vertices, and text uses its baseline. Use `{ originX, originY }` as the second argument
to offset all items after clearing. For example, `{ originY: 20 }` draws Y = −20 at the top edge.

Use `image` for a full image or an atlas crop, `repeat` for tiling and `frame` for a sprite sheet.
Each accepts a decoded image, such as the result of `loadImage`. Rectangles, ellipses and polygons
support outlines and solid or linear gradient fills. All items support `opacity` from 0 to 1.
Measure a label using the same CSS font as its text item.

```ts
const hud = createCanvasLayer({ width: 320, height: 180, stickToViewport: true, renderOrder: 10 });
const font = '14px monospace';
function showScore(score: number) {
  const text = String(score);
  const width = Math.ceil(hud.measureText(text, font)) + 16;
  hud.setContent([
    {
      type: 'rect', x: 8, y: 8, width, height: 24, radius: 4,
      fill: { from: [0, 8], to: [0, 32], stops: [[0, '#264476'], [1, '#111835']] },
    },
    { type: 'text', text, font, x: 16, y: 25, fill: '#ffffff' },
  ]);
}
stage.add(hud.onSetup(() => showScore(0)));
```

For a small static icon or particle mask, `graphicsToDataURL({ width, height, pixelArt: true }, items)`
from `@zylem/game-lib/graphics` returns a PNG data URL suitable for an image or texture. Generate it
once while loading the assets. Animated layers can update in place with `setContent`.

For custom painting, `draw(ctx => ...)` preserves existing pixels and restores the context state.
The `drawRepeatedImage` and `drawSpriteFrame` helpers accept the same options as repeat and frame
items. Use `resize(width, height)` to change the raster and `setBounds(centerX,
centerY, width, height, z)` to place it in the world. For a full-screen overlay, set
`stickToViewport: true`. Toggle a layer with `setVisible(false)` and use `hero.setRenderOrder(3)`
to move the sprite's drawing ahead of lower orders within a render group.

## In-game fonts

Use a shared font for HUD labels or world-space text. Each face loads on first use.

```ts
import { createText } from '@zylem/game-lib/entity';
import { createFont, orbitFonts } from '@zylem/game-lib/fonts';

const scoreFont = createFont({ family: 'My Score', src: '/fonts/score.woff2' });
const score = createText({
  text: 'Score 0',
  font: scoreFont,
  fontFamily: 'monospace',
  fontSize: 16,
  screenAnchor: 'top-right',
  screenPosition: [-16, 16],
});
const title = createText({
  text: 'Ready',
  font: orbitFonts.displayColor,
  fontSize: 32,
  screenAnchor: 'center',
  screenPosition: [0, 0],
});
```

Add the labels to a stage like any other entity. While a font loads, `createText` uses the
`fontFamily` stack. It redraws the latest text when the face is ready and keeps the fallback
if loading fails. To avoid the initial fallback, call `await scoreFont.load()` before starting
the game. This promise rejects on failure and a later call retries the load.

Use `score.updateText('Score 100')` to change the value, `score.updateFont(orbitFonts.text)`
to change faces, and `score.updateFont()` to return to the CSS stack. A custom face accepts
a URL or URL string in `src`, an optional numeric `weight`, and a `style` of `normal`,
`italic`, or `oblique`. Use a distinct family name for each design.

| Preset | Display face | Text face |
| --- | --- | --- |
| `orbitFonts` | Zylem Orbit | Zylem Comet |
| `foundryFonts` | Zylem Foundry | Zylem Gauge (monospaced) |
| `breezeFonts` (also `desktopFonts`) | Zylem Breeze | Zylem Pop |

Each preset provides `display` and `text` for tinting with `fontColor`, plus `displayColor`
and `textColor` for browsers that support embedded color palettes. Start with 32 px for
headings and 16 px for labels.

## Scalable UI panels

Use `imageSlice` to keep a window's corners intact when resizing a rectangle. The four
insets are source pixels in left, top, right, bottom order. Set `pixelArt` for nearest
sampling and sRGB colors. Omit `imageSlice` to stretch the whole image.

```ts
import { createRect } from '@zylem/game-lib/entity';

const panel = createRect({
  image: '/window.png', imageSlice: [13, 13, 13, 13], pixelArt: true,
  width: 196, height: 48, fillColor: null, screenAnchor: 'top-center',
  screenPosition: [0, 10],
});
```

## Cameras

Use a fixed 2D, first-person, second-person, third-person, isometric, or top-down camera. Add the subject first and the observer second for a second-person view. The first-person perspective exposes `look(yaw, pitch)` for player-controlled aim.

```ts
import { createCamera, createPlatformFollow, createScreenShake, Perspectives } from '@zylem/game-lib/core';

const camera = createCamera({ perspective: Perspectives.ThirdPerson });
camera.useBehavior('follow', createPlatformFollow());
camera.addAction(createScreenShake({ duration: 0.35, amplitude: 0.3 }));

camera.addWaypoints(
  { position: [4, 5, 10], lookAt: [0, 1, 0], duration: 1 },
  { position: [-4, 5, 10], lookAt: [0, 1, 0], duration: 1.5 },
);
```

Waypoint durations are in seconds. The camera holds the final pose until you call `clearWaypoints()` or switch perspectives. Use `unuseBehavior(key)` to remove a keyed behavior.

Camera effects compose TSL nodes through the WebGPU render pipeline. A pass can be an existing Zylem shader effect or a configurable pass with `options` and `apply`.

```ts
import { luminance, mix, vec3, vec4 } from 'three/tsl';

camera.addEffect('monochrome', {
  options: { amount: 0.4 },
  apply(input, _context, { amount }) {
    const color = vec4(input);
    return vec4(mix(color.rgb, vec3(luminance(color.rgb)), amount), color.a);
  },
});
camera.updateEffect('monochrome', { amount: 0.8 });
camera.removeEffect('monochrome');
```

The Camera section in Zylem Showcase includes an exhibit for each perspective.

## Ambient occlusion

Stages can select SSAO, GTAO, or the CORTAO TSL port through `ambientOcclusion`. It is off by default. See [configuration, examples, and port limitations](https://zylem-game-lib.github.io/zylem/docs/rendering/ambient-occlusion).

## Documentation

Full guides, API reference, and architecture diagrams: [https://zylem-game-lib.github.io/zylem/](https://zylem-game-lib.github.io/zylem/).

## Development

This package is part of the Zylem monorepo. See the main repository README for development setup.

## Navigation

Bake level solids into Recast navigation meshes, author obstacle volumes and traversal links in the editor, and query routes through `stage.navigation`. See [Navigation meshes](https://zylem-game-lib.github.io/zylem/docs/game-and-stages/navigation-meshes) for the editor workflow, persistence, runtime API, worker packaging, and coordinated release requirements.
