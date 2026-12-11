/**
 * The water's own haze curve must leave the picture exactly as before where there is no scene
 * fog (a world built before Environment, a lab, a test), and must wrap the scene fog when there
 * is one, so it can never show water unfogged where land is fogged by a stale node.
 */
import { describe, expect, it } from 'vitest'
import { MeshStandardNodeMaterial } from 'three/webgpu'
import { float, vec4 } from 'three/tsl'
import { hazeCurve, inlandAerialVeil } from '../../src/world/water/surface'
import { evalHorizonAerialVeil, horizonBlendState } from '../../src/world/weather/horizonBlend'

type Fogged = MeshStandardNodeMaterial & { setupFog(builder: { fogNode: unknown }, output: unknown): unknown }

function scalar(n: any): number {
  if (n.isConstNode) return n.value
  const a = scalar(n.aNode)
  if (n.method === 'exp') return Math.exp(a)
  if (n.method === 'negate') return -a
  const b = scalar(n.bNode)
  switch (n.method ?? n.op) {
    case '+': return a + b
    case '-': return a - b
    case '*': return a * b
    case 'max': return Math.max(a, b)
    case 'min': return Math.min(a, b)
    case 'smoothstep': {
      const t = Math.max(0, Math.min(1, (scalar(n.cNode) - a) / (b - a)))
      return t * t * (3 - 2 * t)
    }
    default: throw new Error(`Unexpected shader expression ${n.method ?? n.op}`)
  }
}

describe('water haze curve', () => {
  it('is the default when the scene has no fog yet', () => {
    const material = new MeshStandardNodeMaterial() as Fogged
    hazeCurve(material)
    const output = vec4(1, 0, 0, 1)
    expect(material.setupFog({ fogNode: null }, output)).toBe(output)
  })
  it('wraps the scene fog the material is compiled against, every time', () => {
    const material = new MeshStandardNodeMaterial() as Fogged
    hazeCurve(material)
    const output = vec4(1, 0, 0, 1)
    const a = material.setupFog({ fogNode: vec4(0, 0, 1, 1) }, output)
    const b = material.setupFog({ fogNode: vec4(0, 1, 0, 1) }, output)
    expect(a).not.toBe(output)
    expect(b).not.toBe(a)
  })
  it('keeps nearby inland water clear and matches the banks’ distance veil from orbit', () => {
    const veil = (distance: number, height: number, blend: number) => {
      const profile = horizonBlendState(blend)
      return scalar(inlandAerialVeil(float(distance), float(height), {
        x: float(profile.terrainAerialStart), y: float(profile.terrainAerialDensity), z: float(profile.terrainAerialCap),
      }))
    }
    expect(veil(100, 83, 1)).toBe(0)
    expect(veil(300, 83, 1)).toBe(0)
    expect(veil(900, 83, 1)).toBeGreaterThan(0)
    for (const distance of [1600, 2045, 13000]) {
      expect(veil(distance, 83, 1)).toBeCloseTo(evalHorizonAerialVeil(distance, 83, 0, 1).veil)
    }
    expect(veil(2045, 83, 0)).toBe(0)
  })
})
