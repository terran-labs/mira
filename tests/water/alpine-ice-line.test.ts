import { describe, expect, it } from 'vitest'
import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { AlpineIceGround, alpineIceLine, alpineIceWaveScale, splitWaterAtIceLine } from '../../src/world/terrain/alpineIce'
import type { TerrainData } from '../../src/world/terrain/generate'
import { defaultTerrainSettings, KIND_ALPINE, KIND_VOLCANIC } from '../../src/world/terrain/settings'

const ribbon = (upstream: number, downstream: number) => {
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute([0, upstream, 0, 4, upstream, 0, 0, downstream, 4, 4, downstream, 4], 3))
  g.setAttribute('confluence', new Float32BufferAttribute([0, 1, 0, 1, 1, 0, 1, 0], 2))
  g.setIndex([0, 2, 1, 1, 2, 3])
  return g
}

describe('Alpine inland water phase', () => {
  it('takes the same snow elevation as the ground and respects disabled snow and other biomes', () => {
    const settings = { ...defaultTerrainSettings(), kind: KIND_ALPINE, alpineIceLine: 1, snowLine: 0.5 }
    const layout = { summitHeight: 200 } as TerrainData['layout']
    expect(alpineIceLine({ settings, layout })).toBe(100)
    expect(alpineIceLine({ settings: { ...settings, snowLine: 0.75 }, layout })).toBe(150)
    expect(alpineIceLine({ settings: { ...settings, snowLine: 2 }, layout })).toBe(Infinity)
    expect(alpineIceLine({ settings: { ...settings, kind: KIND_VOLCANIC }, layout })).toBe(Infinity)
    expect(alpineIceLine({ settings: { ...settings, alpineIceLine: 0 }, layout })).toBe(Infinity)
  })

  it('uses one phase for a high or low lake', () => {
    const high = ribbon(12, 12), low = ribbon(8, 8)
    expect(splitWaterAtIceLine(high, 10)).toEqual({ ice: high })
    expect(splitWaterAtIceLine(low, 10)).toEqual({ water: low })
  })

  it('cuts a river continuously and exposes its ice as sloping solid ground', () => {
    const { ice, water } = splitWaterAtIceLine(ribbon(12, 8), 10)
    expect(ice).toBeDefined()
    expect(water).toBeDefined()
    const boundary = (g: BufferGeometry) => {
      const p = g.getAttribute('position')
      const flow = g.getAttribute('confluence')
      const edge: number[][] = []
      for (let i = 0; i < p.count; i++) {
        if (p.getY(i) === 10) edge.push([p.getX(i), p.getZ(i), flow.getX(i), flow.getY(i)])
      }
      return edge.sort((a, b) => a[0] - b[0])
    }
    expect(boundary(ice!)).toEqual(boundary(water!))
    expect(boundary(ice!)).toHaveLength(3)
    const surface = new AlpineIceGround()
    surface.add(ice!)
    const normal = new Vector3()
    expect(surface.heightAt(2, 1, normal)).toBeCloseTo(11)
    expect(normal.y).toBeCloseTo(Math.SQRT1_2)
    expect(surface.heightAt(2, 2)).toBeCloseTo(10)
    expect(surface.heightAt(2, 3)).toBe(-Infinity)
    expect(alpineIceWaveScale(10, 10)).toBe(0)
    expect(alpineIceWaveScale(Infinity, 10)).toBe(1)
    surface.clear()
    expect(surface.heightAt(2, 1)).toBe(-Infinity)
  })
})
