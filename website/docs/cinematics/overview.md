---
title: Cinematics overview
description: Cutscene definitions, playback, and editor preview
sidebar_position: 1
---

Use Director mode to arrange scenes, cameras, dialog, events, and audio on a timeline. It saves `.cutscene.json` files and exports TypeScript definitions that `@zylem/game-lib/cinematics` plays against a live stage.

```mermaid
flowchart LR
  definition[CutsceneDefinition]
  player[createCutscenePlayer]
  host[CutsceneHost]
  stage[Stage camera and hooks]
  definition --> player
  player --> host
  host --> stage
```

## Main pieces

| Piece | Role |
| --- | --- |
| `CutsceneDefinition` | Serializable timeline (scenes, cameras, dollies, tracks) |
| `createCutscenePlayer` | Playhead, camera poses, timed dialogs, events, and audio |
| [`createDialog`](./dialogs.md) | Open an interactive dialog independently of the cutscene clock |
| `createStageCutsceneHost` | Default host: stage camera, entities by name, songs (Tone), SFX (Howler), transitions |
| `CutsceneCameraBehavior` | Pipeline behavior that applies evaluated poses each frame |
| `CutscenePreviewController` | Bridge-driven preview inside `ZylemGame` for Director mode |
| `cutscene-math` | Scene/shot lookup, dolly paths, easing, `evaluateCutscene` |

## Camera kinds

- **static** — holds `pose` or interpolates keyframes
- **dolly** — moves along a `DollyPath` (Catmull–Rom) over the shot duration
- **follow** — tracks a named entity with optional offset and damping

Camera shots sit on a **camera** track; blends between shots can smooth position, look-at, and FOV.

## Event and audio tracks

**Event** items dispatch structured events (`emit`, `playAnimation`, `playSong`, `stopSong`, `setVariable`) through the host.

**Audio** items play a song reference or SFX URL with volume and loop flags. The stage host resolves songs via `resolveSong` in `StageCutsceneHostOptions`.

## Scene transitions

Each scene has a `transitionIn` (`cut`, `fade`, `wipe`, `radial`, `noise`, `cells`) with duration and easing. Register blend shaders once with `setCutsceneTransitionShaders` (for example from `@zylem/shaders`); otherwise non-`cut` transitions fall back to a crossfade.

## Where to go next

- [Cutscene definition](./cutscene-definition.md) — schema fields and tracks
- [Playing cutscenes](./playing-cutscenes.md) — `createCutscenePlayer` and hosts
- [Previewing in the editor](./previewing-in-editor.md) — bridge messages and `CutscenePreviewController`

## API reference

- [`CutsceneDefinition`](/docs/api/cinematics/type-aliases/CutsceneDefinition)
- [`createCutscenePlayer`](/docs/api/cinematics/functions/createCutscenePlayer)
- [`createStageCutsceneHost`](/docs/api/cinematics/functions/createStageCutsceneHost)
- [`CutscenePreviewController`](/docs/api/cinematics/classes/CutscenePreviewController)
