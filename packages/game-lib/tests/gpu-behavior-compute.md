# GPU behavior compute experiment

Use matching `feat/gpu-behavior-compute` branches in zylem and simulation.
Build the isolated simulation experiment first (no npm publication required):

```sh
# From sibling simulation checkout:
cargo test --manifest-path packages/runtime/experiments/gpu-behaviors/Cargo.toml
cargo build --release --target wasm32-unknown-unknown --manifest-path packages/runtime/experiments/gpu-behaviors/Cargo.toml
# From zylem checkout:
pnpm install
cd packages/game-lib
node tests/gpu-behavior-compute.mjs ../../../simulation/packages/runtime/experiments/gpu-behaviors/target/wasm32-unknown-unknown/release/zylem_gpu_behavior_experiment.wasm
```

Requires a WebGPU adapter (hardware or software Vulkan). The script uses the
existing headless WebGPU test dependency. The benchmark compares the same
acceleration, movement, wrap and rotation sequence in scalar Rust/WASM and
a Rust-dispatched WGSL kernel at 1k/10k/100k instances. Both render with
Three.js. GPU mode computes directly into a Three-owned storage buffer;
CPU mode uploads updated WASM state every frame. The GPU is synchronized
each frame for comparable end-to-end latency. No readback occurs during
timed samples. Final state parity is checked separately, with wrap-aware
floating-point tolerance.

This is a draft spike, not a production stage integration or benchmark
result. The private Three backend accessor is version-sensitive and guarded
by assertions; if it fails, replace it with a supported buffer integration
before promoting the design. Neither an automatic device-loss fallback nor
a SIMD baseline is implemented yet. Existing games and Rapier are unchanged.
Next steps: verify on the target Three version and browser, add SIMD,
test unsupported GPU initialization and device loss, then add stage opt-in
and map compatible behavior descriptors into a batch.
