// #607: the planet's outline from above. The ease must never touch the ground a player is on or near,
// must be exactly 0 below its derived floor, and must not pop as the camera climbs.
import { Vector3 } from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { easedHeight, limbAngle, limbEase, limbEaseFloor, limbWeight, type LimbEaseInput } from '../../src/world/terrain/limbEase'
import { curveOffsetAt, limbDrop, planetRadius, setLimbEase } from '../../src/world/curve'

// A 2,048 m tile at the default roundness, with tall relief: the case the #607 desert rim showed.
const R = planetRadius(2048) / 0.75
const base: LimbEaseInput = { radius: R, height: 0, halfTile: 1024, relief: 230, strength: 1, startDegrees: 25 }
const at = (height: number, over: Partial<LimbEaseInput> = {}) => limbEase({ ...base, ...over, height })

describe('limb ease (#607)', () => {
  it('is exactly 0 on the ground and up to the derived floor', () => {
    const floor = limbEaseFloor(R, 1024, 230)
    // R / cos(E - B) - R, from the tile, the radius and the relief.
    expect(floor).toBeCloseTo(R / Math.cos(1024 / R - limbAngle(R, 230)) - R, 6)
    expect(floor).toBeGreaterThan(150)
    for (const h of [0, 1, 2, 10, 50, 100, floor * 0.999, floor]) expect(at(h).gain).toBe(0)
    expect(at(floor * 1.05).gain).toBeGreaterThan(0)
  })

  it('is 0 for any camera on the ground, however tall the relief', () => {
    for (const relief of [0, 100, 600, 5000]) expect(at(0, { relief }).gain).toBe(0)
  })

  it('is off when the setting is 0 or the world is flat', () => {
    expect(at(3000, { strength: 0 }).gain).toBe(0)
    expect(at(3000, { radius: Infinity }).gain).toBe(0)
    expect(at(3000, { radius: 0 }).gain).toBe(0)
  })

  it('leaves the land near the camera alone at every height', () => {
    for (const h of [200, 400, 700, 1000, 2000, 4000, 8000]) {
      const e = at(h)
      // Within 150 m of the camera's ground point nothing is eased (the band starts 25 degrees before the limb).
      for (const d of [0, 50, 150]) expect(limbWeight(e, d / R)).toBe(0)
    }
  })

  it('is continuous in altitude: no step between neighbouring heights', () => {
    let last = at(0)
    for (let h = 1; h <= 9000; h += 1) {
      const e = at(h)
      expect(Math.abs(e.gain - last.gain)).toBeLessThan(0.01)
      // A vertex's own weight moves smoothly too, wherever it stands.
      for (const d of [500, 752, 900, 1024]) expect(Math.abs(limbWeight(e, d / R) - limbWeight(last, d / R))).toBeLessThan(0.02)
      last = e
    }
  })

  it('rises toward the limb and is full there once the land meets the limb', () => {
    const e = at(8000)
    expect(e.gain).toBeCloseTo(1, 6)
    expect(limbWeight(e, e.from)).toBe(0)
    expect(limbWeight(e, e.to)).toBeCloseTo(1, 6)
    expect(limbWeight(e, (e.from + e.to) / 2)).toBeCloseTo(0.5, 6)
  })

  it('scales with the strength setting, so 0.5 is half of 1 everywhere (the owner, 12 December 2026)', () => {
    for (const h of [700, 2000, 4000]) {
      const full = at(h, { strength: 1 }), half = at(h, { strength: 0.5 })
      for (const d of [500, 752, 900, 1024]) expect(limbWeight(half, d / R)).toBeCloseTo(limbWeight(full, d / R) / 2, 9)
    }
  })

  it('eases only what stands above the sphere, and meets it at 0', () => {
    expect(easedHeight(100, 0)).toBe(100)
    expect(easedHeight(100, 1)).toBe(0)
    expect(easedHeight(100, 0.25)).toBe(75)
    expect(easedHeight(-20, 1)).toBe(-20)
    expect(easedHeight(1e-6, 1)).toBeCloseTo(0, 9)
  })

  describe('the shared bend (curve.ts)', () => {
    const bend = new Vector3(0, 0, 1 / R)
    afterEach(() => setLimbEase(0, 0, 1))

    it('draws nothing differently while the ease is off', () => {
      setLimbEase(0, 0, 1)
      expect(limbDrop(bend, 900, 120, 0)).toBe(0)
      const a = curveOffsetAt(bend, 900, 120, 0, { x: 0, y: 0, z: 0 })
      setLimbEase(0, 0.5, 1.2)
      const b = curveOffsetAt(bend, 900, 120, 0, { x: 0, y: 0, z: 0 })
      expect(b).toEqual(a)
    })

    it('lowers a point by y * w at its own place, and nothing at or below the sphere', () => {
      const e = at(4000)
      setLimbEase(e.gain, e.from, e.to)
      for (const d of [300, 700, 900]) {
        const w = limbWeight(e, d / R)
        expect(limbDrop(bend, d, 120, 0)).toBeCloseTo(120 * w, 9)
        expect(limbDrop(bend, d, 0, 0)).toBe(0)
        expect(limbDrop(bend, d, -30, 0)).toBe(0)
      }
    })

    it('keeps a structure on the land: ground and a point above it are scaled alike', () => {
      const e = at(4000)
      setLimbEase(e.gain, e.from, e.to)
      const d = 900, ground = 200, top = 220
      const g = curveOffsetAt(bend, d, ground, 0, { x: 0, y: 0, z: 0 })
      const s = curveOffsetAt(bend, d, top, 0, { x: 0, y: 0, z: 0 })
      // The drawn height above the drawn ground is the flat gap scaled by (1 - w): the structure sits on the land.
      const w = limbWeight(e, d / R)
      const drawnGround = { x: d + g.x, y: ground + g.y }, drawnTop = { x: d + s.x, y: top + s.y }
      const gap = Math.hypot(drawnTop.x - drawnGround.x, drawnTop.y - drawnGround.y)
      expect(gap).toBeCloseTo((top - ground) * (1 - w), 6)
    })
  })
})
