# GPU behavior compute

Open **Performance → GPU Behavior Compute** at `/demos/gpu-behavior-compute` in the showcase. It draws 10,000 ships with `createSpriteBatch` from `@zylem/game-lib/entity`. The simulation’s WGSL kernel advances position, velocity and rotation in the same buffer the sprites read. Scroll over the game to zoom at the pointer. The exhibit requires WebGPU. [Showcase source](../../showcase/src/demos/gpu-behavior-compute/gpu-behavior-compute.ts) · [Ship artwork](https://assets.zylem.cloud/demos/general/images/zylem-ship.1df8082a.png)

To run the showcase locally, use the Node version in `.nvmrc` and run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm build:lib
pnpm showcase:dev
```

## Headless benchmark

The standalone benchmark compares the scalar Rust/WASM reference and the WebGPU kernel at 1,000, 10,000 and 100,000 instances. Both paths draw the same untextured sprite batch. Each run warms up for 30 frames, measures 120 synchronized frames at a fixed 1/60 s simulation step and checks the rendered output. GPU state is read back after timing and compared with the scalar reference.

After building game-lib, run the benchmark on a machine with an adapter supported by the `webgpu` Node binding.

```sh
pnpm --filter @zylem/gpu-behavior-experiment benchmark
```

An optional first argument selects a different WASM file. The benchmark and showcase both use `motion.ts` to bind the simulation to game-lib’s sprite batch API.

## Simulation artifact

`simulation.wasm` was built with Rust 1.94.0 from the [simulation experiment at revision 1565e38](https://github.com/zylem-game-lib/simulation/tree/1565e383d4db8dec8b499ca34ac842f6b729089d/packages/runtime/experiments/gpu-behaviors). Its SHA-256 is `95230fefb2afddcfc85c8e56bd4ebced8204f24aae1aa524e12a886691f248f7`.

To reproduce it, check out that revision in `simulation`, install the `wasm32-unknown-unknown` Rust target and run the commands below. Copy `zylem_gpu_behavior_experiment.wasm` from the crate’s `target/wasm32-unknown-unknown/release/` directory to `experiments/gpu-behaviors/simulation.wasm` in this repository.

```sh
cargo test --manifest-path packages/runtime/experiments/gpu-behaviors/Cargo.toml
cargo build --release --target wasm32-unknown-unknown --manifest-path packages/runtime/experiments/gpu-behaviors/Cargo.toml
```
