/**
 * Day and night on the round planet (sky.orbitalTerminator, issue #358). What must stay true:
 *  - off, nothing of it reaches the picture;
 *  - a body in the sky (the sun, a moon, a companion planet) is hidden by the planet's sphere
 *    and by nothing else, so high enough it is always in view;
 *  - a place's light follows the sun's height over that place, is finite, falls from day
 *    through twilight to night, and is the camera's own light under the camera.
 * No brightness is pinned to a number: the comparisons are between places.
 */
import { DirectionalLight, PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { DIM_GROUND_PART, dimGain, dimLight } from '../../src/world/sky/dimLight'
import { skyOrbitalTerminator, skySunLook } from '../../shared/previewParams'
import type { Game } from '../../src/core/Game'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { curveFactor, curveOffsetAt, curveParam, curveRadius, updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { ATMO_LUT_SIZE, atmoDiscE, atmoLive, atmoMarch, buildAtmoLut, createAtmoState, horizonDip, localSunlight, updateAtmoState } from '../../src/world/sky/planetaryAtmo'
import { luminance, sunDirection, sunE, type RGB, type Vec3 } from '../../src/world/sky/skyMath'
import { currentSkyParams, skyAtmoDensity, skyAtmoHeight } from '../../src/world/sky/skyParams'
import {
  AMBIENT_HEIGHTS, LIGHT_KEYS, SUN_SET_HEIGHT, ambientAt, ambientScaleAt, brightestSunHeight, directLightAt, discShowing, duskLandKey, keyHeight, keyPosition, limbClearance, localSkyDirection,
  localSunHeight, nightAt, planetBlocks, sphereUp, starFrame, sunLit, terminatorLive,
} from '../../src/world/sky/terminator'
import { NIGHT_SKY_DIR_Y } from '../../src/world/sky/starlightNight'
import { Vector3 } from 'three/webgpu'

const SIZE = 2048
const R = curveRadius(SIZE, 0.75)
const ORBIT = 1200
const DEG = Math.PI / 180
const at = (elevation: number, bearing = 0): Vec3 => [Math.cos(elevation * DEG) * Math.cos(bearing * DEG), Math.sin(elevation * DEG), Math.cos(elevation * DEG) * Math.sin(bearing * DEG)]

/** An Environment over a bare scene, with the camera at `altitude` and the clock at `hour`. */
function world(planet: string, hour: number, altitude: number, terminator: number) {
  const saved = params.snapshot('all')
  applyPlanet(planet, 4, { timeOfDay: hour })
  params.set('sun.dayLength', 0)
  params.set('sun.spatialScale', 0)
  params.set('sky.planetaryAtmo', 1)
  params.set('sky.orbitalTerminator', terminator)
  const scene = new Scene()
  const camera = new PerspectiveCamera()
  camera.position.set(0, altitude, 0)
  updateCurve(camera.position, SIZE)
  const game = { scene, camera, renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
  const env = createEnvironment(game as unknown as Game, { size: SIZE, heightAt: () => 0 } as unknown as Terrain)
  env.update!(1, 0)
  env.update!(1, 0)
  return { env, scene, close: () => { env.dispose?.(); params.applySnapshot(saved) } }
}

// Pin a deterministic orbital clock epoch (#547) so live wall-clock full-moon peaks over Volcanic
// never cause transient twilight-vs-night luminance flakes during releases.
const PINNED_EPOCH_SECONDS = 1_765_000_000
beforeEach(() => { setDayClock(() => PINNED_EPOCH_SECONDS) })
afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  curveParam.value = curveParam.def.default; atmoLive.on = 0; atmoLive.local = 0; terminatorLive.on = 0
})

it('exposes the rendered discs to the HUD and clears old targets when the sky changes', () => {
  const { env, scene, close } = world('moon', 5, ORBIT, 1)
  const sky = scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)!
  const bodies = env.celestialBodies
  const checkDiscs = () => {
    env.update!(1, 0)
    expect(env.celestialBodies).toBe(bodies)
    const disks = sky.bodies.map(slot => slot.disk.value).filter(disk => disk.w > 0)
    expect(bodies).toHaveLength(disks.length)
    for (const [i, disk] of disks.entries()) {
      expect(bodies[i].direction).toEqual([disk.x, disk.y, disk.z])
      expect(Math.sin(bodies[i].radius)).toBe(disk.w)
    }
  }
  try {
    params.set('sky.lobbyCelestial', 1)
    params.set('sky.neighbourWorlds', 1)
    checkDiscs()
    const first = bodies[0], ray = first.direction
    expect(bodies.some(body => body.kind === 'parent')).toBe(true)
    expect(env.celestialLimb).toBeGreaterThan(0)
    params.set('sky.lobbyCelestial', 0)
    env.update!(1, 0)
    expect(sky.celestialEnabled.value).toBe(0)
    expect(bodies).toHaveLength(0)
    applyPlanet('desert', 4)
    params.set('sky.lobbyCelestial', 1)
    params.set('sky.neighbourWorlds', 1)
    params.set('sky.planetaryAtmo', 0)
    checkDiscs()
    expect(env.celestialLimb).toBe(0)
    expect(bodies[0]).toBe(first)
    expect(bodies[0].direction).toBe(ray)
    expect(bodies.some(body => body.id === 'desert')).toBe(false)
  } finally { close() }
})

describe('with the preview off', () => {
  it('ships on in production and beta', () => {
    expect(skyOrbitalTerminator.def.default).toBe(1)
    expect(skySunLook.def.default).toBe(4)
  })

  it('leaves the sky one sun strength and the scene its own two lights', () => {
    for (const hour of [6.2, 12, 18.4, 23]) {
      const w = world('alpine', hour, ORBIT, 0)
      try {
        const sun = w.env.sunDirection
        expect(terminatorLive.on).toBe(0)
        expect(atmoLive.local).toBe(0)
        // The disc keeps Preetham's cutoff against the planet's edge, as shipped.
        expect(atmoLive.discE).toBe(atmoDiscE(sun.y, { radius: atmoLive.radius, height: atmoLive.height }, atmoLive.altitude))
        const light = w.scene.children.find(o => o instanceof DirectionalLight) as DirectionalLight
        expect(light.color.r).toBe(w.env.sunColor.r)
        expect(light.color.g).toBe(w.env.sunColor.g)
        expect(light.color.b).toBe(w.env.sunColor.b)
      } finally { w.close() }
    }
  })

  it('marches the sky without the table\'s sun strength', () => {
    applyPlanet('archipelago', 1)
    const sky = currentSkyParams()
    const state = updateAtmoState(createAtmoState(), sky, R, skyAtmoHeight.value, skyAtmoDensity.value, 8)
    const blank = updateAtmoState(createAtmoState(), sky, R, skyAtmoHeight.value, skyAtmoDensity.value, 8)
    // The same table with its third channel cleared: off, the march must not read it.
    for (let i = 2; i < blank.lut.data.length; i += 4) blank.lut.data[i] = 0
    for (const dir of [at(80), at(5), at(-20, 40), at(-60, 180)]) for (const altitude of [2, 400, ORBIT]) {
      const a = atmoMarch(dir, at(12, 20), altitude, state), b = atmoMarch(dir, at(12, 20), altitude, blank)
      expect(a.light).toEqual(b.light)
    }
    applyPlanet('volcanic', 1)
  })
})

describe('the planet\'s sphere is all that hides a body in the sky', () => {
  const dip = horizonDip(R, ORBIT) / DEG

  it('agrees with a ray against the sphere for every direction', () => {
    for (let elevation = -90; elevation <= 90; elevation += 1.5) for (const bearing of [0, 70, 200]) {
      const dir = at(elevation, bearing)
      // The ray from (0, R + h, 0): it meets the sphere when the quadratic has a root ahead of it.
      const rc = R + ORBIT, b = rc * dir[1], disc = b * b - (rc * rc - R * R)
      const hits = disc > 0 && -b - Math.sqrt(disc) > 0
      expect(planetBlocks(dir, ORBIT, R)).toBe(hits)
    }
  })

  it('keeps the sun, a moon and a companion planet in view below the level of the eye from orbit', () => {
    // 60 degrees under the horizontal is still above a planet whose edge lies lower.
    expect(dip).toBeGreaterThan(60)
    for (const bearing of [0, 90, 233]) {
      expect(planetBlocks(at(-60, bearing), ORBIT, R)).toBe(false)
      expect(planetBlocks(at(-(dip - 0.5), bearing), ORBIT, R)).toBe(false)
      expect(planetBlocks(at(-(dip + 0.5), bearing), ORBIT, R)).toBe(true)
      // From the ground the same directions are behind the planet.
      expect(planetBlocks(at(-60, bearing), 2, R)).toBe(true)
    }
    expect(limbClearance(Math.sin(-60 * DEG), ORBIT, R)).toBeGreaterThan(0)
    expect(limbClearance(Math.sin(-(dip + 2) * DEG), ORBIT, R)).toBeLessThan(0)
  })

  it('never hides a body that is above the horizontal, at any height', () => {
    for (const altitude of [0, 2, 150, 400, ORBIT, 5000]) for (let elevation = 0; elevation <= 90; elevation += 5) {
      expect(planetBlocks(at(elevation, 31), altitude, R)).toBe(false)
    }
  })

  it('uncovers a disc steadily as it clears the edge', () => {
    const size = 0.5 * DEG
    let last = -1
    for (let elevation = -dip - 2; elevation <= -dip + 2; elevation += 0.05) {
      const showing = discShowing(Math.sin(elevation * DEG), ORBIT, R, size)
      expect(showing).toBeGreaterThanOrEqual(last)
      expect(showing).toBeGreaterThanOrEqual(0)
      expect(showing).toBeLessThanOrEqual(1)
      last = showing
    }
    expect(discShowing(Math.sin((-dip - 2) * DEG), ORBIT, R, size)).toBe(0)
    expect(discShowing(Math.sin((-dip + 2) * DEG), ORBIT, R, size)).toBe(1)
  })

  it('draws the sun at full strength from orbit while the ground under the camera has night', () => {
    const w = world('archipelago', 21, ORBIT, 1)
    try {
      const sun = w.env.sunDirection
      expect(sun.y).toBeLessThan(-0.2)
      expect(planetBlocks([sun.x, sun.y, sun.z], ORBIT, R)).toBe(false)
      expect(terminatorLive.sunClearance).toBeGreaterThan(0)
      // No fade against a horizon: the disc is as bright as at noon, and the sphere alone can hide it.
      expect(atmoLive.discE).toBe(sunE(1))
      expect(atmoLive.sunScale).toBeGreaterThan(0)
    } finally { w.close() }
  })
})

describe('a place\'s sun height', () => {
  const invR = 1 / R

  it('is the camera\'s own under the camera, exactly', () => {
    for (const sun of [at(40, 10), at(3, 200), at(-25, 80)]) {
      expect(localSunHeight(0, 0, invR, sun)).toBe(sun[1])
      expect(localSkyDirection(0, 0, invR, sun)).toEqual(sun)
      expect(sphereUp(0, 0, invR)).toEqual([0, 1, 0])
    }
  })

  it('is the same everywhere on a flat world', () => {
    const sun = at(20, 45)
    expect(localSunHeight(900, -400, 0, sun)).toBe(sun[1])
  })

  it('is the sun against the drawn sphere\'s own normal there', () => {
    // curve.ts draws the point; its place relative to the sphere's centre is the normal.
    const bend = new Vector3(0, 0, invR), out = { x: 0, y: 0, z: 0 }
    const sun = at(15, 30)
    for (const [x, z] of [[120, 0], [-300, 450], [0, -900], [700, 700], [10, -5]]) {
      curveOffsetAt(bend, x, 0, z, out)
      const n = [(x + out.x) / R, (out.y + R) / R, (z + out.z) / R]
      const expected = n[0] * sun[0] + n[1] * sun[1] + n[2] * sun[2]
      expect(localSunHeight(x, z, invR, sun)).toBeCloseTo(expected, 9)
    }
  })

  it('rises toward the sun and falls away from it, a quarter turn to noon', () => {
    const sun = at(0, 0)
    const quarter = Math.PI / 2 * R
    expect(localSunHeight(quarter, 0, invR, sun)).toBeCloseTo(1, 9)
    expect(localSunHeight(-quarter, 0, invR, sun)).toBeCloseTo(-1, 9)
    let last = -2
    for (let d = -quarter; d <= quarter; d += quarter / 40) {
      const h = localSunHeight(d, 0, invR, sun)
      expect(h).toBeGreaterThan(last)
      last = h
    }
  })

  it('turns a sky direction into the place\'s frame without stretching it', () => {
    const v = at(33, 120)
    for (const [x, z] of [[200, 100], [-800, 300], [5, 5]]) {
      const local = localSkyDirection(x, z, invR, v)
      expect(Math.hypot(...local)).toBeCloseTo(1, 9)
      expect(local[1]).toBeCloseTo(localSunHeight(x, z, invR, v), 9)
    }
  })
})

it.each(['alpine', 'ice'])('keeps distant %s ridges in twilight through first light (#1457)', planet => {
  const saved = params.snapshot('all')
  applyPlanet(planet, 323801, { fresh: true })
  if (planet === 'alpine') {
    for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) params.set(id, value)
  }
  params.set('sun.dayLength', 0)
  params.set('sun.timeOfDay', 23.62) // 03:40 local at the camera
  const camera = new PerspectiveCamera()
  camera.position.set(345.4, planet === 'alpine' ? 54.6 : 70, 64.3)
  updateCurve(camera.position, SIZE)
  const renderer = { toneMappingExposure: 1 }
  const game = { scene: new Scene(), camera, renderer, worldDrawDue: () => false }
  const env = createEnvironment(game as unknown as Game, { size: SIZE, heightAt: () => 0 } as unknown as Terrain)
  try {
    env.update!(1, 0)
    const { sun, invR, camAmbient } = terminatorLive
    const eye = sun[1]
    expect(eye).toBeCloseTo(-0.139, 3)
    const [x, z] = planet === 'alpine' ? [514, -392] : [821, -349]
    const ridge = localSunHeight(x - camera.position.x, z - camera.position.z, invR, sun)
    expect(sunLit(ridge)).toBe(planet === 'ice')
    // The camera's adapted night fill must not amplify the daylight part of
    // the curve. Even a white diffuse face looking into the first sun stays
    // within display white. Include the actual ridge and the sunlit side.
    expect(ambientAt(eye)).toBeLessThanOrEqual(camAmbient + 1e-6)
    const snowGain = dimGain(1, dimLight.reference, dimLight.exponent * DIM_GROUND_PART)
    expect(snowGain).toBeLessThanOrEqual(1)
    for (const h of [ridge, AMBIENT_HEIGHTS[1]]) {
      const sky = camAmbient * ambientScaleAt(h, eye)
      const key = luminance(directLightAt(h, eye))
      expect(sky).toBeGreaterThan(camAmbient)
      expect((sky + key) * snowGain * renderer.toneMappingExposure / Math.PI).toBeLessThan(1)
    }
    expect(ambientScaleAt(eye, eye)).toBe(1)

    // A dark midnight camera must not flatten the day side to the night floor.
    params.set('weather.auroraFrequency', 0)
    params.set('sun.timeOfDay', 24 - 24 * camera.position.x / SIZE)
    env.update!(1, 0)
    expect(terminatorLive.sun[1]).toBeLessThan(AMBIENT_HEIGHTS[0])
    expect(ambientAt(AMBIENT_HEIGHTS[2])).toBeGreaterThan(ambientAt(AMBIENT_HEIGHTS[0]))
  } finally { env.dispose?.(); params.applySnapshot(saved) }
})

it('keeps land still at dusk near the moonlit land to a night eye, and all its light by day and from orbit (#1844)', () => {
  expect(duskLandKey(5, 0.1, 0.3, 0)).toBe(5)
  expect(duskLandKey(5, 0.1, 0.3, 1)).toBeCloseTo(0.3, 9)
  expect(duskLandKey(0.2, 0.1, 0.3, 1)).toBe(0.2)
  expect(duskLandKey(5, 1, 0.3, 1)).toBe(1)
  let last = Infinity
  for (let share = 0; share <= 1; share += 0.05) {
    const key = duskLandKey(5, 0.1, 0.3, share)
    expect(key).toBeLessThanOrEqual(last)
    last = key
  }
})

it.each(['alpine', 'ice', 'archipelago'])('lights %s hills in the same night as the player like the ground the player stands on (#1844)', planet => {
  const w = world(planet, 23.5, 12, 1)
  try {
    // The keys are worked out one a frame.
    for (let i = 0; i < 4; i++) w.env.update!(1, 0)
    const sunY = terminatorLive.sun[1]
    expect(sunY).toBeLessThan(-0.2)
    // An aurora adds to the camera's own light, so the camera may have more.
    expect(terminatorLive.ambientKeys[0]).toBeLessThan(terminatorLive.camAmbient * 1.3)
    expect(ambientScaleAt(-0.25, sunY)).toBeLessThan(1.5)
    // Land still at dusk has no more of it than moonlit ground here.
    const here = luminance(terminatorLive.camLight) * NIGHT_SKY_DIR_Y + terminatorLive.camAmbient
    expect(terminatorLive.ambientKeys[1]).toBeLessThan(here * 1.05)
    expect(terminatorLive.ambientKeys[2]).toBeLessThan(here * 1.05)
  } finally { w.close() }
})

describe.each(['alpine', 'volcanic', 'archipelago'])('the light across %s from orbit', planet => {
  it('is finite, and falls from day through twilight to night', () => {
    const w = world(planet, 15, ORBIT, 1)
    try {
      const camera = terminatorLive.sun[1]
      expect(terminatorLive.on).toBe(1)
      expect(atmoLive.local).toBe(1)
      for (const v of terminatorLive.sunKeys) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
      for (const v of [...terminatorLive.nightLight, ...terminatorLive.ambientKeys, terminatorLive.camAmbient, terminatorLive.sunClearance, terminatorLive.gradeHeight, ...terminatorLive.starFrame]) expect(Number.isFinite(v)).toBe(true)
      // The sun's light at its lowest key is nothing, and it only grows as the sun climbs.
      for (let i = 1; i < LIGHT_KEYS; i++) {
        const lower = luminance([...terminatorLive.sunKeys.slice((i - 1) * 3, i * 3)] as RGB), upper = luminance([...terminatorLive.sunKeys.slice(i * 3, i * 3 + 3)] as RGB)
        expect(upper).toBeGreaterThanOrEqual(lower)
      }
      expect(luminance([...terminatorLive.sunKeys.slice(0, 3)] as RGB)).toBe(0)
      const lit = (h: number) => luminance(directLightAt(h, camera))
      const day = lit(0.7), twilight = lit(0.05), night = lit(-0.6)
      expect(day).toBeGreaterThan(twilight)
      expect(twilight).toBeGreaterThan(night)
      expect(night).toBeGreaterThanOrEqual(0)
      // Past the cutoff no sunlight is left: only the night's light, which the slider can take away.
      expect(sunLit(0.05)).toBe(true)
      expect(sunLit(-0.3)).toBe(false)
      expect(nightAt(0.5)).toBe(0)
      expect(nightAt(-0.5)).toBe(1)
      // The sky's light follows: more by day than by night, never negative or unbounded.
      expect(ambientScaleAt(0.6, camera)).toBeGreaterThan(ambientScaleAt(-0.6, camera))
      for (let h = -1; h <= 1; h += 0.02) {
        const c = directLightAt(h, camera), a = ambientScaleAt(h, camera)
        for (const v of [...c, a]) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
      }
    } finally { w.close() }
  })

  it('is the camera\'s own light under the camera, by day, at dusk and by night', () => {
    for (const hour of [13, 17.9, 18.6, 1]) for (const altitude of [2, 400, ORBIT]) {
      const w = world(planet, hour, altitude, 1)
      try {
        const sun = w.env.sunDirection, camera = sun.y
        const here = localSunHeight(0, 0, curveFactor(), [sun.x, sun.y, sun.z])
        expect(here).toBe(camera)
        const light = directLightAt(here, camera)
        expect(light[0]).toBe(w.env.sunColor.r)
        expect(light[1]).toBe(w.env.sunColor.g)
        expect(light[2]).toBe(w.env.sunColor.b)
        expect(ambientScaleAt(here, camera)).toBe(1)
        // A step away it has not jumped: the same light to within a few percent a few metres on.
        const near = luminance(directLightAt(localSunHeight(3, 0, curveFactor(), [sun.x, sun.y, sun.z]), camera))
        const own = luminance(light)
        expect(Math.abs(near - own)).toBeLessThanOrEqual(0.05 * own + 1e-6)
      } finally { w.close() }
    }
  })

  it('keeps the day side lit while the ground under an orbiting camera has night', () => {
    const w = world(planet, 21, ORBIT, 1)
    try {
      const sun: Vec3 = [w.env.sunDirection.x, w.env.sunDirection.y, w.env.sunDirection.z]
      expect(sun[1]).toBeLessThan(SUN_SET_HEIGHT)
      // The furthest ground in view toward the sun: the planet's edge, as far round as the camera sees.
      const R = 1 / curveFactor()
      const reach = horizonDip(R, ORBIT) * R * 0.98, bearing = Math.hypot(sun[0], sun[2])
      const there = localSunHeight(sun[0] / bearing * reach, sun[2] / bearing * reach, curveFactor(), sun)
      expect(there).toBeGreaterThan(0)
      expect(there).toBeCloseTo(brightestSunHeight(sun[1], ORBIT, R), 1)
      expect(luminance(directLightAt(there, sun[1]))).toBeGreaterThan(4 * luminance(directLightAt(sun[1], sun[1])))
      // And the far side from the sun is no brighter than the ground under the camera.
      const away = localSunHeight(-sun[0] / bearing * reach, -sun[2] / bearing * reach, curveFactor(), sun)
      expect(away).toBeLessThan(sun[1])
    } finally { w.close() }
  })
})

describe('the sky\'s own frame', () => {
  it('is a turn, and carries the sun and the stars round together', () => {
    for (const [hour, latitude, azimuth] of [[3, 0, 0], [12, 35, 20], [19.5, -60, 250]]) {
      const frame = starFrame((h, declination, out) => sunDirection(h, latitude, azimuth, out, declination), hour)
      const rows = [frame.slice(0, 3), frame.slice(3, 6), frame.slice(6, 9)]
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
        expect(rows[i][0] * rows[j][0] + rows[i][1] * rows[j][1] + rows[i][2] * rows[j][2]).toBeCloseTo(i === j ? 1 : 0, 9)
      }
      // A body on the sky's equator at this hour is the frame's first axis, whatever the hour.
      const body = sunDirection(hour, latitude, azimuth, [0, 0, 0], 0)
      expect(rows[0][0] * body[0] + rows[0][1] * body[1] + rows[0][2] * body[2]).toBeCloseTo(1, 9)
    }
  })
})

describe('the table and its keys', () => {
  it('holds the sun\'s strength by its height alone, from none at the cutoff to all at noon', () => {
    const lut = buildAtmoLut({ radius: R, height: 720 })
    for (let j = 0; j < ATMO_LUT_SIZE; j++) {
      const mu = j / (ATMO_LUT_SIZE - 1) * 2 - 1
      for (const i of [0, 17, ATMO_LUT_SIZE - 1]) expect(lut.data[(j * ATMO_LUT_SIZE + i) * 4 + 2]).toBeCloseTo(localSunlight(mu), 6)
    }
    expect(localSunlight(1)).toBeCloseTo(1, 9)
    expect(localSunlight(SUN_SET_HEIGHT - 0.01)).toBe(0)
  })

  it('places a sun height among its keys and back', () => {
    for (let i = 0; i < LIGHT_KEYS; i++) expect(keyPosition(keyHeight(i))).toBeCloseTo(i, 9)
    expect(keyHeight(0)).toBe(SUN_SET_HEIGHT)
    expect(keyHeight(LIGHT_KEYS - 1)).toBeCloseTo(1, 12)
  })
})
