---
title: Tiled maps
---

Load a side-view Tiled map into a stage with `loadTiledLevel`. It returns the same v2 `LevelDocument` used for a native 3D level. Pass either document to `stage.playLevel(level)`, replace it with another play call, or remove its tiles, collision, and actors with `stage.closeLevel()`.

## Play a map

Create a finite orthogonal map, paint a floor with a tile whose string property `collision` is `solid`, and add a point of class `Spawn` named `entry` above it. Save the map as `.tmj` and choose CSV for the tile layer format so the saved JSON contains numeric arrays. Serve the map, tilesets, and atlas images together.

```ts
import { createCamera, createGame, createStage, loadTiledLevel, Perspectives } from '@zylem/game-lib/core';
import { createBox } from '@zylem/game-lib/entity';
import { Platformer2DBehavior, type Platformer2DEntity } from '@zylem/game-lib/behavior/action/platform';

export async function startPlatformer(mapUrl: string) {
	const level = await loadTiledLevel(mapUrl, { pixelsPerUnit: 16 });
	const start = level.entities.find(entry => entry.typeId === 'spawn' && entry.name === 'entry');
	if (!start?.pose.position) throw new Error('Place a Spawn point named entry in Tiled.');
	const position = start.pose.position;
	const camera = createCamera({
		perspective: Perspectives.Fixed2D, position: [position.x, position.y, 12], zoom: 12,
	});
	const stage = createStage(camera).playLevel(level);
	const player = createBox({ position, size: { x: 0.7, y: 1, z: 0.6 }, collision: { lockRotations: true } });
	player.use(Platformer2DBehavior, {});
	player.onUpdate(({ me, inputs }) => {
		const intent = (me as Partial<Platformer2DEntity>).$platformer2D;
		if (intent) {
			intent.moveX = inputs.p1.axes.Horizontal.value;
			intent.jump = inputs.p1.buttons.A.held > 0;
		}
	});
	stage.add(player);
	return createGame(stage).start();
}
```

A native 3D arena can use brush solids, terrain, and the same catalog entities. Pass its document directly to `playLevel`.

```ts
import { createStage, type LevelDocument } from '@zylem/game-lib/core';

export function createArenaStage(arena: LevelDocument) {
	return createStage().playLevel(arena);
}
```

## Tiles and gameplay objects

Use embedded atlas tilesets or external JSON `.tsj` tilesets. For example, `maps/foundry/map.tmj` can refer to `tiles/foundry.tsj`, which in turn refers to `../art/foundry.png`. Both paths are relative to the file that declares them. The top-left map corner is world origin. X increases to the right and Y increases upward. By default one tile width equals one world unit. [Tiled JSON format](https://doc.mapeditor.org/en/stable/reference/json-map-format/)

| Tiled authoring | Stage behavior |
| --- | --- |
| Tile string property `collision = solid` | Adjacent full cells merge into static platform colliders. |
| Rectangle or convex polygon in the tile collision editor, or map object of class `Solid` | The authored shape forms a wall or slope. Tile flips affect art and collision together. |
| Tile or horizontal rectangle with `collision = oneWay` | Actors using `Platformer2DBehavior` jump through from below and land on top. |
| Named point of class `Spawn` | Read its world-space pose from `level.entities`. Game code chooses what to spawn. |
| Named rectangle of class `Zone` | Find its sensor with `stage.getEntityByName(name, ZONE_TYPE)` and attach enter or exit callbacks. |
| Point or tile object of class `Entity` | Set the string property `entityType` to a registered factory ID. Its other custom properties configure that instance. |

Register factory and behavior IDs before playing the level. For example, a game can register a `hopper` and expose its platformer behavior to Tiled.

```ts
import { registerEntityType, registerSwatchSource } from '@zylem/game-lib/catalog';
import { createBox } from '@zylem/game-lib/entity';
import { Platformer2DBehavior } from '@zylem/game-lib/behavior/action/platform';

registerEntityType({
	id: 'hopper', label: 'Hopper', defaultProps: { height: 1 },
	create: ({ position, props }) => {
		const hopper = createBox({ position, size: { x: 1, y: Number(props.height), z: 1 } });
		hopper.use(Platformer2DBehavior, { jumpForce: 6 });
		return hopper;
	},
});
registerSwatchSource({ kind: 'behavior', id: 'Platformer2DBehavior', descriptor: Platformer2DBehavior });
```

On an `Entity` object, set `entityType` to `hopper`. Add a float named `behavior.Platformer2DBehavior.jumpForce` with value `10` to override this hopper's jump. A boolean named `behavior.Platformer2DBehavior` enables or disables it. Other options come from the factory and tile. A native 3D document can use the same factory by placing `{ id, name, typeId: 'catalog', pose, props, catalog: { typeId: 'hopper' } }` in `entities`.

## Loading and export details

The stage installs level actors, sensors, and tile images before its `onSetup` callback. To await a replacement on a running stage, use `await stage.playLevel(next).whenLevelReady()`. A superseded request rejects with `AbortError`. Asset or factory failures reject with the source context. Level teardown releases resources owned by that play. Jump-through ledges require matching builds of `@zylem/behaviors` and the `@zylem/runtime` WASM with one-way collider support.

Tile, object, and group layers support offsets. Visual layers inherit visibility, opacity, and tint. Collision guides remain active when hidden. Use standalone rectangles or convex polygons for solids. For class defaults defined only in a Tiled project, export with **Resolve object types and properties**. Use **Detach templates** for template instances. [Tiled export settings](https://doc.mapeditor.org/en/stable/manual/preferences/#export-options)

## API reference

- [loadTiledLevel](/docs/api/core/functions/loadTiledLevel)
- [createStage](/docs/api/core/functions/createStage)
- [LevelDocument](/docs/api/core/interfaces/LevelDocument)
