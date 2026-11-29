/** Experimental cross-repo benchmark. See gpu-behavior-compute.md. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { create, globals } from 'webgpu';
import * as THREE from 'three/webgpu';
import { storage, instanceIndex, positionLocal, vec3, sin, cos } from 'three/tsl';

const path = process.argv[2];
if (!path) throw new Error('Pass the simulation experiment WASM file as argument');
const bytes = await readFile(path);
Object.assign(globalThis, globals);
globalThis.self = { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
const gpu = create(process.env.GPU_BACKEND ? ['backend=' + process.env.GPU_BACKEND] : []);
Object.defineProperty(globalThis, 'navigator', { value: { gpu } });
const adapter = await gpu.requestAdapter();
assert.ok(adapter, 'WebGPU adapter required');
const device = await adapter.requestDevice();
const errors = [];
device.addEventListener('uncapturederror', e => errors.push(e.error.message));
const canvas = { width: 512, height: 512, style: {}, addEventListener() {}, removeEventListener() {}, setAttribute() {} };
const surface = device.createTexture({size:[512,512],format:'bgra8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC});
const context = { configure() {}, getCurrentTexture: () => surface };
const renderer = new THREE.WebGPURenderer({ device, canvas, context, antialias: false });
renderer.setSize(512,512,false);
await renderer.init();
const camera = new THREE.OrthographicCamera(0,100,100,0,0.1,100);
camera.position.z = 10;
const target = new THREE.RenderTarget(512,512);
renderer.setRenderTarget(target);

const counts = [1000,10000,100000];
const warmup = 30, samples = 120, dt = 1/60;
function metrics(values) {
  values.sort((a,b)=>a-b);
  return { medianMs: values[Math.floor(values.length/2)], p95Ms: values[Math.ceil(values.length*.95)-1] };
}

async function run(count, mode) {
  let pipeline, bindGroup, buffer;
  const params = device.createBuffer({ size:16, usage:GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const packed = new ArrayBuffer(16);
  const {instance} = await WebAssembly.instantiate(bytes, {gpu:{dispatch(dt,width,height,n) {
    const view = new DataView(packed);
    view.setFloat32(0,dt,true); view.setFloat32(4,width,true);
    view.setFloat32(8,height,true); view.setUint32(12,n,true);
    device.queue.writeBuffer(params,0,packed);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline); pass.setBindGroup(0,bindGroup);
    pass.dispatchWorkgroups(Math.ceil(n/64)); pass.end();
    device.queue.submit([encoder.finish()]);
  }}});
  const w = instance.exports;
  assert.equal(w.experiment_init(count),1);
  const state = () => new Float32Array(w.memory.buffer,w.experiment_state_ptr(),w.experiment_state_len());
  // Two vec4s per agent match the WGSL Agent's 32-byte stride.
  const attr = new THREE.StorageBufferAttribute(state().slice(),4);
  const data = storage(attr,'vec4',count*2).toReadOnly();
  const p = data.element(instanceIndex.mul(2));
  const a = data.element(instanceIndex.mul(2).add(1)).z;
  const material = new THREE.MeshBasicNodeMaterial({color:0x80c8ff});
  material.positionNode = vec3(
    positionLocal.x.mul(cos(a)).sub(positionLocal.y.mul(sin(a))).add(p.x),
    positionLocal.x.mul(sin(a)).add(positionLocal.y.mul(cos(a))).add(p.y),
    positionLocal.z
  );
  const geometry = new THREE.PlaneGeometry(.55,.20);
  const mesh = new THREE.InstancedMesh(geometry,material,count);
  mesh.frustumCulled=false;
  const scene = new THREE.Scene(); scene.add(mesh);
  const draw = () => { renderer._nodes.nodeFrame.update(); renderer.render(scene,camera); };
  try {
    draw();
    await device.queue.onSubmittedWorkDone();
    // Experimental backend adapter: deliberately isolated, not a public game-lib API.
    buffer = renderer.backend.get(attr).buffer;
    assert.ok(buffer, 'Three backend did not allocate the shared storage buffer');
    assert.ok(buffer.usage & GPUBufferUsage.STORAGE);
    assert.ok(buffer.usage & GPUBufferUsage.COPY_DST);
    assert.ok(buffer.usage & GPUBufferUsage.COPY_SRC);
    if(mode==='gpu') {
      const shader = new TextDecoder().decode(new Uint8Array(w.memory.buffer,w.experiment_shader_ptr(),w.experiment_shader_len()));
      const module = device.createShaderModule({code:shader});
      const info = await module.getCompilationInfo();
      assert.ok(!info.messages.some(m=>m.type==='error'),JSON.stringify(info.messages));
      pipeline = await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
      bindGroup = device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:{buffer}}, {binding:1,resource:{buffer:params}}
      ]});
    }
    const timings = [];
    for(let frame=0;frame<warmup+samples;frame++){
      const start=performance.now();
      if(mode==='gpu') assert.equal(w.experiment_gpu_step(dt,100,100),1);
      else {
        assert.equal(w.experiment_cpu_step(dt,100,100),1);
        device.queue.writeBuffer(buffer,0,state());
      }
      draw();
      // Synchronized latency, not theoretical GPU throughput or CPU submission time.
      await device.queue.onSubmittedWorkDone();
      if(frame>=warmup) timings.push(performance.now()-start);
    }
    // Verify final state against the CPU reference outside timed frames.
    if(mode==='gpu'){
      for(let i=0;i<warmup+samples;i++) assert.equal(w.experiment_cpu_step(dt,100,100),1);
      const readback=device.createBuffer({size:count*32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      try {
        const encoder=device.createCommandEncoder();
        encoder.copyBufferToBuffer(buffer,0,readback,0,count*32);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const actual=new Float32Array(readback.getMappedRange());
        const expected=state();
        for(let i=0;i<actual.length;i++){
          let delta=Math.abs(actual[i]-expected[i]);
          if(i%8<2) delta=Math.min(delta,Math.abs(100-delta));
          assert.ok(Number.isFinite(actual[i])&&delta<.025,'CPU/GPU mismatch at '+i+': '+delta);
        }
        readback.unmap();
      }finally{readback.destroy();}
    }
    return {mode,count,...metrics(timings)};
  } finally {
    scene.remove(mesh); mesh.dispose(); geometry.dispose(); material.dispose(); attr.dispose(); params.destroy();
  }
}
try{
  const results=[];
  for(const count of counts) for(const mode of ['cpu','gpu']) results.push(await run(count,mode));
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({adapter:adapter.info,three:THREE.REVISION,warmup,samples,results},null,2));
} finally {target.dispose();renderer.dispose();surface.destroy();device.destroy();}
