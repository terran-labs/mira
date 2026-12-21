// #607: the planet's outline from above. The ease must never touch the ground a player is on or near,
// must be exactly 0 below its derived floor, and must not pop as the camera climbs.
import { Matrix4, Vector3 } from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LIMB_EASE_AGL_FULL, LIMB_EASE_AGL_START, LIMB_EASE_CLEAR,
  easedHeight, limbAngle, limbEase, limbEaseFloor, limbWeight, localTerrainCeiling, updateGroundClearance,
  type GroundClearanceState, type LimbEaseInput,
} from '../../src/world/terrain/limbEase'
import { terrainLimbEase, terrainLimbEaseStart } from '../../shared/previewParams'
import { curveOffsetAt, limbDrop, planetRadius, rigidCurveMatrix, setLimbEase } from '../../src/world/curve'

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

  it('never eases the camera\'s ground point or the ring round it, at any height, start or strength in the registry', () => {
    // The verifier on #607: at the shipped start of 60 degrees the band began before the camera while the
    // limb was under 60 degrees, so the land and the player's vehicle were drawn low at 250 to 700 m.
    const s = terrainLimbEaseStart.def, g = terrainLimbEase.def
    expect(s.min).toBeTypeOf('number')
    expect(s.max).toBeTypeOf('number')
    expect(g.min).toBeTypeOf('number')
    expect(g.max).toBeTypeOf('number')
    const starts = [s.min!, 25, 45, s.default, s.max!]
    const strengths = [g.min!, g.max! * 0.25, g.default, g.max!]
    const heights = [0, 1, 5, 10, 20000]
    for (let h = 25; h <= 9000; h += 25) heights.push(h)
    for (const startDegrees of starts) for (const strength of strengths) {
      for (const h of heights) {
        const e = at(h, { startDegrees, strength })
        if (e.gain > 0) {
          expect(e.from).toBeGreaterThanOrEqual(LIMB_EASE_CLEAR / R)
          expect(e.to).toBeGreaterThan(e.from)
        }
        for (const d of [0, 15, 50, LIMB_EASE_CLEAR]) expect(limbWeight(e, d / R)).toBe(0)
      }
    }
    // Extreme relief where the derived floor drops to 0 and limb < clearAngle at low height.
    for (const h of [1, 5, 10, 50, 400]) {
      const e = at(h, { relief: 5000, startDegrees: s.max!, strength: g.max! })
      if (e.gain > 0) {
        expect(e.from).toBeGreaterThanOrEqual(LIMB_EASE_CLEAR / R)
        expect(e.to).toBeGreaterThan(e.from)
      }
      for (const d of [0, 15, 50, LIMB_EASE_CLEAR]) expect(limbWeight(e, d / R)).toBe(0)
    }
    // Non-finite startDegrees cannot poison the clear ring or band order.
    const bad = at(400, { startDegrees: Number.NaN, strength: g.max! })
    expect(bad.from).toBeGreaterThanOrEqual(LIMB_EASE_CLEAR / R)
    expect(bad.to).toBeGreaterThan(bad.from)
    expect(limbWeight(bad, 0)).toBe(0)
  })

  it('draws the vehicle and the land under it at their physics heights from 300 to 700 m (trace)', () => {
    // A jet flying with the chase camera 15 m behind it, at the shipped start and the beta strength: the
    // drawn drop of the vehicle and of the land beneath it must be 0 all the way up, while the distant
    // limb itself is eased.
    const bend = new Vector3(0, 0, 1 / R)
    const startDegrees = terrainLimbEaseStart.def.default
    const strength = terrainLimbEase.def.default
    const pivot = new Vector3(), mOff = new Matrix4(), mOn = new Matrix4()
    const off = { x: 0, y: 0, z: 0 }, on = { x: 0, y: 0, z: 0 }
    try {
      for (let h = 300; h <= 700; h += 10) {
        const e = at(h, { startDegrees, strength })
        expect(e.gain).toBeGreaterThan(0)
        setLimbEase(0, 0, 1)
        pivot.set(15, h, 0)
        curveOffsetAt(bend, 15, h, 0, off)
        rigidCurveMatrix(bend, pivot, mOff)

        setLimbEase(e.gain, e.from, e.to)
        expect(limbDrop(bend, 15, h, 0)).toBe(0)
        expect(limbDrop(bend, 15, 120, 0)).toBe(0)
        expect(limbDrop(bend, 0, 120, 0)).toBe(0)
        expect(limbDrop(bend, 900, 120, 0)).toBeGreaterThan(0)
        curveOffsetAt(bend, 15, h, 0, on)
        rigidCurveMatrix(bend, pivot, mOn)
        expect(on).toEqual(off)
        expect(mOn.elements).toEqual(mOff.elements)
      }
    } finally { setLimbEase(0, 0, 1) }
  })

  it('is continuous in altitude: no step between neighbouring heights', () => {
    for (const startDegrees of [base.startDegrees, terrainLimbEaseStart.def.default]) {
      let last = at(0, { startDegrees })
      for (let h = 1; h <= 9000; h += 1) {
        const e = at(h, { startDegrees })
        expect(Math.abs(e.gain - last.gain)).toBeLessThan(0.01)
        // A vertex's own weight moves smoothly too, wherever it stands.
        for (const d of [500, 752, 900, 1024]) expect(Math.abs(limbWeight(e, d / R) - limbWeight(last, d / R))).toBeLessThan(0.02)
        last = e
      }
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

  it('stays strictly 0 for ground driving and low flight on tall 696 m Alpine terrain, and engages smoothly at high AGL (#762)', () => {
    const alpineRelief = 696
    // Even though bare-sphere limbEaseFloor drops to ~39 m on a 696 m world, driving on mountain roads,
    // elevated lakes (72 m, 96 m, 263 m), or a 696 m summit keeps AGL <= 140 m and gain strictly 0.
    for (const [groundHeight, height] of [
      [10, 14], [62, 65], [142, 145], [260, 263], [696, 700], [100, 100 + LIMB_EASE_AGL_START],
    ] as const) {
      const e = at(height, { relief: alpineRelief, strength: 0.5, startDegrees: 60, groundHeight })
      expect(e.gain).toBe(0)
    }
    // Flying well above local ground smoothly ramps to full #607 strength.
    const midFlight = at(400, { relief: alpineRelief, strength: 0.5, startDegrees: 60, groundHeight: 150 })
    expect(midFlight.gain).toBeGreaterThan(0)
    const highFlight = at(600, { relief: alpineRelief, strength: 0.5, startDegrees: 60, groundHeight: 150 })
    const unrestricted = at(600, { relief: alpineRelief, strength: 0.5, startDegrees: 60, groundHeight: 0 })
    expect(highFlight.gain).toBeCloseTo(unrestricted.gain, 9)
    expect(highFlight.gain).toBeGreaterThan(midFlight.gain)
    expect(600 - 150).toBeGreaterThanOrEqual(LIMB_EASE_AGL_FULL)
  })

  it('smooths local ground clearance across sheer 300 m cliff edges and snaps on teleports (#762)', () => {
    // Sheer cliff at x <= 0 (300 m) dropping abruptly to 20 m valley for x > 0.
    const cliff = (x: number) => (x <= 0 ? 300 : 20)
    // Broad footprint keeps the 300 m cliff ceiling active across the lip itself.
    expect(localTerrainCeiling(cliff, 50, 0)).toBe(300)
    expect(localTerrainCeiling(cliff, 200, 0)).toBe(20)

    const state: GroundClearanceState = { initialized: false, groundY: 0, lastX: 0, lastZ: 0, lastMs: 0 }
    expect(updateGroundClearance(state, 0, 0, 300, 0)).toBe(300)
    // One 16 ms frame after flying past the 140 m ring off the cliff, clearance drops gently (no 1-frame snap!).
    const next = updateGroundClearance(state, 10, 0, 20, 16)
    expect(next).toBeGreaterThan(295)
    expect(next).toBeLessThan(300)
    // After 6 seconds clear of the cliff, clearance converges smoothly toward the valley floor.
    let cur = next
    for (let t = 32; t <= 6000; t += 16) cur = updateGroundClearance(state, 10 + t * 0.01, 0, 20, t)
    expect(cur).toBeLessThan(30)
    // Teleporting > 200 m snaps immediately with zero lag.
    expect(updateGroundClearance(state, 900, 0, 260, 6016)).toBe(260)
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
