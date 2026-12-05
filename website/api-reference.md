# API reference

Game and Stage share the `@zylem/game-lib/core` import. To look up a specific package subpath, use the [index by import path](/docs/api/modules).

| Domain | What you can do | Start with |
| --- | --- | --- |
| [Game](/docs/api/domains/game) | Start or pause the loop, read player input, and share state across stages. | [`createGame`](/docs/api/core/functions/createGame) |
| [Stage](/docs/api/domains/stage) | Build a scene, frame it with a camera, and navigate a level. | [`createStage`](/docs/api/core/functions/createStage) |
| [Entity](/docs/api/domains/entity) | Create an object, attach a behavior, and run actions on it. | [`createBox`](/docs/api/entity/functions/createBox) |
| [Configuration](/docs/api/domains/configuration) | Set game and stage defaults, map controls, and validate saved data. | [`gameConfig`](/docs/api/core/functions/gameConfig) and [`stageConfig`](/docs/api/core/functions/stageConfig) |

The [Editor reference](/docs/api/domains/editor) covers embedding a running game, exchanging bridge messages, and inspecting entities.
