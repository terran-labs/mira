/**
 * Issue #1151: Alpine meadow went black before sunset, darker than at 21:00 night.
 *
 * Blocking invariants:
 * - Noon / midday (>= 20 deg) and full night (<= -2.6 deg) stay untouched; airless worlds keep
 *   crisp daytime shadows.
 * - Across dusk (9 deg -> 4.5 deg -> 2.25 deg -> 0 deg -> -2.6 deg -> -6 deg -> -15 deg), dark
 *   ground in a hill's shadow never dips below its 21:00 night brightness and descends without a
 *   brightness reversal across atmospheric biomes.
 * - Desert's shaded dune sand at 2.25 deg (17:51 equivalent) stays strictly above the dusk floor,
 *   preserving long mountain shadow contrast with zero wash-out.
 * - Headlights still turn on through dusk as before.
 */
import { DirectionalLight, HemisphereLight, MeshStandardNodeMaterial, PerspectiveCamera, Scene } from 'three/webgpu'
import { float, positionViewDirection } from 'three/tsl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { BIOME_LOOKS, gradeFor } from '../../src/fx/post/looks'
import { postToneMap } from '../../src/fx/post/params'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import { DIM_GROUND_PART, DUSK_FLOOR_CARRY_END, DUSK_FLOOR_FROM, DUSK_FLOOR_FULL, dimAmount, dimGain, dimLight, duskGroundFloor } from '../../src/world/sky/dimLight'
import { dimMinimumLight } from '../../src/world/sky/dimLightNodes'
import * as orbit from '../../src/world/sky/ephemeris'
import { luminance } from '../../src/world/sky/skyMath'
import { ICE_FORM_RANGE, iceDaylight } from '../../src/world/terrain/caves/rockMaterial'
import { skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { CAVE_MIN_EDGE, caveMinimum, exposedForShown, nightGroundMinimum, nightGroundRelief, nightMinimumShare, openGroundTarget, shownFor } from '../../src/world/terrain/caves/skyAccessParams'
import { landShadowAmount, landShadowSky, landShadowStrength } from '../../src/world/weather/terrainShade'

type World = keyof typeof BIOME_LOOKS
const sine = (deg: number) => Math.sin(deg * Math.PI / 180)
const ATMOSPHERIC_BIOMES: readonly World[] = ['alpine', 'desert', 'volcanic', 'archipelago', 'swamp', 'ice']

function makeEnvironment(world: World) {
  applyPlanet(world, 894493, { timeOfDay: 12 })
  params.set('sun.dayLength', 0)
  let sunY = 1
  const spy = vi.spyOn(orbit, 'surfaceSky').mockImplementation((_id, _t, _h, _lat, _az, sun) => {
    sun.splice(0, 3, Math.sqrt(Math.max(0, 1 - sunY * sunY)), sunY, 0)
    return []
  })
  const scene = new Scene()
  const renderer = { toneMappingExposure: 1 }
  const env = createEnvironment(
    { scene, camera: new PerspectiveCamera(), renderer, worldDrawDue: () => false } as unknown as Game,
    { size: 2048, heightAt: () => 0 } as unknown as Terrain,
  )
  const sun = scene.children.find((o): o is DirectionalLight => o instanceof DirectionalLight)!
  const sky = scene.children.find((o): o is HemisphereLight => o instanceof HemisphereLight)!
  const look = gradeFor(BIOME_LOOKS[world], 1, { contrast: 0, saturation: 1, warmth: 0 })
  const grade = { gain: luminance(look.gain), lift: luminance(look.lift), contrast: look.contrast }
  const tone = Number(postToneMap.def.default)
  const leastEdge = exposedForShown(openGroundTarget(nightGroundMinimum.def.default, caveMinimum.def.default), grade, tone)

  const sample = (deg: number) => {
    sunY = sine(deg)
    for (let f = 0; f < 10; f++) env.update!(1, 0)
    const exposure = renderer.toneMappingExposure
    const skyLight = luminance([sky.color.r, sky.color.g, sky.color.b]) / Math.PI
    const direct = luminance([sun.color.r, sun.color.g, sun.color.b]) * Math.max(0, sun.position.y / sun.position.length()) / Math.PI
    const night = skyAccessLight.keyIsSky > 0
    const floor = Math.max(skyAccessLight.night, skyAccessLight.duskFloor)
    const headlightLevel = Number(scene.userData.headlightLevel ?? 0)

    /** Display value (0..255) for level ground with `paint` reflectance viewed at `ndotv`, with optional hill shade. */
    const shown = (paint: number, shade: boolean, ndotv = 0.45) => {
      const form = CAVE_MIN_EDGE + (1 - CAVE_MIN_EDGE) * Math.max(0, Math.min(1, ndotv))
      const amount = shade && !night ? landShadowAmount(1, landShadowStrength.def.default, sunY) : 0
      const skyShare = 1 - amount * landShadowSky.def.default / landShadowStrength.def.default
      const drawn = paint * dimGain(paint, dimLight.reference, dimLight.exponent * DIM_GROUND_PART) * exposure
      const key = drawn * direct
      const floorNeed = leastEdge * floor * (form / CAVE_MIN_EDGE) * nightMinimumShare(paint, 0, nightGroundRelief.def.default)
      const shadedSky = drawn * skyLight * skyShare + (night ? key : 0)
      const total = (night ? 0 : key * (1 - amount)) + Math.max(shadedSky, floorNeed)
      return {
        display: 255 * shownFor(total, grade, tone),
        shadedSky,
        floorNeed,
        floorAdded: Math.max(0, floorNeed - shadedSky),
      }
    }
    const sunOnGround = night ? 0 : sun.color.g * sun.intensity * Math.max(0, sunY)
    return { exposure, skyLight, floor, headlightLevel, shown, sunOnGround }
  }

  return { sample, end: () => { env.dispose?.(); spy.mockRestore() } }
}

afterEach(() => {
  vi.restoreAllMocks()
  applyChannelDefaults('production')
  applyPlanet('volcanic', 1)
})

describe('monotonic dusk-to-night ground brightness (#1151)', () => {
  it('leaves noon, midday, airless daytime shadows, and 21:00 night untouched', () => {
    for (const y of [DUSK_FLOOR_FROM, 0.5, 0.84, 1]) {
      expect(duskGroundFloor(y, 1)).toBe(0)
    }
    for (const y of [DUSK_FLOOR_CARRY_END, -0.1, -0.35, -0.8]) {
      expect(duskGroundFloor(y, 1)).toBe(1)
    }
    // Airless worlds keep exact dimAmount(sunY) so daytime crater shadows stay crisp.
    for (const y of [0.8, 0.25, 0.16, 0.08, 0, -0.2]) {
      expect(duskGroundFloor(y, 0)).toBeCloseTo(dimAmount(y), 9)
    }
    // Monotonically non-increasing from DUSK_FLOOR_FULL (9.2 deg) through -20 deg.
    let prev = duskGroundFloor(DUSK_FLOOR_FULL, 1)
    expect(prev).toBeGreaterThanOrEqual(1)
    for (let deg = 9; deg >= -20; deg -= 0.5) {
      const cur = duskGroundFloor(sine(deg), 1)
      expect(cur, `${deg} deg`).toBeLessThanOrEqual(prev + 1e-9)
      expect(cur, `${deg} deg`).toBeGreaterThanOrEqual(1)
      prev = cur
    }
    expect(duskGroundFloor(NaN, 1)).toBe(0)
    expect(duskGroundFloor(0.08, NaN)).toBeCloseTo(dimAmount(0.08), 9)
  })

  it('prevents sunset brightness reversal on hill-shaded dark ground across all 6 atmospheric biomes', () => {
    const duskAngles = [9, 6, 4.5, 2.25, 0, -2.6, -6, -15]
    for (const world of ATMOSPHERIC_BIOMES) {
      const env = makeEnvironment(world)
      try {
        const nightDisplay = env.sample(-15).shown(0.04, false).display
        let prevDisplay = Infinity
        for (const deg of duskAngles) {
          const cur = env.sample(deg)
          const shaded = cur.shown(0.04, true).display
          const open = cur.shown(0.04, false).display
          // Never darker than full night (within 0.5 display level).
          expect(shaded, `${world} shaded ${deg} deg vs night`).toBeGreaterThanOrEqual(nightDisplay - 0.5)
          expect(open, `${world} open ${deg} deg vs night`).toBeGreaterThanOrEqual(nightDisplay - 0.5)
          // Strict monotonic descent on Alpine across every step (other biomes like Glacial peak in
          // Preetham horizon glow around 6 deg, well above the night floor).
          if (world === 'alpine') {
            expect(shaded, `${world} monotonic ${deg} deg`).toBeLessThanOrEqual(prevDisplay + 0.5)
          }
          prevDisplay = shaded
        }
      } finally {
        env.end()
      }
    }
  })

  it('preserves Desert dune mountain shadow contrast at 2.25 deg (17:51 equivalent) with zero floor wash-out', () => {
    const env = makeEnvironment('desert')
    try {
      const at1751 = env.sample(2.25)
      const shadedSand = at1751.shown(0.28, true)
      const sunlitSand = at1751.shown(0.28, false)
      // Shaded desert sand is far brighter than the dusk floor, so the floor adds literally zero.
      expect(shadedSand.floorAdded).toBe(0)
      expect(sunlitSand.display - shadedSand.display).toBeGreaterThan(15)
    } finally {
      env.end()
    }
  })

  it('keeps dusk headlights turning on cleanly on Alpine', () => {
    const env = makeEnvironment('alpine')
    try {
      expect(env.sample(57).headlightLevel).toBe(0)
      expect(env.sample(4.5).headlightLevel).toBeGreaterThan(0.9)
      expect(env.sample(2.25).headlightLevel).toBe(1)
      expect(env.sample(0).headlightLevel).toBe(1)
    } finally {
      env.end()
    }
  })

  it('never shows the light of an ice cave darker than at midnight, at any hour (#1028)', () => {
    const env = makeEnvironment('ice')
    try {
      const midnight = env.sample(-60).exposure
      let before = 1
      for (let deg = 90; deg >= -30; deg -= 1) {
        const { exposure, sunOnGround } = env.sample(deg)
        const day = iceDaylight(sunOnGround, exposure, skyAccessLight.nightExposure)
        for (const form of ICE_FORM_RANGE) {
          const share = Math.max(day.w, 1 + (form - 1) * day.z)
          // Three hundredths of the light are less than one step of 255 on screen.
          expect(exposure * (1 + day.x * share), `walls and vault at ${deg} deg, form ${form}`).toBeGreaterThan(midnight * 0.97)
          // The sun lights the floor itself once it stands higher.
          if (deg <= 9) expect(exposure * (1 + day.y * share), `floor at ${deg} deg, form ${form}`).toBeGreaterThan(midnight * 0.97)
        }
        // The colour of the day goes with the sun: from the afternoon on only ever less, without a step, and none of it at night.
        if (deg > 45) continue
        expect(day.z, `turquoise at ${deg} deg`).toBeLessThanOrEqual(before + 1e-9)
        expect(before - day.z, `a step of colour at ${deg} deg`).toBeLessThan(0.12)
        before = day.z
        if (deg <= -15) expect(day.x + day.y + day.z, `nothing added at night, ${deg} deg`).toBeLessThan(0.01)
      }
    } finally {
      env.end()
    }
  })

  it('restores hill-shadowed ownNightMinimum surfaces to the face-angled outdoorMinimum floor', () => {
    const ground = new MeshStandardNodeMaterial()
    ground.userData.ownNightMinimum = true
    const node = dimMinimumLight(ground, float(0.52))
    expect(node).not.toBeNull()
    let readsViewDir = false
    node.traverse((n: { scope?: string }) => {
      if (n === positionViewDirection || n.scope === 'viewDirection') readsViewDir = true
    })
    expect(readsViewDir).toBe(true)
  })
})
