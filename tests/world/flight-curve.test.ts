import { afterEach, describe, expect, it } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { flightFanout, flightRadius } from '../../shared/params'
import { copyCurveState, curveFactor, curveOffset, curveParam, curveRadius, horizonState, overHorizon, rigidCurveMatrix, setLimbEase, updateCurve } from '../../src/world/curve'
import { flightBlend, LIMB_EASE_CLEAR, limbEase } from '../../src/world/terrain/limbEase'
import { atmoRadius, horizonDip } from '../../src/world/sky/planetaryAtmo'

const size = 2048
const eye = new Vector3()
const offset = (x: number, y: number, z = 0) => {
  const delta = new Vector3()
  curveOffset(x, y, z, delta)
  return delta
}
afterEach(() => {
  for (const p of [flightRadius, flightFanout, curveParam]) p.value = p.def.default
  setLimbEase(0, 0, 1)
  updateCurve(eye.set(0, 0, 0), size)
})

describe('planet in flight', () => {
  it('keeps the original bend at driving height, including a high mountain pass', () => {
    const r = curveRadius(size, curveParam.value)
    for (const ground of [0, 600]) for (const clearance of [-5, 0, 25, 80]) {
      updateCurve(eye.set(0, ground + clearance, 0), size, ground)
      expect(curveFactor()).toBe(1 / r)
      const d = 650, h = 450, delta = offset(d, h)
      expect(delta.x + d).toBeCloseTo((r + h) * Math.sin(d / r), 9)
      expect(delta.y).toBeCloseTo((r + h) * (Math.cos(d / r) - 1), 9)
    }
  })

  it('climbs without a step at the ends of either flight ramp and never bends a flat world', () => {
    for (const ground of [0, 400]) for (const y of [100, 900, ground + 100, ground + 320]) {
      expect(flightBlend(y - 1e-5, ground)).toBeCloseTo(flightBlend(y + 1e-5, ground), 6)
    }
    curveParam.value = 0
    updateCurve(eye.set(0, 1000, 0), size)
    expect(offset(700, 400).length()).toBe(0)
    expect(overHorizon(2000, 0, 1, 20)).toBe(false)
  })

  it('draws a rigid pivot exactly on its terrain vertex through both spread and limb transitions', () => {
    for (const height of [110, 619, 1012]) {
      updateCurve(eye.set(0, height, 0), size)
      const radius = 1 / curveFactor()
      const e = limbEase({ radius, height, halfTile: size / 2, relief: 600, strength: 0.5, startDegrees: 60 })
      setLimbEase(e.gain, e.from, e.to)
      const bend = copyCurveState(new Vector3())
      for (const d of [10, LIMB_EASE_CLEAR, 220, 450, 650, 980]) for (const h of [-10, 0, 125, 600]) {
        const root = new Vector3(d * 0.6, h, d * 0.8)
        const terrain = root.clone().add(offset(root.x, h, root.z))
        const pivot = root.clone().applyMatrix4(rigidCurveMatrix(bend, root, new Matrix4()))
        expect(pivot.distanceTo(terrain)).toBeLessThan(1e-8)
        if (d <= LIMB_EASE_CLEAR || h <= 0) {
          expect(Math.hypot(terrain.x, terrain.z)).toBeCloseTo((radius + h) * Math.sin(d / radius), 8)
        }
      }
    }
  })

  it('narrows distant peaks without changing vertical drop or culling visible sea', () => {
    flightRadius.value = 1.95
    flightFanout.value = 1
    updateCurve(eye.set(0, 1000, 0), size)
    const natural = offset(600, 600)
    flightFanout.value = 0.35
    updateCurve(eye, size)
    const peak = offset(600, 600)
    expect(peak.x).toBeLessThan(natural.x)
    expect(peak.y).toBe(natural.y)
    const r = atmoRadius(curveFactor())
    expect(horizonState().R).toBeCloseTo(r, 9)
    expect(overHorizon(r * horizonDip(r, eye.y), 0, 0, 0)).toBe(false)
  })

  it('keeps terrain continuous where the vertex shader changes bend paths and spread bands', () => {
    updateCurve(eye.set(0, 1000, 0), size)
    const r = 1 / curveFactor()
    for (const d of [LIMB_EASE_CLEAR, 0.25 * r, 3 * LIMB_EASE_CLEAR]) {
      const left = offset(d - 1e-5, 600)
      const right = offset(d + 1e-5, 600)
      expect(left.distanceTo(right)).toBeLessThan(1e-4)
    }
  })
})
