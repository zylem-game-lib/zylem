# GPU behavior compute

Open **Performance → GPU Behavior Compute** in the Zylem showcase, or visit `/demos/gpu-behavior-compute`. To run the showcase locally, use the Node version in `.nvmrc` and run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build:lib
pnpm showcase:dev
```

The exhibit creates a game, a fixed 2D camera, a stage and a sprite entity with `@zylem/game-lib`. The fleet attaches `AgentMotionBehavior` through `entity.use()`. The stage ticks the behavior once per frame, and its renderer draws the whole fleet from one instance buffer. The individual agents share a sprite entity and have no individual physics bodies.

Both processors start from the same positions, velocities, accelerations and angles. **CPU** advances the scalar Rust simulation in WASM and uploads the new state. **GPU** calls the WASM entry point that dispatches the simulation’s WGSL kernel directly into the renderer’s storage buffer. The GPU path uses Three r187’s backend storage-attribute accessors. WebGL2 can draw the CPU path with instanced vertex attributes.

Choose 1 to 100,000 agents. Changing count or processor resets the simulation. **Pause** and **Resume** disable and enable the entity’s behavior. **Markers** and **Ship sprites** switch the rendering while preserving the state. Scroll to zoom at the pointer or use **Fit** to restore the field. `/demos/gpu-behavior-compute?view=ships` starts with 100 ships.

The exhibit bundles the ship texture so each PR preview can load it from its own origin. [Original Zylem ship artwork](https://assets.zylem.cloud/demos/general/images/zylem-ship.1df8082a.png)

## Headless benchmark

After building game-lib, run the benchmark from the repository root with a WebGPU adapter supported by the `webgpu` Node binding.

```sh
node packages/game-lib/tests/gpu-behavior-compute.mjs
```

The harness drives the same game-lib entity behavior and marker renderer at a fixed 1/60 s timestep for 1k, 10k and 100k agents. Each run warms up for 30 frames, then records 120 samples of synchronized compute, upload (CPU only) and draw latency. It checks the rendered output and compares the final GPU state to the scalar reference after timing. An optional first argument selects a different build of the experiment WASM.

## Simulation artifact

The showcase and benchmark both load `packages/game-lib/experiments/zylem_gpu_behavior_experiment.wasm`. The bundled artifact was built with Rust 1.94.0 from the [simulation experiment at revision 1565e38](https://github.com/zylem-game-lib/simulation/tree/1565e383d4db8dec8b499ca34ac842f6b729089d/packages/runtime/experiments/gpu-behaviors). Its SHA-256 is `95230fefb2afddcfc85c8e56bd4ebced8204f24aae1aa524e12a886691f248f7`.

To regenerate it, check out that revision in `simulation`, install the `wasm32-unknown-unknown` Rust target, and run the following there. Copy the resulting `zylem_gpu_behavior_experiment.wasm` from the crate’s `target/wasm32-unknown-unknown/release/` directory into `zylem/packages/game-lib/experiments/`.

```sh
cargo test --manifest-path packages/runtime/experiments/gpu-behaviors/Cargo.toml
cargo build --release --target wasm32-unknown-unknown --manifest-path packages/runtime/experiments/gpu-behaviors/Cargo.toml
```
