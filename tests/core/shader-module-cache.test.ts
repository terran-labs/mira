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
})
