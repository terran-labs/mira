import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { Clipmap } from '../../src/world/water/clipmap'
import { buildStillSurface } from '../../src/world/water/surface'
import { bakeIceShore, IceShore, SHORE_REACH } from '../../src/world/terrain/iceShore'
import { createSeaIceMaterial } from '../../src/world/terrain/seaIce'
import { HeightSampler } from '../../src/world/terrain/sampler'
import type { TerrainData } from '../../src/world/terrain/generate'

function ground(height: (x: number, z: number) => number) {
  const resolution = 65
  const heights = Float32Array.from({ length: resolution ** 2 }, (_, i) =>
    height((i % resolution) - 32, Math.floor(i / resolution) - 32))
  return new HeightSampler({ resolution, size: 64, cell: 1, heights } as TerrainData)
}

describe('frozen shores', () => {
  it('measures the actual bank across a shallow shelf without moving the driveable mesh', () => {
    const g = new T.BufferGeometry()
    const p = new T.Float32BufferAttribute([-5, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0], 3)
    g.setAttribute('position', p)
    g.setIndex([0, 1, 2, 1, 2, 3])
    const original = p.array.slice(), indices = g.index!.array.slice()
    bakeIceShore(g, ground(x => Math.max(-0.02, x)))
    const a = g.getAttribute('iceShore')
    for (let i = 0; i < p.count; i++) {
      expect(a.getX(i) * SHORE_REACH).toBeCloseTo(-p.getX(i), 3)
      expect(Number.isFinite(a.getY(i))).toBe(true)
    }
    expect(p.array).toEqual(original)
    expect(g.index!.array).toEqual(indices)
    g.dispose()
  })

  it('reaches past the narrow coastal band on broad lakes without burying the open centre', () => {
    const sampler = ground((x, z) => Math.hypot(x, z) - 26)
    const lake = buildStillSurface(sampler, 0, 0, 0, 30, 1)
    try {
      bakeIceShore(lake, sampler)
      const a = lake.getAttribute('iceShore')
      const p = lake.getAttribute('position')
      const fringe = Array.from({ length: p.count }, (_, i) => i)
        .find(i => p.getX(i) === 16 && p.getZ(i) === 0)!
      expect(a.getX(0)).toBe(1)
      expect(a.getX(fringe)).toBeGreaterThan(0)
      expect(a.getX(fringe)).toBeLessThan(1)
      expect(a.getX(p.count - 1)).toBeLessThan(0)
    } finally { lake.dispose() }
  })

  it('keeps the frozen coast fixed across a sea grid snap and refreshes a changed sea level', () => {
    const m = createSeaIceMaterial({ clipmap: true })
    const clip = new Clipmap({ cells: 16, levels: 2, base: 1 }, m)
    const read = (level: number) => (clip.group.children[level] as T.Mesh).geometry.getAttribute('iceShore')
    try {
      clip.setIceGround(ground(x => x * 0.5))
      clip.update(0, 0, 0)
      const a = read(0), centre = 8 * 17 + 8
      expect(a).not.toBe(read(1))
      expect(a.getX(centre) * SHORE_REACH).toBeCloseTo(0)
      expect(a.getX(centre + 8 * 17 + 7)).toBeCloseTo(read(1).getX(centre + 4 * 17 + 3), 4)
      clip.update(2, 0, 0)
      expect(read(0)).toBe(a)
      expect(a.getX(centre - 2) * SHORE_REACH).toBeCloseTo(0)
      clip.update(2, 0, 1)
      expect(a.getX(centre - 2) * SHORE_REACH).toBeCloseTo(2, 3)
    } finally { clip.dispose(); m.dispose() }
  })

  it('keeps fractional sea samples continuous across cached tile borders', () => {
    const field = new IceShore(ground(x => x), 0)
    const samples = new Int16Array(6)
    for (const z of [-16.01, -16, -15.99, 0, 16, -16.01]) {
      field.writeSea(samples, 0, -0.75, z)
      field.writeSea(samples, 1, 0, z)
      field.writeSea(samples, 2, 0.75, z)
      expect(samples[0] * SHORE_REACH / 32767).toBeCloseTo(0.75, 3)
      expect(samples[2]).toBe(0)
      expect(samples[4] * SHORE_REACH / 32767).toBeCloseTo(-0.75, 3)
    }
  })

  it.each([true, false])('adds no texture bindings to either ice stage (clipmap %s)', clipmap => {
    const g = new T.PlaneGeometry()
    bakeIceShore(g, ground(x => x))
    const material = createSeaIceMaterial({ clipmap })
    const mesh = new T.Mesh(g, material)
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined, hasFeature: () => false, hasCompatibility: () => false })
    Object.assign(renderer.backend, { renderer })
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = new T.Scene()
    b.scene.add(mesh)
    b.camera = new T.PerspectiveCamera()
    b.lightsNode = new T.LightsNode()
    try {
      b.build()
      expect(b.vertexShader).toContain('iceShore')
      expect(b.vertexShader + b.fragmentShader).not.toMatch(/var\s+\w+\s*:\s*texture_/)
    } finally { g.dispose(); material.dispose() }
  })
})
