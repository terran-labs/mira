/**
 * Issue 489: standing low in a dry crater, the sky drew a black band with a level top just
 * under the eye, and the stars stopped along it. The sky's solid planet sat at height 0 with
 * the camera lifted to just above it, and the horizon culling hid the far rim the same way.
 * These hold what a player sees: from below 0 the sky shows down to the real ground, from
 * height 0 and above nothing changes, and from orbit the planet still hides what is behind it.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { VIEW_FLOOR_BLEND, curveParam, curveRadius, floorEyeAngle, getWorldLowest, lowestHeight, overHorizon, setWorldLowest, updateCurve, viewFloor } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { ATMO_MIN_ALTITUDE, atmoMarch, createAtmoState, skyGroundRadius, updateAtmoState } from '../../src/world/sky/planetaryAtmo'
import { currentSkyParams, skyAtmoDensity, skyAtmoHeight } from '../../src/world/sky/skyParams'
import type { Vec3 } from '../../src/world/sky/skyMath'

const SIZE = 2048
const R = curveRadius(SIZE, 0.75)
const SUN: Vec3 = [0.5, Math.sqrt(0.75), 0]
const DEG = Math.PI / 180
const dir = (elevation: number, azimuth = 0): Vec3 => [Math.cos(elevation) * Math.cos(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.sin(azimuth)]

/** The sky's ground test from a camera at `cameraY` on a world whose lowest ground is `lowest`, as Environment feeds it. */
function groundFrom(atmo: ReturnType<typeof createAtmoState>, cameraY: number, lowest: number) {
  const g = skyGroundRadius(atmo.shape.radius, cameraY, viewFloor(cameraY, lowest))
  return (d: Vec3) => atmoMarch(d, SUN, cameraY, atmo, undefined, g).ground
}
/** The same as shipped before issue 489: the sphere at 0, the camera lifted to ATMO_MIN_ALTITUDE. */
const groundShipped = (atmo: ReturnType<typeof createAtmoState>, cameraY: number) => (d: Vec3) => atmoMarch(d, SUN, cameraY, atmo).ground

let lowest = 0
let atmo = createAtmoState()
beforeAll(() => {
  // A real dry cratered world, from its own data: the Moon.
  applyPlanet('moon', 1)
  const data = generateTerrain(1, currentTerrainSettings())
  lowest = lowestHeight(data.heights)
  const sky = { ...currentSkyParams(), rayleighColor: [...currentSkyParams().rayleighColor] as [number, number, number] }
  atmo = updateAtmoState(createAtmoState(), sky, R, skyAtmoHeight.value, skyAtmoDensity.value, 8)
}, 60_000)
afterEach(() => { setWorldLowest(0) })

describe('the world\'s lowest ground', () => {
  it('is read from the height grid, below 0 on the Moon, and below the camera of the report', () => {
    expect(Number.isFinite(lowest)).toBe(true)
    expect(lowest).toBeLessThan(-36)
  })
  it('is never above 0 and only lowers the floor while the camera is below 0', () => {
    expect(lowestHeight(new Float32Array([3, 5, 9]))).toBe(0)
    for (const y of [0, 0.2, 0.5, 2, 40, 900, 50_000]) expect(viewFloor(y, lowest)).toBe(0)
    let last = 0
    for (let y = 0; y > -60; y -= 0.25) {
      const f = viewFloor(y, lowest)
      expect(f).toBeLessThanOrEqual(last)
      expect(f).toBeGreaterThanOrEqual(lowest)
      last = f
    }
    expect(viewFloor(-36, lowest)).toBe(lowest)
  })
})

describe('the sky\'s solid planet', () => {
  it('from 36 m below 0 in a crater, is not ground a few degrees below level, down to the real ground', () => {
    const ground = groundFrom(atmo, -36, lowest)
    // The bug: the shipped test called these ground (black on the Moon) and cleared the stars.
    expect(groundShipped(atmo, -36)(dir(-3 * DEG))).toBe(true)
    // The real ground below the camera is the floor's sphere: its horizon from the camera.
    const dip = Math.acos((R + lowest) / (R - 36))
    for (const az of [0, 1, 2.5, 4]) {
      for (const e of [-0.5, -2, -3, -5, -8]) expect(ground(dir(e * DEG, az))).toBe(false)
      // Just above the floor's horizon: sky. Just below it: ground. No band in between.
      expect(ground(dir(-dip + 0.2 * DEG, az))).toBe(false)
      expect(ground(dir(-dip - 0.2 * DEG, az))).toBe(true)
      expect(ground(dir(-89 * DEG, az))).toBe(true)
    }
  })
  it('from height 0 and above, equals the sky as shipped for a sweep of directions', () => {
    for (const y of [0, 0.3, ATMO_MIN_ALTITUDE, 2, 30, 300, 5000]) {
      expect(skyGroundRadius(atmo.shape.radius, y, viewFloor(y, lowest))).toBe(atmo.shape.radius)
      const now = groundFrom(atmo, y, lowest), was = groundShipped(atmo, y)
      for (let e = -90; e <= 10; e += 0.25) for (const az of [0, 2]) expect(now(dir(e * DEG, az))).toBe(was(dir(e * DEG, az)))
    }
  })
  it('from orbit, still covers the planet\'s disc and nothing round it', () => {
    for (const y of [3000, 20_000]) {
      const ground = groundFrom(atmo, y, lowest)
      const limb = Math.acos(R / (R + y))
      expect(ground(dir(-90 * DEG))).toBe(true)
      expect(ground(dir(-limb - 1 * DEG))).toBe(true)
      expect(ground(dir(-limb + 1 * DEG))).toBe(false)
    }
  })
  it('changes smoothly as the camera goes below 0: no jump in the ground line', () => {
    // The floor's steepest fall, a smoothstep over VIEW_FLOOR_BLEND metres, per 1 cm step, with room.
    const step = 0.01, most = 1.6 * Math.abs(lowest) / VIEW_FLOOR_BLEND * step + 0.02
    let last = skyGroundRadius(atmo.shape.radius, 0, 0)
    for (let y = -step; y > -40; y -= step) {
      const g = skyGroundRadius(atmo.shape.radius, y, viewFloor(y, lowest))
      expect(Number.isFinite(g)).toBe(true)
      expect(Math.abs(g - last)).toBeLessThan(most)
      last = g
    }
  })
})

describe('the horizon culling', () => {
  // Does the straight line from the camera at height e to a point at height t, an angle th round
  // the planet, pass clear of the sphere at height f? Then a player could see that point.
  const clear = (e: number, t: number, th: number, f: number) => {
    const g = R + f, a = R + e, b = R + t
    return a > g && b > g && th < Math.acos(g / a) + Math.acos(g / b)
  }
  const camera = new Vector3()
  afterEach(() => { curveParam.value = curveParam.def.default; camera.set(0, 0, 0); updateCurve(camera, SIZE) })

  it('never hides ground or a prop that a camera in a crater can see', () => {
    curveParam.value = 0.75
    setWorldLowest(lowest)
    expect(getWorldLowest()).toBe(lowest)
    for (const y of [-36, -10, -2, -0.2]) {
      camera.set(0, y, 0)
      updateCurve(camera, SIZE)
      const f = viewFloor(y, lowest)
      for (let d = 0; d < 1400; d += 10) {
        for (const top of [lowest + 1, -40, -10, 0, 5, 30, 120]) {
          if (top < f) continue
          if (clear(y, top, d / R, f)) expect(overHorizon(d, 0, 0, top)).toBe(false)
        }
      }
    }
  })
  it('hides exactly as shipped from height 0 and above', () => {
    curveParam.value = 0.75
    setWorldLowest(lowest)
    for (const y of [0, 0.5, 3, 40, 400]) {
      camera.set(0, y, 0)
      updateCurve(camera, SIZE)
      const eye = Math.max(y, 1), margin = Math.acos(R / (R + eye)) + 0.02
      expect(floorEyeAngle(R, eye, viewFloor(y, lowest))).toBe(Math.acos(R / (R + eye)))
      for (let d = 0; d < 2000; d += 7) {
        for (const top of [-5, 0, 5, 60]) {
          const shipped = d / R > margin + Math.acos(R / (R + Math.max(0, top) + 2))
          expect(overHorizon(d, 0, 0, top)).toBe(shipped)
        }
      }
    }
  })
})
