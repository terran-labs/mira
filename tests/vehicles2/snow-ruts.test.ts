/**
 * Pressed snow ruts (issue 511): on snow a tyre leaves a rut a player can see, its print unbroken
 * along a straight track, a heavier or wider tyre a wider one, and no other ground's mark changes.
 * Invariants only. How dark or blue the rut is, is tuning (treads.ts PRESSED_SNOW).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { LOOK_COUNT, groundColour, luminance, markRatio } from '../../src/vehicles/effects/groundTone'
import { lowSunShare } from '../../src/vehicles/effects/RibbonBatch'
import { MAX_MARK_ALPHA, PATCH_PRINT, PATCH_SCUFF, markBreakup, markOpacity, numberOps } from '../../src/vehicles/effects/sprites'
import { PRESSED_SNOW, REF_TYRE_LOAD, TREADS, markVariant, rutWidth, snowContactWidth, treadStyleFor, wheelMark, type TreadStyle, type WheelMark } from '../../src/vehicles/effects/treads'
import { tyreMarkPressedSnow, tyreMarkStrength } from '../../src/vehicles/effects/markParams'
import { SURFACE_KINDS } from '../../src/world/terrain/surface'
import { harness } from './harness'

beforeAll(initPhysics)

const blank = (): WheelMark => ({ alpha: 0, dim: 1, keep: 1, width: 1, life: 1, tread: 0, seabed: 0, tint: 0, wet: false })
/** Darkest to brightest the print can be along its length close up: the ribs and lugs at their deepest, the patchiness at its extremes. */
function along(tread: number, tint: number) {
  const b = markBreakup(tread, tint)
  return (1 - b.rib) * (1 - b.lug) * (1 - 1.5 * b.patch) / Math.min(1.1, 1 + .5 * b.patch)
}

describe('pressed snow ruts (issue 511)', () => {
  it('presses a rut in snow only when the setting is on', () => {
    expect(treadStyleFor(2, 'snow', false, false)).toBe(TREADS.snow)
    expect(treadStyleFor(2, 'snow', false, true)).toBe(PRESSED_SNOW)
  })

  it('leaves a rut a player can see against fresh snow on every planet, and never a brighter one', () => {
    // 9 December 2026: the shipped snow mark took about 2% of the light, one display level on Alpine.
    const strength = tyreMarkStrength.def.default as number
    const b = markBreakup(PRESSED_SNOW.tread, 1), pattern = (1 - b.rib) * (1 - b.lug) * (1 - 1.5 * b.patch)
    for (let look = 0; look < LOOK_COUNT; look++) {
      const ground = groundColour(look, 'snow'), r = markRatio(look, 'snow', PRESSED_SNOW, markVariant(PRESSED_SNOW))
      const laid = wheelMark(PRESSED_SNOW, 'snow', -Infinity, 0, blank())
      expect(laid.tint).toBe(1)
      // The middle of the rut, rolling, at the weakest point of its pattern.
      const a = markOpacity(numberOps, laid.alpha, strength) * pattern
      const rut = ground.map((g, i) => g * (1 - Math.max(0, 1 - r[i]) * a))
      for (let i = 0; i < 3; i++) expect(rut[i], `${look} channel ${i}`).toBeLessThanOrEqual(ground[i])
      // Eight per cent of the light off near white snow is about ten display levels.
      expect(luminance(rut) / luminance(ground), `planet look ${look}`).toBeLessThan(.92)
      // Cool, not brown or grey: blue is held back least.
      expect(r[2], `${look}`).toBeGreaterThan(r[0])
      expect(a).toBeLessThanOrEqual(MAX_MARK_ALPHA)
    }
  })

  it('prints the tread unbroken along a straight track, where the shipped snow mark broke into specks', () => {
    expect(along(PRESSED_SNOW.tread, 1)).toBeGreaterThan(.6)
    expect(along(TREADS.snow.tread, TREADS.snow.tint ?? 0)).toBeLessThan(.5)
  })

  it('leaves every other ground\'s mark as it was', () => {
    for (let look = 0; look < LOOK_COUNT; look++) for (const kind of SURFACE_KINDS) for (const mars of [false, true]) {
      const off = treadStyleFor(look, kind, mars, false), on = treadStyleFor(look, kind, mars, true)
      if (kind === 'snow') { expect(off).toBe(TREADS.snow); continue }
      expect(on, `${look} ${kind}`).toBe(off)
      expect(off.tint ?? 0).toBe(0)
      expect(markRatio(look, kind, on, markVariant(on))).toEqual(markRatio(look, kind, off, markVariant(off)))
      for (const water of [-Infinity, -.3, .2, 1]) for (const slide of [0, .5, 1]) {
        const a = wheelMark(off, kind, water, slide, blank()), b = wheelMark(on, kind, water, slide, blank())
        expect(b).toEqual(a)
        expect(a.tint).toBe(0)
      }
      for (const w of [.6, 1, 1.4]) for (const load of [3, 7.5, 40]) expect(rutWidth(off, w, load)).toBe(off.width * w)
    }
    // The pattern's patchiness for a mark that does not tint is the shipped mix.
    for (let t = 0; t <= 1; t += .05) expect(markBreakup(t, 0).patch).toBeCloseTo(PATCH_SCUFF + (PATCH_PRINT - PATCH_SCUFF) * t, 12)
  })

  it('a wider or heavier tyre leaves a wider rut, from the real tyres of every build and wheel count', () => {
    const style: TreadStyle = PRESSED_SNOW
    for (const w of [.5, 1, 1.5]) for (let load = 2; load < 200; load += 2) {
      expect(rutWidth(style, w, load + 2)).toBeGreaterThanOrEqual(rutWidth(style, w, load))
      expect(rutWidth(style, w + .1, load)).toBeGreaterThan(rutWidth(style, w, load))
      expect(Number.isFinite(rutWidth(style, w, load))).toBe(true)
    }
    expect(rutWidth(style, 1, REF_TYRE_LOAD * 4)).toBeGreaterThan(rutWidth(style, 1, REF_TYRE_LOAD))
    // What the emitter reads (effects/index.ts): each wheel's width from getWheelEffects, the load
    // the vehicle's mass over its tyres. Never the vehicle's name.
    const builds = VEHICLE_KINDS.flatMap(({ kind }) => {
      const configs = vehicleConfigs(kind, { includeLabOnly: true })
      return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map(c => ({ kind: kind as VehicleKind, config: c.id, name: `${kind} ${c.name}` }))
    })
    const seen: { name: string; width: number; load: number; rut: number }[] = []
    for (const b of builds) {
      const h = harness()
      const v = createVehicle(h.game, h.terrain, b.kind, new THREE.Vector3(0, 2, 0), 0, b.config)
      const patches = v.getWaterWheels()
      const wheels = v.getWheelEffects?.()
      if (wheels?.length || b.kind === 'tank') {
        expect(patches.length, b.name).toBeGreaterThan(0)
        const load = v.mass / (wheels?.length || 2)
        for (const patch of patches) {
          const pressed = snowContactWidth(patch.width, load)
          expect(pressed, b.name).toBeLessThanOrEqual(patch.width)
          expect(pressed, b.name).toBeGreaterThan(patch.width * 0.85)
        }
      }
      if (!wheels?.length) continue
      const load = (v.mass ?? 0) / wheels.length
      for (const e of wheels) seen.push({ name: b.name, width: e.width ?? 1, load, rut: rutWidth(style, e.width ?? 1, load) })
    }
    expect(seen.length).toBeGreaterThan(0)
    for (const a of seen) for (const c of seen) {
      if (c.width >= a.width && c.load >= a.load && (c.width > a.width * 1.01 || c.load > a.load * 1.01)) expect(c.rut, `${c.name} against ${a.name}`).toBeGreaterThanOrEqual(a.rut)
    }
  }, 60_000)

  it('shades the rut wall only with the sun up and low', () => {
    for (const y of [-.5, -.01, 0, .9, 1]) expect(lowSunShare(y)).toBe(0)
    let last = Infinity
    for (let y = .06; y <= 1; y += .01) { const s = lowSunShare(y); expect(s).toBeGreaterThanOrEqual(0); expect(s).toBeLessThanOrEqual(last + 1e-12); last = s }
    expect(lowSunShare(Math.sin(25 * Math.PI / 180))).toBeGreaterThan(.5)
  })
})
