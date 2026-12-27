/** The parked trucks are made in pieces, with a turn for the page between them (#866). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Group, Mesh } from 'three/webgpu'
import { hurry, runBreathing } from '../../src/core/sliced'

/** Every mesh of a shape: its name, its material and every number of its geometry. */
function meshes(root: Group) {
  const out: { name: string; material: string; index: number[] | null; attributes: Record<string, number[]> }[] = []
  root.traverse(o => {
    const mesh = o as Mesh
    if (!mesh.isMesh) return
    const { geometry } = mesh, material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material
    out.push({
      name: `${mesh.parent?.name}/${mesh.name}`, material: material.name,
      index: geometry.index ? Array.from(geometry.index.array) : null,
      attributes: Object.fromEntries(Object.entries(geometry.attributes).map(([name, a]) => [name, Array.from(a.array)])),
    })
  })
  return out
}

const freshCyber = async () => { vi.resetModules(); return import('../../src/vehicles/cyber/stockBase') }

afterEach(() => { vi.restoreAllMocks() })

describe('trucks made in pieces (#866)', () => {
  it('makes the same Cyber in pieces as in one go, vertex for vertex', async () => {
    const [pieces] = await (await freshCyber()).loadCyberShape(0)
    const whole = (await freshCyber()).stockCyberBase()
    expect(whole).not.toBe(pieces)
    const a = meshes(pieces), b = meshes(whole)
    expect(a.length).toBeGreaterThan(8)
    expect(a.map(m => [m.name, m.material])).toEqual(b.map(m => [m.name, m.material]))
    // Compared as strings: a mismatch would otherwise print every vertex.
    a.forEach((m, i) => expect(JSON.stringify(m) === JSON.stringify(b[i]), m.name).toBe(true))
  }, 30_000)

  it('gives trucks that load at the same time one whole shape, even when one is wanted at once', async () => {
    const module = await freshCyber()
    const first = module.loadCyberShape(0), second = module.loadCyberShape(0)
    await new Promise(resolve => setTimeout(resolve, 0))
    const now = module.stockCyberBase(), parts = now.children.length
    expect((await first)[0]).toBe(now)
    expect((await second)[0]).toBe(now)
    expect(now.children).toHaveLength(parts)
    expect(new Set(now.children.map(child => child.name)).size).toBe(parts)
  }, 30_000)

  it('takes no further turns once the player waits for the truck', async () => {
    const turns = vi.spyOn(globalThis, 'MessageChannel')
    function* job() { for (let i = 0; i < 6; i++) yield; return 'whole' }
    expect(await runBreathing(job(), 0)).toBe('whole')
    expect(turns.mock.calls.length).toBeGreaterThanOrEqual(6)

    turns.mockClear()
    const run = runBreathing(job(), 0)
    hurry(run)
    expect(await run).toBe('whole')
    // The one turn it was already taking.
    expect(turns).toHaveBeenCalledTimes(1)
  })
})
