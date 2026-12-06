# Tiled maps in Zylem stages

Import a Tiled JSON map into a `LevelDocument` and play it with `stage.playLevel(level)`. The first game is a side-view platformer on XY with solid floors, slopes, and jump-through ledges. The designer places entities, chooses behaviors, and overrides their options per object. Game code supplies the factories, behavior descriptors, controls, and camera.

## Proposed game API

```ts
import { createCamera, createStage, loadTiledLevel, Perspectives } from '@zylem/game-lib/core';
import { arena } from './arena.level'; // An existing 3D LevelDocument.

const foundry = await loadTiledLevel('/maps/foundry/map.tmj', { pixelsPerUnit: 16 });
const sideView = createStage(createCamera({ perspective: Perspectives.Fixed2D })).playLevel(foundry);
const arenaStage = createStage().playLevel(arena);
```

`loadTiledLevel` is the proposed async importer. It returns a serializable v2 `LevelDocument`. Both stages use `playLevel` to install or replace a level, `getEntityByName` to find a spawned actor or zone, and `closeLevel` to remove the level. The current stage wrapper already replays its document on reload. [Stage](../stage/stage.ts) · [LevelDocument](../../../../bridge/src/protocol.ts) · [Stage lifecycle tests](../../../tests/unit/stage/stage-play-level.spec.ts)

## What the designer authors

| In Tiled | In the running stage |
| --- | --- |
| A tile with the string property `collision = solid`, or a rectangle or convex polygon drawn in the tileset collision editor | A static surface. A triangle makes a slope. The same shapes can be placed as `Solid` objects on the map. |
| A tile or horizontal rectangle with `collision = oneWay` | A ledge the character jumps through from below and lands on from above. |
| A named `Spawn` point or `Zone` rectangle | A native spawn marker with its world-space pose, or a named sensor with the usual enter and exit callbacks. |
| A point or tile object of class `Entity`, named `high-hopper`, with `entityType = hopper` | An instance of the game's registered `hopper` factory. The tile object's anchor determines its placement and the factory supplies its visual. |

On `high-hopper`, the designer might set `health` to integer `3`, select `behavior.Platformer2DBehavior` with a boolean, and set `behavior.Platformer2DBehavior.jumpForce` to float `14`. The first property goes to the factory. The other two configure the registered behavior before spawn. A second hopper inherits the factory's jump force unless the designer overrides it. A boolean `false` can disable an inherited behavior for one instance. These property names are proposed Zylem conventions. [Tiled custom properties](https://doc.mapeditor.org/en/stable/manual/custom-properties/)

## Implementation order

1. **Extend the shared level format.** Add an optional `tilemap` to `@zylem/bridge` for atlas references, ordered cell layers, and collision shapes. Add an explicit catalog placement to `LevelDocument.entities` carrying the catalog ID, pose, factory properties, and behavior specs. Existing `spawn` and `zone` records retain their semantics. A native 3D document can use the new placement too. Keep runtime handles outside the document. Pin this with a Tiled fixture, a native v2 fixture, and a JSON round trip. The separate v1 `LevelBuffer` streamer has its own catalog replay contract. [Catalog streamer](stream-level-stage.ts)

2. **Import `.tmj` and `.tsj`.** Start with finite orthogonal maps, JSON tile arrays, atlas tilesets, and tile, object, and group layers. Support embedded and external tilesets. Resolve tilesets relative to the map, and images and file properties relative to the file that declares them. Read both JSON formats with `assetManager.loadJSON`. Decode empty cells, tileset boundaries (`firstgid`), and flip flags. Read object and tile classes from `type` or the Tiled 1.9 `class` spelling. Preserve typed properties and stable object IDs, including forward references. Report the filename and layer or object for unsupported encodings, shapes, or missing assets. [Asset manager](../core/asset-manager.ts) · [Tiled JSON format](https://doc.mapeditor.org/en/stable/reference/json-map-format/) · [Global tile IDs](https://doc.mapeditor.org/en/stable/reference/global-tile-ids/)

3. **Render the map and build solid collision.** Set the top-left corner at world origin. With `p` pixels per unit, pixel `(x, y)` lands at `(x / p, -y / p, 0)`. Default `p` to the map tile width. Apply flips, rotation, and inherited offsets consistently to art, anchors, and collision. Draw atlas quads in chunks with nearest filtering, accounting for atlas spacing and margins. Preserve layer order, visibility, opacity, and tint. Merge adjacent full solid tiles into boxes and extrude slope polygons along Z into static convex hulls. Group those colliders by chunk. Hidden collision guides still contribute geometry. [Tiled layers](https://doc.mapeditor.org/en/stable/manual/layers/) · [Tileset alignment and collision](https://doc.mapeditor.org/en/stable/manual/editing-tilesets/)

4. **Prove jump-through physics in the runtime.** Prototype a horizontal ledge directly in the 2D platformer simulation. Carry a one-way flag per collider through `@zylem/behaviors` and the Rust/WASM binding. In `simulation/packages/runtime`, the current `step_platformers_2d` sweep filters out the character itself and sensors. Extend its query per character so a rising character passes through, while a character descending or resting with its feet at or above the ledge can use its top face. Use the controller's contact tolerance at the boundary. Test two characters approaching the same ledge from opposite sides in one tick. This work can start alongside the importer and is a release dependency for the showcase. [Rapier character-controller filtering](https://rapier.rs/docs/user_guides/rust/character_controller/#filtering)

5. **Spawn gameplay objects the same way in both dimensions.** Games register factories and descriptors at startup with `registerEntityType` and `registerSwatchSource`. Resolve placements with `getEntityType` and `getSwatchSource('behavior', id)`. Merge factory defaults, tile defaults, then the object's overrides into fresh values per instance, preserving omitted behavior options. Set the authored name and pose and apply the selected descriptors with `entity.use` before `ZylemStage.spawnEntity`. Report unknown IDs with the object name and map location. Provide a Tiled project example and document the **Resolve object types and properties** export setting for project-defined defaults. [Entity and behavior catalogs](../../api/catalog.ts) · [Behavior slots](../entities/behavior-slots.ts) · [Tiled export settings](https://doc.mapeditor.org/en/stable/manual/preferences/#export-options)

6. **Make level readiness and ownership explicit.** `LevelSession` currently starts zone spawning in the background during synchronous setup. Mount the level during the stage's async load, once its scene and world exist, and reuse that mount from the debug delegate. Finish atlas loading and register level actors and sensors before public `onSetup` callbacks. Preserve immediate native brush collision on a running stage. For live replacements, expose `await stage.playLevel(next).whenLevelReady()` to wait for asynchronous factories and assets. Cancel superseded requests, reject failed loads, and release partial resources. Track ownership per play so close, reload, and destroy release its geometry, materials, colliders, and actors. The asset manager owns shared textures and the stage owns its ordinary entities. [Runtime stage](../stage/zylem-stage.ts) · [Level session](level-session.ts)

## Acceptance

- A `zylem/showcase` platformer loads an exported map with a tileset and atlas in different directories. Its player starts at a named marker, walks up a mirrored slope, jumps through a ledge, lands on it, and triggers a checkpoint once on entry.
- Two instances of the same hopper use different jump forces from Tiled. A second registered behavior can be enabled on just one. The same catalog placement in a native 3D level receives the same typed properties and behavior options.
- Fixtures verify all eight orthogonal flip combinations, non-square tiles, group offsets, atlas boundaries, and multiple tilesets. A large single-atlas tile layer produces chunk meshes and merged collision. Entity counts reflect authored gameplay objects.
- Exercise play before setup, live 2D → 3D → 2D replacement, close during a delayed factory, missing assets, and stage reload. Check for duplicate entities, stale bodies or navigation, and retained resources. Run existing native brush, terrain, navigation, and v1 streaming tests alongside these cases.
- Publish a game-library guide with the Tiled export settings, the map/tileset/image directory layout, object conventions, and the two stage examples above.
