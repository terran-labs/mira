import { describe, expect, it, vi } from 'vitest'
import { installShaderModuleCache } from '../../src/core/shaderModuleCache'

function makeFakeRenderer() {
  const created: Array<{ code: string; label?: string }> = []
  const device = {
    createShaderModule: vi.fn((desc: { code?: string; label?: string }) => {
      const mod = { id: created.length + 1, label: desc.label }
      created.push({ code: desc.code ?? '', label: desc.label })
      return mod
    }),
  }
  const map = new WeakMap<object, { module?: { module: unknown; entryPoint: string } }>()
  const backend = {
    isWebGPUBackend: true,
    device,
    get(key: object) {
      let entry = map.get(key)
      if (!entry) { entry = {}; map.set(key, entry) }
      return entry
    },
    createProgram(program: { code: string; stage: string; name: string }) {
      const entry = this.get(program)
      entry.module = {
        module: this.device.createShaderModule({ code: program.code, label: `${program.stage}_${program.name}` }),
        entryPoint: 'main',
      }
    },
  }
  return { renderer: { backend } as never, backend, device, created }
}

describe('installShaderModuleCache', () => {
  it('reuses the GPUShaderModule when two programs emit identical WGSL on the same device', () => {
    const { renderer, backend, device } = makeFakeRenderer()
    installShaderModuleCache(renderer)

    const p1 = { code: '@fragment fn main() {}', stage: 'fragment', name: 'sky' }
    const p2 = { code: '@fragment fn main() {}', stage: 'fragment', name: 'sky-capture' }
    const p3 = { code: '@fragment fn main() { /* other */ }', stage: 'fragment', name: 'water' }

    backend.createProgram(p1)
    backend.createProgram(p2)
    backend.createProgram(p3)

    expect(device.createShaderModule).toHaveBeenCalledTimes(2)
    expect(backend.get(p2).module?.module).toBe(backend.get(p1).module?.module)
    expect(backend.get(p3).module?.module).not.toBe(backend.get(p1).module?.module)
  })

  it('isolates cached modules per GPUDevice after a device replacement', () => {
    const { renderer, backend, device } = makeFakeRenderer()
    installShaderModuleCache(renderer)

    const p1 = { code: '@vertex fn main() {}', stage: 'vertex', name: 'quad' }
    backend.createProgram(p1)
    const firstMod = backend.get(p1).module?.module

    const device2 = {
      createShaderModule: vi.fn(() => ({ id: 99 })),
    }
    backend.device = device2 as never
    const p2 = { code: '@vertex fn main() {}', stage: 'vertex', name: 'quad2' }
    backend.createProgram(p2)

    expect(device.createShaderModule).toHaveBeenCalledTimes(1)
    expect(device2.createShaderModule).toHaveBeenCalledTimes(1)
    expect(backend.get(p2).module?.module).not.toBe(firstMod)
  })

  it('deduplicates alpha-equivalent WGSL with shifted auto-generated indices while rejecting ABI layout differences', () => {
    const { renderer, backend, device } = makeFakeRenderer()
    installShaderModuleCache(renderer)

    const a = `
      @binding(1) @group(1) var nodeUniform51_sampler : sampler;
      @binding(2) @group(1) var nodeUniform51 : texture_2d<f32>;
      struct nodeUniform63Struct { value : array<vec4<f32>, 12> };
      @binding(1) @group(0) var<uniform> nodeUniform63 : nodeUniform63Struct;
      struct objectStruct { nodeUniform1 : vec4<f32>, nodeUniform8 : f32 };
      fn fn98(x : f32) -> f32 { let nodeConst4 = x + 1.0; return nodeConst4; }
      @fragment fn main(@location(0) nodeVarying11 : vec4<f32>) -> @location(0) vec4<f32> {
        var nodeVar72 = fn98(object.nodeUniform8);
        return vec4<f32>(nodeVar72, nodeVarying11.x, 0.0, 1.0);
      }`
    const b = `
      @binding(1) @group(1) var nodeUniform49_sampler : sampler;
      @binding(2) @group(1) var nodeUniform49 : texture_2d<f32>;
      struct nodeUniform61Struct { value : array<vec4<f32>, 12> };
      @binding(1) @group(0) var<uniform> nodeUniform61 : nodeUniform61Struct;
      struct objectStruct { nodeUniform2 : vec4<f32>, nodeUniform9 : f32 };
      fn fn77(x : f32) -> f32 { let nodeConst1 = x + 1.0; return nodeConst1; }
      @fragment fn main(@location(0) nodeVarying3 : vec4<f32>) -> @location(0) vec4<f32> {
        var nodeVar10 = fn77(object.nodeUniform9);
        return vec4<f32>(nodeVar10, nodeVarying3.x, 0.0, 1.0);
      }`
    // Different struct field order/types (ABI mismatch: f32 before vec4<f32>) MUST NOT share module!
    const abiDiff = b.replace(
      'struct objectStruct { nodeUniform2 : vec4<f32>, nodeUniform9 : f32 };',
      'struct objectStruct { nodeUniform9 : f32, nodeUniform2 : vec4<f32> };',
    )

    const pA = { code: a, stage: 'fragment', name: 'kelp' }
    const pB = { code: b, stage: 'fragment', name: 'seaweed' }
    const pC = { code: abiDiff, stage: 'fragment', name: 'abi-diff' }

    backend.createProgram(pA)
    backend.createProgram(pB)
    backend.createProgram(pC)

    expect(device.createShaderModule).toHaveBeenCalledTimes(2)
    expect(backend.get(pB).module?.module).toBe(backend.get(pA).module?.module)
    expect(backend.get(pC).module?.module).not.toBe(backend.get(pA).module?.module)
  })

  it('scopes nodeConst renaming per fn body so local index collisions between helpers and main still deduplicate', () => {
    const { renderer, backend, device } = makeFakeRenderer()
    installShaderModuleCache(renderer)

    const a = `
      fn fn10(x : f32) -> f32 { let nodeConst2 = x + 1.0; return nodeConst2; }
      @fragment fn main() -> @location(0) vec4<f32> {
        let nodeConst2 = fn10(0.5);
        return vec4<f32>(nodeConst2, 0.0, 0.0, 1.0);
      }`
    const b = `
      fn fn10(x : f32) -> f32 { let nodeConst2 = x + 1.0; return nodeConst2; }
      @fragment fn main() -> @location(0) vec4<f32> {
        let nodeConst3 = fn10(0.5);
        return vec4<f32>(nodeConst3, 0.0, 0.0, 1.0);
      }`
    backend.createProgram({ code: a, stage: 'fragment', name: 'plume' })
    backend.createProgram({ code: b, stage: 'fragment', name: 'kelp' })
    expect(device.createShaderModule).toHaveBeenCalledTimes(1)
  })

  it('canonicalizes reordered top-level helper fnN declarations while preserving distinct semantics', () => {
    const { renderer, backend, device } = makeFakeRenderer()
    installShaderModuleCache(renderer)

    const a = `
struct objectStruct { nodeUniform0 : f32 };
fn fn36 ( x : u32, k : i32 ) -> u32 { return ( x << u32( k ) ); }
fn fn23 ( x : f32 ) -> i32 { return i32( floor( x ) ); }
fn fn40 ( x : f32 ) -> f32 { let a = fn23( x ); let b = fn36( u32( a ), 3 ); return f32( b ); }
@fragment fn main() -> @location(0) vec4<f32> {
  return vec4<f32>(fn40(object.nodeUniform0), 0.0, 0.0, 1.0);
}`
    const b = `
struct objectStruct { nodeUniform5 : f32 };
fn fn12 ( x : f32 ) -> i32 { return i32( floor( x ) ); }
fn fn88 ( x : f32 ) -> f32 { let a = fn12( x ); let b = fn77( u32( a ), 3 ); return f32( b ); }
fn fn77 ( x : u32, k : i32 ) -> u32 { return ( x << u32( k ) ); }
@fragment fn main() -> @location(0) vec4<f32> {
  return vec4<f32>(fn88(object.nodeUniform5), 0.0, 0.0, 1.0);
}`
    const diff = b.replace('u32( a ), 3', 'u32( a ), 4')

    const pA = { code: a, stage: 'fragment', name: 'gear scorch' }
    const pB = { code: b, stage: 'fragment', name: 'gear scorch beyond water' }
    const pC = { code: diff, stage: 'fragment', name: 'different shift' }

    backend.createProgram(pA)
    backend.createProgram(pB)
    backend.createProgram(pC)

    expect(device.createShaderModule).toHaveBeenCalledTimes(2)
    expect(backend.get(pB).module?.module).toBe(backend.get(pA).module?.module)
    expect(backend.get(pC).module?.module).not.toBe(backend.get(pA).module?.module)
  })

  it('evicts cached modules and bypasses reuse after device.lost resolves, and preserves non-main entry points', async () => {
    let resolveLost!: (info: { reason: string }) => void
    const lost = new Promise<{ reason: string }>(resolve => { resolveLost = resolve })
    let count = 0
    const device = {
      lost,
      createShaderModule: vi.fn((desc: { code?: string }) => ({ id: ++count, code: desc.code })),
    }
    const map = new WeakMap<object, { module?: { module: unknown; entryPoint: string } }>()
    const backend = {
      isWebGPUBackend: true,
      device,
      get(key: object) {
        let entry = map.get(key)
        if (!entry) { entry = {}; map.set(key, entry) }
        return entry
      },
      createProgram(program: { code: string; stage: string; name: string }) {
        this.get(program).module = {
          module: this.device.createShaderModule({ code: program.code }),
          entryPoint: program.name === 'compute-custom' ? 'cs_main' : 'main',
        }
      },
    }
    installShaderModuleCache({ backend } as never)

    const p1 = { code: '@compute @workgroup_size(1) fn cs_main() {}', stage: 'compute', name: 'compute-custom' }
    const p2 = { code: '@compute @workgroup_size(1) fn cs_main() {}', stage: 'compute', name: 'compute-custom-2' }
    backend.createProgram(p1)
    backend.createProgram(p2)
    expect(device.createShaderModule).toHaveBeenCalledTimes(1)
    expect(backend.get(p2).module?.entryPoint).toBe('cs_main')

    resolveLost({ reason: 'destroyed' })
    await Promise.resolve()
    await Promise.resolve()

    const p3 = { code: '@compute @workgroup_size(1) fn cs_main() {}', stage: 'compute', name: 'compute-after-loss' }
    backend.createProgram(p3)
    expect(device.createShaderModule).toHaveBeenCalledTimes(2)
    expect(backend.get(p3).module?.module).not.toBe(backend.get(p1).module?.module)
  })
})
